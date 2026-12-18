import base64
import unittest

from server import (
    MAX_DREAM_CONTENT_HTML_BYTES,
    MAX_DREAM_IMAGE_BYTES,
    APIError,
    sanitize_dream_content,
)


class DreamContentSanitizerTests(unittest.TestCase):
    def test_keeps_supported_formatting_and_strips_unsafe_markup(self):
        source = (
            '<p><strong>빛</strong><script>alert(1)</script>'
            '<span style="color: rgb(255, 0, 0); background: url(javascript:bad)">온다</span>'
            '<img src="https://example.test/image.png" onerror="alert(1)"></p>'
        )

        safe_html, text, has_image = sanitize_dream_content(source)

        self.assertIn("<strong>빛</strong>", safe_html)
        self.assertIn('style="color: rgb(255, 0, 0)"', safe_html)
        self.assertNotIn("<script", safe_html)
        self.assertNotIn("javascript:", safe_html)
        self.assertNotIn("onerror", safe_html)
        self.assertEqual(text, "빛온다")
        self.assertFalse(has_image)

    def test_plain_text_preserves_line_breaks_and_character_limit_boundary(self):
        safe_html, text, _ = sanitize_dream_content("<p>첫째<br>둘째</p><blockquote>셋째</blockquote>")
        self.assertEqual(text, "첫째\n둘째\n셋째")
        self.assertIn("<br>", safe_html)

        _, exact_limit, _ = sanitize_dream_content(f"<p>{'꿈' * 5000}</p>")
        _, over_limit, _ = sanitize_dream_content(f"<p>{'꿈' * 5001}</p>")
        self.assertEqual(len(exact_limit), 5000)
        self.assertEqual(len(over_limit), 5001)

    def test_only_small_embedded_raster_images_are_kept(self):
        small_image = base64.b64encode(b"\x89PNG\r\n\x1a\n").decode("ascii")
        safe_html, text, has_image = sanitize_dream_content(
            f'<img src="data:image/png;base64,{small_image}" alt="숲">외부 사진'
        )
        self.assertIn('src="data:image/png;base64,', safe_html)
        self.assertEqual(text, "외부 사진")
        self.assertTrue(has_image)

        oversized_image = base64.b64encode(b"x" * (MAX_DREAM_IMAGE_BYTES + 1)).decode("ascii")
        safe_html, _, has_image = sanitize_dream_content(
            f'<img src="data:image/webp;base64,{oversized_image}">'
        )
        self.assertNotIn("<img", safe_html)
        self.assertFalse(has_image)

    def test_rejects_oversized_rich_content(self):
        with self.assertRaises(APIError):
            sanitize_dream_content("x" * (MAX_DREAM_CONTENT_HTML_BYTES + 1))


if __name__ == "__main__":
    unittest.main()
