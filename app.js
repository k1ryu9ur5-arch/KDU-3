const viewTitles = {
  home: "홈",
  record: "꿈 기록",
  calendar: "꿈 달력",
  analysis: "꿈 분석",
  interpretation: "AI 해몽",
  archive: "내 기록",
  profile: "마이페이지",
};
const analysisTitles = {
  themes: "반복 소재",
  emotions: "감정 흐름",
  evolution: "꿈의 변화",
};
const MAX_DREAM_TITLE_LENGTH = 20;
const MAX_DREAM_CONTENT_LENGTH = 5000;
const MAX_RICH_CONTENT_BYTES = 800_000;

const emotionChoices = [
  "기쁨", "행복", "즐거움", "설렘", "사랑", "자신감", "만족", "안도", "평온", "안정",
  "희망", "자유로움", "감사", "호기심", "신기함", "경이로움", "놀라움", "그리움", "향수",
  "불안", "걱정", "긴장", "초조", "두려움", "공포", "압박감", "혼란", "당황", "충격",
  "슬픔", "외로움", "허무함", "실망", "후회", "죄책감", "수치심", "분노", "짜증",
  "질투", "답답함", "억울함", "혐오", "무력감", "피로", "지루함", "애틋함", "민망함",
];
const emotionColors = ["#8873bd", "#e7a184", "#6ca58f", "#dc8194", "#76a6c5", "#d0ad67", "#a3839e", "#85a7a0"];
const themes = ["바다", "물", "하늘", "비행", "추락", "학교", "시험", "가족", "친구", "집", "동물", "여행", "기차", "길", "숲", "비", "불", "죽음", "결혼", "쫓김", "문", "산", "자동차", "아기"];
const api = async (path, options = {}) => {
  const headers = { ...(options.body ? { "Content-Type": "application/json" } : {}), ...options.headers };
  const response = await fetch(path, { ...options, headers, credentials: "same-origin" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `요청에 실패했습니다 (${response.status}).`);
  return data;
};
const localDateKey = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const parseLocalDate = (value) => new Date(`${value}T00:00:00`);
const formatDate = (value, options = { year: "numeric", month: "long", day: "numeric" }) => new Intl.DateTimeFormat("ko-KR", options).format(parseLocalDate(value));
const svgNode = (name, attributes = {}) => {
  const node = document.createElementNS("http://www.w3.org/2000/svg", name);
  Object.entries(attributes).forEach(([key, value]) => node.setAttribute(key, value));
  return node;
};

let currentUser = null;
let dreams = [];
let aiConfigured = false;
let visibleMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
let selectedCalendarDate = null;
let selectedEmotions = new Set();
let activeAiRequest = false;
let activeAnalysisType = null;
let pendingAiTasks = 0;
let mistDelayTimer = null;
const dreamContentEditor = document.querySelector("#dream-content-editor");
let lastValidDreamHtml = dreamContentEditor.innerHTML;
let savedDreamSelection = null;

function showMistLoading() {
  const dialog = document.querySelector("#mist-dialog");
  dialog.dataset.state = "loading";
  document.querySelector("#mist-title").textContent = "묘월이 꿈길을 더듬고 있네";
  document.querySelector("#mist-message").textContent = "별빛을 따라 기억을 살피는 중이니, 잠시만 기다려주게.";
  document.querySelector("#mist-wait-indicator").hidden = false;
  document.querySelector("#mist-dismiss").hidden = true;
  if (!dialog.open) dialog.showModal();
}

function showMistBlocked(message) {
  const dialog = document.querySelector("#mist-dialog");
  dialog.dataset.state = "error";
  document.querySelector("#mist-title").textContent = "안개가 길을 막았네";
  document.querySelector("#mist-message").textContent = `${message} 지금은 꿈을 살피기 어렵구나. 잠시 뒤 다시 말을 걸어주게.`;
  document.querySelector("#mist-wait-indicator").hidden = true;
  const dismiss = document.querySelector("#mist-dismiss");
  dismiss.hidden = false;
  if (!dialog.open) dialog.showModal();
  dismiss.focus();
}

function beginAiTask() {
  pendingAiTasks += 1;
  if (pendingAiTasks === 1) {
    const dialog = document.querySelector("#mist-dialog");
    if (dialog.open && dialog.dataset.state === "error") dialog.close();
    clearTimeout(mistDelayTimer);
    mistDelayTimer = setTimeout(() => {
      if (pendingAiTasks > 0) showMistLoading();
    }, 4200);
  }
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    pendingAiTasks = Math.max(0, pendingAiTasks - 1);
    if (pendingAiTasks !== 0) return;
    clearTimeout(mistDelayTimer);
    const dialog = document.querySelector("#mist-dialog");
    if (dialog.open && dialog.dataset.state === "loading") dialog.close();
  };
}

function showToast(message, kind = "success") {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.dataset.kind = kind;
  toast.classList.add("visible");
  clearTimeout(showToast.timeout);
  showToast.timeout = setTimeout(() => toast.classList.remove("visible"), 3600);
}

function setFormMessage(id, message, isError = false) {
  const node = document.querySelector(id);
  node.textContent = message;
  node.classList.toggle("error-text", isError);
}

function showAuth() {
  currentUser = null;
  document.querySelector("#app-shell").hidden = true;
  document.querySelector("#auth-screen").hidden = false;
  document.querySelector("#login-form").reset();
  document.querySelector("#signup-form").reset();
  document.querySelector("#login-form").hidden = false;
  document.querySelector("#signup-form").hidden = true;
  document.querySelectorAll("[data-auth-tab]").forEach((tab) => tab.classList.toggle("active", tab.dataset.authTab === "login"));
  document.querySelector("#auth-title").innerHTML = "꿈을 기록하고<br /><span>나를 발견해 보세요</span>";
}

function setAvatar(container, user) {
  container.replaceChildren();
  if (user.avatar) {
    const image = document.createElement("img");
    image.src = user.avatar;
    image.alt = `${user.nickname} 프로필 사진`;
    container.append(image);
  } else {
    container.textContent = (user.nickname || "D").trim().slice(0, 1).toUpperCase();
  }
}

function applyUser(user) {
  currentUser = user;
  document.body.dataset.theme = user.theme || "lavender";
  document.querySelector("#welcome-nickname").textContent = user.nickname;
  document.querySelector("#profile-account-name").textContent = `@${user.username}`;
  document.querySelector("#profile-nickname").value = user.nickname;
  document.querySelector("#profile-username").value = user.username;
  document.querySelector("#theme-select").value = user.theme || "lavender";
  setAvatar(document.querySelector("#header-avatar"), user);
  setAvatar(document.querySelector("#profile-avatar"), user);
  document.querySelector(".header-profile").setAttribute("aria-label", `마이페이지, ${user.nickname}`);
}

async function showApp(user, welcomed = false) {
  applyUser(user);
  document.querySelector("#auth-screen").hidden = true;
  document.querySelector("#app-shell").hidden = false;
  document.querySelectorAll(".view").forEach((view) => view.classList.toggle("active", view.id === "view-home"));
  document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.view === "home"));
  document.querySelector("#current-page-label").textContent = viewTitles.home;
  setToday();
  try {
    await refreshDreams();
    renderDashboard();
    await refreshGeminiStatus();
    await loadChatHistory();
    requestSummary();
    if (welcomed) showToast(`☾ 환영합니다, ${user.nickname}님`);
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function refreshDreams() {
  const result = await api("/api/dreams");
  dreams = result.dreams;
}

function showView(name) {
  if (!viewTitles[name] || !currentUser) return;
  document.querySelectorAll(".view").forEach((view) => view.classList.toggle("active", view.id === `view-${name}`));
  document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.view === name));
  document.querySelector("#current-page-label").textContent = viewTitles[name];
  if (name === "home") renderDashboard();
  if (name === "calendar") {
    if (!selectedCalendarDate) selectedCalendarDate = localDateKey(new Date());
    visibleMonth = parseLocalDate(selectedCalendarDate);
    visibleMonth.setDate(1);
    renderCalendar();
  }
  if (name === "archive") renderArchive();
  if (name === "analysis") showAnalysisOverview();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function updateHeaderDateTime(now = new Date()) {
  const date = localDateKey(now);
  const weekday = new Intl.DateTimeFormat("ko-KR", { weekday: "short" }).format(now);
  document.querySelector("#today-date-full").textContent = new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "long", day: "numeric", weekday: "short" }).format(now);
  document.querySelector("#today-date-full").dateTime = date;
  document.querySelector("#today-date-compact").textContent = `${now.getMonth() + 1}월 ${now.getDate()}일 (${weekday})`;
  document.querySelector("#today-date-compact").dateTime = date;
  document.querySelector("#today-time").textContent = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}`;
  document.querySelector("#today-time").dateTime = now.toISOString();
}

function setToday() {
  const now = new Date();
  updateHeaderDateTime(now);
  document.querySelector("#dream-date").value = localDateKey(now);
}

function displayDreamTime(dream) {
  if (dream.timeUnknown) return "시간 모름";
  if (dream.time) return dream.time;
  return "시간 미기록";
}

function getDreamEditorText() {
  return dreamContentEditor.innerText.replace(/\r\n?/g, "\n").replace(/\u200B/g, "");
}

function updateDreamCharacterCounters() {
  const titleLength = Array.from(document.querySelector("#dream-title").value).length;
  const contentLength = Array.from(getDreamEditorText()).length;
  document.querySelector("#dream-title-counter").textContent = `${titleLength}/${MAX_DREAM_TITLE_LENGTH}`;
  document.querySelector("#dream-content-counter").textContent = `${contentLength}/${MAX_DREAM_CONTENT_LENGTH}`;
}

function rememberDreamEditorSelection() {
  const selection = window.getSelection();
  if (selection?.rangeCount && dreamContentEditor.contains(selection.anchorNode)) {
    savedDreamSelection = selection.getRangeAt(0).cloneRange();
  }
}

function restoreDreamEditorSelection() {
  dreamContentEditor.focus();
  if (!savedDreamSelection || !dreamContentEditor.contains(savedDreamSelection.commonAncestorContainer)) return;
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(savedDreamSelection);
}

function syncDreamEditor() {
  const contentLength = Array.from(getDreamEditorText()).length;
  if (contentLength > MAX_DREAM_CONTENT_LENGTH) {
    dreamContentEditor.innerHTML = lastValidDreamHtml;
    updateDreamCharacterCounters();
    showToast("꿈 내용은 5000자까지 입력할 수 있어요.", "error");
    return false;
  }
  if (new TextEncoder().encode(dreamContentEditor.innerHTML).length > MAX_RICH_CONTENT_BYTES) {
    dreamContentEditor.innerHTML = lastValidDreamHtml;
    updateDreamCharacterCounters();
    showToast("서식과 사진을 포함한 기록 크기 제한을 넘었어요.", "error");
    return false;
  }
  lastValidDreamHtml = dreamContentEditor.innerHTML;
  updateDreamCharacterCounters();
  rememberDreamEditorSelection();
  return true;
}

function applyDreamFormat(command, value = null) {
  restoreDreamEditorSelection();
  document.execCommand(command, false, value);
  syncDreamEditor();
}

function applyDreamFontSize(size) {
  if (!["14px", "16px", "20px", "24px"].includes(size)) return;
  restoreDreamEditorSelection();
  const selection = window.getSelection();
  const range = selection.rangeCount ? selection.getRangeAt(0) : document.createRange();
  if (!selection.rangeCount) {
    range.selectNodeContents(dreamContentEditor);
    range.collapse(false);
  }
  const span = document.createElement("span");
  span.style.fontSize = size;
  if (range.collapsed) {
    const spacer = document.createTextNode("\u200B");
    span.append(spacer);
    range.insertNode(span);
    range.setStart(spacer, 1);
    range.collapse(true);
  } else {
    span.append(range.extractContents());
    range.insertNode(span);
    range.selectNodeContents(span);
  }
  selection.removeAllRanges();
  selection.addRange(range);
  syncDreamEditor();
}

function loadDreamImage(file) {
  return new Promise((resolve, reject) => {
    const imageUrl = URL.createObjectURL(file);
    const image = new Image();
    image.addEventListener("load", () => {
      URL.revokeObjectURL(imageUrl);
      resolve(image);
    }, { once: true });
    image.addEventListener("error", () => {
      URL.revokeObjectURL(imageUrl);
      reject(new Error("사진 파일을 열 수 없어요."));
    }, { once: true });
    image.src = imageUrl;
  });
}

function canvasToDreamImage(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("사진을 변환하지 못했어요."));
    }, "image/webp", quality);
  });
}

function blobToDreamDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(reader.result), { once: true });
    reader.addEventListener("error", () => reject(new Error("사진을 읽지 못했어요.")), { once: true });
    reader.readAsDataURL(blob);
  });
}

async function compressDreamImage(file) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
    throw new Error("PNG, JPG 또는 WEBP 사진을 선택해 주세요.");
  }
  const image = await loadDreamImage(file);
  let scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
  for (let resizeAttempt = 0; resizeAttempt < 5; resizeAttempt += 1) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.82, 0.7, 0.58, 0.46]) {
      const blob = await canvasToDreamImage(canvas, quality);
      if (blob.size <= 200_000) return blobToDreamDataUrl(blob);
    }
    scale *= 0.75;
  }
  throw new Error("사진 용량을 줄이지 못했어요. 더 작은 사진을 골라주세요.");
}

async function insertDreamPhoto(file) {
  const dataUrl = await compressDreamImage(file);
  restoreDreamEditorSelection();
  const image = document.createElement("img");
  image.src = dataUrl;
  image.alt = "꿈에 첨부한 사진";
  const selection = window.getSelection();
  if (selection.rangeCount && dreamContentEditor.contains(selection.anchorNode)) {
    const range = selection.getRangeAt(0);
    range.deleteContents();
    range.insertNode(image);
    range.setStartAfter(image);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  } else {
    dreamContentEditor.append(image);
  }
  if (new TextEncoder().encode(dreamContentEditor.innerHTML).length > MAX_RICH_CONTENT_BYTES) {
    image.remove();
    showToast("사진이 많아 기록 크기 제한을 넘었어요.", "error");
    syncDreamEditor();
    return;
  }
  syncDreamEditor();
}

function createDreamCard(dream, compact = false) {
  const item = document.createElement("article");
  item.className = compact ? "recent-item" : "archive-entry";
  const date = document.createElement("div");
  date.className = "dream-date-tile";
  const day = document.createElement("strong");
  day.textContent = String(parseLocalDate(dream.date).getDate());
  const month = document.createElement("small");
  month.textContent = `${parseLocalDate(dream.date).getMonth() + 1}월`;
  date.append(day, month);

  const copy = document.createElement("div");
  copy.className = compact ? "recent-item-copy" : "archive-entry-copy";
  const title = document.createElement(compact ? "strong" : "h3");
  title.textContent = dream.title || dream.content.slice(0, 32) || "제목 없는 꿈";
  const detail = document.createElement("div");
  detail.className = "dream-content";
  if (dream.contentHtml) detail.innerHTML = dream.contentHtml;
  else detail.textContent = dream.content;
  const dateTime = document.createElement(compact ? "span" : "time");
  dateTime.textContent = `${formatDate(dream.date, { year: "numeric", month: "long", day: "numeric" })} · ${displayDreamTime(dream)}`;
  if (!compact) dateTime.dateTime = dream.date;
  copy.append(title, compact ? detail : dateTime, compact ? dateTime : detail);
  item.append(date, copy);

  const metadata = document.createElement("div");
  metadata.className = "dream-metadata";
  if (dream.isSample) {
    const sample = document.createElement("span");
    sample.className = "sample-tag";
    sample.textContent = "샘플";
    metadata.append(sample);
  }
  dream.emotions.forEach((emotion) => {
    const tag = document.createElement("span");
    tag.className = "emotion-tag";
    if (!emotionChoices.includes(emotion)) {
      tag.classList.add("custom-emotion-tag");
      tag.title = "직접 추가한 감정";
    }
    tag.textContent = emotion;
    metadata.append(tag);
  });
  if (metadata.childElementCount) item.append(metadata);
  if (!compact) {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "delete-dream";
    remove.dataset.deleteDream = dream.id;
    remove.textContent = "삭제";
    remove.setAttribute("aria-label", `${dream.title || "제목 없는 꿈"} 기록 삭제`);
    item.append(remove);
  }
  return item;
}

function renderDashboard() {
  const sorted = [...dreams].sort((a, b) => b.date.localeCompare(a.date) || (b.time || "").localeCompare(a.time || ""));
  const monthKey = localDateKey(new Date()).slice(0, 7);
  document.querySelector("#total-dreams").textContent = dreams.length;
  document.querySelector("#month-dreams").textContent = dreams.filter((dream) => dream.date.startsWith(monthKey)).length;
  const emotionCounts = countEmotions(dreams);
  document.querySelector("#top-emotion").textContent = [...emotionCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "—";

  const recent = document.querySelector("#recent-dreams");
  recent.replaceChildren();
  if (!sorted.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state compact-empty";
    const message = document.createElement("p");
    message.textContent = "아직 기록된 꿈이 없어요. 먼저 꿈을 기록해 보세요.";
    const record = document.createElement("button");
    record.className = "button button-soft";
    record.dataset.go = "record";
    record.textContent = "꿈 기록하기";
    empty.append(message, record);
    recent.append(empty);
  } else {
    sorted.slice(0, 4).forEach((dream) => recent.append(createDreamCard(dream, true)));
  }
  renderHomeMoodChart();
}

function countEmotions(items) {
  const counts = new Map();
  items.forEach((dream) => dream.emotions.forEach((emotion) => counts.set(emotion, (counts.get(emotion) || 0) + 1)));
  return counts;
}

function renderHomeMoodChart() {
  const container = document.querySelector("#home-mood-chart");
  container.replaceChildren();
  const detail = document.querySelector("#home-mood-detail");
  detail.hidden = true;
  detail.textContent = "";
  const today = new Date();
  const days = Array.from({ length: 7 }, (_, index) => {
    const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + index);
    const key = localDateKey(day);
    const count = dreams.filter((dream) => dream.date === key).reduce((sum, dream) => sum + dream.emotions.length, 0);
    return { day, count };
  });
  const width = 360;
  const height = 170;
  const left = 20;
  const right = 340;
  const top = 20;
  const bottom = 124;
  const max = Math.max(2, ...days.map((item) => item.count));
  const points = days.map(({ count }, index) => ({
    count,
    x: left + index * (right - left) / (days.length - 1),
    y: bottom - count / max * (bottom - top),
  }));
  const svg = svgNode("svg", { viewBox: `0 0 ${width} ${height}`, role: "group", "aria-label": "최근 7일 꿈속 감정 기록 추이" });
  const defs = svgNode("defs");
  const gradient = svgNode("linearGradient", { id: "home-mood-fill", x1: "0", x2: "0", y1: "0", y2: "1" });
  gradient.append(
    svgNode("stop", { offset: "0%", "stop-color": "var(--accent)", "stop-opacity": ".22" }),
    svgNode("stop", { offset: "100%", "stop-color": "var(--accent)", "stop-opacity": "0" }),
  );
  defs.append(gradient);
  svg.append(defs);
  [top, (top + bottom) / 2, bottom].forEach((y) => svg.append(svgNode("line", { x1: left, y1: y, x2: right, y2: y, class: "home-mood-grid" })));
  const pathCommands = smoothLinePath(points);
  const area = svgNode("path", {
    d: `${pathCommands} L ${right} ${bottom} L ${left} ${bottom} Z`,
    class: "home-mood-area",
  });
  svg.append(area);
  const line = svgNode("path", { d: pathCommands, class: "home-mood-line" });
  svg.append(line);
  const lineLength = line.getTotalLength();
  line.style.strokeDasharray = `${lineLength}`;
  line.style.strokeDashoffset = `${lineLength}`;
  const markers = [];
  points.forEach((point, index) => {
    const dateKey = localDateKey(days[index].day);
    const hitArea = svgNode("circle", { cx: point.x, cy: point.y, r: 10, class: "home-mood-hit-area" });
    bindChartActivation(hitArea, `${dateKey} 감정 기록 상세 보기`, () => {
      const records = dreams.filter((dream) => dream.date === dateKey);
      const emotions = [...countEmotions(records).keys()];
      const emotionSummary = emotions.length ? `감정: ${emotions.join(", ")}` : "기록한 감정이 없어요.";
      detail.textContent = `${formatDate(dateKey)} · 감정 ${point.count}개 · ${emotionSummary} · ${relatedDreamsSummary(records)}`;
      detail.hidden = false;
    });
    const marker = svgNode("circle", { cx: point.x, cy: point.y, r: 4, class: "home-mood-point", opacity: "0", "pointer-events": "none" });
    const title = svgNode("title");
    title.textContent = `${dateKey} · 감정 ${point.count}개`;
    marker.append(title);
    svg.append(hitArea, marker);
    const value = svgNode("text", { x: point.x, y: point.y - 9, class: "home-mood-value", "text-anchor": "middle", opacity: "0" });
    value.textContent = point.count;
    svg.append(value);
    const label = svgNode("text", { x: point.x, y: 151, class: "home-mood-label", "text-anchor": "middle" });
    label.textContent = new Intl.DateTimeFormat("ko-KR", { weekday: "short" }).format(days[index].day);
    svg.append(label);
    markers.push({ marker, value });
  });
  container.append(svg);
  animateProgress(1500, (progress) => {
    line.style.strokeDashoffset = `${lineLength * (1 - progress)}`;
    area.style.opacity = String(progress * 0.8);
    markers.forEach(({ marker, value }) => {
      marker.setAttribute("opacity", String(progress));
      value.setAttribute("opacity", String(progress));
    });
  });
}

function smoothLinePath(points) {
  if (points.length < 2) return points.length ? `M ${points[0].x} ${points[0].y}` : "";
  let path = `M ${points[0].x} ${points[0].y}`;
  for (let index = 0; index < points.length - 1; index += 1) {
    const previous = points[Math.max(0, index - 1)];
    const start = points[index];
    const end = points[index + 1];
    const next = points[Math.min(points.length - 1, index + 2)];
    const control1X = start.x + (end.x - previous.x) / 6;
    const control1Y = start.y + (end.y - previous.y) / 6;
    const control2X = end.x - (next.x - start.x) / 6;
    const control2Y = end.y - (next.y - start.y) / 6;
    path += ` C ${control1X} ${control1Y}, ${control2X} ${control2Y}, ${end.x} ${end.y}`;
  }
  return path;
}

function renderArchive() {
  const query = document.querySelector("#archive-search").value.trim().toLocaleLowerCase("ko");
  const dateFilter = document.querySelector("#archive-date").value;
  const order = document.querySelector("#archive-sort").value;
  const filtered = dreams.filter((dream) => {
    const searchable = `${dream.title} ${dream.content} ${dream.emotions.join(" ")}`.toLocaleLowerCase("ko");
    return (!query || searchable.includes(query)) && (!dateFilter || dream.date === dateFilter);
  });
  filtered.sort((a, b) => {
    const comparison = a.date.localeCompare(b.date) || (a.time || "").localeCompare(b.time || "");
    return order === "oldest" ? comparison : -comparison;
  });
  document.querySelector("#archive-count").textContent = `검색 결과 ${filtered.length}개 · 전체 ${dreams.length}개`;
  const list = document.querySelector("#archive-list");
  list.replaceChildren();
  if (!filtered.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state archive-empty";
    const message = document.createElement("p");
    message.textContent = dreams.length ? "검색 조건에 맞는 기록이 없어요." : "아직 모아둔 꿈이 없어요. 회원가입 시 샘플을 넣거나 첫 꿈을 기록해 보세요.";
    empty.append(message);
    if (!dreams.length) {
      const sampleButton = document.createElement("button");
      sampleButton.className = "button button-soft";
      sampleButton.id = "add-demo-data-empty";
      sampleButton.textContent = "샘플 꿈 기록 불러오기";
      empty.append(sampleButton);
    }
    list.append(empty);
    return;
  }
  filtered.forEach((dream) => list.append(createDreamCard(dream)));
}

function setCalendarSelectors() {
  const year = document.querySelector("#calendar-year");
  const month = document.querySelector("#calendar-month-select");
  const day = document.querySelector("#calendar-day-select");
  year.value = visibleMonth.getFullYear();
  month.value = visibleMonth.getMonth() + 1;
  const daysInMonth = new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() + 1, 0).getDate();
  const previousDay = Number(day.value) || 1;
  day.replaceChildren();
  for (let number = 1; number <= daysInMonth; number += 1) {
    const option = document.createElement("option");
    option.value = number;
    option.textContent = number;
    day.append(option);
  }
  const selectedDay = selectedCalendarDate ? parseLocalDate(selectedCalendarDate).getDate() : previousDay;
  day.value = String(Math.min(selectedDay, daysInMonth));
}

function renderCalendar() {
  const year = visibleMonth.getFullYear();
  const month = visibleMonth.getMonth();
  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  document.querySelector("#calendar-month").textContent = new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "long" }).format(visibleMonth);
  document.querySelector("#calendar-count").textContent = `${dreams.filter((dream) => dream.date.startsWith(`${year}-${String(month + 1).padStart(2, "0")}`)).length}개 기록`;
  setCalendarSelectors();

  const grid = document.querySelector("#calendar-days");
  grid.replaceChildren();
  const todayKey = localDateKey(new Date());
  const previousMonthDays = new Date(year, month, 0).getDate();
  for (let index = 0; index < 42; index += 1) {
    let dayNumber;
    let date;
    let otherMonth = false;
    if (index < firstDay) {
      dayNumber = previousMonthDays - firstDay + index + 1;
      date = new Date(year, month - 1, dayNumber);
      otherMonth = true;
    } else if (index >= firstDay + daysInMonth) {
      dayNumber = index - firstDay - daysInMonth + 1;
      date = new Date(year, month + 1, dayNumber);
      otherMonth = true;
    } else {
      dayNumber = index - firstDay + 1;
      date = new Date(year, month, dayNumber);
    }
    const key = localDateKey(date);
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "calendar-day";
    cell.textContent = dayNumber;
    const hasDream = dreams.some((dream) => dream.date === key);
    cell.setAttribute("aria-label", `${formatDate(key)}${key === todayKey ? ", 오늘" : ""}${hasDream ? ", 꿈 기록 있음" : ""}`);
    if (otherMonth) cell.classList.add("other-month");
    if (key === selectedCalendarDate || (!selectedCalendarDate && key === todayKey)) cell.classList.add("selected");
    if (hasDream) cell.classList.add("has-dream");
    cell.addEventListener("click", () => {
      selectedCalendarDate = key;
      visibleMonth = new Date(date.getFullYear(), date.getMonth(), 1);
      renderCalendar();
    });
    grid.append(cell);
  }
  renderSelectedDay();
}

function renderSelectedDay() {
  const title = document.querySelector("#selected-date-title");
  const list = document.querySelector("#selected-day-dreams");
  list.replaceChildren();
  if (!selectedCalendarDate) {
    title.textContent = "날짜를 선택해 주세요";
    return;
  }
  title.textContent = formatDate(selectedCalendarDate);
  const records = dreams.filter((dream) => dream.date === selectedCalendarDate);
  if (!records.length) {
    const message = document.createElement("p");
    message.className = "muted";
    message.textContent = "이 날짜에는 기록된 꿈이 없어요.";
    list.append(message);
    return;
  }
  records.forEach((dream) => list.append(createDreamCard(dream)));
}

function updateSelectedDate(year, month, day) {
  const next = new Date(Number(year), Number(month) - 1, Number(day));
  visibleMonth = new Date(next.getFullYear(), next.getMonth(), 1);
  selectedCalendarDate = localDateKey(next);
  renderCalendar();
}

function buildEmotionOptions() {
  const search = document.querySelector("#emotion-search");
  const container = document.querySelector("#emotion-options");
  const query = search.value.trim().toLocaleLowerCase("ko");
  container.replaceChildren();
  emotionChoices.filter((emotion) => emotion.toLocaleLowerCase("ko").includes(query)).forEach((emotion) => {
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = emotion;
    checkbox.checked = selectedEmotions.has(emotion);
    checkbox.addEventListener("change", () => checkbox.checked ? selectedEmotions.add(emotion) : selectedEmotions.delete(emotion));
    const chip = document.createElement("span");
    chip.textContent = emotion;
    label.append(checkbox, chip);
    container.append(label);
  });
}

function renderCustomEmotions() {
  const container = document.querySelector("#custom-emotions");
  container.replaceChildren();
  selectedEmotions.forEach((emotion) => {
    if (emotionChoices.includes(emotion)) return;
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "emotion-tag custom-emotion-tag";
    chip.title = "직접 추가한 감정 · 눌러 선택 해제";
    chip.textContent = emotion;
    chip.setAttribute("aria-label", `${emotion} 감정 선택 해제`);
    chip.addEventListener("click", () => {
      selectedEmotions.delete(emotion);
      renderCustomEmotions();
    });
    container.append(chip);
  });
}

function addCustomEmotion() {
  const input = document.querySelector("#custom-emotion");
  const emotion = input.value.trim();
  if (!emotion) return;
  selectedEmotions.add(emotion);
  input.value = "";
  buildEmotionOptions();
  renderCustomEmotions();
}

function getAnalysisRange() {
  const range = document.querySelector("#analysis-range").value;
  const today = new Date();
  const end = localDateKey(today);
  if (range === "all") return { start: dreams.length ? dreams.reduce((min, dream) => dream.date < min ? dream.date : min, dreams[0].date) : null, end };
  if (range === "custom") {
    return { start: document.querySelector("#analysis-start").value || null, end: document.querySelector("#analysis-end").value || null };
  }
  const startDate = new Date(today.getFullYear(), today.getMonth(), today.getDate() - Number(range) + 1);
  return { start: localDateKey(startDate), end };
}

function getAnalysisDreams(range) {
  return dreams.filter((dream) => (!range.start || dream.date >= range.start) && (!range.end || dream.date <= range.end));
}

function getLocalAnalysis(items) {
  const themeCounts = themes
    .map((label) => ({ label, count: items.filter((dream) => `${dream.title} ${dream.content}`.includes(label)).length }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 7);
  const emotionCounts = [...countEmotions(items)].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);
  const dateCounts = new Map();
  items.forEach((dream) => dateCounts.set(dream.date, (dateCounts.get(dream.date) || 0) + 1));
  const evolution = [...dateCounts.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, value]) => ({ date, value }));
  return { themes: themeCounts, emotions: emotionCounts, evolution };
}

function animateProgress(duration, update) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    update(1);
    return;
  }
  const start = performance.now();
  function frame(now) {
    const linear = Math.max(0, Math.min(1, (now - start) / duration));
    update(1 - (1 - linear) ** 4);
    if (linear < 1) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

function showChartEmpty(container, message) {
  container.replaceChildren();
  const empty = document.createElement("p");
  empty.className = "chart-empty";
  empty.textContent = message;
  container.append(empty);
}

function setChartDetail(selector, message) {
  const detail = document.querySelector(selector);
  detail.textContent = message;
  detail.hidden = false;
}

function resetChartDetail(selector) {
  const detail = document.querySelector(selector);
  detail.textContent = "";
  detail.hidden = true;
}

function relatedDreamsSummary(records) {
  if (!records.length) return "관련 꿈 기록 없음";
  const titles = records.slice(0, 3).map((dream) => dream.title || dream.content.slice(0, 24));
  const remainder = records.length > titles.length ? ` 외 ${records.length - titles.length}개` : "";
  return `관련 꿈: ${titles.join(" · ")}${remainder}`;
}

function bindChartActivation(node, label, onActivate) {
  node.classList.add("chart-interactive");
  node.setAttribute("role", "button");
  node.setAttribute("tabindex", "0");
  node.setAttribute("aria-label", label);
  node.addEventListener("click", onActivate);
  node.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onActivate();
  });
}

function renderBarChart(items) {
  const container = document.querySelector("#theme-chart");
  container.replaceChildren();
  resetChartDetail("#theme-chart-detail");
  if (!items.length) return showChartEmpty(container, "기간 내 반복 소재가 없어요.");
  const svg = svgNode("svg", { viewBox: "0 0 360 205", role: "group", "aria-label": "반복 소재별 등장 기록 수" });
  const values = items.slice(0, 6);
  const sourceDreams = getAnalysisDreams(getAnalysisRange());
  const max = Math.max(...values.map((entry) => entry.count), 1);
  const baseY = 158;
  [0, 1, 2].forEach((index) => {
    const y = 28 + index * 62;
    svg.append(svgNode("line", { x1: 30, y1: y, x2: 350, y2: y, class: "chart-grid-line" }));
  });
  const labels = [];
  values.forEach((entry, index) => {
    const x = 43 + index * 51;
    const height = 115 * entry.count / max;
    const bar = svgNode("rect", { x, y: baseY, width: 25, height: 0, rx: 7, class: "animated-bar" });
    bindChartActivation(bar, `${entry.label}, ${entry.count}회 등장`, () => {
      const label = entry.label.toLocaleLowerCase("ko");
      const related = sourceDreams.filter((dream) => `${dream.title} ${dream.content}`.toLocaleLowerCase("ko").includes(label));
      setChartDetail("#theme-chart-detail", `${entry.label} · ${entry.count}회 등장 · ${relatedDreamsSummary(related)}`);
    });
    bar.style.setProperty("--bar-index", index);
    bar.setAttribute("data-height", height);
    svg.append(bar);
    const countLabel = svgNode("text", { x: x + 12, y: baseY - height - 7, class: "chart-value", "text-anchor": "middle" });
    countLabel.textContent = entry.count;
    countLabel.style.opacity = "0";
    countLabel.setAttribute("data-final-y", baseY - height - 7);
    svg.append(countLabel);
    const label = svgNode("text", { x: x + 12, y: 180, class: "chart-label", "text-anchor": "middle" });
    label.textContent = entry.label.slice(0, 4);
    svg.append(label);
    labels.push({ bar, countLabel, height });
  });
  container.append(svg);
  animateProgress(2200, (progress) => labels.forEach(({ bar, countLabel, height }) => {
    const current = height * progress;
    bar.setAttribute("height", current);
    bar.setAttribute("y", baseY - current);
    countLabel.setAttribute("y", Number(countLabel.getAttribute("data-final-y")) + height * (1 - progress));
    countLabel.style.opacity = String(progress);
  }));
}

function renderPieChart(items) {
  const container = document.querySelector("#emotion-chart");
  const legend = document.querySelector("#emotion-legend");
  container.replaceChildren();
  legend.replaceChildren();
  resetChartDetail("#emotion-chart-detail");
  const filtered = items.filter((entry) => entry.count > 0).slice(0, 8);
  if (!filtered.length) return showChartEmpty(container, "기간 내 감정 기록이 없어요.");
  const sourceDreams = getAnalysisDreams(getAnalysisRange());
  const canvas = document.createElement("canvas");
  canvas.className = "pie-canvas";
  canvas.width = 360;
  canvas.height = 210;
  canvas.setAttribute("role", "button");
  canvas.setAttribute("tabindex", "0");
  canvas.setAttribute("aria-label", "감정 비율 그래프. 조각을 클릭하거나 초점을 둔 뒤 Enter로 감정을 살펴보세요.");
  container.append(canvas);
  filtered.forEach((entry, index) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "pie-legend-item";
    item.setAttribute("aria-pressed", "false");
    const dot = document.createElement("i");
    dot.style.backgroundColor = emotionColors[index % emotionColors.length];
    item.append(dot, document.createTextNode(`${entry.label} ${entry.count}`));
    item.setAttribute("aria-label", `${entry.label}, ${entry.count}회`);
    item.addEventListener("click", () => selectPieEntry(index));
    legend.append(item);
  });
  const ctx = canvas.getContext("2d");
  if (!ctx) return showChartEmpty(container, "이 브라우저에서는 원 그래프를 표시할 수 없어요.");
  const total = filtered.reduce((sum, entry) => sum + entry.count, 0);
  const centerX = 145;
  const centerY = 88;
  const radius = 76;
  const depth = 22;
  let selectedIndex = -1;
  function selectPieEntry(index) {
    const entry = filtered[index];
    if (!entry) return;
    selectedIndex = index;
    const related = sourceDreams.filter((dream) => dream.emotions.includes(entry.label));
    setChartDetail("#emotion-chart-detail", `${entry.label} · ${entry.count}회 기록 · ${relatedDreamsSummary(related)}`);
    canvas.setAttribute("aria-label", `${entry.label}, ${entry.count}회. Enter를 눌러 다음 감정을 살펴보세요.`);
    legend.querySelectorAll(".pie-legend-item").forEach((button, buttonIndex) => {
      button.setAttribute("aria-pressed", String(buttonIndex === index));
    });
  }
  canvas.addEventListener("click", (event) => {
    const bounds = canvas.getBoundingClientRect();
    const x = (event.clientX - bounds.left) * canvas.width / bounds.width;
    const y = (event.clientY - bounds.top) * canvas.height / bounds.height;
    const normalizedY = (y - centerY) / 0.68;
    if (Math.hypot(x - centerX, normalizedY) > radius) return;
    const angle = Math.atan2(normalizedY, x - centerX);
    const position = (angle + Math.PI / 2 + Math.PI * 2) % (Math.PI * 2);
    let sliceEnd = 0;
    const index = filtered.findIndex((entry) => {
      sliceEnd += Math.PI * 2 * entry.count / total;
      return position < sliceEnd;
    });
    if (index >= 0) selectPieEntry(index);
  });
  canvas.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    selectPieEntry((selectedIndex + 1) % filtered.length);
  });
  const drawWedge = (startAngle, endAngle, offset, fill, stroke) => {
    ctx.save();
    ctx.translate(centerX, centerY + offset);
    ctx.scale(1, 0.68);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, radius, startAngle, endAngle);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.restore();
  };
  animateProgress(2400, (progress) => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.fillStyle = "rgba(36, 31, 48, .12)";
    ctx.shadowColor = "rgba(36, 31, 48, .18)";
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.ellipse(centerX, centerY + depth + 5, radius * .92, radius * .34, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    const currentDepth = Math.max(1, Math.round(depth * progress));
    for (let layer = currentDepth; layer > 0; layer -= 1) {
      let sideAngle = -Math.PI / 2;
      filtered.forEach((entry, index) => {
        const slice = Math.PI * 2 * entry.count / total * progress;
        const color = emotionColors[index % emotionColors.length];
        drawWedge(sideAngle, sideAngle + slice, layer, shadeColor(color, 0.62), "rgba(36, 31, 48, .14)");
        sideAngle += slice;
      });
    }
    let angle = -Math.PI / 2;
    filtered.forEach((entry, index) => {
      const slice = Math.PI * 2 * entry.count / total * progress;
      const base = emotionColors[index % emotionColors.length];
      const gradient = ctx.createLinearGradient(centerX - radius, centerY - radius, centerX + radius, centerY + radius);
      gradient.addColorStop(0, shadeColor(base, 1.18));
      gradient.addColorStop(1, base);
      drawWedge(angle, angle + slice, 0, gradient, "rgba(255, 255, 255, .95)");
      angle += slice;
    });
    ctx.save();
    ctx.translate(centerX, centerY);
    ctx.scale(1, 0.68);
    ctx.beginPath();
    ctx.arc(0, 0, radius - 1, -Math.PI, 0);
    ctx.strokeStyle = "rgba(255,255,255,.35)";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  });
}

function shadeColor(hex, factor) {
  const value = Number.parseInt(hex.slice(1), 16);
  const red = Math.min(255, Math.round(((value >> 16) & 255) * factor));
  const green = Math.min(255, Math.round(((value >> 8) & 255) * factor));
  const blue = Math.min(255, Math.round((value & 255) * factor));
  return `rgb(${red}, ${green}, ${blue})`;
}

function renderLineChart(items) {
  const container = document.querySelector("#evolution-chart");
  container.replaceChildren();
  resetChartDetail("#evolution-chart-detail");
  const values = items.slice(-20);
  if (!values.length) return showChartEmpty(container, "기간 내 꿈 기록이 없어요.");
  const width = 360;
  const height = 205;
  const left = 31;
  const right = 349;
  const top = 25;
  const bottom = 158;
  const max = Math.max(...values.map((entry) => entry.value), 1);
  const points = values.map((entry, index) => ({
    x: values.length === 1 ? (left + right) / 2 : left + index * (right - left) / (values.length - 1),
    y: bottom - entry.value / max * (bottom - top),
  }));
  const svg = svgNode("svg", { viewBox: `0 0 ${width} ${height}`, role: "group", "aria-label": "날짜별 꿈 기록 변화" });
  [0, 1, 2].forEach((index) => svg.append(svgNode("line", { x1: left, y1: top + index * 62, x2: right, y2: top + index * 62, class: "chart-grid-line" })));
  const pathData = points.map((point, index) => `${index ? "L" : "M"} ${point.x} ${point.y}`).join(" ");
  const path = svgNode("path", { d: pathData, class: "animated-line" });
  svg.append(path);
  points.forEach((point, index) => {
    const entry = values[index];
    const hitArea = svgNode("circle", { cx: point.x, cy: point.y, r: 10, class: "line-point-hit" });
    bindChartActivation(hitArea, `${entry.date} 꿈 ${entry.value}개 기록 상세 보기`, () => {
      const related = dreams.filter((dream) => dream.date === entry.date);
      const emotions = [...countEmotions(related).keys()];
      const emotionSummary = emotions.length ? `감정: ${emotions.join(", ")}` : "기록한 감정이 없어요.";
      setChartDetail("#evolution-chart-detail", `${formatDate(entry.date)} · 꿈 ${related.length}개 · ${emotionSummary} · ${relatedDreamsSummary(related)}`);
    });
    const marker = svgNode("circle", { cx: point.x, cy: point.y, r: 3.5, class: "line-point-visual", "pointer-events": "none" });
    svg.append(hitArea, marker);
  });
  const firstDate = svgNode("text", { x: left, y: 184, class: "chart-label" });
  firstDate.textContent = values[0].date.slice(5);
  const lastDate = svgNode("text", { x: right, y: 184, class: "chart-label", "text-anchor": "end" });
  lastDate.textContent = values[values.length - 1].date.slice(5);
  svg.append(firstDate, lastDate);
  container.append(svg);
  const length = path.getTotalLength();
  path.style.strokeDasharray = `${length}`;
  path.style.strokeDashoffset = `${length}`;
  animateProgress(2500, (progress) => {
    path.style.strokeDashoffset = `${length * (1 - progress)}`;
  });
}

function renderCharts(result) {
  const cards = {
    themes: document.querySelector("#analysis-card-themes"),
    emotions: document.querySelector("#analysis-card-emotions"),
    evolution: document.querySelector("#analysis-card-evolution"),
  };
  Object.entries(cards).forEach(([type, card]) => { card.hidden = type !== activeAnalysisType; });
  if (activeAnalysisType === "themes") renderBarChart(result.themes);
  if (activeAnalysisType === "emotions") renderPieChart(result.emotions);
  if (activeAnalysisType === "evolution") renderLineChart(result.evolution);
}

function showAnalysisOverview() {
  activeAnalysisType = null;
  document.querySelector("#analysis-overview").hidden = false;
  document.querySelector("#analysis-detail").hidden = true;
}

function selectAnalysis(type) {
  if (!analysisTitles[type]) return;
  activeAnalysisType = type;
  document.querySelector("#analysis-overview").hidden = true;
  document.querySelector("#analysis-detail").hidden = false;
  document.querySelector("#analysis-detail-title").textContent = analysisTitles[type];
  document.querySelectorAll(".analysis-card").forEach((card) => { card.hidden = card.id !== `analysis-card-${type}`; });
  runAnalysis();
}

function formatAiPace(milliseconds) {
  return milliseconds < 3500 ? "꿈길이 또렷했네" : "안개를 헤치느라 조금 늦었네";
}

function setAiStatus(selector, message, state = "ready") {
  const node = typeof selector === "string" ? document.querySelector(selector) : selector;
  const icon = node.querySelector(".ai-state-icon");
  const text = node.querySelector(".ai-status-text");
  icon.hidden = state !== "error" && state !== "warning";
  node.dataset.state = state;
  text.textContent = message;
}

function getAiFailure(error) {
  const message = error instanceof Error ? error.message : "";
  if (message.includes("API 키")) {
    return {
      kind: "warning",
      summary: "별길의 열쇠가 보이지 않는구나. 오늘은 꿈길을 함께 걷기 어렵겠네.",
      status: "별길의 열쇠가 없네.",
    };
  }
  if (message.includes("시간 초과") || message.includes("시간이 초과") || message.includes("응답이 지연")) {
    return {
      kind: "error",
      summary: "안개가 짙어 별길에서 답이 늦는구나. 잠시 걷히길 기다렸다 다시 이야기하자꾸나.",
      status: "안개가 짙게 꼈네 · 잠시 뒤 다시 보세.",
      showMist: true,
    };
  }
  if (message.includes("올바른 응답") || message.includes("해석 결과를 반환하지")) {
    return {
      kind: "error",
      summary: "별길에서 온 말이 흐트러져 있네. 잠시 뒤 다시 불러보자꾸나.",
      status: "별길의 말이 흐트러졌네.",
      showMist: true,
    };
  }
  const httpStatus = message.match(/HTTP (\d{3})|\((\d{3})\)/);
  if (httpStatus) {
    const statusCode = Number(httpStatus[1] || httpStatus[2]);
    if (statusCode === 401 || statusCode === 403) {
      return {
        kind: "error",
        summary: "별길의 문이 열리지 않는구나. 열쇠가 맞는지 살펴보고 다시 오게.",
        status: "별길의 문이 잠겼네.",
      };
    }
    if (statusCode === 404) {
      return {
        kind: "error",
        summary: "찾으려던 별길이 보이지 않는구나. 다른 길을 찾아 잠시 뒤 다시 이야기하자꾸나.",
        status: "별길을 찾지 못했네.",
      };
    }
    if (statusCode === 429) {
      return {
        kind: "warning",
        summary: "오늘은 별길을 오가는 길이 붐비는구나. 잠시 쉬었다 다시 말을 걸어보게.",
        status: "별길이 잠시 붐비네.",
      };
    }
    if (statusCode === 400) {
      return {
        kind: "error",
        summary: "보낸 꿈 이야기가 별길에 제대로 닿지 않았네. 잠시 뒤 다시 들려주게.",
        status: "꿈 이야기가 별길에 닿지 않았네.",
      };
    }
    if (statusCode === 408 || statusCode === 504) {
      return {
        kind: "error",
        summary: "안개가 짙어 별길에서 답이 늦는구나. 잠시 걷히길 기다렸다 다시 이야기하자꾸나.",
        status: "안개가 짙게 꼈네 · 잠시 뒤 다시 보세.",
        showMist: true,
      };
    }
    if (statusCode >= 500) {
      return {
        kind: "error",
        summary: "안개가 별길을 가렸네. 지금은 꿈을 들여다보기 어려우니 잠시 뒤 다시 불러보게.",
        status: "별길에 안개가 꼈네.",
        showMist: true,
      };
    }
    return {
      kind: "error",
      summary: "별길에서 낯선 기척이 느껴지는구나. 잠시 뒤 다시 이야기를 나눠보세.",
      status: "별길에 낯선 기척이 있네.",
      showMist: true,
    };
  }
  return {
    kind: "error",
    summary: "별길에 안개가 내려 답이 닿지 않는구나. 연결을 살펴보고 잠시 뒤 다시 말을 걸어보게.",
    status: "별길에 안개가 꼈네.",
    showMist: true,
  };
}

async function runAnalysis() {
  if (!activeAnalysisType) return;
  const range = getAnalysisRange();
  const items = getAnalysisDreams(range);
  const localResult = getLocalAnalysis(items);
  renderCharts(localResult);
  const status = document.querySelector("#analysis-status");
  if (!items.length) {
    setAiStatus(status, "이 기간에는 살펴볼 꿈이 없네. 기간을 넓혀 보게.");
    return;
  }
  if (!aiConfigured) {
    const issue = getAiFailure(new Error("Gemini API 키가 설정되지 않았습니다."));
    setAiStatus(status, `${issue.status} 기록으로 먼저 살펴보고 있네.`, issue.kind);
    return;
  }
  setAiStatus(status, "묘월이 꿈길을 더듬고 있네…");
  const finishAiTask = beginAiTask();
  try {
    const result = await api("/api/gemini/analysis", { method: "POST", body: JSON.stringify(range) });
    renderCharts(result);
    setAiStatus(status, `묘월이 살펴봤네 · ${result.sourceCount}개 기록 · ${formatAiPace(result.elapsedMs)}`);
  } catch (error) {
    const issue = getAiFailure(error);
    setAiStatus(status, issue.status, issue.kind);
    if (issue.showMist) showMistBlocked(issue.summary);
  } finally {
    finishAiTask();
  }
}

async function refreshGeminiStatus() {
  const status = await api("/api/gemini/status");
  aiConfigured = status.configured;
  setAiStatus("#chat-status", status.configured ? "묘월과 꿈 이야기를 나눌 수 있네." : "지금은 꿈 이야기를 나누기 어렵네.", status.configured ? "ready" : "warning");
}

async function requestSummary() {
  const node = document.querySelector("#ai-summary");
  const status = document.querySelector("#ai-status");
  if (!dreams.length) {
    node.textContent = "꿈을 기록하면 묘월이 먼저 펼쳐보겠네.";
    setAiStatus(status, aiConfigured ? "별길이 열렸네 · 묘월과 꿈 이야기를 나눌 수 있어요." : "지금은 묘월과 꿈 이야기를 나누기 어려워요.", aiConfigured ? "ready" : "warning");
    return;
  }
  if (!aiConfigured) {
    const issue = getAiFailure(new Error("Gemini API 키가 설정되지 않았습니다."));
    node.textContent = issue.summary;
    setAiStatus(status, issue.status, issue.kind);
    return;
  }
  if (activeAiRequest) return;
  activeAiRequest = true;
  const finishAiTask = beginAiTask();
  node.textContent = "최근 꿈의 자취를 따라가고 있네…";
  setAiStatus(status, "꿈길을 더듬고 있네…");
  try {
    const result = await api("/api/gemini/summary", { method: "POST", body: "{}" });
    node.textContent = result.text;
    setAiStatus(status, formatAiPace(result.elapsedMs));
  } catch (error) {
    const issue = getAiFailure(error);
    node.textContent = issue.summary;
    setAiStatus(status, issue.status, issue.kind);
    if (issue.showMist) showMistBlocked(issue.summary);
  } finally {
    activeAiRequest = false;
    finishAiTask();
  }
}

function appendChatMessage(role, text, isError = false) {
  const messages = document.querySelector("#chat-messages");
  const message = document.createElement("div");
  message.className = `message ${role === "user" ? "user-message" : "assistant-message"}`;
  if (role !== "user") {
    const avatar = svgNode("svg", { class: "cat-avatar message-avatar", role: "img", "aria-label": "묘월" });
    avatar.append(svgNode("use", { href: "#witch-cat" }));
    message.append(avatar);
  }
  const bubble = document.createElement("div");
  bubble.className = "message-bubble";
  if (isError) {
    const icon = svgNode("svg", { class: "ai-message-icon", viewBox: "0 0 24 24", "aria-hidden": "true" });
    icon.append(svgNode("use", { href: "#icon-ai-warning" }));
    bubble.append(icon);
    bubble.append(document.createTextNode(" "));
  }
  bubble.append(document.createTextNode(text));
  message.append(bubble);
  messages.append(message);
  messages.scrollTop = messages.scrollHeight;
}

async function loadChatHistory() {
  try {
    const result = await api("/api/gemini/history");
    if (!result.messages.length) return;
    const messages = document.querySelector("#chat-messages");
    messages.replaceChildren();
    result.messages.forEach((message) => appendChatMessage(message.role, message.content));
  } catch (error) {
    showToast(`대화 기록을 불러오지 못했어요: ${error.message}`, "error");
  }
}

async function addDemoData() {
  try {
    const result = await api("/api/demo-data", { method: "POST", body: JSON.stringify({ today: localDateKey(new Date()) }) });
    dreams = result.dreams;
    renderDashboard();
    renderArchive();
    showToast("샘플 꿈 기록을 추가했어요.");
    requestSummary();
  } catch (error) {
    showToast(error.message, "error");
  }
}

document.addEventListener("click", (event) => {
  const analysisOption = event.target.closest("[data-analysis]");
  if (analysisOption) {
    selectAnalysis(analysisOption.dataset.analysis);
    return;
  }
  const nav = event.target.closest("[data-view], [data-go], [data-view-link]");
  if (nav) {
    event.preventDefault();
    showView(nav.dataset.view || nav.dataset.go || nav.dataset.viewLink);
    return;
  }
  const deleteButton = event.target.closest("[data-delete-dream]");
  if (deleteButton) {
    api(`/api/dreams/${encodeURIComponent(deleteButton.dataset.deleteDream)}`, { method: "DELETE" })
      .then(async () => {
        await refreshDreams();
        renderArchive();
        renderDashboard();
        renderCalendar();
        showToast("꿈 기록을 삭제했어요.");
      })
      .catch((error) => showToast(error.message, "error"));
  }
});

document.querySelectorAll("[data-auth-tab]").forEach((tab) => tab.addEventListener("click", () => {
  const signup = tab.dataset.authTab === "signup";
  document.querySelectorAll("[data-auth-tab]").forEach((item) => item.classList.toggle("active", item === tab));
  document.querySelector("#login-form").hidden = signup;
  document.querySelector("#signup-form").hidden = !signup;
  document.querySelector("#auth-title").innerHTML = signup ? "나만의 꿈을<br /><span>차곡차곡 모아보세요</span>" : "꿈을 기록하고<br /><span>나를 발견해 보세요</span>";
}));

document.querySelector("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  setFormMessage("#login-error", "");
  const data = new FormData(form);
  try {
    const result = await api("/api/auth/login", { method: "POST", body: JSON.stringify(Object.fromEntries(data)) });
    form.reset();
    await showApp(result.user, true);
  } catch (error) {
    setFormMessage("#login-error", error.message, true);
  }
});

document.querySelector("#signup-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  setFormMessage("#signup-error", "");
  const data = new FormData(form);
  const payload = Object.fromEntries(data);
  payload.includeDemo = document.querySelector("#include-demo").checked;
  payload.today = localDateKey(new Date());
  try {
    const result = await api("/api/auth/signup", { method: "POST", body: JSON.stringify(payload) });
    form.reset();
    await showApp(result.user, true);
  } catch (error) {
    setFormMessage("#signup-error", error.message, true);
  }
});

document.querySelector("#dream-time").addEventListener("input", () => {
  if (document.querySelector("#dream-time").value) document.querySelector("#time-unknown").checked = false;
});
document.querySelector("#dream-title").addEventListener("input", updateDreamCharacterCounters);
dreamContentEditor.addEventListener("input", syncDreamEditor);
dreamContentEditor.addEventListener("keyup", rememberDreamEditorSelection);
dreamContentEditor.addEventListener("mouseup", rememberDreamEditorSelection);
document.querySelector("#dream-editor-toolbar").addEventListener("pointerdown", (event) => {
  rememberDreamEditorSelection();
  if (event.target.closest(".editor-tool")) event.preventDefault();
});
document.querySelector("#dream-editor-toolbar").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-format]");
  if (button) applyDreamFormat(button.dataset.format, button.dataset.formatValue || null);
});
document.querySelector("#dream-text-color").addEventListener("input", (event) => {
  applyDreamFormat("foreColor", event.target.value);
});
document.querySelector("#dream-font-size").addEventListener("change", (event) => {
  applyDreamFontSize(event.target.value);
});
document.querySelector("#dream-photo-button").addEventListener("click", () => {
  document.querySelector("#dream-photo-input").click();
});
document.querySelector("#dream-photo-input").addEventListener("change", async (event) => {
  const input = event.currentTarget;
  for (const file of input.files) {
    try {
      await insertDreamPhoto(file);
    } catch (error) {
      showToast(error.message, "error");
    }
  }
  input.value = "";
});
document.querySelector("#time-unknown").addEventListener("change", (event) => {
  const time = document.querySelector("#dream-time");
  time.disabled = event.target.checked;
  if (event.target.checked) time.value = "";
});
document.querySelector("#emotion-search").addEventListener("input", buildEmotionOptions);
document.querySelector("#add-emotion").addEventListener("click", addCustomEmotion);
document.querySelector("#custom-emotion").addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    addCustomEmotion();
  }
});

document.querySelector("#dream-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const content = getDreamEditorText();
  if (Array.from(content).length > MAX_DREAM_CONTENT_LENGTH) {
    setFormMessage("#save-message", "꿈 내용은 5000자까지 입력할 수 있어요.", true);
    return;
  }
  if (new TextEncoder().encode(dreamContentEditor.innerHTML).length > MAX_RICH_CONTENT_BYTES) {
    setFormMessage("#save-message", "서식과 사진을 포함한 기록 크기 제한을 넘었어요.", true);
    return;
  }
  if (!content.trim() && !dreamContentEditor.querySelector("img")) {
    setFormMessage("#save-message", "꿈 내용을 입력하거나 사진을 첨부해 주세요.", true);
    dreamContentEditor.focus();
    return;
  }
  const dream = {
    date: data.get("date"),
    time: data.get("time"),
    timeUnknown: document.querySelector("#time-unknown").checked,
    title: data.get("title"),
    content,
    contentHtml: dreamContentEditor.innerHTML,
    emotions: [...selectedEmotions],
  };
  try {
    const result = await api("/api/dreams", { method: "POST", body: JSON.stringify(dream) });
    dreams.push(result.dream);
    selectedEmotions.clear();
    form.reset();
    dreamContentEditor.replaceChildren();
    lastValidDreamHtml = "";
    savedDreamSelection = null;
    updateDreamCharacterCounters();
    document.querySelector("#dream-time").disabled = false;
    setToday();
    document.querySelector("#save-message").textContent = "";
    buildEmotionOptions();
    renderCustomEmotions();
    renderDashboard();
    showView("home");
    requestSummary();
  } catch (error) {
    setFormMessage("#save-message", error.message, true);
  }
});

document.querySelector("#calendar-prev").addEventListener("click", () => {
  visibleMonth = new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() - 1, 1);
  selectedCalendarDate = localDateKey(visibleMonth);
  renderCalendar();
});
document.querySelector("#calendar-next").addEventListener("click", () => {
  visibleMonth = new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() + 1, 1);
  selectedCalendarDate = localDateKey(visibleMonth);
  renderCalendar();
});
document.querySelector("#calendar-month-select").addEventListener("change", (event) => {
  const day = Number(document.querySelector("#calendar-day-select").value) || 1;
  updateSelectedDate(document.querySelector("#calendar-year").value, event.target.value, day);
});
document.querySelector("#calendar-year").addEventListener("change", () => {
  const day = Number(document.querySelector("#calendar-day-select").value) || 1;
  updateSelectedDate(document.querySelector("#calendar-year").value, document.querySelector("#calendar-month-select").value, day);
});
document.querySelector("#calendar-go").addEventListener("click", () => {
  updateSelectedDate(document.querySelector("#calendar-year").value, document.querySelector("#calendar-month-select").value, document.querySelector("#calendar-day-select").value);
});

document.querySelector("#analysis-range").addEventListener("change", (event) => {
  document.querySelector("#custom-range").hidden = event.target.value !== "custom";
  if (activeAnalysisType && event.target.value !== "custom") runAnalysis();
});
document.querySelector("#run-analysis").addEventListener("click", runAnalysis);
document.querySelector("#analysis-back").addEventListener("click", showAnalysisOverview);
["#analysis-start", "#analysis-end"].forEach((selector) => document.querySelector(selector).addEventListener("change", () => {
  if (document.querySelector("#analysis-range").value === "custom") runAnalysis();
}));

["#archive-search", "#archive-date", "#archive-sort"].forEach((selector) => {
  document.querySelector(selector).addEventListener(selector === "#archive-search" ? "input" : "change", renderArchive);
});
document.querySelector("#clear-archive-filters").addEventListener("click", () => {
  document.querySelector("#archive-search").value = "";
  document.querySelector("#archive-date").value = "";
  document.querySelector("#archive-sort").value = "newest";
  renderArchive();
});
document.querySelector("#add-demo-data").addEventListener("click", addDemoData);
document.querySelector("#archive-list").addEventListener("click", (event) => {
  if (event.target.id === "add-demo-data-empty") addDemoData();
});
document.querySelector("#summary-retry").addEventListener("click", requestSummary);

document.querySelector("#chat-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = document.querySelector("#chat-input");
  const message = input.value.trim();
  if (!message) return;
  input.value = "";
  appendChatMessage("user", message);
  const status = document.querySelector("#chat-status");
  setAiStatus(status, "묘월이 꿈길을 더듬고 있네…");
  const finishAiTask = beginAiTask();
  try {
    const result = await api("/api/gemini/chat", { method: "POST", body: JSON.stringify({ message }) });
    appendChatMessage("assistant", result.text);
    setAiStatus(status, formatAiPace(result.elapsedMs));
  } catch (error) {
    const issue = getAiFailure(error);
    appendChatMessage("assistant", issue.summary, true);
    setAiStatus(status, issue.status, issue.kind);
    if (issue.showMist) showMistBlocked(issue.summary);
  } finally {
    finishAiTask();
  }
});

document.querySelector("#chat-input").addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  document.querySelector("#chat-form").requestSubmit();
});

document.querySelector("#profile-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const result = await api("/api/profile", {
      method: "PUT",
      body: JSON.stringify({
        nickname: document.querySelector("#profile-nickname").value,
        theme: document.querySelector("#theme-select").value,
        avatar: currentUser.avatar,
      }),
    });
    applyUser(result.user);
    setFormMessage("#profile-message", "프로필을 저장했어요.");
    showToast("프로필과 테마를 저장했어요.");
  } catch (error) {
    setFormMessage("#profile-message", error.message, true);
  }
});

document.querySelector("#theme-select").addEventListener("change", (event) => {
  document.body.dataset.theme = event.target.value;
});
document.querySelector("#avatar-picker").addEventListener("click", () => document.querySelector("#avatar-file").click());
document.querySelector("#avatar-file").addEventListener("change", (event) => {
  const file = event.target.files[0];
  if (!file) return;
  if (file.size > 1_000_000 || !["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
    showToast("PNG, JPG 또는 WEBP 이미지 1MB 이하만 사용할 수 있어요.", "error");
    event.target.value = "";
    return;
  }
  const reader = new FileReader();
  reader.addEventListener("load", () => {
    currentUser.avatar = reader.result;
    setAvatar(document.querySelector("#header-avatar"), currentUser);
    setAvatar(document.querySelector("#profile-avatar"), currentUser);
  });
  reader.readAsDataURL(file);
});

document.querySelector("#password-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const oldPassword = document.querySelector("#old-password").value;
  const newPassword = document.querySelector("#new-password").value;
  const confirmPassword = document.querySelector("#confirm-password").value;
  try {
    await api("/api/password", { method: "POST", body: JSON.stringify({ oldPassword, newPassword, confirmPassword }) });
    form.reset();
    showToast("비밀번호를 변경했어요. 새 비밀번호로 다시 로그인해 주세요.");
    showAuth();
  } catch (error) {
    setFormMessage("#password-message", error.message, true);
  }
});

document.querySelector("#logout-button").addEventListener("click", async () => {
  try {
    await api("/api/auth/logout", { method: "POST", body: "{}" });
    showAuth();
  } catch (error) {
    showToast(error.message, "error");
  }
});

const deleteDialog = document.querySelector("#delete-account-dialog");
document.querySelector("#delete-account-button").addEventListener("click", () => deleteDialog.showModal());
document.querySelector("#delete-account-form").addEventListener("submit", async (event) => {
  if (event.submitter?.id !== "confirm-delete-account") return;
  event.preventDefault();
  try {
    await api("/api/account", { method: "DELETE", body: JSON.stringify({ password: document.querySelector("#delete-password").value }) });
    deleteDialog.close();
    showToast("계정과 기록을 삭제했어요.");
    showAuth();
  } catch (error) {
    showToast(error.message, "error");
  }
});

document.querySelector("#mist-dismiss").addEventListener("click", () => {
  document.querySelector("#mist-dialog").close();
});
document.querySelector("#mist-dialog").addEventListener("cancel", (event) => {
  if (event.currentTarget.dataset.state === "loading") event.preventDefault();
});

async function initialize() {
  setToday();
  updateDreamCharacterCounters();
  window.setInterval(updateHeaderDateTime, 1000);
  buildEmotionOptions();
  for (let month = 1; month <= 12; month += 1) {
    const option = document.createElement("option");
    option.value = month;
    option.textContent = `${month}월`;
    document.querySelector("#calendar-month-select").append(option);
  }
  try {
    const result = await api("/api/auth/me");
    if (result.user) await showApp(result.user);
    else showAuth();
  } catch (error) {
    showAuth();
    setFormMessage("#login-error", `로컬 서버에 연결할 수 없습니다. server.py를 실행해 주세요. (${error.message})`, true);
  }
}

initialize();
