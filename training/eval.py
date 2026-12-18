"""Standalone local evaluation script for the 1-Model 3-Class helmet YOLO checkpoint."""
import argparse
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parent
DEFAULT_DATASET = ROOT / "dataset"
DEFAULT_WEIGHTS = ROOT / "runs" / "helmet_v10_3class_11s" / "weights" / "best.pt"


def select_eval_batch(device: str) -> tuple[int, str]:
    """Choose a safe evaluation batch size based on CUDA VRAM."""
    if str(device).lower() == "cpu":
        return 4, "CPU"
    try:
        import torch

        if not torch.cuda.is_available():
            return 4, "CPU (CUDA unavailable)"
        idx = int(str(device).split(",")[0])
        props = torch.cuda.get_device_properties(idx)
        vram_gb = props.total_memory / (1024**3)
        batch = 16 if vram_gb >= 20.0 else (8 if vram_gb >= 10.0 else 4)
        return batch, f"{props.name} ({vram_gb:.1f} GB VRAM)"
    except Exception:
        return 4, f"CUDA:{device}"


def resolve_dataset_yaml(dataset_path: Path, scratch_dir: Path) -> Path:
    """Resolve dataset directory or YAML into an absolute-path data.yaml for Ultralytics."""
    if dataset_path.is_file() and dataset_path.suffix.lower() in {".yaml", ".yml"}:
        src_yaml = dataset_path.resolve()
        dataset_root = src_yaml.parent
    else:
        dataset_root = dataset_path.resolve()
        src_yaml = dataset_root / "data.yaml"
        if not src_yaml.is_file():
            raise FileNotFoundError(f"Could not find data.yaml inside {dataset_root}")

    lines = src_yaml.read_text(encoding="utf-8").splitlines()
    out_lines = [f"path: {dataset_root.as_posix()}"] + [
        line for line in lines if not line.strip().startswith("path:")
    ]
    resolved_yaml = scratch_dir / "data_resolved.yaml"
    resolved_yaml.write_text("\n".join(out_lines) + "\n", encoding="utf-8")
    return resolved_yaml


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate 3-class helmet YOLO weights on val and/or test splits.")
    parser.add_argument("--weights", type=Path, default=DEFAULT_WEIGHTS, help="Path to best.pt checkpoint")
    parser.add_argument("--dataset", type=Path, default=DEFAULT_DATASET, help="Dataset folder or YAML path")
    parser.add_argument("--split", default="both", choices=("val", "test", "both"), help="Split(s) to evaluate")
    parser.add_argument("--imgsz", type=int, default=1024, help="Evaluation image size (default: 1024)")
    parser.add_argument("--batch", type=int, default=None, help="Batch size (default: auto by VRAM)")
    parser.add_argument("--device", default="0", help="CUDA device id or 'cpu' (default: 0)")
    parser.add_argument("--workers", type=int, default=2, help="DataLoader workers (default: 2)")
    args = parser.parse_args()

    if not args.weights.is_file():
        parser.error(f"Weights file not found: {args.weights}")

    auto_batch, gpu_desc = select_eval_batch(args.device)
    batch = args.batch if args.batch is not None else auto_batch
    splits = ("val", "test") if args.split == "both" else (args.split,)

    print(f"[v10 Eval] Device  : {gpu_desc}")
    print(f"[v10 Eval] Weights : {args.weights}")

    with TemporaryDirectory(prefix="helmet-v10-eval-") as scratch_dir:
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
                f"no_helmet AP50={m.box.ap50[0]:.4f}, helmet AP50={m.box.ap50[1]:.4f}, "
                f"bike_with_rider AP50={m.box.ap50[2]:.4f}"
            )


if __name__ == "__main__":
    main()
