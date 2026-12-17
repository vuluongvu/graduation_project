"""Standalone 1-Model 3-Class (no_helmet, helmet, bike_with_rider) helmet violation inference."""
import argparse
import time
from dataclasses import dataclass, field
from pathlib import Path

import cv2
import numpy as np
from ultralytics import YOLO

ROOT = Path(__file__).resolve().parent
DEFAULT_WEIGHTS = ROOT / "runs" / "helmet_v10_3class_11s" / "weights" / "best.pt"
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}


@dataclass
class TrackState:
    frames: int = 0
    min_x: float = float("inf")
    max_x: float = float("-inf")
    min_y: float = float("inf")
    max_y: float = float("-inf")
    nh_streak: int = 0
    max_nh_streak: int = 0
    solo_nh_frames: int = 0
    solo_hm_frames: int = 0
    co_both_frames: int = 0
    confirmed: bool = False
    best_nh_conf: float = 0.0
    best_evidence_box: list[float] = field(default_factory=list)

    def update_position(self, cx: float, cy: float) -> None:
        self.frames += 1
        self.min_x = min(self.min_x, cx)
        self.max_x = max(self.max_x, cx)
        self.min_y = min(self.min_y, cy)
        self.max_y = max(self.max_y, cy)

    @property
    def displacement(self) -> float:
        if self.frames < 2:
            return 0.0
        return float(np.hypot(self.max_x - self.min_x, self.max_y - self.min_y))

    @property
    def solo_nh_ratio(self) -> float:
        denom = self.solo_nh_frames + self.solo_hm_frames
        return self.solo_nh_frames / denom if denom > 0 else 0.0


def deduplicate_heads(
    dets: list[tuple[int, float, list[float]]],
    iou_thr: float = 0.45,
    contain_thr: float = 0.65,
) -> list[tuple[int, float, list[float]]]:
    """Suppress duplicate or conflicting (no_helmet vs helmet) detections on the same head."""
    dets.sort(key=lambda item: -item[1])
    kept: list[tuple[int, float, list[float]]] = []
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
                if (inter / (area_a + area_b - inter)) > iou_thr or (inter / min(area_a, area_b)) > contain_thr:
                    duplicate = True
                    break
        if not duplicate:
            kept.append(cand)
    return kept


def assign_heads_inside_bwr(
    heads: list[tuple[int, float, list[float]]],
    bwrs: list[tuple[list[float], int | None]],
) -> list[tuple[int, float, list[float], int | None]]:
    """Keep only heads whose center falls inside a detected bike_with_rider box (excludes pedestrians)."""
    assigned: list[tuple[int, float, list[float], int | None]] = []
    for cls, cf, hbox in heads:
        hcx = (hbox[0] + hbox[2]) / 2.0
        hcy = (hbox[1] + hbox[3]) / 2.0
        best_score = float("inf")
        best_tid: int | None = None
        matched = False
        for (bx1, by1, bx2, by2), tid in bwrs:
            bw, bh = bx2 - bx1, by2 - by1
            if bw <= 0 or bh <= 0:
                continue
            if not ((bx1 - 0.05 * bw) <= hcx <= (bx2 + 0.05 * bw)):
                continue
            if not ((by1 - 0.08 * bh) <= hcy <= (by1 + 0.65 * bh)):
                continue
            score = abs(hcx - (bx1 + bx2) / 2.0) / bw + 0.3 * abs(hcy - (by1 + 0.15 * bh)) / bh
            if score < best_score:
                best_score = score
                best_tid = tid
                matched = True
        if matched:
            assigned.append((cls, cf, hbox, best_tid))
    return assigned


class HelmetDetector:
    """Single-model 3-class helmet violation detector (`v10_strict` defaults)."""

    def __init__(
        self,
        weights: str | Path = DEFAULT_WEIGHTS,
        device: str = "0",
        imgsz: int = 1024,
        conf_bwr: float = 0.45,
        conf_nh: float = 0.50,
        conf_hm: float = 0.35,
        min_bwr_height: int = 40,
        min_bwr_width: int = 24,
        min_displacement: float = 95.0,
        solo_nh_ratio_thr: float = 0.75,
        co_2up_ratio_thr: float = 0.45,
    ) -> None:
        self.model = YOLO(str(weights))
        self.device = device
        self.imgsz = imgsz
        self.conf_bwr = conf_bwr
        self.conf_nh = conf_nh
        self.conf_hm = conf_hm
        self.min_bwr_height = min_bwr_height
        self.min_bwr_width = min_bwr_width
        self.min_displacement = min_displacement
        self.solo_nh_ratio_thr = solo_nh_ratio_thr
        self.co_2up_ratio_thr = co_2up_ratio_thr
        self.tracks: dict[int, TrackState] = {}

    def reset_tracks(self) -> None:
        self.tracks.clear()
        self.model.predictor = None

    def predict_image(
        self, frame_bgr: np.ndarray
    ) -> tuple[list[tuple[int, float, list[float], int | None]], list[tuple[list[float], int | None]]]:
        return self.predict_frame(frame_bgr, track=False)

    def predict_frame(
        self,
        frame_bgr: np.ndarray,
        track: bool = True,
        min_streak: int = 6,
    ) -> tuple[list[tuple[int, float, list[float], int | None]], list[tuple[list[float], int | None]]]:
        """Run one forward pass and return `(head_detections, bike_with_rider_boxes)`."""
        min_conf = min(self.conf_bwr, self.conf_nh, self.conf_hm)
        if track:
            res = self.model.track(
                frame_bgr,
                imgsz=self.imgsz,
                conf=min_conf,
                agnostic_nms=False,
                persist=True,
                tracker="bytetrack.yaml",
                device=self.device,
                verbose=False,
            )[0]
        else:
            res = self.model.predict(
                frame_bgr,
                imgsz=self.imgsz,
                conf=min_conf,
                agnostic_nms=False,
                device=self.device,
                verbose=False,
            )[0]

        raw_heads: list[tuple[int, float, list[float]]] = []
        bwrs: list[tuple[list[float], int | None]] = []
        boxes = res.boxes
        if boxes is not None:
            ids = boxes.id.int().tolist() if (track and boxes.id is not None) else [None] * len(boxes)
            for box, tid in zip(boxes, ids):
                cls = int(box.cls[0])
                cf = float(box.conf[0])
                xy = box.xyxy[0].tolist()
                if cls == 2:
                    if (
                        cf >= self.conf_bwr
                        and (xy[3] - xy[1]) >= self.min_bwr_height
                        and (xy[2] - xy[0]) >= self.min_bwr_width
                    ):
                        bwrs.append((xy, tid))
                        if track and tid is not None:
                            st = self.tracks.setdefault(tid, TrackState())
                            st.update_position((xy[0] + xy[2]) / 2.0, (xy[1] + xy[3]) / 2.0)
                elif cls == 0 and cf >= self.conf_nh:
                    raw_heads.append((0, cf, xy))
                elif cls == 1 and cf >= self.conf_hm:
                    raw_heads.append((1, cf, xy))

        dets = assign_heads_inside_bwr(deduplicate_heads(raw_heads), bwrs)

        if track:
            per_tid_nh: dict[int, tuple[float, list[float]]] = {}
            per_tid_hm: set[int] = set()
            for cls, cf, hbox, tid in dets:
                if tid is None:
                    continue
                if cls == 0:
                    if tid not in per_tid_nh or cf > per_tid_nh[tid][0]:
                        per_tid_nh[tid] = (cf, hbox)
                else:
                    per_tid_hm.add(tid)

            for _, tid in bwrs:
                if tid is None:
                    continue
                st = self.tracks[tid]
                has_nh = tid in per_tid_nh
                has_hm = tid in per_tid_hm

                if has_nh and has_hm:
                    st.co_both_frames += 1
                    st.nh_streak += 1
                elif has_nh:
                    st.solo_nh_frames += 1
                    st.nh_streak += 1
                elif has_hm:
                    st.solo_hm_frames += 1
                    st.nh_streak = max(0, st.nh_streak - 1)
                else:
                    st.nh_streak = max(0, st.nh_streak - 1)

                if st.nh_streak > st.max_nh_streak:
                    st.max_nh_streak = st.nh_streak
                if has_nh and per_tid_nh[tid][0] > st.best_nh_conf:
                    st.best_nh_conf, st.best_evidence_box = per_tid_nh[tid]

                co_ratio = st.co_both_frames / max(1, st.co_both_frames + st.solo_hm_frames)
                is_2up = (st.co_both_frames >= min_streak) and (co_ratio >= self.co_2up_ratio_thr)
                is_solo = (st.solo_nh_frames >= min_streak) and (st.solo_nh_ratio >= self.solo_nh_ratio_thr)
                st.confirmed = (
                    st.displacement >= self.min_displacement
                    and st.max_nh_streak >= min_streak
                    and (is_2up or is_solo)
                )

            dets = [
                d for d in dets
                if not (d[0] == 0 and d[3] is not None and not self.tracks[d[3]].confirmed)
            ]

        return dets, bwrs


def annotate_frame(
    frame_bgr: np.ndarray,
    dets: list[tuple[int, float, list[float], int | None]],
    bwrs: list[tuple[list[float], int | None]],
    draw_bwrs: bool = True,
) -> np.ndarray:
    """Draw cyan `bike_with_rider`, green `helmet`, and red `no_helmet` boxes onto frame."""
    vis = frame_bgr.copy()
    h_img = vis.shape[0]
    if draw_bwrs:
        for (bx1, by1, bx2, by2), tid in bwrs:
            cv2.rectangle(vis, (int(bx1), int(by1)), (int(bx2), int(by2)), (255, 220, 40), 2)
            if tid is not None:
                cv2.putText(
                    vis,
                    f"#{tid}",
                    (int(bx1), max(16, int(by1) - 4)),
                    cv2.FONT_HERSHEY_SIMPLEX,
                    0.5,
                    (255, 220, 40),
                    1,
                )
    for cls, cf, (x1, y1, x2, y2), _ in dets:
        color = (40, 40, 240) if cls == 0 else (50, 220, 60)
        label = f"{'no_helmet' if cls == 0 else 'helmet'} {cf:.2f}"
        cv2.rectangle(vis, (int(x1), int(y1)), (int(x2), int(y2)), color, 3 if cls == 0 else 2)
        ty = int(y1) - 6 if int(y1) >= 20 else min(h_img - 4, int(y2) + 16)
        cv2.putText(vis, label, (int(x1), ty), cv2.FONT_HERSHEY_SIMPLEX, 0.55, color, 2)
    return vis


def run_image_path(det: HelmetDetector, img_path: Path, out_dir: Path | None, show: bool) -> None:
    im = cv2.imread(str(img_path))
    if im is None:
        raise FileNotFoundError(f"Could not read image: {img_path}")
    dets, bwrs = det.predict_image(im)
    nh = sum(1 for c, *_ in dets if c == 0)
    hm = sum(1 for c, *_ in dets if c == 1)
    print(f"{img_path.name}: BWR={len(bwrs)}, no_helmet={nh}, helmet={hm}")
    if out_dir is not None or show:
        vis = annotate_frame(im, dets, bwrs)
        if out_dir is not None:
            out_dir.mkdir(parents=True, exist_ok=True)
            dst = out_dir / img_path.name
            cv2.imwrite(str(dst), vis)
            print(f"  Saved -> {dst}")
        if show:
            cv2.imshow("HelmetDetector v10", vis)
            cv2.waitKey(0)
            cv2.destroyAllWindows()


def run_video_or_stream(
    det: HelmetDetector, source: str | int, min_streak: int, out_path: Path | None, show: bool
) -> None:
    det.reset_tracks()
    cap = cv2.VideoCapture(source)
    if not cap.isOpened():
        raise RuntimeError(f"Could not open video source: {source}")

    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    stride = max(1, int(round(fps / 10.0))) if isinstance(source, str) else 1
    writer = None
    if out_path is not None:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        writer = cv2.VideoWriter(str(out_path), cv2.VideoWriter_fourcc(*"mp4v"), fps / stride, (w, h))

    times, frame_idx = [], 0
    try:
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            if frame_idx % stride != 0:
                frame_idx += 1
                continue
            frame_idx += 1

            t0 = time.perf_counter()
            dets, bwrs = det.predict_frame(frame, track=True, min_streak=min_streak)
            times.append(time.perf_counter() - t0)

            if writer is not None or show:
                vis = annotate_frame(frame, dets, bwrs)
                if writer is not None:
                    writer.write(vis)
                if show:
                    cv2.imshow("HelmetDetector v10", vis)
                    if cv2.waitKey(1) & 0xFF == 27:
                        break
    finally:
        cap.release()
        if writer is not None:
            writer.release()
        if show:
            cv2.destroyAllWindows()

    confirmed = [tid for tid, st in det.tracks.items() if st.confirmed]
    steady = times[3:] if len(times) > 5 else times
    avg_ms = 1000.0 * float(np.mean(steady)) if steady else 0.0
    fps_rt = 1000.0 / avg_ms if avg_ms > 0 else 0.0
    print(
        f"Processed {len(times)} frames @ {avg_ms:.1f} ms/frame ({fps_rt:.1f} FPS) | "
        f"Confirmed violations: {len(confirmed)} {confirmed}"
    )
    if out_path is not None:
        print(f"Saved -> {out_path}")


def main() -> None:
    parser = argparse.ArgumentParser(description="1-Model 3-Class Helmet Violation Inference (v10)")
    parser.add_argument("--source", required=True, help="Image path, folder, video path, or webcam index (e.g. 0)")
    parser.add_argument("--weights", type=Path, default=DEFAULT_WEIGHTS, help="Path to best.pt")
    parser.add_argument("--imgsz", type=int, default=1024, help="Inference image size (default: 1024)")
    parser.add_argument("--device", default="0", help="CUDA device id or 'cpu' (default: 0)")
    parser.add_argument("--conf-nh", type=float, default=0.50, help="Confidence threshold for no_helmet")
    parser.add_argument("--conf-hm", type=float, default=0.35, help="Confidence threshold for helmet")
    parser.add_argument("--conf-bwr", type=float, default=0.45, help="Confidence threshold for bike_with_rider")
    parser.add_argument("--min-streak", type=int, default=6, help="Min consecutive violation frames for video")
    parser.add_argument("--out", type=Path, default=ROOT / "outputs", help="Output folder (default: training/outputs)")
    parser.add_argument("--no-save", action="store_true", help="Do not write annotated images/videos to disk")
    parser.add_argument("--show", action="store_true", help="Display OpenCV preview window")
    args = parser.parse_args()

    if not args.weights.is_file():
        parser.error(f"Weights not found: {args.weights}")

    det = HelmetDetector(
        weights=args.weights,
        device=args.device,
        imgsz=args.imgsz,
        conf_bwr=args.conf_bwr,
        conf_nh=args.conf_nh,
        conf_hm=args.conf_hm,
    )

    out_base = None if args.no_save else args.out
    if args.source.isdigit():
        out_vid = None if out_base is None else out_base / f"webcam_{args.source}.mp4"
        run_video_or_stream(det, int(args.source), args.min_streak, out_vid, args.show)
        return

    src_path = Path(args.source)
    if not src_path.exists():
        parser.error(f"Source not found: {src_path}")

    if src_path.is_dir():
        imgs = sorted(p for p in src_path.iterdir() if p.suffix.lower() in IMAGE_EXTS)
        for p in imgs:
            run_image_path(det, p, out_base, args.show)
    elif src_path.suffix.lower() in IMAGE_EXTS:
        run_image_path(det, src_path, out_base, args.show)
    else:
        out_vid = None if out_base is None else out_base / f"{src_path.stem}_v10.mp4"
        run_video_or_stream(det, str(src_path), args.min_streak, out_vid, args.show)


if __name__ == "__main__":
    main()
