"""The publish image gate: new and changed images refuse, bless syncs precisely.

Images bypass publish.py's text fence (binary files), so the gate is a sha256
registry every exported image must appear in. These tests pin all four
behaviours: unknown refused, registered clean, content change refused, and the
--bless-images sync adds current rows and prunes stale ones.
"""

import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path

# Load publish.py by file path: no scripts/ on sys.path (that pollutes the
# suite's import space), and bytecode writing suppressed so the import never
# drops a binary scripts/__pycache__/*.pyc — the memory-boundary test reads
# every file under scripts/ as UTF-8 text.
_scripts = Path(__file__).resolve().parent.parent / "scripts"
_spec = importlib.util.spec_from_file_location("publish_gate", _scripts / "publish.py")
assert _spec is not None and _spec.loader is not None
publish = importlib.util.module_from_spec(_spec)
sys.dont_write_bytecode = True
try:
    _spec.loader.exec_module(publish)
finally:
    sys.dont_write_bytecode = False


PNG = (  # minimal but distinct PNG payloads for content-change tests
    b"\x89PNG\r\n\x1a\n" + b"a" * 32,
    b"\x89PNG\r\n\x1a\n" + b"b" * 32,
)


class ImageGateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.stage = Path(self.tmp.name)
        self.baseline = self.stage / "baseline.json"

    def tearDown(self):
        self.tmp.cleanup()

    def write_image(self, rel: str, payload: bytes = PNG[0]):
        path = self.stage / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(payload)

    def test_new_image_refused(self):
        self.write_image("screenshots/new.png")
        offences = publish.image_offences(self.stage, baseline=self.baseline)
        self.assertEqual(len(offences), 1)
        self.assertIn("image not in registry: screenshots/new.png", offences[0])

    def test_registered_image_clean(self):
        self.write_image("screenshots/known.png")
        publish.bless_images(self.stage, baseline=self.baseline)
        self.assertEqual(publish.image_offences(self.stage, baseline=self.baseline), [])

    def test_changed_content_refused(self):
        self.write_image("screenshots/known.png", payload=PNG[0])
        publish.bless_images(self.stage, baseline=self.baseline)
        self.write_image("screenshots/known.png", payload=PNG[1])
        offences = publish.image_offences(self.stage, baseline=self.baseline)
        self.assertEqual(len(offences), 1)
        self.assertIn("image changed since registration: screenshots/known.png", offences[0])

    def test_bless_prunes_stale_rows(self):
        self.write_image("screenshots/kept.png")
        self.write_image("screenshots/gone.png")
        publish.bless_images(self.stage, baseline=self.baseline)
        (self.stage / "screenshots/gone.png").unlink()
        publish.bless_images(self.stage, baseline=self.baseline)
        registered = json.loads(self.baseline.read_text())
        self.assertEqual(sorted(registered), ["screenshots/kept.png"])

    def test_missing_baseline_reads_empty(self):
        self.write_image("screenshots/any.png")
        offences = publish.image_offences(self.stage, baseline=self.baseline)
        self.assertEqual(len(offences), 1)

    def test_fence_skips_images_entirely(self):
        # The image gate covers binaries, not the text fence — even a
        # marker-shaped payload in an image is the hash's business, not the fence's.
        self.write_image("screenshots/demo.png", payload=PNG[0])
        self.assertEqual(publish.fence(self.stage), [])


if __name__ == "__main__":
    unittest.main()
