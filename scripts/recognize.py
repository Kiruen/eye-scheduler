import argparse
import base64
import json
import os
import sys
from pathlib import Path
from time import perf_counter

import cv2
import numpy as np
import rapidocr
from PIL import Image, ImageDraw, ImageFont
from rapidocr import RapidOCR

MODEL_SUMMARY = "PP-OCRv6 det small + rec small / ONNX Runtime CPU"
MODEL_FILES = (
    "PP-OCRv6_det_small.onnx",
    "PP-OCRv6_rec_small.onnx",
    "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
)


def models_available(rotate):
    model_dir = Path(rapidocr.__file__).resolve().parent / "models"
    required = MODEL_FILES if rotate else MODEL_FILES[:2]
    missing = [name for name in required if not (model_dir / name).is_file()]
    if missing:
        raise RuntimeError("缺少本地 OCR 模型 " + ", ".join(missing))
    return model_dir


def load_image(raw):
    if raw:
        image = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
        if image is None:
            raise ValueError("无法解码 OCR 输入图像。")
        return image
    sample = Image.new("RGB", (720, 200), "white")
    font = ImageFont.truetype(os.path.join(os.environ["WINDIR"], "Fonts", "msyh.ttc"), 34)
    ImageDraw.Draw(sample).text((26, 54), "构建完成，请查看测试结果。", font=font, fill="black")
    return cv2.cvtColor(np.asarray(sample), cv2.COLOR_RGB2BGR)



_engine = None

def recognize(image, confidence, rotate):
    global _engine
    model_dir = models_available(rotate)
    start = perf_counter()
    cold = _engine is None
    if cold:
        _engine = RapidOCR(params={
            "EngineConfig.onnxruntime.intra_op_num_threads": 4,
            "EngineConfig.onnxruntime.inter_op_num_threads": 1,
            "Det.model_path": str(model_dir / MODEL_FILES[0]),
            "Rec.model_path": str(model_dir / MODEL_FILES[1]),
            "Cls.model_path": str(model_dir / MODEL_FILES[2]),
        })
    loaded = perf_counter()
    result = _engine(image, text_score=confidence, use_cls=rotate)
    finished = perf_counter()
    boxes = result.boxes if result.boxes is not None else ()
    texts = result.txts if result.txts is not None else ()
    scores = result.scores if result.scores is not None else ()
    lines = [
        {
            "text": text,
            "confidence": round(float(score), 3),
            "box": [[round(float(x), 1), round(float(y), 1)] for x, y in box],
        }
        for text, score, box in zip(texts, scores, boxes)
    ]
    encoded, preview = cv2.imencode(".png", image)
    if not encoded:
        raise ValueError("无法编码 OCR 图像预览。")
    height, width = image.shape[:2]
    return {
        "text": "\n".join(line["text"] for line in lines),
        "lines": lines,
        "previewPng": base64.b64encode(preview).decode("ascii"),
        "imageWidth": width,
        "imageHeight": height,
        "loadMs": round((loaded - start) * 1000, 1) if cold else 0,
        "workerPid": os.getpid(),
        "inferenceMs": round((finished - loaded) * 1000, 1),
        "models": MODEL_SUMMARY,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--serve", action="store_true")
    parser.add_argument("--status", action="store_true")
    parser.add_argument("--install-models", action="store_true")
    parser.add_argument("--confidence", type=float, default=0.55)
    parser.add_argument("--rotate", choices=("yes", "no"), default="no")
    args = parser.parse_args()
    if args.install_models:
        try:
            models_available(True)
        except RuntimeError:
            RapidOCR(params={"Global.use_cls": True})
            models_available(True)
        return {"ready": True}
    if args.serve:
        for line in sys.stdin.buffer:
            try:
                request = json.loads(line)
                result = status() if request.get("status") else recognize(
                    load_image(base64.b64decode(request["image"])), request["confidence"], request["rotate"]
                )
                reply = {"result": result}
            except Exception as error:
                reply = {"error": str(error)}
            print(json.dumps(reply, ensure_ascii=True), flush=True)
        return None
    if args.status:
        return status()
    return recognize(load_image(sys.stdin.buffer.read()), args.confidence, args.rotate == "yes")


def status():
    models_available(False)
    try:
        models_available(True)
        rotation_ready = True
    except RuntimeError:
        rotation_ready = False
    return {"ready": True, "models": MODEL_SUMMARY, "rotationReady": rotation_ready}


if __name__ == "__main__":
    try:
        result = main()
        if result is not None:
            sys.stdout.write(json.dumps(result, ensure_ascii=True))
    except (RuntimeError, ValueError, OSError) as error:
        sys.stderr.buffer.write(str(error).encode("utf-8"))
        sys.exit(1)
