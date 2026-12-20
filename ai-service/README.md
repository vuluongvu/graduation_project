# Nhận diện mũ bảo hiểm trên ảnh và video

Chạy các lệnh PowerShell từ thư mục gốc của repo. Chọn một trong hai cách
khởi động dưới đây. Cả hai đều cần trọng số tại
`training/runs/helmet_v11_3class_11s/weights/best.pt`.

## Chạy bằng Docker với GPU NVIDIA

Dùng Docker Desktop ở chế độ Linux containers với GPU NVIDIA và Docker
Compose hỗ trợ `gpus: all`. Lần đầu cần tải image Ultralytics khoảng 3,6 GB.
Không cần bật NestJS hay MySQL.

```powershell
docker compose -f ai-service/compose.yaml up -d --build
docker compose -f ai-service/compose.yaml logs -f ai
```

Khi thấy `Application startup complete`, nhấn Ctrl+C để thoát xem log.
API chỉ mở trên `127.0.0.1:8000`. Compose gắn `training/predict.py` và
`best.pt` ở chế độ chỉ đọc. Sau khi đổi hai file này, khởi động lại
container. Khi đổi code trong `ai-service`, chạy lại lệnh build ở trên.

### Chạy cùng worker NestJS

Khởi động AI trước để tạo mạng `ai-service_default`. Đợi FastAPI sẵn sàng
rồi chạy lệnh sau từ gốc repo với MySQL đã có bảng `detections`.

```powershell
docker compose -f backend/compose.yaml up -d --build
```

NestJS gọi `http://ai:8000` trong Docker. Khi chạy NestJS trực tiếp trên máy,
`AI_SERVICE_URL` mặc định là `http://127.0.0.1:8000`. Chỉ chạy một backend
cho mỗi database vì lúc khởi động worker nhận lại các tác vụ PROCESSING.
Worker cũng nhận ảnh và video PENDING đã có từ trước, theo thứ tự tạo.

Gửi `POST /api/v1/detections` tới NestJS ở cổng 3001 với Bearer JWT và
multipart `file`. Dùng cùng JWT để gọi `GET /api/v1/detections/:id`.
Khi trạng thái là COMPLETED, `GET /api/v1/detections/:id/download` trả
JPEG hoặc MP4. Kết quả chưa sẵn sàng trả 409, sai chủ sở hữu trả 404.

```sql
SELECT id, status, outputKey, processingTimeMs, totalFrames, processingFps, errorMessage
FROM detections ORDER BY id DESC LIMIT 5;
```

NestJS ghi kết quả vào file tạm, kiểm tra định dạng và giải mã khung hình đầu
trước khi đổi tên. Worker chờ tối đa 60 giây cho ảnh và 290 giây cho video.
Khi lỗi, worker giữ bản gốc và đánh dấu FAILED. Tác vụ FAILED không tự chạy lại.

```powershell
# Kiểm tra GPU và chạy test khi container đang hoạt động
docker compose -f ai-service/compose.yaml exec ai python -c "import torch; print(torch.cuda.get_device_name(0))"
docker compose -f ai-service/compose.yaml exec ai python -m unittest -v

# Dừng dịch vụ sau khi thử xong
docker compose -f ai-service/compose.yaml down
```

## Chạy bằng Python trên máy

Dùng môi trường Python của phần training để tận dụng PyTorch đã cài.
Nếu chưa có môi trường, xem `training/README.md`. Video cần FFmpeg có
`libx264` trong PATH. Test còn dùng FFprobe. Image Docker đã có cả hai.

```powershell
.\training\.venv\Scripts\python.exe -m pip install -r ai-service/requirements.txt
.\training\.venv\Scripts\python.exe -m uvicorn main:app --app-dir ai-service
```

## Thử gửi ảnh

Mở PowerShell tại thư mục gốc để thử với một ảnh JPEG hoặc PNG.
Thay `anh.jpg` bằng đường dẫn ảnh của bạn và chọn tên đầu ra chưa dùng.

```powershell
curl.exe --fail-with-body -F "file=@anh.jpg" http://127.0.0.1:8000/predict/image --output ket-qua.jpg
```

## Thử gửi video trực tiếp

```powershell
curl.exe --fail -F "file=@clip.mp4;type=video/mp4" http://127.0.0.1:8000/predict/video --output ket-qua.mp4
```

Nhận một MP4 đến 100 MiB và 20 triệu điểm ảnh mỗi khung hình. Mỗi video
dùng tracker ByteTrack riêng. Lấy mẫu theo bước `max(1, round(fps / 10))`
giống script huấn luyện. FFmpeg xuất H.264 không âm thanh. API kiểm tra
mốc 270 giây trong vòng lặp xử lý và trả 504 khi vượt thời gian.

Ba header `X-Total-Frames`, `X-Inference-Time-Ms` và `X-Processing-Fps`
cho biết số khung đã xử lý, tổng thời gian gọi predict_frame và tốc độ
xử lý thực tế. Tốc độ này khác tốc độ phát của video.

## Cách xử lý ảnh

1. Khi khởi động, FastAPI nạp `HelmetDetector` một lần. Dùng GPU số 0 nếu có CUDA, nếu không thì dùng CPU.
2. `POST /predict/image` nhận trường `file` dạng multipart. Pillow đọc nội dung ảnh và xoay theo thông tin EXIF. OpenCV dùng thứ tự màu BGR nên cần đổi từ RGB sang BGR.
3. `predict_image` trong `training/predict.py` lọc dự đoán trùng và ghép đầu với xe. Các ngưỡng giữ nguyên theo model hiện tại. Mỗi tiến trình xử lý lần lượt từng ảnh.
4. `annotate_frame` vẽ khung đỏ cho dự đoán không đội mũ, xanh lá cho dự đoán có mũ. API trả JPEG kể cả khi không có khung. Đây là dự đoán của model, không phải kết luận vi phạm.

| HTTP | Ý nghĩa |
| --- | --- |
| 200 | Nội dung phản hồi là ảnh JPEG |
| 400 | Dữ liệu ảnh bị hỏng khi giải mã |
| 413 | File vượt 10 MiB hoặc ảnh vượt 20 triệu điểm ảnh |
| 415 | File rỗng hoặc không nhận diện được JPEG/PNG |
| 422 | Thiếu trường file |

Đây là API nội bộ, chưa có xác thực. Chỉ chạy local hoặc trong mạng riêng.
Giới hạn dung lượng được kiểm tra sau khi FastAPI nhận multipart. NestJS
cần chặn file quá lớn từ lúc nhận upload. FastAPI không lưu kết quả hay sửa MySQL.

## Kiểm thử

Test dùng model thật và cần `httpx` (đã có trong môi trường training hiện tại).

```powershell
.\training\.venv\Scripts\python.exe -m unittest discover -s ai-service -v
```
