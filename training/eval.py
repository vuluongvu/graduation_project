import argparse
from pathlib import Path
from tempfile import TemporaryDirectory

from train import DEFAULT_DATASET, ROOT, resolve_dataset_yaml, select_vram_config

DEFAULT_WEIGHTS = ROOT / "runs" / "helmet_v8_11s" / "weights" / "best.pt"


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate a trained helmet YOLO model on val and/or test splits.")
    parser.add_argument("--weights", type=Path, default=DEFAULT_WEIGHTS, help="Path to best.pt checkpoint")
    parser.add_argument("--dataset", type=Path, default=DEFAULT_DATASET, help="Dataset folder or YAML path")
    parser.add_argument("--split", default="both", choices=("val", "test", "both"), help="Split(s) to evaluate")
    parser.add_argument("--imgsz", type=int, default=960, help="Evaluation image size (default: 960)")
    parser.add_argument("--batch", type=int, default=None, help="Batch size (default: auto by VRAM)")
    parser.add_argument("--device", default="0", help="CUDA device id or 'cpu' (default: 0)")
    parser.add_argument("--workers", type=int, default=2, help="DataLoader workers (default: 2)")
    args = parser.parse_args()

    if not args.weights.is_file():
        parser.error(f"Weights file not found: {args.weights}")

    _, auto_batch, _, gpu_desc = select_vram_config(args.device)
    batch = args.batch if args.batch is not None else auto_batch
    splits = ("val", "test") if args.split == "both" else (args.split,)

    print(f"[v8 Eval] Device  : {gpu_desc}")
    print(f"[v8 Eval] Weights : {args.weights}")

    with TemporaryDirectory(prefix="helmet-v8-eval-") as scratch_dir:
        data_yaml = resolve_dataset_yaml(args.dataset, Path(scratch_dir))
        from ultralytics import YOLO

        model = YOLO(str(args.weights))
        for split in splits:
            print(f"\n=== {split.upper()} SET EVALUATION ===")
            m = model.val(
                data=str(data_yaml),
                split=split,
                imgsz=args.imgsz,
                batch=batch,
                device=args.device,
                workers=args.workers,
                plots=False,
            )
            print(
                f"{split.upper():4s} -> P={m.box.mp:.4f}, R={m.box.mr:.4f}, "
                f"mAP50={m.box.map50:.4f}, mAP50-95={m.box.map:.4f} | "
                f"no_helmet AP50={m.box.ap50[0]:.4f}, helmet AP50={m.box.ap50[1]:.4f}"
            )


if __name__ == "__main__":
    main()
