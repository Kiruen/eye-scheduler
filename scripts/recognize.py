import json
import os
import sys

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

result = RapidOCR(params={"Global.use_cls": False})(image)
texts = result.txts or ()
scores = result.scores or ()
text = "。".join(line for line, score in zip(texts, scores) if score >= 0.55)
sys.stdout.write(json.dumps(text, ensure_ascii=True))
