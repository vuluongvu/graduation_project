# YOLO helmet training

From the repository root in PowerShell:

    .\training\setup.cmd
    .\training\train.cmd --epochs 40 --imgsz 640 --batch 4 --patience 10

Run setup once to install PyTorch CUDA and Ultralytics in the local Python 3.13 environment.

The default dataset is training/dataset2. Extract the CCTV dataset so that
training/dataset2/data.yaml sits next to images/ and labels/. That YAML
defines class 0 as no_helmet and class 1 as helmet.

Pass --dataset with a folder or a YAML to use another dataset. For example:

    .\training\train.cmd --dataset .\training\dataset --epochs 1

The default model is YOLO11n. Use --model to load another weights file. Omit
--epochs for a one-epoch smoke check. Results are written to training/runs/.
