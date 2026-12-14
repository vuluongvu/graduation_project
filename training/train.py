import argparse
import json
from pathlib import Path
from tempfile import TemporaryDirectory


ROOT = Path(__file__).resolve().parent
BASE_MODEL = "yolo11n.pt"


def dataset_yaml(dataset: Path, scratch: Path) -> Path:
    if dataset.is_file() and dataset.suffix.lower() in {".yaml", ".yml"}:
        return dataset.resolve()
    if dataset.is_dir():
        for name in ("data.yaml", "data.yml"):
            config = dataset / name
            if config.is_file():
                return config.resolve()

        # The first Roboflow export can also be used after its YAML is removed.
        splits = {"train": "train", "val": "valid", "test": "test"}
        if all(
            (dataset / folder / kind).is_dir()
            for folder in splits.values()
            for kind in ("images", "labels")
        ):
            config = scratch / "data.yaml"
            config.write_text(
                json.dumps({
                    "path": dataset.resolve().as_posix(),
                    **{split: f"{folder}/images" for split, folder in splits.items()},
                    "names": ["0", "1", "2", "3"],
                }),
                encoding="utf-8",
            )
            return config

    raise FileNotFoundError(f"YOLO dataset YAML not found at {dataset}")


def main():
    parser = argparse.ArgumentParser(description="Train YOLO for helmet detection.")
    parser.add_argument(
        "--dataset", type=Path, default=ROOT / "dataset2",
        help="dataset folder or path to its YAML (default: training/dataset2)",
    )
    parser.add_argument("--model", default=BASE_MODEL)
    parser.add_argument("--epochs", type=int, default=1)
    parser.add_argument("--batch", type=int, default=8)
    parser.add_argument("--imgsz", type=int, default=512)
    parser.add_argument("--device", default="0")
    parser.add_argument("--patience", type=int, default=8)
    parser.add_argument("--workers", type=int, default=2)
    args = parser.parse_args()

    if args.epochs < 1:
        parser.error("--epochs must be at least 1")
    if args.workers < 0:
        parser.error("--workers must be non-negative")

    local_model = ROOT / BASE_MODEL
    model = str(local_model) if args.model == BASE_MODEL and local_model.is_file() else args.model
    with TemporaryDirectory(prefix="helmet-training-") as directory:
        try:
            data = dataset_yaml(args.dataset, Path(directory))
        except OSError as error:
            parser.error(str(error))

        from ultralytics import YOLO

        YOLO(model).train(
            data=str(data),
            epochs=args.epochs,
            imgsz=args.imgsz,
            batch=args.batch,
            device=args.device,
            patience=args.patience,
            workers=args.workers,
            project=str(ROOT / "runs"),
            name=f"helmet_{args.epochs}epoch",
        )


if __name__ == "__main__":
    main()
