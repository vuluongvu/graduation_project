# YOLO11s Helmet Detection Training (`clean_v8`)

Street-level (~65°) motorcycle helmet detection with Vietnamese half-shell helmet support (`0: no_helmet`, `1: helmet`), matching the exact `helmet_v8_11s` Colab training recipe and runnable directly on a local NVIDIA GPU (e.g., RTX 3050 6 GB Laptop).

## Directory Layout

- `training/dataset/` — Clean `v8` dataset (`2,507` images: `2,009` train / `265` val / `233` test; `data.yaml`, `images/`, `labels/`). Gitignored.
- `training/runs/helmet_v8_11s/` — Pre-trained Colab `v8` weights (`weights/best.pt`, Epoch 49: `VAL mAP50=0.887`, `TEST mAP50=0.934`) and training curves. Gitignored.
- `training/train.py` & `training/train.cmd` — Local training entrypoint using the exact `v8` hyperparameters (`YOLO11s`, `AdamW`, cosine LR, `close_mosaic=15`, auto-VRAM `imgsz`/`batch` scaling) + automatic `val`/`test` evaluation.
- `training/eval.py` — Standalone `val` / `test` evaluation script.
- `training/predict_two_stage.py` — Two-stage inference pipeline (`COCO yolo11s motorcycle -> expanded crop -> v8 helmet + ByteTrack`) that filters out pedestrians.
- `training/train_helmet_v8_colab.ipynb` — Google Colab notebook used to train `helmet_v8_11s`.

## Quick Start (PowerShell from repository root)

### 1. Environment setup (run once)

```powershell
.\training\setup.cmd
```

### 2. Full local training (exact `v8` recipe)

```powershell
.\training\train.cmd
```

`train.py` automatically selects a safe micro-batch for your GPU VRAM (e.g., `imgsz=960, batch=4, workers=2` on RTX 3050 6 GB; `imgsz=960, batch=8, workers=4` on Colab T4 15 GB) while Ultralytics `nbs=64` accumulates gradients to preserve the exact effective batch size of 64.

### 3. Fast 1-epoch smoke test on local GPU

```powershell
.\training\train.cmd --epochs 1 --fraction 0.05 --name smoke_check --exist-ok --no-eval
```

### 4. Evaluate `v8 best.pt` on `val` and `test`

```powershell
.\training\.venv\Scripts\python.exe .\training\eval.py
```

### 5. Run Two-Stage inference (image, folder, or video)

```powershell
.\training\.venv\Scripts\python.exe .\training\predict_two_stage.py --source path\to\image_or_video.mp4
```

## Reference `helmet_v8_11s` Metrics (Epoch 49 `best.pt`)

| Split | Precision | Recall | mAP50 | mAP50-95 | `no_helmet` AP50 | `helmet` AP50 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `val` (265 imgs) | 0.905 | 0.819 | **0.887** | **0.570** | 0.909 | 0.866 |
| `test` (233 imgs) | 0.921 | 0.891 | **0.934** | **0.616** | 0.909 | 0.960 |
