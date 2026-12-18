import unittest
from io import BytesIO

from fastapi.testclient import TestClient
from PIL import Image

from main import MAX_BYTES, app


class ImageApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = cls.enterClassContext(TestClient(app))

    def upload(self, data):
        return self.client.post("/predict/image", files={"file": ("test.jpg", data)})

    def test_blank_image_returns_jpeg_without_boxes(self):
        for fmt in ("JPEG", "PNG"):
            with self.subTest(fmt=fmt):
                data = BytesIO()
                Image.new("RGB", (320, 240)).save(data, fmt)
                response = self.upload(data.getvalue())
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.headers["content-type"], "image/jpeg")
                with Image.open(BytesIO(response.content)) as result:
                    self.assertEqual(result.size, (320, 240))
                    self.assertIsNone(result.getbbox())

    def test_missing_file(self):
        self.assertEqual(self.client.post("/predict/image").status_code, 422)

    def test_invalid_image(self):
        for data in (b"", b"fake jpg"):
            self.assertEqual(self.upload(data).status_code, 415)

    def test_too_many_bytes(self):
        self.assertEqual(self.upload(bytes(MAX_BYTES + 1)).status_code, 413)

    def test_too_many_pixels(self):
        data = BytesIO()
        Image.new("1", (5000, 4001)).save(data, "PNG")
        self.assertEqual(self.upload(data.getvalue()).status_code, 413)
