import unittest
import subprocess
import json
from unittest.mock import patch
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
                stats = json.loads(response.headers["x-result-stats"])
                self.assertIsNone(stats["confidence"])
                self.assertEqual(stats["count"], 0)
                with Image.open(BytesIO(response.content)) as result:
                    self.assertEqual(result.size, (320, 240))
                    self.assertIsNone(result.getbbox())

    def test_confidence_matches_drawn_boxes(self):
        data = BytesIO()
        Image.new("RGB", (320, 240)).save(data, "PNG")
        heads = [(0, 0.7, [10, 40, 60, 90], None), (1, 0.9, [80, 40, 130, 90], None)]
        with patch.object(app.state.detector, "predict_image", return_value=(heads, [])):
            stats = json.loads(self.upload(data.getvalue()).headers["x-result-stats"])
            self.assertEqual(stats["count"], 2)
            self.assertAlmostEqual(stats["confidence"], 0.8)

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

    def test_invalid_video(self):
        url = "/predict/video"
        self.assertEqual(self.client.post(url).status_code, 422)
        with patch("main.MAX_VIDEO_BYTES", 3):
            response = self.client.post(url, files={"file": ("a.mp4", b"abcd", "video/mp4")})
            self.assertEqual(response.status_code, 413)
        for data, status in [(b"fake", 415), (bytes(4) + b"ftypisom", 400)]:
            response = self.client.post(url, files={"file": ("a.mp4", data, "video/mp4")})
            self.assertEqual(response.status_code, status)

    def test_video(self):
        clip = subprocess.check_output([
            "ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "color=s=64x48:r=20:d=0.3",
            "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1",
        ])
        response = self.client.post("/predict/video", files={"file": ("test.mp4", clip, "video/mp4")})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["content-type"], "video/mp4")
        self.assertEqual(response.headers["x-total-frames"], "3")
        self.assertGreater(float(response.headers["x-processing-fps"]), 0)
        self.assertGreaterEqual(int(response.headers["x-inference-time-ms"]), 0)
        info = subprocess.check_output([
            "ffprobe", "-loglevel", "error", "-show_streams", "-of", "json", "pipe:0",
        ], input=response.content)
        stream = json.loads(info)["streams"][0]
        self.assertEqual(stream["codec_name"], "h264")
        self.assertEqual(stream["nb_frames"], "3")
