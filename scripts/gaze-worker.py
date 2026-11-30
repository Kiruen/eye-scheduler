import argparse
import base64
import json
import os
from pathlib import Path
from queue import Empty, SimpleQueue
import sys
from threading import Thread
import time

import cv2
import mediapipe as mp
import numpy as np
import onnxruntime as ort


class EyeDetector:
    SIZE = 512

    def __init__(self, path, confidence=0.50):
        self.confidence = confidence
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        self.session = ort.InferenceSession(
            str(path), sess_options=options, providers=["CPUExecutionProvider"]
        )
        self.input_name = self.session.get_inputs()[0].name

    def observe(self, frame, points):
        height, width = frame.shape[:2]
        pixel = points * [width, height]
        low, high = pixel.min(axis=0), pixel.max(axis=0)
        margin = (high - low) * 0.12
        x1, y1 = np.floor(np.maximum(low - margin, 0)).astype(int)
        x2, y2 = np.ceil(np.minimum(high + margin, [width, height])).astype(int)
        if min(x2 - x1, y2 - y1) < 48:
            return "unknown", None
        crop = frame[y1:y2, x1:x2]
        scale = self.SIZE / max(crop.shape[:2])
        resized = cv2.resize(crop, None, fx=scale, fy=scale)
        rh, rw = resized.shape[:2]
        left, top = (self.SIZE - rw) // 2, (self.SIZE - rh) // 2
        canvas = np.full((self.SIZE, self.SIZE, 3), 114, np.uint8)
        canvas[top:top + rh, left:left + rw] = resized
        tensor = np.ascontiguousarray(canvas[:, :, ::-1].transpose(2, 0, 1)[None], dtype=np.float32)
        tensor /= 255
        rows = self.infer(tensor)[0].T
        if rows.shape[1] != 6:
            raise ValueError("YOLO output must contain boxes and two class scores")
        scores = rows[:, 4:].max(axis=1)
        rows = rows[scores >= self.confidence]
        if not len(rows):
            return "unknown", None

        # Associate eye detections with the two eye landmarks, excluding other faces.
        eyes = np.asarray([(pixel[33] + pixel[133]) / 2, (pixel[362] + pixel[263]) / 2])
        eyes = (eyes - [x1, y1]) * scale + [left, top]
        indices = []
        for eye in eyes:
            offsets = np.abs(rows[:, :2] - eye)
            inside = np.all(offsets <= rows[:, 2:4] * 0.65, axis=1)
            if not inside.any():
                return "unknown", None
            indices.append(int(np.argmax(np.where(inside, rows[:, 4:].max(axis=1), -1))))
        if indices[0] == indices[1]:
            return "unknown", None
        eye_scores = rows[indices, 4:]
        labels = eye_scores.argmax(axis=1)
        if labels[0] != labels[1]:
            return "unknown", None
        state = "open" if labels[0] == 1 else "closed"
        return state, float(eye_scores.max(axis=1).min())

    def infer(self, tensor):
        return self.session.run(None, {self.input_name: tensor})[0]


# Landmarks describe lid geometry even when the YOLO model finds no boxes.
EYE_IDS = [(33, 133, 160, 144, 158, 153), (362, 263, 385, 380, 387, 373)]


def eyelid_ratios(points, width, height):
    widths, ratios = [], []
    for indices in EYE_IDS:
        a, b, c, d, e, f = points[list(indices)] * [width, height]
        horizontal = np.linalg.norm(a - b)
        if not np.isfinite(horizontal) or horizontal < 12:
            return None
        widths.append(horizontal)
        ratios.append((np.linalg.norm(c - d) + np.linalg.norm(e - f)) / (2 * horizontal))
    if not np.isfinite(ratios).all() or min(widths) < 0.60 * max(widths):
        return None
    return np.asarray(ratios)


class Eyelids:
    def __init__(self, thresholds):
        self.closed_max, self.open_min = thresholds
        self.open_samples = []
        self.closed = False

    def classify(self, ratios, yolo="unknown"):
        limit = np.full(2, self.closed_max)
        if len(self.open_samples) >= 3:
            baseline = np.median(self.open_samples, axis=0)
            limit = np.maximum(limit, np.minimum(baseline * 0.68, 0.24))
        if ratios is None:
            self.closed = yolo == "closed"
            return yolo, limit
        bilateral = np.all(ratios >= 0.005)
        relative = ratios / baseline if len(self.open_samples) >= 3 else None
        partly_closed = relative is not None and np.max(relative) <= 0.81 and np.mean(relative) <= 0.74
        asymmetric = relative is not None and np.max(relative) <= 0.86 and np.min(relative) <= 0.62 and np.mean(relative) <= 0.76
        held_closed = self.closed and relative is not None and np.max(relative) <= 0.85 and np.mean(relative) <= 0.79
        if bilateral and (np.all(ratios <= limit) or partly_closed or asymmetric or held_closed):
            self.closed = True
            return "closed", limit
        if np.all(ratios >= self.open_min) and np.all(ratios <= 0.55) and yolo != "closed":
            self.open_samples = (self.open_samples + [ratios])[-21:]
            self.closed = False
            return "open", limit
        self.closed = yolo == "closed"
        return yolo, limit


def landmark_eye_state(points, width, height, thresholds=(0.14, 0.23)):
    return Eyelids(thresholds).classify(eyelid_ratios(points, width, height))[0]


def observe_eyes(detector, frame, points, thresholds=(0.14, 0.23)):
    if points is None:
        return "unknown", None, "noFace"
    eye, confidence = detector.observe(frame, points)
    if eye != "unknown":
        return eye, confidence, "yolo"
    eye = landmark_eye_state(points, frame.shape[1], frame.shape[0], thresholds)
    return eye, None, "landmarks" if eye != "unknown" else "uncertain"


def gaze_features(points):
    # Project each iris onto the eye's axes, measured in units of eye width.
    offsets = []
    for first, second, iris in [(33, 133, 468), (362, 263, 473)]:
        axis = points[second] - points[first]
        width = np.linalg.norm(axis)
        if width < 0.02:
            return None
        axis /= width
        delta = points[iris] - (points[first] + points[second]) / 2
        offsets.append([delta @ axis / width, delta @ [-axis[1], axis[0]] / width])
    center = (points[468] + points[473]) / 2
    distance = np.linalg.norm(points[468] - points[473])
    if distance < 0.05:
        return None
    head = (points[1] - center) / distance
    return np.asarray([*np.mean(offsets, axis=0), *head], dtype=float)


class GazeSession:
    def __init__(self):
        self.baseline = None
        self.samples = []
        self.deadline = None
        self.current = self.total = 0.0
        self.last_time = None
        self.was_screen = False

    def calibrate(self, now):
        self.baseline = None
        self.deadline = now + 3.0
        self.samples.clear()
        self.current = 0.0
        self.was_screen = False

    def update(self, eye, features, confidence, now):
        error = None
        if self.deadline is not None:
            if features is not None:
                self.samples.append(features)
            if now >= self.deadline:
                if len(self.samples) >= 5:
                    self.baseline = np.median(self.samples, axis=0)
                else:
                    error = "校准需要稳定、清晰的双眼检测，请正对屏幕重试。"
                self.deadline = None
                self.samples.clear()

        gaze = "unknown"
        if eye == "closed":
            gaze = "away"
        elif features is not None and self.baseline is not None:
            delta = abs(features - self.baseline)
            if np.all(delta <= [0.15, 0.10, 0.28, 0.24]):
                gaze = "screen"
            elif np.any(delta > [0.20, 0.14, 0.37, 0.32]):
                gaze = "away"

        interval = 0 if self.last_time is None else now - self.last_time
        if gaze == "screen" and self.was_screen and interval <= 0.75:
            self.current += interval
            self.total += interval
        else:
            self.current = 0.0
        self.was_screen = gaze == "screen"
        self.last_time = now
        return {
            "eyeState": eye, "gazeState": gaze, "confidence": confidence,
            "calibrating": self.deadline is not None, "calibrated": self.baseline is not None,
            "currentMs": round(self.current * 1000), "totalMs": round(self.total * 1000),
        }, error


def send(data):
    print(json.dumps(data, ensure_ascii=False), flush=True)


def synthetic_test(detector, mesh):
    started = time.monotonic()
    mesh.reset()
    blank = np.zeros((1, 3, detector.SIZE, detector.SIZE), dtype=np.float32)
    output = detector.infer(blank)
    if output.shape != (1, 6, 5376) or not np.isfinite(output).all():
        raise ValueError("YOLO 测试输出的形状或数值不符合预期。")
    result = mesh.process(np.zeros((240, 320, 3), np.uint8))
    if result.multi_face_landmarks or float(output[0, 4:].max()) >= 0.50:
        raise ValueError("空白帧检测到眼睛或人脸。")
    send({"elapsedMs": round((time.monotonic() - started) * 1000),
          "anchors": output.shape[-1], "eyeState": "unknown"})


def encode_preview(frame, points):
    height, width = frame.shape[:2]
    preview = cv2.resize(frame, (320, max(1, round(320 * height / width))))
    if points is not None:
        for outer, inner in [(33, 133), (362, 263)]:
            center = (points[outer] + points[inner]) / 2
            center = tuple(np.round(center * [preview.shape[1], preview.shape[0]]).astype(int))
            cv2.circle(preview, center, 5, (95, 211, 131), 2, cv2.LINE_AA)
    ok, image = cv2.imencode(".jpg", preview, [cv2.IMWRITE_JPEG_QUALITY, 68])
    if ok:
        return base64.b64encode(image).decode("ascii")
    return None


def capture(commands, detector, mesh, camera_index, confidence, sample_hz, preview, directshow_only, lid_thresholds=(0.14, 0.23)):
    mesh.reset()
    detector.confidence = confidence
    state = GazeSession()
    eyelids = Eyelids(lid_thresholds)
    recording = os.getenv("EYESCHEDULER_GAZE_REPLAY")
    if recording:
        camera = cv2.VideoCapture(str(Path(recording)))
    else:
        camera = cv2.VideoCapture(camera_index, cv2.CAP_DSHOW)
    if not recording and not camera.isOpened() and not directshow_only:
        camera.release()
        camera = cv2.VideoCapture(camera_index, cv2.CAP_MSMF)
    try:
        if not camera.isOpened():
            raise RuntimeError(f"无法打开摄像头 #{camera_index}，请检查设备和 Windows 相机权限。")
        camera.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
        camera.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)
        frame_step = max(1, round(camera.get(cv2.CAP_PROP_FPS) / sample_hz)) if recording else 1
        calibration_error = None
        last_preview = -float("inf")
        while True:
            try:
                command = commands.get_nowait()
            except Empty:
                command = None
            if command == "stop":
                break
            if command == "calibrate":
                state.calibrate(time.monotonic())
                calibration_error = None

            begin = time.monotonic()
            ok, frame = camera.read()
            if not ok:
                if recording:
                    break
                raise RuntimeError("摄像头未返回图像。")
            if recording:
                for _ in range(frame_step - 1):
                    if not camera.grab():
                        break
                h, w = frame.shape[:2]
                if w > 640:
                    frame = cv2.resize(frame, (640, round(h * 640 / w)))
            result = mesh.process(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
            features = None
            points = None
            if result.multi_face_landmarks:
                points = np.asarray([(p.x, p.y) for p in result.multi_face_landmarks[0].landmark])
            ratios = eyelid_ratios(points, frame.shape[1], frame.shape[0]) if points is not None else None
            yolo, confidence = detector.observe(frame, points) if points is not None else ("unknown", None)
            eye, limit = eyelids.classify(ratios, yolo)
            source = "noFace" if points is None else ("yolo" if eye == yolo and eye != "unknown" else
                     "landmarks" if eye != "unknown" else "uncertain")
            if source != "yolo":
                confidence = None
            if eye == "open":
                # Scale the axes consistently for non-square camera frames.
                features = gaze_features(points * [frame.shape[1] / frame.shape[0], 1])
            snapshot, error = state.update(eye, features, confidence, time.monotonic())
            if error:
                calibration_error = error
            if preview and begin - last_preview >= 0.45:
                snapshot["previewJpeg"] = encode_preview(frame, points)
                last_preview = begin
            send(dict(snapshot, eyeSource=source, eyeRatios=ratios.tolist() if ratios is not None else None,
                      closedLimits=limit.tolist(), error=calibration_error))
            time.sleep(max(0.0, 1 / sample_hz - (time.monotonic() - begin)))
    finally:
        camera.release()


def serve(initial=None):
    commands = SimpleQueue()

    def read_commands():
        for line in sys.stdin:
            commands.put(line.strip())
        commands.put("stop")
        commands.put("quit")

    if initial is not None:
        commands.put(json.dumps(initial))
    Thread(target=read_commands, daemon=True).start()
    cv2.setNumThreads(1)
    detector = EyeDetector(Path(__file__).with_name("eye-state.onnx"))
    with mp.solutions.face_mesh.FaceMesh(max_num_faces=1, refine_landmarks=True) as mesh:
        while True:
            command = commands.get()
            if command == "quit":
                return
            try:
                if command == "test":
                    synthetic_test(detector, mesh)
                elif command.startswith("{"):
                    capture(commands, detector, mesh, **json.loads(command))
                    send({"stopped": True})
            except Exception as error:
                send({"fatal": str(error)})


if __name__ == "__main__":
    try:
        if "--test" in sys.argv:
            with mp.solutions.face_mesh.FaceMesh(refine_landmarks=True) as mesh:
                synthetic_test(EyeDetector(Path(__file__).with_name("eye-state.onnx")), mesh)
        elif len(sys.argv) > 1:
            parser = argparse.ArgumentParser()
            parser.add_argument("camera_index", type=int)
            parser.add_argument("--confidence", type=float, default=0.50)
            parser.add_argument("--sample-hz", type=int, default=6)
            parser.add_argument("--preview", action="store_true")
            parser.add_argument("--directshow-only", action="store_true")
            serve(vars(parser.parse_args()))
        else:
            serve()
    except Exception as error:
        send({"fatal": str(error)})
        sys.exit(1)
