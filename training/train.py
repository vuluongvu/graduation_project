import argparse
import json
from pathlib import Path



ROOT = Path(__file__).resolve().parent


def dataset_config(dataset: Path, output: Path) -> Path:
    dataset = dataset.resolve()
    config = {"path": dataset.as_posix(), "names": ["0", "1", "2", "3"]}

    for key, folder in {"train": "train", "val": "valid", "test": "test"}.items():
        for kind in ("images", "labels"):
            directory = dataset / folder / kind
            if not directory.is_dir():
                raise FileNotFoundError(directory)
        config[key] = f"{folder}/images"

    output.mkdir(parents=True, exist_ok=True)
    path = output / "helmet_data.yaml"
    path.write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")
    return path


def main():
    parser = argparse.ArgumentParser(description="Train YOLO on the local Roboflow helmet dataset.")
    parser.add_argument("--dataset", type=Path, default=ROOT / "dataset")
    parser.add_argument("--model", default="yolo11n.pt")
    parser.add_argument("--epochs", type=int, default=1)
    parser.add_argument("--batch", type=int, default=8)
    parser.add_argument("--imgsz", type=int, default=512)
    parser.add_argument("--device", default="0")
    parser.add_argument("--patience", type=int, default=8)
    args = parser.parse_args()

    if args.epochs < 1:
        parser.error("--epochs must be at least 1")
    try:
        data = dataset_config(args.dataset, ROOT / "runs")
    except OSError as error:
        parser.error(f"Could not read the dataset configuration: {error}")

    from ultralytics import YOLO

    YOLO(args.model).train(
        data=str(data),
        epochs=args.epochs,
        imgsz=args.imgsz,
        batch=args.batch,
        device=args.device,
        patience=args.patience,
        workers=2,
        project=str(ROOT / "runs"),
        name=f"helmet_{args.epochs}epoch",
    )


if __name__ == "__main__":
    main()

