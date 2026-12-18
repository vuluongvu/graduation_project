from contextlib import asynccontextmanager
from threading import Lock

import cv2
import numpy as np
import torch
from fastapi import FastAPI, HTTPException, Request, Response, UploadFile
from PIL import Image, ImageOps, UnidentifiedImageError
# Giữ hàm gốc trước khi Ultralytics thay Image.open để tự cài HEIF khi gặp file lỗi.
from PIL.Image import open as open_image

from training.predict import DEFAULT_WEIGHTS, HelmetDetector, annotate_frame

MAX_BYTES = 10 * 1024**2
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
        return Response(jpeg.tobytes(), media_type="image/jpeg")
