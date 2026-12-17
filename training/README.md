# Helmet Violation Detection (`v10_3class` — Single YOLO11s Model)

Minimal, single-model 3-class helmet violation detector (`0: no_helmet`, `1: helmet`, `2: bike_with_rider`).  
Training is performed on **Google Colab** (`train_helmet_v10_colab.ipynb`); this branch contains only **local inference**, **evaluation**, and the **Colab notebook** (no local training scripts).

## Directory Layout

- `training/train_helmet_v10_colab.ipynb` — Google Colab training notebook (`YOLO11s`, `1024px`, `AdamW`, cosine LR, `80 epochs`, Drive backup).
- `training/predict.py` — Standalone 1-model inference module & CLI (`HelmetDetector`, image / folder / video / webcam + ByteTrack violation confirmation). Pedestrians and empty parked motorcycles are filtered out using the `bike_with_rider` class.
- `training/eval.py` — Standalone `val` / `test` evaluation script (`1024px`, 3-class metrics).
- `training/setup.cmd` — Creates `training/.venv` and installs PyTorch CUDA + Ultralytics.
- `training/dataset/` — Clean `v10_3class` dataset (`1,707` images: `1,240 train / 234 val / 233 test`). **Gitignored**.
- `training/runs/helmet_v10_3class_11s/` — Trained Colab `best.pt` weights (`18.3 MB`). **Gitignored**.
- `training/outputs/` — Saved inference renders (`predict.py`). **Gitignored**.

## Quick Start (PowerShell from repository root)

### 1. Environment setup (run once)

```powershell
.\training\setup.cmd
```

### 2. Run 1-model inference (image, folder, video, or webcam)

```powershell
# Image or folder (saves annotated output under training/outputs/)
.\training\.venv\Scripts\python.exe .\training\predict.py --source path\to\image_or_folder

# Video file with ByteTrack confirmation (`--no-save` to only print stats)
.\training\.venv\Scripts\python.exe .\training\predict.py --source path\to\video.mp4

# Webcam stream
.\training\.venv\Scripts\python.exe .\training\predict.py --source 0 --show
```

### 3. Evaluate `best.pt` on `val` and `test`

```powershell
.\training\.venv\Scripts\python.exe .\training\eval.py
```

## Reference `helmet_v10_3class_11s` Metrics (Colab L4, `1024px`, Epoch 71 `best.pt`)

| Split | Precision | Recall | mAP50 | mAP50-95 | `no_helmet` AP50 | `helmet` AP50 | `bike_with_rider` AP50 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `val` (234 imgs) | 0.904 | 0.894 | **0.923** | **0.696** | 0.916 | 0.894 | 0.959 |
| `test` (233 imgs) | 0.885 | 0.893 | **0.914** | **0.662** | 0.875 | 0.924 | 0.945 |

- **Unseen `cam2` dusk field test (`v10_strict` defaults)**: `4/5 = 80.0%` Precision (`3` unique bare-headed motorcycles), **`0` helmet false positives**, **`0` pedestrian false positives**, **`36.6 FPS`** on single `best.pt`.
- **Extra VN stress videos (`midday_dry`, `night_glare`, `morning_cam3` — `3,723` frames)**: **`0` false violation alerts** (`28.8–40.3 FPS`).
