"""Replay a local camera clip without saving its frames."""
import argparse
from pathlib import Path
import runpy

import cv2
import mediapipe as mp
import numpy as np

args = argparse.ArgumentParser()
args.add_argument("recording")
args.add_argument("--expect-closures", type=int)
options = args.parse_args()
root = Path(__file__).resolve().parent.parent
worker = runpy.run_path(str(root / "scripts" / "gaze-worker.py"))
detector = worker["EyeDetector"](root / "dist" / "gaze-pack" / "eye-state.onnx")

for hz in (6, 8, 10):
    camera = cv2.VideoCapture(options.recording)
    if not camera.isOpened():
        raise RuntimeError("Cannot open recording")
    fps = camera.get(cv2.CAP_PROP_FPS)
    if not fps:
        raise RuntimeError("Recording has no frame rate")
    phase, begin, gap, open_begin = "open", None, None, None
    closed = []
    lids = worker["Eyelids"]((.14, .23))
    with mp.solutions.face_mesh.FaceMesh(refine_landmarks=True) as mesh:
        index = -1
        while True:
            ok, frame = camera.read()
            if not ok:
                break
            index += 1
            if index % max(1, round(fps / hz)):
                continue
            now = index / fps
            h, w = frame.shape[:2]
            if w > 640:
                frame = cv2.resize(frame, (640, round(h * 640 / w)))
            h, w = frame.shape[:2]
            faces = mesh.process(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)).multi_face_landmarks
            eye = "noFace"
            if faces:
                points = np.array([(p.x, p.y) for p in faces[0].landmark])
                ratios = worker["eyelid_ratios"](points, w, h)
                yolo, _ = detector.observe(frame, points)
                eye, _ = lids.classify(ratios, yolo)
            if eye == "closed":
                begin = now if begin is None else begin
                gap, open_begin = now, None
                if phase != "closed" and now - begin >= .25:
                    closed.append([now, None])
                    phase = "closed"
            else:
                if eye == "unknown" and gap is not None and now - gap <= .45:
                    continue
                begin = None
                if eye == "open":
                    open_begin = now if open_begin is None else open_begin
                    if phase == "closed" and now - open_begin < .25:
                        continue
                else:
                    open_begin = None
                if phase == "closed":
                    closed[-1][1] = now
                phase = "open"
    camera.release()
    print(f"{hz} Hz: " + ", ".join(f"{start:.2f}s–{end:.2f}s" if end is not None else f"{start:.2f}s–end" for start, end in closed))
    if options.expect_closures is not None and (len(closed) != options.expect_closures or any(end is None for _, end in closed)):
        raise AssertionError(f"Unexpected confirmed closure sequence at {hz} Hz: {closed}")
