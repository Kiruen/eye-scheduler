import importlib.util, pathlib, unittest
import numpy as np
root = pathlib.Path.cwd()
spec = importlib.util.spec_from_file_location("gaze_worker", root / "scripts/gaze-worker.py")
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


def points(left, right):
    result = np.zeros((478, 2))
    for center, ratio, ids in zip((.35, .65), (left, right), worker.EYE_IDS):
        gap = ratio * 120 / 480
        result[list(ids)] = [(center - .09375, .5), (center + .09375, .5),
                            (center - .04, .5 - gap / 2), (center - .04, .5 + gap / 2),
                            (center + .04, .5 - gap / 2), (center + .04, .5 + gap / 2)]
    return result


class EyeFallbackTests(unittest.TestCase):
    def test_clear_both_eyes_and_reject_ambiguous_geometry(self):
        for left, right, expected in ((.30, .32, "open"), (.08, .10, "closed"),
                                      (.30, .08, "unknown"), (.18, .18, "unknown")):
            with self.subTest(left=left, right=right):
                self.assertEqual(worker.landmark_eye_state(points(left, right), 640, 480), expected)

    def test_adapts_to_personal_open_baseline_without_accepting_a_wink(self):
        model = worker.Eyelids((.14,.23))
        for _ in range(3):
            self.assertEqual(model.classify(np.array([.30,.35]))[0], "open")
        self.assertEqual(model.classify(np.array([.17,.20]), "open")[0], "closed")
        self.assertEqual(model.classify(np.array([.22,.26]))[0], "closed")
        self.assertEqual(model.classify(np.array([.17,.32]))[0], "unknown")

    def test_no_face_stays_unknown(self):
        self.assertEqual(worker.observe_eyes(None, None, None), ("unknown", None, "noFace"))


if __name__ == "__main__":
    unittest.main()
