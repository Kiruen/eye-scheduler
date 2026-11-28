import json
import os
import sys
from time import perf_counter

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from rapidocr import RapidOCR

raw = sys.stdin.buffer.read()
if raw:
    image = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
else:
    image = Image.new("RGB", (720, 200), "white")
    font = ImageFont.truetype(os.path.join(os.environ["WINDIR"], "Fonts", "msyh.ttc"), 34)
    ImageDraw.Draw(image).text((26, 54), "构建完成，请查看测试结果。", font=font, fill="black")
    image = cv2.cvtColor(np.asarray(image), cv2.COLOR_RGB2BGR)

start = perf_counter()
engine = RapidOCR(params={"Global.use_cls": False})
loaded = perf_counter()
result = engine(image)
finished = perf_counter()
texts = result.txts if result.txts is not None else ()
scores = result.scores if result.scores is not None else ()
accepted = [(line, float(score)) for line, score in zip(texts, scores) if score >= 0.55]
text = "\n".join(line for line, _ in accepted)
sys.stdout.write(json.dumps({
    "text": text, "lines": [{"text": line, "confidence": round(score, 3)} for line, score in accepted],
    "loadMs": round((loaded - start) * 1000, 1), "inferenceMs": round((finished - loaded) * 1000, 1),
    "models": "PP-OCRv6 det small + rec small / ONNX Runtime CPU",
}, ensure_ascii=True))
