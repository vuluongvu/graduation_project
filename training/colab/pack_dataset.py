"""Build a portable Colab archive without caches or machine-specific paths."""
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "dataset"
OUTPUT = ROOT / "outputs" / "helmet_dataset_clean_v10_3class.zip"


def main():
    files = []
    for split in ("train", "val", "test"):
        images = sorted(p for p in (DATA / "images" / split).iterdir()
                        if p.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"})
        labels = sorted((DATA / "labels" / split).glob("*.txt"))
        if not images or sorted(p.stem for p in images) != sorted(p.stem for p in labels):
            raise ValueError(f"{split}: expected one .txt per image, empty for backgrounds")
        files.extend(images + labels)
        print(split, len(images))

    OUTPUT.parent.mkdir(exist_ok=True)
    tmp = OUTPUT.with_suffix(".zip.tmp")
    try:
        with ZipFile(tmp, "w") as archive:
            for path in files:
                archive.write(path, path.relative_to(DATA))
        tmp.replace(OUTPUT)
    finally:
        tmp.unlink(missing_ok=True)
    print(OUTPUT)


if __name__ == "__main__":
    main()
