# YOLO11s trên Google Colab

## Huấn luyện

1. Tải `helmet_dataset_clean_v10_3class.zip` lên thư mục gốc My Drive.
2. Mở [notebook](colab/train_helmet_v10_colab.ipynb) trong [Colab](https://colab.research.google.com/), chọn GPU và chạy tất cả các ô.
3. Lấy `weights/best.pt` và `metrics.json` trong `MyDrive/helmet/runs/<RUN_NAME>/`.

Nếu bị ngắt giữa chừng, giữ nguyên tên lần chạy và đặt `RESUME=True` để tiếp tục từ `weights/last.pt`. Khi train mới, chọn `RUN_NAME` chưa tồn tại.

## Khi thay đổi dataset

Chạy từ gốc repo để tạo lại ZIP trong `training/outputs/`.

```powershell
.\training\.venv\Scripts\python.exe training/colab/pack_dataset.py
```

Trong `training/dataset/`, cả `images/` và `labels/` đều cần ba thư mục `train`, `val`, `test`. Mỗi ảnh có một nhãn .txt cùng tên, để trống cho ảnh nền. Thứ tự lớp là `0 no_helmet`, `1 helmet`, `2 bike_with_rider`.

## Chạy trên máy

Chạy `training/setup.cmd` một lần nếu chưa có môi trường Python. Model mặc định nằm tại `training/runs/helmet_v10_3class_11s/weights/best.pt`. Dùng `--weights` để chọn model khác.

```powershell
.\training\.venv\Scripts\python.exe training/predict.py --source training/dataset/images/test/ev_Image_00003.jpg --device cpu
.\training\.venv\Scripts\python.exe training/eval.py --device cpu
```
