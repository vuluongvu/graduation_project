from contextlib import asynccontextmanager
from threading import Lock
from pathlib import Path
import json
import shutil
import subprocess
from tempfile import TemporaryDirectory
from time import perf_counter

import cv2
import numpy as np
import torch
from fastapi import Depends, FastAPI, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse
from PIL import Image, ImageOps, UnidentifiedImageError
# Giữ hàm gốc trước khi Ultralytics thay Image.open để tự cài HEIF khi gặp file lỗi.
from PIL.Image import open as open_image

from training.predict import DEFAULT_WEIGHTS, HelmetDetector, annotate_frame

MAX_BYTES = 10 * 1024**2
MAX_VIDEO_BYTES = 100 * 1024**2
VIDEO_TIMEOUT_SECONDS = 270
MAX_PIXELS = 20_000_000
model_lock = Lock()


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Nạp model một lần khi khởi động, dùng lại cho mọi ảnh.
    if not DEFAULT_WEIGHTS.is_file():
        raise FileNotFoundError(f"Thiếu trọng số YOLO tại {DEFAULT_WEIGHTS}")
    device = "0" if torch.cuda.is_available() else "cpu"
    app.state.detector = HelmetDetector(device=device)
    yield


app = FastAPI(lifespan=lifespan, openapi_url=None)


def result_stats(detector, count, score_sum):
    checkpoint = detector.model.ckpt
    metrics = checkpoint.get("train_metrics") or {}
    stats = {
        "model": DEFAULT_WEIGHTS.parent.parent.name,
        "count": count,
        "confidence": score_sum / count if count else None,
    }
    if checkpoint.get("train_args", {}).get("split") == "val":
        keys = ["precision", "recall", "mAP50", "mAP50-95"]
        values = [metrics.get(f"metrics/{key}(B)") for key in keys]
        if all(isinstance(x, (float, int)) and 0 <= x <= 1 for x in values):
            stats["validation"] = dict(zip(keys, values))
    return json.dumps(stats, allow_nan=False)


def read_image(file: UploadFile) -> np.ndarray:
    if file.size and file.size > MAX_BYTES:
        raise HTTPException(413, "Ảnh vượt quá 10 MB")

    try:
        # Kiểm tra nội dung và kích thước trước khi giải mã toàn bộ ảnh.
        with open_image(file.file, formats=["JPEG", "PNG"]) as image:
            if image.width * image.height > MAX_PIXELS:
                raise HTTPException(413, "Ảnh vượt quá 20 triệu điểm ảnh")
            rgb = ImageOps.exif_transpose(image).convert("RGB")
            return cv2.cvtColor(np.asarray(rgb), cv2.COLOR_RGB2BGR)
    except Image.DecompressionBombError as exc:
        raise HTTPException(413, "Kích thước ảnh quá lớn") from exc
    except UnidentifiedImageError as exc:
        raise HTTPException(415, "Chỉ nhận ảnh JPEG hoặc PNG hợp lệ") from exc
    except (OSError, ValueError, SyntaxError) as exc:
        raise HTTPException(400, "Không giải mã được ảnh") from exc


@app.post("/predict/image")
def predict_image(request: Request, file: UploadFile) -> Response:
    # Mỗi lần xử lý một ảnh để tránh dùng chung predictor đồng thời.
    with model_lock:
        frame = read_image(file)
        heads, bikes = request.app.state.detector.predict_image(frame)
        result = annotate_frame(frame, heads, bikes, draw_bwrs=False)
        ok, jpeg = cv2.imencode(".jpg", result)
        if not ok:
            raise HTTPException(500, "Không mã hóa được ảnh kết quả")
        stats = result_stats(request.app.state.detector, len(heads), sum(float(h[1]) for h in heads))
        return Response(jpeg.tobytes(), media_type="image/jpeg", headers={"X-Result-Stats": stats})


def video_directory():
    # Giữ thư mục tạm đến khi FastAPI gửi xong video.
    with TemporaryDirectory() as directory:
        yield Path(directory)


def process_video(source: Path, output: Path, device: str):
    cap = cv2.VideoCapture(str(source), cv2.CAP_FFMPEG)
    try:
        fps = cap.get(cv2.CAP_PROP_FPS)
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        if not cap.isOpened() or not 0 < fps <= 1000 or min(width, height) <= 0:
            raise HTTPException(400, "Invalid MP4 video")
        if width * height > MAX_PIXELS:
            raise HTTPException(413, "Video resolution too large")

        stride = max(1, round(fps / 10))
        # Không dùng lại tracker và callback YOLO giữa các video.
        detector = HelmetDetector(device=device)
        command = [
            "ffmpeg", "-nostdin", "-loglevel", "error", "-f", "rawvideo",
            "-pix_fmt", "bgr24", "-s", f"{width}x{height}", "-r", str(fps / stride),
            "-i", "pipe:0", "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2",
            "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart", str(output),
        ]
        frames = processed = 0
        count = 0
        score_sum = 0.0
        inference = 0.0
        start = perf_counter()
        with subprocess.Popen(command, stdin=subprocess.PIPE) as encoder:
            while cap.grab():
                if perf_counter() - start > VIDEO_TIMEOUT_SECONDS:
                    raise HTTPException(504, "Video processing timed out")
                frames += 1
                if (frames - 1) % stride:
                    continue
                ok, frame = cap.retrieve()
                if not ok or frame.shape[:2] != (height, width):
                    raise HTTPException(400, "Cannot decode frame")
                t = perf_counter()
                heads, bikes = detector.predict_frame(frame, track=True)
                count += len(heads)
                score_sum += sum(float(h[1]) for h in heads)
                inference += perf_counter() - t
                result = annotate_frame(frame, heads, bikes, draw_bwrs=False)
                encoder.stdin.write(result.tobytes())
                processed += 1
        if not processed or frames < cap.get(cv2.CAP_PROP_FRAME_COUNT) - 1:
            raise HTTPException(400, "Empty or incomplete video")
        if encoder.returncode:
            raise HTTPException(500, "Cannot encode video")
        return {
            "X-Result-Stats": result_stats(detector, count, score_sum),
            "X-Total-Frames": str(processed),
            "X-Inference-Time-Ms": str(round(inference * 1000)),
            "X-Processing-Fps": str(processed / (perf_counter() - start)),
        }
    finally:
        cap.release()


@app.post("/predict/video")
def predict_video(request: Request, file: UploadFile, directory: Path = Depends(video_directory)):
    if file.size and file.size > MAX_VIDEO_BYTES:
        raise HTTPException(413, "Video exceeds 100 MiB")
    header = file.file.read(12)
    if file.content_type != "video/mp4" or header[4:8] != b"ftyp" or header[8:12] not in (
        b"isom", b"iso2", b"iso3", b"iso4", b"iso5", b"iso6", b"iso7", b"iso8",
        b"iso9", b"mp41", b"mp42", b"avc1", b"M4V ", b"MSNV", b"dash",
    ):
        raise HTTPException(415, "Expected MP4")
    source = directory / "input.mp4"
    output = directory / "output.mp4"
    with source.open("wb") as stream:
        stream.write(header)
        shutil.copyfileobj(file.file, stream)
    with model_lock:
        headers = process_video(source, output, request.app.state.detector.device)
    return FileResponse(output, media_type="video/mp4", headers=headers)
