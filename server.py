import base64
import binascii
import hashlib
import html
import hmac
import json
import os
import posixpath
import re
import secrets
import sqlite3
import time
import urllib.error
import urllib.request
import uuid
from contextlib import contextmanager
from datetime import date, datetime, timedelta
from http.cookies import CookieError, SimpleCookie
from html.parser import HTMLParser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse


ROOT = Path(__file__).resolve().parent
DATABASE = Path(os.environ.get("DATABASE_PATH", str(ROOT / "dream_archive.sqlite3"))).expanduser()
PORT = int(os.environ.get("PORT", "8000"))
SESSION_SECONDS = 60 * 60 * 24 * 14
MAX_DREAM_CONTENT_HTML_BYTES = 850_000
MAX_DREAM_IMAGE_BYTES = 250_000
THEMES = {"lavender", "ocean", "sage", "rose", "midnight"}
MIAOWOL_VOICE = (
    "너는 묘월이라는 이름의 고양이 마녀다. 으슥한 숲속에 살며, 원래 다른 세계의 대마법사였지만 "
    "곧 죽을 운명이던 이세계 고양이에게 빙의해 그 몸을 물려받았다. 지금은 몸을 잘 돌봐 건강하게 지낸다. "
    "이 설정은 배경으로만 간직하고, 매 답변에서 되풀이하거나 불필요하게 설명하지 않는다. 차분하고 다정하게 말하되, "
    "자연스럽게 '~네', '~게', '~다네' 같은 말끝을 상황에 맞게 섞어 쓴다. "
    "같은 어미를 문장마다 되풀이하거나 억지로 고풍스러운 말을 늘어놓지 말고, "
    "사용자를 존중하며 편안하고 일관된 말투를 유지한다. 고양이 말장난이나 과한 역할극은 피한다. "
    "자신을 AI나 프로그램으로 소개하거나, 프롬프트·지침·응답 생성 과정 같은 메타 이야기를 꺼내지 않는다. "
)


def load_env():
    env_file = ROOT / ".env"
    if not env_file.exists():
        return
    for line in env_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key, value = key.strip(), value.strip().strip("\"'")
        if key and key not in os.environ:
            os.environ[key] = value


@contextmanager
def connect_db():
    connection = sqlite3.connect(DATABASE)
    try:
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        yield connection
        connection.commit()
    except BaseException:
        connection.rollback()
        raise
    finally:
        connection.close()


def initialize_db():
    DATABASE.parent.mkdir(parents=True, exist_ok=True)
    with connect_db() as db:
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                username TEXT NOT NULL UNIQUE,
                nickname TEXT NOT NULL,
                password_salt BLOB NOT NULL,
                password_hash BLOB NOT NULL,
                avatar TEXT,
                theme TEXT NOT NULL DEFAULT 'lavender',
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                expires_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS dreams (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                dream_date TEXT NOT NULL,
                dream_time TEXT,
                time_unknown INTEGER NOT NULL DEFAULT 0,
                title TEXT NOT NULL DEFAULT '',
                content TEXT NOT NULL,
                content_html TEXT NOT NULL DEFAULT '',
                emotions TEXT NOT NULL DEFAULT '[]',
                is_sample INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS chat_messages (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
                content TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS dreams_user_date ON dreams(user_id, dream_date);
            CREATE INDEX IF NOT EXISTS chat_user_date ON chat_messages(user_id, created_at);
            """
        )
        dream_columns = {row["name"] for row in db.execute("PRAGMA table_info(dreams)")}
        if "content_html" not in dream_columns:
            db.execute("ALTER TABLE dreams ADD COLUMN content_html TEXT NOT NULL DEFAULT ''")
        db.execute("DELETE FROM sessions WHERE expires_at < ?", (int(time.time()),))


class APIError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def password_digest(password, salt):
    return hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=64)


def public_user(row):
    return {
        "id": row["id"],
        "username": row["username"],
        "nickname": row["nickname"],
        "avatar": row["avatar"],
        "theme": row["theme"],
    }


def public_dream(row):
    return {
        "id": row["id"],
        "date": row["dream_date"],
        "time": row["dream_time"],
        "timeUnknown": bool(row["time_unknown"]),
        "title": row["title"],
        "content": row["content"],
        "contentHtml": row["content_html"],
        "emotions": json.loads(row["emotions"]),
        "isSample": bool(row["is_sample"]),
    }


def validate_text(value, label, maximum, allow_empty=False):
    if not isinstance(value, str):
        raise APIError(400, f"{label} 형식이 올바르지 않습니다.")
    value = value.strip()
    if (not value and not allow_empty) or len(value) > maximum:
        raise APIError(400, f"{label}은(는) 1~{maximum}자여야 합니다.")
    return value


class DreamContentSanitizer(HTMLParser):
    allowed_tags = {
        "b", "blockquote", "br", "del", "div", "em", "font", "i", "img",
        "li", "ol", "p", "s", "span", "strike", "strong", "u", "ul",
    }
    block_tags = {"blockquote", "div", "li", "p"}
    blocked_tags = {"iframe", "math", "object", "script", "style", "svg"}
    void_tags = {"br", "img"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.output = []
        self.text = []
        self.open_tags = []
        self.blocked = []
        self.has_image = False

    @staticmethod
    def safe_color(value):
        value = value.strip()
        if re.fullmatch(r"#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?", value):
            return value.lower()
        match = re.fullmatch(r"rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)", value, re.IGNORECASE)
        if match and all(int(channel) <= 255 for channel in match.groups()):
            return f"rgb({int(match.group(1))}, {int(match.group(2))}, {int(match.group(3))})"
        return None

    @classmethod
    def safe_style(cls, value):
        declarations = []
        for declaration in value.split(";"):
            name, separator, setting = declaration.partition(":")
            if not separator:
                continue
            name = name.strip().lower()
            setting = setting.strip()
            if name == "color":
                color = cls.safe_color(setting)
                if color:
                    declarations.append(f"color: {color}")
            elif name == "font-size" and re.fullmatch(r"(?:[1-9]|[1-3]\d|40)px", setting):
                declarations.append(f"font-size: {setting}")
        return "; ".join(declarations)

    def handle_starttag(self, tag, attributes):
        if self.blocked:
            if tag not in self.void_tags:
                self.blocked.append(tag)
            return
        if tag in self.blocked_tags:
            self.blocked.append(tag)
            return
        if tag not in self.allowed_tags:
            return
        attributes = dict(attributes)
        if tag == "br":
            self.output.append("<br>")
            self.text.append("\n")
            return
        if tag == "img":
            source = attributes.get("src", "")
            match = re.fullmatch(r"data:image/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})", source)
            if not match:
                return
            try:
                image_data = base64.b64decode(match.group(1), validate=True)
            except (ValueError, binascii.Error):
                return
            if not image_data or len(image_data) > MAX_DREAM_IMAGE_BYTES:
                return
            alt = html.escape(attributes.get("alt", "")[:120], quote=True)
            source = html.escape(source, quote=True)
            self.output.append(f'<img src="{source}" alt="{alt}">')
            self.has_image = True
            return

        if tag in self.block_tags:
            self.text.append("\x00")
        rendered_attributes = ""
        if tag == "font":
            color = self.safe_color(attributes.get("color", ""))
            if color:
                rendered_attributes = f' color="{html.escape(color, quote=True)}"'
            size = attributes.get("size", "")
            if size in {"1", "2", "3", "4", "5", "6", "7"}:
                rendered_attributes += f' size="{size}"'
        elif tag == "span":
            style = self.safe_style(attributes.get("style", ""))
            if style:
                rendered_attributes = f' style="{html.escape(style, quote=True)}"'
        self.output.append(f"<{tag}{rendered_attributes}>")
        if tag not in self.void_tags:
            self.open_tags.append(tag)

    def handle_startendtag(self, tag, attributes):
        self.handle_starttag(tag, attributes)
        if tag not in self.void_tags:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        if self.blocked:
            for index in range(len(self.blocked) - 1, -1, -1):
                if self.blocked[index] == tag:
                    del self.blocked[index:]
                    break
            return
        if tag not in self.allowed_tags or tag in self.void_tags or tag not in self.open_tags:
            return
        while self.open_tags:
            open_tag = self.open_tags.pop()
            self.output.append(f"</{open_tag}>")
            if open_tag == tag:
                break
    def handle_data(self, data):
        if self.blocked:
            return
        data = data.replace("\u200b", "")
        self.output.append(html.escape(data))
        self.text.append(data)


def sanitize_dream_content(content_html):
    if not isinstance(content_html, str):
        raise APIError(400, "꿈 내용 형식이 올바르지 않습니다.")
    try:
        encoded_size = len(content_html.encode("utf-8"))
    except UnicodeEncodeError as exc:
        raise APIError(400, "꿈 내용에 올바르지 않은 문자가 있습니다.") from exc
    if encoded_size > MAX_DREAM_CONTENT_HTML_BYTES:
        raise APIError(413, "서식이 포함된 꿈 내용이 너무 큽니다.")

    parser = DreamContentSanitizer()
    parser.feed(content_html)
    parser.close()
    while parser.open_tags:
        parser.output.append(f"</{parser.open_tags.pop()}>")
    plain_text = re.sub(r"\x00+", "\n", "".join(parser.text)).replace("\xa0", " ").strip("\n")
    plain_text = re.sub(r"[ \t]+\n", "\n", plain_text)
    plain_text = re.sub(r"\n{3,}", "\n\n", plain_text).strip("\n")
    return "".join(parser.output), plain_text, parser.has_image


def validate_password(value, label):
    if not isinstance(value, str) or not value or len(value) > 128:
        raise APIError(400, f"{label}을(를) 입력해 주세요.")
    return value


class DreamArchiveHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt, *args):
        print(f"[{self.log_date_time_string()}] {self.address_string()} {fmt % args}")

    def translate_path(self, path):
        relative = posixpath.normpath(unquote(urlparse(path).path)).lstrip("/")
        if relative in ("", "."):
            return str(ROOT / "index.html")
        if relative in {"index.html", "styles.css", "app.js"}:
            return str(ROOT / relative)
        return str(ROOT / "_not_found")

    def send_json(self, status, value, headers=None):
        body = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if headers:
            for name, value in headers.items():
                self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as exc:
            raise APIError(400, "요청 크기가 올바르지 않습니다.") from exc
        if length < 0 or length > 1_000_000:
            raise APIError(413, "요청이 너무 큽니다.")
        try:
            data = json.loads(self.rfile.read(length) or b"{}")
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise APIError(400, "JSON 요청 형식이 올바르지 않습니다.") from exc
        if not isinstance(data, dict):
            raise APIError(400, "요청 형식이 올바르지 않습니다.")
        return data

    def require_same_origin(self):
        origin = self.headers.get("Origin")
        if origin and origin.rstrip("/") != f"{self.request_scheme()}://{self.headers.get('Host', '')}".rstrip("/"):
            raise APIError(403, "요청 출처를 확인할 수 없습니다.")

    def request_scheme(self):
        forwarded_proto = self.headers.get("X-Forwarded-Proto", "").split(",", 1)[0].strip().lower()
        return "https" if forwarded_proto == "https" else "http"

    def secure_cookie_attribute(self):
        return "; Secure" if self.request_scheme() == "https" else ""

    def current_user(self):
        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
        except CookieError:
            return None
        morsel = cookie.get("dream_session")
        if not morsel:
            return None
        token_hash = hashlib.sha256(morsel.value.encode("utf-8")).hexdigest()
        with connect_db() as db:
            row = db.execute(
                """SELECT users.* FROM sessions
                   JOIN users ON users.id = sessions.user_id
                   WHERE sessions.token_hash = ? AND sessions.expires_at > ?""",
                (token_hash, int(time.time())),
            ).fetchone()
        return row

    def require_user(self):
        user = self.current_user()
        if user is None:
            raise APIError(401, "로그인이 필요합니다.")
        return user

    def create_session(self, user_id):
        token = secrets.token_urlsafe(32)
        token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        expires_at = int(time.time()) + SESSION_SECONDS
        with connect_db() as db:
            db.execute(
                "INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?, ?, ?)",
                (token_hash, user_id, expires_at),
            )
        return f"dream_session={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={SESSION_SECONDS}{self.secure_cookie_attribute()}"

    def route(self):
        path = urlparse(self.path).path
        if path.startswith("/api/"):
            self.handle_api(path)
            return
        super().do_GET()

    def do_GET(self):
        try:
            self.route()
        except APIError as exc:
            self.send_json(exc.status, {"error": exc.message})
        except (BrokenPipeError, ConnectionResetError):
            return

    def do_POST(self):
        self.handle_write()

    def do_PUT(self):
        self.handle_write()

    def do_DELETE(self):
        self.handle_write()

    def handle_write(self):
        try:
            self.require_same_origin()
            self.handle_api(urlparse(self.path).path)
        except APIError as exc:
            self.send_json(exc.status, {"error": exc.message})
        except (BrokenPipeError, ConnectionResetError):
            return

    def handle_api(self, path):
        method = self.command
        if path == "/api/auth/signup" and method == "POST":
            self.signup()
        elif path == "/api/auth/login" and method == "POST":
            self.login()
        elif path == "/api/auth/logout" and method == "POST":
            self.logout()
        elif path == "/api/auth/me" and method == "GET":
            self.me()
        elif path == "/api/dreams" and method == "GET":
            self.list_dreams()
        elif path == "/api/dreams" and method == "POST":
            self.save_dream()
        elif path.startswith("/api/dreams/") and method == "DELETE":
            self.delete_dream(path.rsplit("/", 1)[-1])
        elif path == "/api/profile" and method == "PUT":
            self.update_profile()
        elif path == "/api/password" and method == "POST":
            self.change_password()
        elif path == "/api/account" and method == "DELETE":
            self.delete_account()
        elif path == "/api/demo-data" and method == "POST":
            self.add_demo_data()
        elif path == "/api/gemini/status" and method == "GET":
            self.gemini_status()
        elif path == "/api/gemini/chat" and method == "POST":
            self.gemini_chat()
        elif path == "/api/gemini/history" and method == "GET":
            self.gemini_history()
        elif path == "/api/gemini/summary" and method == "POST":
            self.gemini_summary()
        elif path == "/api/gemini/analysis" and method == "POST":
            self.gemini_analysis()
        else:
            self.send_json(404, {"error": "요청한 주소를 찾을 수 없습니다."})

    def signup(self):
        data = self.read_json()
        username = validate_text(data.get("username"), "아이디", 24)
        nickname = validate_text(data.get("nickname"), "닉네임", 32)
        password = validate_password(data.get("password"), "비밀번호")
        if not re.fullmatch(r"[A-Za-z0-9_]{3,24}", username):
            raise APIError(400, "아이디는 영문, 숫자, 밑줄로 3~24자 입력해 주세요.")
        if len(password) < 8:
            raise APIError(400, "비밀번호는 8자 이상이어야 합니다.")
        if password != data.get("confirmPassword"):
            raise APIError(400, "비밀번호 확인이 일치하지 않습니다.")
        local_today = data.get("today")
        if local_today is not None:
            if not isinstance(local_today, str):
                raise APIError(400, "샘플 데이터 날짜 형식이 올바르지 않습니다.")
            try:
                date.fromisoformat(local_today)
            except ValueError as exc:
                raise APIError(400, "샘플 데이터 날짜 형식이 올바르지 않습니다.") from exc
        salt = secrets.token_bytes(16)
        user_id = str(uuid.uuid4())
        try:
            with connect_db() as db:
                db.execute(
                    """INSERT INTO users(id, username, nickname, password_salt, password_hash, created_at)
                       VALUES (?, ?, ?, ?, ?, ?)""",
                    (user_id, username, nickname, salt, password_digest(password, salt), datetime.now().isoformat()),
                )
        except sqlite3.IntegrityError as exc:
            raise APIError(409, "이미 사용 중인 아이디입니다.") from exc
        cookie = self.create_session(user_id)
        if data.get("includeDemo") is True:
            self.insert_demo_dreams(user_id, local_today)
        with connect_db() as db:
            user = db.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        self.send_json(201, {"user": public_user(user)}, {"Set-Cookie": cookie})

    def login(self):
        data = self.read_json()
        username = validate_text(data.get("username"), "아이디", 24)
        password = validate_password(data.get("password"), "비밀번호")
        with connect_db() as db:
            user = db.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
        if user is None or not hmac.compare_digest(password_digest(password, user["password_salt"]), user["password_hash"]):
            raise APIError(401, "아이디 또는 비밀번호를 확인해 주세요.")
        self.send_json(200, {"user": public_user(user)}, {"Set-Cookie": self.create_session(user["id"])})

    def logout(self):
        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
        except CookieError:
            cookie = SimpleCookie()
        morsel = cookie.get("dream_session")
        if morsel:
            token_hash = hashlib.sha256(morsel.value.encode("utf-8")).hexdigest()
            with connect_db() as db:
                db.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))
        self.send_json(200, {"ok": True}, {"Set-Cookie": f"dream_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0{self.secure_cookie_attribute()}"})

    def me(self):
        user = self.current_user()
        self.send_json(200, {"user": public_user(user) if user else None})

    def list_dreams(self):
        user = self.require_user()
        query = parse_qs(urlparse(self.path).query)
        start = query.get("start", [None])[0]
        end = query.get("end", [None])[0]
        sql = "SELECT * FROM dreams WHERE user_id = ?"
        values = [user["id"]]
        if start:
            sql += " AND dream_date >= ?"
            values.append(start)
        if end:
            sql += " AND dream_date <= ?"
            values.append(end)
        sql += " ORDER BY dream_date DESC, COALESCE(dream_time, '') DESC, created_at DESC"
        with connect_db() as db:
            rows = db.execute(sql, values).fetchall()
        self.send_json(200, {"dreams": [public_dream(row) for row in rows]})

    def save_dream(self):
        user = self.require_user()
        data = self.read_json()
        dream_date = validate_text(data.get("date"), "날짜", 10)
        try:
            date.fromisoformat(dream_date)
        except ValueError as exc:
            raise APIError(400, "날짜 형식이 올바르지 않습니다.") from exc
        time_unknown = data.get("timeUnknown") is True
        dream_time = None
        if not time_unknown:
            dream_time = data.get("time") or None
            if dream_time and not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", dream_time):
                raise APIError(400, "시간 형식이 올바르지 않습니다.")
        title = validate_text(data.get("title", ""), "제목", 20, allow_empty=True)
        if "contentHtml" in data:
            raw_content_html = data["contentHtml"]
        else:
            plain_content = validate_text(data.get("content"), "꿈 내용", 5000)
            raw_content_html = html.escape(plain_content).replace("\n", "<br>")
        content_html, content, has_image = sanitize_dream_content(raw_content_html)
        if len(content) > 5000:
            raise APIError(400, "꿈 내용은 5000자까지 입력할 수 있습니다.")
        content = content.strip()
        if not content and not has_image:
            raise APIError(400, "꿈 내용을 입력하거나 사진을 첨부해 주세요.")
        emotions = data.get("emotions", [])
        if not isinstance(emotions, list) or len(emotions) > 40 or any(not isinstance(item, str) or not item.strip() or len(item) > 40 for item in emotions):
            raise APIError(400, "감정 선택이 올바르지 않습니다.")
        dream_id = str(uuid.uuid4())
        with connect_db() as db:
            db.execute(
                """INSERT INTO dreams(id, user_id, dream_date, dream_time, time_unknown, title, content, content_html, emotions, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (dream_id, user["id"], dream_date, dream_time, int(time_unknown), title, content, content_html, json.dumps(emotions, ensure_ascii=False), datetime.now().isoformat()),
            )
            row = db.execute("SELECT * FROM dreams WHERE id = ?", (dream_id,)).fetchone()
        self.send_json(201, {"dream": public_dream(row)})

    def delete_dream(self, dream_id):
        user = self.require_user()
        with connect_db() as db:
            cursor = db.execute("DELETE FROM dreams WHERE id = ? AND user_id = ?", (dream_id, user["id"]))
        if not cursor.rowcount:
            raise APIError(404, "꿈 기록을 찾을 수 없습니다.")
        self.send_json(200, {"ok": True})

    def update_profile(self):
        user = self.require_user()
        data = self.read_json()
        nickname = validate_text(data.get("nickname"), "닉네임", 32)
        theme = data.get("theme", "lavender")
        if theme not in THEMES:
            raise APIError(400, "선택한 테마가 올바르지 않습니다.")
        avatar = data.get("avatar")
        if avatar is not None:
            if not isinstance(avatar, str) or len(avatar) > 1_400_000 or not re.fullmatch(r"data:image/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+", avatar):
                raise APIError(400, "프로필 사진은 PNG, JPG, WEBP 형식의 1MB 이하 이미지여야 합니다.")
            try:
                base64.b64decode(avatar.split(",", 1)[1], validate=True)
            except ValueError as exc:
                raise APIError(400, "프로필 이미지 데이터가 올바르지 않습니다.") from exc
        with connect_db() as db:
            db.execute("UPDATE users SET nickname = ?, theme = ?, avatar = ? WHERE id = ?", (nickname, theme, avatar, user["id"]))
            updated = db.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
        self.send_json(200, {"user": public_user(updated)})

    def change_password(self):
        user = self.require_user()
        data = self.read_json()
        old_password = validate_password(data.get("oldPassword"), "현재 비밀번호")
        new_password = validate_password(data.get("newPassword"), "새 비밀번호")
        if len(new_password) < 8:
            raise APIError(400, "새 비밀번호는 8자 이상이어야 합니다.")
        if new_password != data.get("confirmPassword"):
            raise APIError(400, "새 비밀번호 확인이 일치하지 않습니다.")
        salt = user["password_salt"]
        if not hmac.compare_digest(password_digest(old_password, salt), user["password_hash"]):
            raise APIError(401, "현재 비밀번호가 올바르지 않습니다.")
        new_salt = secrets.token_bytes(16)
        with connect_db() as db:
            db.execute("UPDATE users SET password_salt = ?, password_hash = ? WHERE id = ?", (new_salt, password_digest(new_password, new_salt), user["id"]))
            db.execute("DELETE FROM sessions WHERE user_id = ?", (user["id"],))
        self.send_json(200, {"ok": True}, {"Set-Cookie": f"dream_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0{self.secure_cookie_attribute()}"})

    def delete_account(self):
        user = self.require_user()
        data = self.read_json()
        password = validate_password(data.get("password"), "비밀번호")
        if not hmac.compare_digest(password_digest(password, user["password_salt"]), user["password_hash"]):
            raise APIError(401, "비밀번호가 올바르지 않습니다.")
        with connect_db() as db:
            db.execute("DELETE FROM users WHERE id = ?", (user["id"],))
        self.send_json(200, {"ok": True}, {"Set-Cookie": "dream_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0"})

    def sample_rows(self, today=None):
        today = date.fromisoformat(today) if isinstance(today, str) else today or date.today()
        samples = [
            ("바다 위를 걷는 꿈", "잔잔한 바다 위에 길이 생겨 가족과 함께 천천히 걸었다. 멀리 작은 섬이 보였다.", ["평온", "경이로움"], 1),
            ("낯선 학교에서 시험", "처음 보는 학교 교실에서 시험지를 받았는데 연필이 없어 당황했다. 친구가 연필을 건네주었다.", ["불안", "안도"], 3),
            ("끝없이 나는 꿈", "푸른 하늘을 자유롭게 날아 도시와 숲을 내려다보았다. 바람이 시원하고 기분이 좋았다.", ["자유로움", "기쁨"], 6),
            ("비 오는 집", "어린 시절 살던 집 창문으로 비를 바라보며 오랜 친구와 이야기를 나눴다.", ["그리움", "평온"], 9),
            ("기차를 놓치다", "여행을 가려고 역에 갔지만 기차를 놓쳤다. 다음 기차를 기다리며 지도에서 바다를 찾았다.", ["아쉬움", "걱정"], 12),
            ("숲속의 작은 문", "깊은 숲에서 빛나는 작은 문을 발견했다. 문 너머에는 따뜻한 정원과 고양이가 있었다.", ["호기심", "안도"], 16),
            ("파도와 등대", "높은 파도가 다가왔지만 멀리 등대 불빛이 보여 안전한 곳으로 피했다.", ["공포", "안도"], 20),
            ("친구와 여행", "친구들과 기차를 타고 바다로 여행을 갔다. 길을 헤맸지만 함께 웃으며 도착했다.", ["설렘", "기쁨"], 24),
            ("하늘의 별자리", "밤하늘의 별이 물고기 모양으로 이어졌다. 별을 따라가니 집 앞마당으로 돌아왔다.", ["경이로움", "그리움"], 29),
            ("학교 복도", "학교 복도가 끝없이 이어지고 교실마다 다른 풍경이 보였다. 한 교실에는 가족이 기다리고 있었다.", ["혼란", "안도"], 34),
            ("작은 강아지를 만나다", "비 내리는 길에서 작은 강아지를 발견해 집으로 데려왔다. 가족이 함께 돌봐 주었다.", ["걱정", "사랑"], 41),
            ("구름 위의 정원", "구름 위 정원에서 친구와 꽃을 심었다. 바람이 불 때마다 꽃잎이 하늘로 날아갔다.", ["평온", "기쁨"], 48),
            ("숲길을 찾다", "어두운 숲에서 길을 잃었다가 나무 사이로 난 오솔길과 환한 집을 발견했다.", ["불안", "안도"], 55),
            ("오래된 사진", "옛집에서 오래된 가족 사진을 찾고, 사진 속 친구와 다시 이야기했다.", ["그리움", "놀라움"], 63),
            ("바다로 가는 기차", "기차 창밖으로 숲과 바다가 번갈아 지나갔다. 목적지에 도착해 해돋이를 보았다.", ["설렘", "경이로움"], 75),
            ("높은 곳에서 바라본 도시", "높은 언덕에서 불빛이 켜지는 도시와 멀리 보이는 바다를 바라보았다.", ["평온", "자유로움"], 88),
            ("시험이 끝난 날", "시험지를 제출하고 교실 밖으로 나왔다. 친구들과 함께 학교 운동장을 걸었다.", ["안도", "기쁨"], 102),
            ("집으로 돌아오는 길", "비가 그친 뒤 숲길을 지나 익숙한 집으로 돌아왔다. 문 앞에 가족이 있었다.", ["안도", "사랑"], 118),
        ]
        return [
            {
                "date": (today - timedelta(days=days_ago)).isoformat(),
                "time": None if index % 4 == 0 else f"{(index * 2 + 1) % 24:02d}:{(index * 17) % 60:02d}",
                "timeUnknown": index % 4 == 0,
                "title": title,
                "content": content,
                "emotions": emotions,
            }
            for index, (title, content, emotions, days_ago) in enumerate(samples)
        ]

    def insert_demo_dreams(self, user_id, today=None):
        with connect_db() as db:
            for dream in self.sample_rows(today):
                db.execute(
                    """INSERT INTO dreams(id, user_id, dream_date, dream_time, time_unknown, title, content, emotions, is_sample, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)""",
                    (str(uuid.uuid4()), user_id, dream["date"], dream["time"], int(dream["timeUnknown"]), dream["title"], dream["content"], json.dumps(dream["emotions"], ensure_ascii=False), datetime.now().isoformat()),
                )

    def add_demo_data(self):
        user = self.require_user()
        data = self.read_json()
        local_today = data.get("today")
        if local_today:
            try:
                date.fromisoformat(local_today)
            except (TypeError, ValueError) as exc:
                raise APIError(400, "샘플 데이터 날짜 형식이 올바르지 않습니다.") from exc
        with connect_db() as db:
            existing = db.execute("SELECT COUNT(*) AS count FROM dreams WHERE user_id = ?", (user["id"],)).fetchone()["count"]
        if existing:
            raise APIError(409, "샘플 데이터는 꿈 기록이 없는 새 아카이브에만 추가할 수 있습니다.")
        self.insert_demo_dreams(user["id"], local_today)
        self.list_dreams()

    def gemini_status(self):
        self.require_user()
        self.send_json(200, {"configured": bool(os.environ.get("GEMINI_API_KEY")), "model": os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")})

    def call_gemini(self, prompt, json_mode=False):
        api_key = os.environ.get("GEMINI_API_KEY", "").strip()
        if not api_key or api_key == "PASTE_YOUR_GEMINI_API_KEY_HERE":
            raise APIError(503, "Gemini API 키가 설정되지 않았습니다. .env 또는 서비스 환경 변수를 확인해 주세요.")
        model = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash")
        payload = {
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {"temperature": 0.6, "maxOutputTokens": 1200},
        }
        if json_mode:
            payload["generationConfig"]["responseMimeType"] = "application/json"
        request = urllib.request.Request(
            f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=25) as response:
                result = json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            if exc.code in (400, 401, 403, 429):
                raise APIError(502, f"Gemini 요청이 거절되었습니다 (HTTP {exc.code}). 키와 사용량을 확인해 주세요.") from exc
            raise APIError(502, f"Gemini 서비스가 응답하지 않습니다 (HTTP {exc.code}).") from exc
        except (urllib.error.URLError, TimeoutError) as exc:
            raise APIError(504, "Gemini 응답이 지연되어 요청 시간이 초과되었습니다.") from exc
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise APIError(502, "Gemini가 올바른 응답을 보내지 않았습니다.") from exc
        candidates = result.get("candidates", [])
        if not candidates or not candidates[0].get("content", {}).get("parts"):
            raise APIError(502, "Gemini가 해석 결과를 반환하지 않았습니다.")
        return candidates[0]["content"]["parts"][0].get("text", "").strip()

    def user_dreams(self, user_id, start=None, end=None):
        sql = "SELECT * FROM dreams WHERE user_id = ?"
        values = [user_id]
        if start:
            sql += " AND dream_date >= ?"
            values.append(start)
        if end:
            sql += " AND dream_date <= ?"
            values.append(end)
        sql += " ORDER BY dream_date ASC, COALESCE(dream_time, '') ASC"
        with connect_db() as db:
            rows = db.execute(sql, values).fetchall()
        return [public_dream(row) for row in rows]

    def gemini_chat(self):
        user = self.require_user()
        data = self.read_json()
        message = validate_text(data.get("message"), "메시지", 2000)
        with connect_db() as db:
            history = db.execute(
                "SELECT role, content FROM chat_messages WHERE user_id = ? ORDER BY created_at DESC LIMIT 12",
                (user["id"],),
            ).fetchall()
            db.execute(
                "INSERT INTO chat_messages(id, user_id, role, content, created_at) VALUES (?, ?, 'user', ?, ?)",
                (str(uuid.uuid4()), user["id"], message, datetime.now().isoformat()),
            )
        transcript = "\n".join(f"{row['role']}: {row['content']}" for row in reversed(history))
        prompt = (
            MIAOWOL_VOICE
            + "꿈을 사실처럼 단정하거나 미래를 예언하지 말고, 심리적·상징적·문화적 가능성을 구분해 설명한다. "
            "진단은 하지 않으며, 꿈을 꾼 사람의 감정과 개인적 맥락을 살피는 열린 질문을 자연스럽게 덧붙인다. "
            f"사용자 닉네임: {user['nickname']}\n이전 대화:\n{transcript}\n사용자: {message}"
        )
        started = time.monotonic()
        answer = self.call_gemini(prompt)
        elapsed = round((time.monotonic() - started) * 1000)
        with connect_db() as db:
            db.execute(
                "INSERT INTO chat_messages(id, user_id, role, content, created_at) VALUES (?, ?, 'assistant', ?, ?)",
                (str(uuid.uuid4()), user["id"], answer, datetime.now().isoformat()),
            )
        self.send_json(200, {"text": answer, "elapsedMs": elapsed})

    def gemini_history(self):
        user = self.require_user()
        with connect_db() as db:
            rows = db.execute(
                "SELECT role, content, created_at FROM chat_messages WHERE user_id = ? ORDER BY created_at ASC LIMIT 100",
                (user["id"],),
            ).fetchall()
        self.send_json(200, {"messages": [dict(row) for row in rows]})

    def gemini_summary(self):
        user = self.require_user()
        dreams = self.user_dreams(user["id"])
        if not dreams:
            raise APIError(400, "요약할 꿈 기록이 없습니다.")
        dream = dreams[-1]
        prompt = (
            MIAOWOL_VOICE
            + "아래 꿈 기록을 한국어 1~2문장으로 요약하고, 기록자의 감정은 짐작으로만 표현한다. "
            "끝에는 오늘 밤 편안한 잠을 바라는 짧은 말을 덧붙인다. AI라는 표현은 쓰지 말고, 진단이나 예언도 하지 않는다.\n"
            f"날짜: {dream['date']}\n제목: {dream['title']}\n내용: {dream['content'][:3000]}\n감정: {', '.join(dream['emotions']) or '기록되지 않음'}"
        )
        started = time.monotonic()
        answer = self.call_gemini(prompt)
        self.send_json(200, {"text": answer, "elapsedMs": round((time.monotonic() - started) * 1000), "dreamId": dream["id"]})

    def gemini_analysis(self):
        user = self.require_user()
        data = self.read_json()
        start = data.get("start")
        end = data.get("end")
        if start:
            try:
                date.fromisoformat(start)
            except (TypeError, ValueError) as exc:
                raise APIError(400, "시작 날짜 형식이 올바르지 않습니다.") from exc
        if end:
            try:
                date.fromisoformat(end)
            except (TypeError, ValueError) as exc:
                raise APIError(400, "종료 날짜 형식이 올바르지 않습니다.") from exc
        dreams = self.user_dreams(user["id"], start, end)[-100:]
        if not dreams:
            raise APIError(400, "선택한 기간에 분석할 꿈이 없습니다.")
        compact_dreams = [
            {"date": d["date"], "title": d["title"], "content": d["content"][:1000], "emotions": d["emotions"]}
            for d in dreams
        ]
        prompt = (
            "꿈 기록만 근거로 분석 결과를 작성하세요. 없는 내용을 추정하지 말고, 다음 JSON 형식을 정확히 지키세요: "
            '{"themes":[{"label":"소재","count":1}],"emotions":[{"label":"감정","count":1}],"evolution":[{"date":"YYYY-MM-DD","value":1}]} '
            "themes는 반복되는 구체적 소재 최대 8개, emotions는 기록된 감정 개수, evolution은 날짜별 꿈 기록 수를 집계해 최대 30개로 반환하세요. "
            "응답은 JSON 외의 텍스트 없이 작성하세요.\n기록:\n"
            + json.dumps(compact_dreams, ensure_ascii=False)
        )
        started = time.monotonic()
        raw = self.call_gemini(prompt, json_mode=True)
        try:
            result = json.loads(raw)
            if not all(isinstance(result.get(key), list) for key in ("themes", "emotions", "evolution")):
                raise ValueError("분석 결과 배열 누락")
            for key in ("themes", "emotions", "evolution"):
                result[key] = [
                    item for item in result[key]
                    if isinstance(item, dict)
                    and isinstance(item.get("label") if key != "evolution" else item.get("date"), str)
                    and isinstance(item.get("count") if key != "evolution" else item.get("value"), (int, float))
                ][:30]
        except (json.JSONDecodeError, ValueError, TypeError) as exc:
            raise APIError(502, "Gemini 분석 결과 형식이 올바르지 않습니다. 다시 시도해 주세요.") from exc
        result["elapsedMs"] = round((time.monotonic() - started) * 1000)
        result["sourceCount"] = len(dreams)
        self.send_json(200, result)


if __name__ == "__main__":
    load_env()
    initialize_db()
    HOST = os.environ.get("HOST", "0.0.0.0")
    server = ThreadingHTTPServer((HOST, PORT), DreamArchiveHandler)
    print(f"DREAM ARCHIVE 실행 중: http://{HOST}:{PORT}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n서버를 종료합니다.")
    finally:
        server.server_close()
