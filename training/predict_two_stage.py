import argparse
from collections import defaultdict
from pathlib import Path

import cv2
import numpy as np
from ultralytics import YOLO

ROOT = Path(__file__).resolve().parent
DEFAULT_HELMET_PT = ROOT / "runs" / "helmet_v8_11s" / "weights" / "best.pt"
DEFAULT_MOTO_PT = ROOT / "yolo11s.pt"
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}
VIDEO_EXTS = {".mp4", ".avi", ".mov", ".mkv", ".webm"}


def deduplicate_boxes(
    dets: list[tuple[int, float, list[float], int | None]],
    iou_thr: float = 0.45,
    contain_thr: float = 0.65,
) -> list[tuple[int, float, list[float], int | None]]:
    """Suppress duplicate or nested detections across overlapping motorcycle crops."""
    dets.sort(key=lambda item: -item[1])
    kept: list[tuple[int, float, list[float], int | None]] = []
    for cand in dets:
        a = cand[2]
        area_a = max(1e-6, (a[2] - a[0]) * (a[3] - a[1]))
        duplicate = False
        for prev in kept:
            b = prev[2]
            ix1, iy1 = max(a[0], b[0]), max(a[1], b[1])
            ix2, iy2 = min(a[2], b[2]), min(a[3], b[3])
            if ix2 > ix1 and iy2 > iy1:
                inter = (ix2 - ix1) * (iy2 - iy1)
                area_b = max(1e-6, (b[2] - b[0]) * (b[3] - b[1]))
                iou = inter / (area_a + area_b - inter)
                contain = inter / min(area_a, area_b)
                if iou > iou_thr or contain > contain_thr:
                    duplicate = True
                    break
        if not duplicate:
            kept.append(cand)
    return kept


class TwoStageHelmetDetector:
    """Stage 1: COCO motorcycle localization -> Stage 2: Custom v8 helmet classifier."""

    def __init__(
        self,
        helmet_weights: str | Path = DEFAULT_HELMET_PT,
        moto_weights: str | Path = DEFAULT_MOTO_PT,
        device: str = "0",
        moto_imgsz: int = 960,
        helmet_imgsz: int = 384,
        conf_moto: float = 0.25,
        conf_helmet: float = 0.35,
        conf_no_helmet: float = 0.42,
        min_moto_height: int = 40,
    ) -> None:
        moto_path = Path(moto_weights)
        if len(moto_path.parts) == 1 and moto_path.suffix == ".pt":
            moto_path = ROOT / moto_path.name
        self.moto_model = YOLO(str(moto_path))
        self.helmet_model = YOLO(str(helmet_weights))
        self.device = device
        self.moto_imgsz = moto_imgsz
        self.helmet_imgsz = helmet_imgsz
        self.conf_moto = conf_moto
        self.conf_helmet = conf_helmet
        self.conf_no_helmet = conf_no_helmet
        self.min_moto_height = min_moto_height
        self._nh_streak: dict[int, int] = defaultdict(int)

    def predict_frame(
        self,
        frame_bgr: np.ndarray,
        track: bool = False,
        min_streak: int = 3,
    ) -> tuple[list[tuple[int, float, list[float], int | None]], list[tuple[list[float], int | None]]]:
        """Return (helmet_detections, motorcycle_boxes). Pedestrians without a motorcycle are ignored."""
        h_img, w_img = frame_bgr.shape[:2]

        if track:
            res_m = self.moto_model.track(
                frame_bgr,
                imgsz=self.moto_imgsz,
                conf=self.conf_moto,
                classes=[3],
                persist=True,
                tracker="bytetrack.yaml",
                device=self.device,
                verbose=False,
            )[0]
        else:
            res_m = self.moto_model.predict(
                frame_bgr,
                imgsz=self.moto_imgsz,
                conf=self.conf_moto,
                classes=[3],
                device=self.device,
                verbose=False,
            )[0]

        motos: list[tuple[list[float], int | None]] = []
        crops: list[np.ndarray] = []
        metas: list[tuple[int, int, float, float, float, float, float, float, int | None]] = []

        boxes = res_m.boxes
        ids = boxes.id.int().tolist() if (track and boxes is not None and boxes.id is not None) else [None] * len(boxes)

        for box, track_id in zip(boxes, ids):
            mx1, my1, mx2, my2 = box.xyxy[0].tolist()
            mw, mh = mx2 - mx1, my2 - my1
            if mh < self.min_moto_height or mw < 24:
                continue
            motos.append(([mx1, my1, mx2, my2], track_id))

            pad_x = max(0.50 * mw, 0.40 * mh)
            cx1 = max(0, int(mx1 - pad_x))
            cx2 = min(w_img, int(mx2 + pad_x))
            cy1 = max(0, int(my1 - 1.35 * mh))
            cy2 = min(h_img, int(my2 + 0.10 * mh))
            if (cx2 - cx1) < 20 or (cy2 - cy1) < 20:
                continue
            crops.append(frame_bgr[cy1:cy2, cx1:cx2])
            metas.append((cx1, cy1, mx1, my1, mx2, my2, mw, mh, track_id))

        raw_dets: list[tuple[int, float, list[float], int | None]] = []
        min_conf = min(self.conf_helmet, self.conf_no_helmet)
        seen_nh_tracks: set[int] = set()

        if crops:
            res_list = self.helmet_model.predict(
                crops,
                imgsz=self.helmet_imgsz,
                conf=min_conf,
                agnostic_nms=True,
                iou=0.45,
                device=self.device,
                verbose=False,
            )
            for res_h, (cx1, cy1, mx1, my1, mx2, my2, mw, mh, track_id) in zip(res_list, metas):
                for box in res_h.boxes:
                    cls = int(box.cls[0])
                    conf = float(box.conf[0])
                    if cls == 0 and conf < self.conf_no_helmet:
                        continue
                    if cls == 1 and conf < self.conf_helmet:
                        continue
                    bx1, by1, bx2, by2 = box.xyxy[0].tolist()
                    gx1, gy1, gx2, gy2 = bx1 + cx1, by1 + cy1, bx2 + cx1, by2 + cy1
                    hcx, hcy = (gx1 + gx2) / 2.0, (gy1 + gy2) / 2.0
                    # Enforce head lies over this motorcycle (blocks adjacent standing pedestrians)
                    if (mx1 - 0.25 * mw) <= hcx <= (mx2 + 0.25 * mw) and (my1 - 1.25 * mh) <= hcy <= (my2 - 0.10 * mh):
                        if cls == 0 and track_id is not None:
                            seen_nh_tracks.add(track_id)
                        raw_dets.append((cls, conf, [gx1, gy1, gx2, gy2], track_id))

        dets = deduplicate_boxes(raw_dets)

        if track and min_streak > 1:
            active_ids = {tid for _, tid in motos if tid is not None}
            for tid in list(self._nh_streak.keys()):
                if tid not in active_ids:
                    del self._nh_streak[tid]
            for tid in active_ids:
                if tid in seen_nh_tracks:
                    self._nh_streak[tid] += 1
                else:
                    self._nh_streak[tid] = max(0, self._nh_streak[tid] - 1)
            dets = [
                d for d in dets
                if not (d[0] == 0 and d[3] is not None and self._nh_streak[d[3]] < min_streak)
            ]

        return dets, motos


def annotate_frame(
    frame_bgr: np.ndarray,
    dets: list[tuple[int, float, list[float], int | None]],
    motos: list[tuple[list[float], int | None]],
    draw_motos: bool = True,
) -> np.ndarray:
    vis = frame_bgr.copy()
    if draw_motos:
        for (mx1, my1, mx2, my2), tid in motos:
            cv2.rectangle(vis, (int(mx1), int(my1)), (int(mx2), int(my2)), (255, 175, 50), 2)
            if tid is not None:
                cv2.putText(vis, f"moto#{tid}", (int(mx1), max(14, int(my1) - 4)), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 175, 50), 2)

    for cls, conf, (x1, y1, x2, y2), _ in dets:
        color = (40, 40, 235) if cls == 0 else (50, 220, 60)
        label = f"{'no_helmet' if cls == 0 else 'helmet'} {conf:.2f}"
        cv2.rectangle(vis, (int(x1), int(y1)), (int(x2), int(y2)), color, 2)
        cv2.putText(vis, label, (int(x1), max(16, int(y1) - 6)), cv2.FONT_HERSHEY_SIMPLEX, 0.55, color, 2)
    return vis


def main() -> None:
    parser = argparse.ArgumentParser(description="Two-stage motorcycle -> v8 helmet inference (0% pedestrian leaks).")
    parser.add_argument("--source", type=Path, required=True, help="Image file, image folder, or video file")
    parser.add_argument("--helmet-weights", type=Path, default=DEFAULT_HELMET_PT, help="Path to v8 best.pt")
    parser.add_argument("--moto-weights", type=Path, default=DEFAULT_MOTO_PT, help="Path to COCO yolo11s.pt")
    parser.add_argument("--out", type=Path, default=ROOT / "runs" / "predict_two_stage", help="Output folder")
    parser.add_argument("--device", default="0", help="CUDA device id or 'cpu' (default: 0)")
    parser.add_argument("--conf-moto", type=float, default=0.25)
    parser.add_argument("--conf-helmet", type=float, default=0.35)
    parser.add_argument("--conf-no-helmet", type=float, default=0.42)
    parser.add_argument("--min-streak", type=int, default=3, help="Consecutive video frames required for no_helmet alert")
    parser.add_argument("--no-moto-boxes", action="store_true", help="Hide blue motorcycle ROI boxes")
    args = parser.parse_args()

    if not args.helmet_weights.is_file():
        parser.error(f"Helmet weights not found: {args.helmet_weights}")
    if not args.source.exists():
        parser.error(f"Source not found: {args.source}")

    args.out.mkdir(parents=True, exist_ok=True)
    detector = TwoStageHelmetDetector(
        helmet_weights=args.helmet_weights,
        moto_weights=args.moto_weights,
        device=args.device,
        conf_moto=args.conf_moto,
        conf_helmet=args.conf_helmet,
        conf_no_helmet=args.conf_no_helmet,
    )

    if args.source.is_file() and args.source.suffix.lower() in VIDEO_EXTS:
        cap = cv2.VideoCapture(str(args.source))
        fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
        w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        out_vid = args.out / f"{args.source.stem}_two_stage.mp4"
        writer = cv2.VideoWriter(str(out_vid), cv2.VideoWriter_fourcc(*"mp4v"), fps, (w, h))
        frames = 0
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            dets, motos = detector.predict_frame(frame, track=True, min_streak=args.min_streak)
            writer.write(annotate_frame(frame, dets, motos, draw_motos=not args.no_moto_boxes))
            frames += 1
        cap.release()
        writer.release()
        print(f"Saved {frames} frames -> {out_vid}")
        return

    img_paths = [args.source] if args.source.is_file() else sorted(
        p for p in args.source.iterdir() if p.suffix.lower() in IMAGE_EXTS
    )
    for img_path in img_paths:
        frame = cv2.imread(str(img_path))
        if frame is None:
            continue
        dets, motos = detector.predict_frame(frame, track=False)
        nh = sum(1 for d in dets if d[0] == 0)
        hm = sum(1 for d in dets if d[0] == 1)
        out_img = args.out / img_path.name
        cv2.imwrite(str(out_img), annotate_frame(frame, dets, motos, draw_motos=not args.no_moto_boxes))
        print(f"{img_path.name}: motos={len(motos)}, no_helmet={nh}, helmet={hm} -> {out_img}")


if __name__ == "__main__":
    main()
