"""Tests for pdf_shrink.py: a picture of a PDF past the pixel cap of its
readers is made smaller in its own object, and nothing else of the page
changes. Every PDF here is made up by this test (the repo is public).

Run (stdlib unittest; skipped when pypdfium2, Pillow or qpdf is missing):
    /opt/cad/bin/python -m unittest discover -s server/parser/cad/tests -v
"""

from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import unittest
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

try:
    import numpy as np
    import pypdfium2 as pdfium
    from PIL import Image

    import pdf_shrink

    HAVE = True
except ImportError:  # pragma: no cover - depends on the environment
    if os.environ.get("PARSER_TESTS_REQUIRE_CAD"):
        raise
    HAVE = False

# The cap of these tests, and a picture past it: small, so they are quick.
CAP = 1_000_000
W, H = 2000, 1000


def pdf_of(path, images, content, page=(400, 200)):
    """A one-page PDF, by hand. `images`: (dictionary text, data) each, as
    objects 5, 6, ... named /Im0, /Im1, ..."""
    names = " ".join(f"/Im{i} {5 + i} 0 R" for i in range(len(images)))
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        (
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {page[0]} {page[1]}] /Resources "
            f"<< /XObject << {names} >> /Font << /F1 << /Type /Font /Subtype /Type1 "
            f"/BaseFont /Helvetica >> >> >> /Contents 4 0 R >>"
        ).encode(),
        f"<< /Length {len(content)} >>\nstream\n".encode() + content.encode() + b"\nendstream",
    ]
    for d, data in images:
        head = f"<< /Type /XObject /Subtype /Image {d} /Length {len(data)} >>\nstream\n"
        objs.append(head.encode() + data + b"\nendstream")
    buf = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, o in enumerate(objs, 1):
        offsets.append(len(buf))
        buf += f"{i} 0 obj\n".encode() + o + b"\nendobj\n"
    xref = len(buf)
    buf += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
    for o in offsets:
        buf += f"{o:010d} 00000 n \n".encode()
    buf += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    with open(path, "wb") as f:
        f.write(buf)


def flate(arr):
    return zlib.compress(arr.tobytes(), 6)


def drawn(path):
    """The page drawn at 144 dpi, in colour, and its text."""
    pdf = pdfium.PdfDocument(path)
    try:
        pic = np.asarray(pdf[0].render(scale=2).to_pil().convert("RGB")).astype(int)
        return pic, pdf[0].get_textpage().get_text_bounded()
    finally:
        pdf.close()


def images_of(path):
    """The dictionaries of the file's pictures."""
    _, objects = json.loads(pdf_shrink.qpdf("--json=2", "--json-key=qpdf", path))["qpdf"]
    dicts = [(o.get("stream") or {}).get("dict", {}) for o in objects.values()]
    return [d for d in dicts if d.get("/Subtype") == "/Image"]


# The left half dark, the right half white.
HALF = np.full((H, W), 255, dtype=np.uint8)
HALF[:, : W // 2] = 0
FULL = "q 400 0 0 200 0 0 cm /Im0 Do Q\n"
SIDES = f"/Width {W} /Height {H} /Filter /FlateDecode "


@unittest.skipUnless(HAVE and shutil.which("qpdf"), "pypdfium2, Pillow or qpdf missing")
class ShrinkLargeImages(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="pdf-shrink-")
        self.src = os.path.join(self.dir, "in.pdf")
        self.out = os.path.join(self.dir, "out.pdf")

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def shrink(self, seconds=60):
        return pdf_shrink.shrink(self.src, self.out, CAP, seconds)

    def same_look(self, tolerance=3.0):
        """The page looks the same after, and says the same words."""
        (a, text_a), (b, text_b) = drawn(self.src), drawn(self.out)
        self.assertEqual(a.shape, b.shape)
        self.assertLess(float(np.abs(a - b).mean()), tolerance)
        self.assertEqual(text_a, text_b)
        return b, text_b

    def under_the_cap(self):
        for d in images_of(self.out):
            self.assertLessEqual(d["/Width"] * d["/Height"], CAP)

    def test_a_gray_scan_with_a_hidden_text_layer_keeps_its_text(self):
        gray = SIDES + "/ColorSpace /DeviceGray /BitsPerComponent 8"
        text = "BT 3 Tr /F1 20 Tf 50 50 Td (6-P-1001) Tj ET\n"
        pdf_of(self.src, [(gray, flate(HALF))], FULL + text)
        self.assertEqual(self.shrink(), {"found": 1, "shrunk": 1})
        self.under_the_cap()
        _, words = self.same_look()
        self.assertIn("6-P-1001", words)

    def test_a_one_bit_scan_with_its_values_turned_round_is_not_a_negative(self):
        bits = np.packbits((HALF == 0).astype(np.uint8), axis=1)
        d = SIDES + "/ColorSpace /DeviceGray /BitsPerComponent 1 /Decode [1 0]"
        pdf_of(self.src, [(d, flate(bits))], FULL)
        self.assertEqual(self.shrink()["shrunk"], 1)
        pic, _ = self.same_look()
        self.assertLess(pic[200, 100].mean(), 50)
        self.assertGreater(pic[200, 700].mean(), 200)

    def test_a_stencil_stays_a_stencil_in_its_colour_over_what_is_under_it(self):
        bits = np.packbits((HALF == 255).astype(np.uint8), axis=1)
        under = "0 1 0 rg 0 0 400 200 re f\n1 0 0 rg\n"
        d = SIDES + "/ImageMask true /BitsPerComponent 1"
        pdf_of(self.src, [(d, flate(bits))], under + FULL)
        self.assertEqual(self.shrink()["shrunk"], 1)
        self.under_the_cap()
        self.assertTrue(images_of(self.out)[0]["/ImageMask"])
        pic, _ = self.same_look()
        self.assertEqual(pic[200, 100].tolist(), [255, 0, 0])
        self.assertEqual(pic[200, 700].tolist(), [0, 255, 0])

    def test_a_colour_picture_keeps_its_soft_mask_and_both_are_under_the_cap(self):
        red = np.zeros((H, W, 3), dtype=np.uint8)
        red[..., 0] = 255
        pdf_of(
            self.src,
            [
                (SIDES + "/ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 6 0 R", flate(red)),
                (SIDES + "/ColorSpace /DeviceGray /BitsPerComponent 8", flate(HALF)),
            ],
            "0 0 1 rg 0 0 400 200 re f\n" + FULL,
        )
        self.assertEqual(self.shrink(), {"found": 2, "shrunk": 2})
        self.under_the_cap()
        pic, _ = self.same_look()
        self.assertGreater(pic[200, 700][0], 240)
        self.assertGreater(pic[200, 100][2], 240)

    def test_a_small_picture_beside_it_keeps_its_bytes(self):
        gray = SIDES + "/ColorSpace /DeviceGray /BitsPerComponent 8"
        small = "/Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8"
        pdf_of(
            self.src,
            [(gray, flate(HALF)), (small, b"\x00\xff\xff\x00")],
            FULL + "q 50 0 0 50 300 100 cm /Im1 Do Q\n",
        )
        self.assertEqual(self.shrink(), {"found": 1, "shrunk": 1})
        self.same_look()
        self.assertIn((2, 2), [(d["/Width"], d["/Height"]) for d in images_of(self.out)])

    def test_nothing_past_the_cap_or_no_time_writes_no_file(self):
        gray = "/Width 100 /Height 100 /ColorSpace /DeviceGray /BitsPerComponent 8"
        pdf_of(self.src, [(gray, bytes(10_000))], FULL)
        self.assertEqual(self.shrink(), {"found": 0, "shrunk": 0})
        self.assertFalse(os.path.exists(self.out))
        big = SIDES + "/ColorSpace /DeviceGray /BitsPerComponent 8"
        pdf_of(self.src, [(big, flate(HALF))], FULL)
        self.assertEqual(self.shrink(seconds=0), {"found": 1, "shrunk": 0})
        self.assertFalse(os.path.exists(self.out))

    def test_a_large_jpeg_2000_that_would_not_fit_in_memory_is_left(self):
        jpx = {"/Filter": "/JPXDecode"}
        self.assertTrue(pdf_shrink.too_much_memory(jpx, 20_000, 14_000))
        self.assertFalse(pdf_shrink.too_much_memory(jpx, 9_933, 11_000))
        self.assertFalse(pdf_shrink.too_much_memory({"/Filter": "/FlateDecode"}, 20_000, 14_000))


if __name__ == "__main__":
    unittest.main()
