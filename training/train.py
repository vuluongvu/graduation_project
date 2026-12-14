import argparse
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parent
BASE_MODEL = "yolo11s.pt"
DEFAULT_DATASET = ROOT / "dataset"


def select_vram_config(device: str) -> tuple[int, int, int, str]:
    """Auto-select (imgsz, batch, workers, gpu_desc) matching v8 Colab recipe & local VRAM."""
    import torch

    if device.lower() == "cpu" or not torch.cuda.is_available():
        return 640, 4, 2, "CPU"

    dev_idx = int(device.split(",")[0]) if device.split(",")[0].isdigit() else 0
    gpu_name = torch.cuda.get_device_name(dev_idx)
    vram_gb = torch.cuda.get_device_properties(dev_idx).total_memory / (1024**3)
    desc = f"{gpu_name} ({vram_gb:.1f} GB VRAM)"

    if vram_gb >= 35:
        return 1280, 16, 4, desc
    if vram_gb >= 20:
        return 1024, 16, 4, desc
    if vram_gb >= 12:
        # Matches Google Colab Tesla T4 (15 GB) exact v8 training config
        return 960, 8, 4, desc
    if vram_gb >= 5.5:
        # RTX 3050 6 GB Laptop GPU: exact v8 imgsz=960 with half micro-batch
        # (Ultralytics nbs=64 automatically accumulates gradients to keep effective batch=64)
        return 960, 4, 2, desc
    return 640, 4, 2, desc


def _parse_simple_yaml(text: str) -> dict:
    """Parse flat YOLO data.yaml fields (path, train, val, test, names) using stdlib only."""
    cfg: dict = {}
    names: dict[int, str] = {}
    in_names = False
    for raw in text.splitlines():
        line = raw.split("#", 1)[0].rstrip()
        if not line.strip():
            continue
        if in_names and (raw.startswith(" ") or raw.startswith("\t")):
            if ":" in line:
                k, v = line.strip().split(":", 1)
                if k.strip().isdigit():
                    names[int(k.strip())] = v.strip().strip("'\"")
            continue
        in_names = False
        if ":" not in line:
            continue
        key, val = line.split(":", 1)
        key, val = key.strip(), val.strip()
        if key == "names":
            if val.startswith("[") and val.endswith("]"):
                items = [x.strip().strip("'\"") for x in val[1:-1].split(",") if x.strip()]
                names = {i: item for i, item in enumerate(items)}
            else:
                in_names = True
        elif key in {"path", "train", "val", "test"} and val:
            cfg[key] = val.strip("'\"")
    if names:
        cfg["names"] = names
    return cfg


def resolve_dataset_yaml(dataset: Path, scratch: Path) -> Path:
    """Resolve a dataset folder or YAML to a temp YAML with an absolute path."""
    if dataset.is_file() and dataset.suffix.lower() in {".yaml", ".yml"}:
        yaml_path = dataset.resolve()
        data_root = yaml_path.parent
    elif dataset.is_dir():
        data_root = dataset.resolve()
        yaml_path = None
        for name in ("data.yaml", "data.yml"):
            candidate = data_root / name
            if candidate.is_file():
                yaml_path = candidate
                break
    else:
        raise FileNotFoundError(f"Dataset path not found: {dataset}")

    cfg = _parse_simple_yaml(yaml_path.read_text(encoding="utf-8")) if yaml_path is not None else {}
    if "path" in cfg:
        raw_root = Path(str(cfg["path"]))
        data_root = raw_root.resolve() if raw_root.is_absolute() else (yaml_path.parent / raw_root).resolve()

    if not (data_root / "images" / "train").is_dir():
        raise FileNotFoundError(
            f"Expected YOLO structure under {data_root} (missing images/train). "
            "Extract helmet_dataset_clean_v8.zip into training/dataset/."
        )

    names = cfg.get("names", {0: "no_helmet", 1: "helmet"})
    lines = [
        f"path: {data_root.as_posix()}",
        f"train: {cfg.get('train', 'images/train')}",
        f"val: {cfg.get('val', 'images/val')}",
    ]
    if "test" in cfg or (data_root / "images" / "test").is_dir():
        lines.append(f"test: {cfg.get('test', 'images/test')}")
    lines.append("")
    lines.append("names:")
    for idx in sorted(names):
        lines.append(f"  {idx}: {names[idx]}")

    out_yaml = scratch / "data_resolved.yaml"
    out_yaml.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return out_yaml


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Train YOLO11s helmet detector using the exact clean-v8 recipe."
    )
    parser.add_argument(
        "--dataset",
        type=Path,
        default=DEFAULT_DATASET,
        help="Dataset folder or YAML path (default: training/dataset)",
    )
    parser.add_argument(
        "--model",
        default=BASE_MODEL,
        help=f"Base weights or checkpoint to train/resume from (default: {BASE_MODEL})",
    )
    parser.add_argument("--epochs", type=int, default=80, help="Total training epochs (default: 80)")
    parser.add_argument("--patience", type=int, default=20, help="EarlyStopping patience (default: 20)")
    parser.add_argument(
        "--imgsz",
        type=int,
        default=None,
        help="Input image size (default: auto-selected by GPU VRAM; 960 on RTX 3050 6GB / T4)",
    )
    parser.add_argument(
        "--batch",
        type=int,
        default=None,
        help="Micro-batch size (default: auto-selected by GPU VRAM; 4 on 6GB, 8 on T4 15GB)",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=None,
        help="DataLoader workers (default: auto; 2 on local Windows 6GB, 4 on T4+)",
    )
    parser.add_argument("--device", default="0", help="CUDA device id or 'cpu' (default: 0)")
    parser.add_argument(
        "--cache",
        default="disk",
        choices=("disk", "ram", "false"),
        help="Dataset cache mode (default: disk)",
    )
    parser.add_argument("--seed", type=int, default=42, help="Random seed (default: 42)")
    parser.add_argument(
        "--fraction",
        type=float,
        default=1.0,
        help="Fraction of training set to use (e.g. 0.05 for quick smoke test, default: 1.0)",
    )
    parser.add_argument(
        "--name",
        default="helmet_v8_11s_local",
        help="Run folder name under training/runs/ (default: helmet_v8_11s_local)",
    )
    parser.add_argument("--exist-ok", action="store_true", help="Overwrite existing run directory")
    parser.add_argument("--resume", action="store_true", help="Resume training from --model last.pt")
    parser.add_argument(
        "--no-eval",
        action="store_true",
        help="Skip post-training val/test evaluation on best.pt",
    )
    return parser


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()

    if args.epochs < 1:
        parser.error("--epochs must be at least 1")
    if not (0.0 < args.fraction <= 1.0):
        parser.error("--fraction must be in (0, 1]")

    auto_imgsz, auto_batch, auto_workers, gpu_desc = select_vram_config(args.device)
    imgsz = args.imgsz if args.imgsz is not None else auto_imgsz
    batch = args.batch if args.batch is not None else auto_batch
    workers = args.workers if args.workers is not None else auto_workers
    cache_arg: str | bool = False if args.cache == "false" else args.cache

    model_path = Path(args.model)
    if len(model_path.parts) == 1 and model_path.suffix == ".pt":
        model_ref = str(ROOT / model_path.name)
    else:
        model_ref = str(model_path)

    print(f"[v8 Train] Device : {gpu_desc}")
    print(f"[v8 Train] Model  : {model_ref}")
    print(f"[v8 Train] Config : imgsz={imgsz}, batch={batch}, workers={workers}, epochs={args.epochs}, patience={args.patience}")

    with TemporaryDirectory(prefix="helmet-v8-train-") as scratch_dir:
        try:
            data_yaml = resolve_dataset_yaml(args.dataset, Path(scratch_dir))
        except OSError as exc:
            parser.error(str(exc))

        from ultralytics import YOLO

        model = YOLO(model_ref)
        train_kwargs = dict(
            data=str(data_yaml),
            epochs=args.epochs,
            patience=args.patience,
            imgsz=imgsz,
            batch=batch,
            device=args.device,
            workers=workers,
            cache=cache_arg,
            optimizer="AdamW",
            lr0=0.0015,
            lrf=0.01,
            cos_lr=True,
            weight_decay=0.001,
            warmup_epochs=3.0,
            mosaic=1.0,
            close_mosaic=15,
            mixup=0.1,
            scale=0.6,
            fliplr=0.5,
            erasing=0.15,
            hsv_h=0.015,
            hsv_s=0.6,
            hsv_v=0.4,
            seed=args.seed,
            fraction=args.fraction,
            project=str(ROOT / "runs"),
            name=args.name,
            exist_ok=args.exist_ok,
            plots=True,
            resume=args.resume,
        )

        results = model.train(**train_kwargs)

        if not args.no_eval:
            save_dir = Path(results.save_dir) if hasattr(results, "save_dir") else (ROOT / "runs" / args.name)
            best_pt = save_dir / "weights" / "best.pt"
            if best_pt.is_file():
                best = YOLO(str(best_pt))
                for split in ("val", "test"):
                    print(f"\n=== {split.upper()} SET EVALUATION ({best_pt.name}) ===")
                    m = best.val(
                        data=str(data_yaml),
                        split=split,
                        imgsz=imgsz,
                        batch=batch,
                        device=args.device,
                        workers=workers,
                        plots=True,
                        project=str(ROOT / "runs"),
                        name=f"{save_dir.name}_{split}",
                        exist_ok=True,
                    )
                    print(
                        f"{split.upper():4s} -> mAP50={m.box.map50:.4f}, mAP50-95={m.box.map:.4f} | "
                        f"no_helmet AP50={m.box.ap50[0]:.4f}, helmet AP50={m.box.ap50[1]:.4f}"
                    )


if __name__ == "__main__":
    main()
