"""Tests for tiff_copy.py: a PNG copy of page 1 of a TIFF, for a thumbnail.

Run: python -m unittest tests.test_tiff_copy   (from server/parser/cad)
Every file is made up here.
"""

from __future__ import annotations

import io
import os
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

try:
    from PIL import Image

    import tiff_copy

    HAVE = True
except Exception:  # pragma: no cover
    HAVE = False


def tiff_of(mode, size, **save):
    im = Image.new(mode, size, 1 if mode == "1" else None)
    buf = io.BytesIO()
    im.save(buf, "TIFF", **save)
    return buf.getvalue()


@unittest.skipUnless(HAVE, "Pillow is missing")
class TiffCopyTest(unittest.TestCase):
    def copy(self, data, max_dim=512):
        d = tempfile.mkdtemp(prefix="tiff-")
        src, dst = os.path.join(d, "in.bin"), os.path.join(d, "out.png")
        with open(src, "wb") as f:
            f.write(data)
        ended = subprocess.run(
            [sys.executable, os.path.join(os.path.dirname(HERE), "tiff_copy.py"), src, dst, str(max_dim)],
            capture_output=True,
            text=True,
        )
        return ended, dst

    def test_a_colour_a_gray_and_a_1bit_tiff_each_give_a_png(self):
        for mode, save, want in (
            ("RGB", {"compression": "tiff_lzw"}, "RGB"),
            ("L", {}, "L"),
            ("1", {"compression": "group4"}, "L"),
            ("CMYK", {}, "RGB"),
            ("RGBA", {}, "RGBA"),
        ):
            ended, dst = self.copy(tiff_of(mode, (2000, 1000), **save))
            self.assertEqual(ended.returncode, 0, (mode, ended.stderr))
            with Image.open(dst) as out:
                self.assertEqual((out.format, out.mode, out.size), ("PNG", want, (512, 256)), mode)

    def test_a_small_tiff_is_not_made_larger(self):
        ended, dst = self.copy(tiff_of("RGB", (40, 30)))
        self.assertEqual(ended.returncode, 0, ended.stderr)
        with Image.open(dst) as out:
            self.assertEqual(out.size, (40, 30))

    def test_bytes_that_are_no_tiff_fail_with_one_line(self):
        buf = io.BytesIO()
        Image.new("RGB", (10, 10)).save(buf, "PNG")
        for data in (b"not a picture", buf.getvalue()):
            ended, dst = self.copy(data)
            self.assertEqual(ended.returncode, 1)
            self.assertTrue(ended.stderr.startswith("tiff_copy: "))
            self.assertEqual(ended.stderr.count("\n"), 1)
            self.assertFalse(os.path.exists(dst))

    def test_a_tiff_past_the_pixel_limit_is_refused(self):
        limit = tiff_copy.MAX_PIXELS
        tiff_copy.MAX_PIXELS = 1000
        try:
            d = tempfile.mkdtemp(prefix="tiff-")
            src = os.path.join(d, "in.bin")
            with open(src, "wb") as f:
                f.write(tiff_of("L", (100, 100)))
            with self.assertRaises(ValueError):
                tiff_copy.copy(src, os.path.join(d, "out.png"), 512)
        finally:
            tiff_copy.MAX_PIXELS = limit


if __name__ == "__main__":
    unittest.main()
