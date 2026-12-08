# YOLO helmet training

Extract the ZIP at the repository root, next to backend/. The scripts go into
training/ and use the existing training/dataset/ folder. This setup expects
the four numbered labels from the Roboflow Helmet detection V1 export.

From the repository root in PowerShell:

    .\training\setup.cmd
    .\training\train.cmd

Setup creates a Python 3.13 environment and installs PyTorch CUDA 12.6 and
Ultralytics. The first training run downloads pretrained YOLO11n weights if
they are not already available. Pass --model with a local path to use a file
you already have. The default run checks one epoch, with outputs in training/runs/.

    .\training\train.cmd --epochs 40 --patience 8

Use validation scores from the unreviewed dataset as preliminary results.
