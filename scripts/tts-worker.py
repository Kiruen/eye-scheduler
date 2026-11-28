import argparse
import ctypes
import json
from pathlib import Path
import sys

# Load the voice pack's matching ORT before the Python extension can bind to
# a different onnxruntime.dll installed on the host.
ort = ctypes.WinDLL(str(Path.cwd().parent / "engine" / "onnxruntime.dll"))
import sherpa_onnx


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--debug")
    parser.add_argument("--num-threads", type=int, required=True)
    parser.add_argument("--kokoro-model", required=True)
    parser.add_argument("--kokoro-voices", required=True)
    parser.add_argument("--kokoro-tokens", required=True)
    parser.add_argument("--kokoro-lexicon", required=True)
    parser.add_argument("--tts-rule-fsts", required=True)
    args = parser.parse_args()

    kokoro = sherpa_onnx.OfflineTtsKokoroModelConfig(
        model=args.kokoro_model,
        voices=args.kokoro_voices,
        tokens=args.kokoro_tokens,
        lexicon=args.kokoro_lexicon,
    )
    model = sherpa_onnx.OfflineTtsModelConfig(kokoro=kokoro, num_threads=args.num_threads)
    tts = sherpa_onnx.OfflineTts(
        sherpa_onnx.OfflineTtsConfig(model=model, rule_fsts=args.tts_rule_fsts)
    )
    for line in sys.stdin:
        try:
            request = json.loads(line)
            audio = tts.generate(request["text"], sid=request["voice"], speed=request["speed"])
            saved = len(audio.samples) > 0 and sherpa_onnx.write_wave(
                request["file"], audio.samples, sample_rate=audio.sample_rate
            )
            print("saved" if saved else "failed", flush=True)
        except (KeyError, TypeError, ValueError) as error:
            print(error, file=sys.stderr, flush=True)
            print("failed", flush=True)


if __name__ == "__main__":
    main()
