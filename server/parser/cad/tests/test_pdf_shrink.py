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
    write_pdf(path, objs)


def write_pdf(path, objs):
    """A PDF of these objects, 1, 2, ...; the first is its catalog."""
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

    def test_pages_named_only_their_pictures_are_made_smaller(self):
        gray = SIDES + "/ColorSpace /DeviceGray /BitsPerComponent 8"
        data = flate(HALF)

        def image(more=""):
            head = f"<< /Type /XObject /Subtype /Image {gray} {more} /Length {len(data)} >>"
            return head.encode() + b"\nstream\n" + data + b"\nendstream"

        # Page 1 names its picture and a link to page 3; page 2 takes its
        # picture from the resources above it; page 3 draws a form that holds
        # one, with a mask; the pages are in two branches, out of order.
        page = "<< /Type /Page /MediaBox [0 0 400 200] /Parent "
        form = "<< /Type /XObject /Subtype /Form /BBox [0 0 1 1]"
        write_pdf(
            self.src,
            [
                b"<< /Type /Catalog /Pages 2 0 R >>",
                b"<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 3 >>",
                b"<< /Type /Pages /Parent 2 0 R /Kids [5 0 R 4 0 R] /Count 2 "
                b"/Resources << /XObject << /Im0 7 0 R >> >> >>",
                f"{page} 3 0 R /Contents 12 0 R >>".encode(),
                f"{page} 3 0 R /Resources << /XObject << /Im0 8 0 R >> >> "
                "/Annots [<< /Type /Annot /Subtype /Link /Rect [0 0 1 1] "
                "/Dest [6 0 R /Fit] >>] >>".encode(),
                f"{page} 2 0 R /Resources << /XObject << /Fm0 9 0 R >> >> >>".encode(),
                image(),
                image(),
                f"{form} /Resources << /XObject << /Im0 10 0 R >> >> /Length 0 >>\n"
                "stream\n\nendstream".encode(),
                image("/SMask 11 0 R"),
                image(),
                f"<< /Length {len(FULL)} >>\nstream\n{FULL}\nendstream".encode(),
            ],
        )
        _, objects = json.loads(pdf_shrink.qpdf("--json=2", "--json-key=qpdf", self.src))["qpdf"]
        images = {name for name, *_ in pdf_shrink.large_images(objects, CAP)}
        self.assertEqual(len(images), 4)

        def of(*pages):
            used = pdf_shrink.on_pages(objects, set(pages))
            return sorted(int(name.split(":")[1].split()[0]) for name in images & used)

        self.assertEqual(of(1), [8])
        self.assertEqual(of(2), [7])
        self.assertEqual(of(3), [10, 11])
        self.assertEqual(of(1, 2, 3), [7, 8, 10, 11])
        self.assertEqual(of(9), [])
        done = pdf_shrink.shrink(self.src, self.out, CAP, 60, {2})
        self.assertEqual(done, {"found": 1, "shrunk": 1})
        # The picture is the same as when all of them are made smaller.
        every = os.path.join(self.dir, "every.pdf")
        pdf_shrink.shrink(self.src, every, CAP, 60)

        def data_of(path):
            return pdf_shrink.qpdf("--show-object=7", "--raw-stream-data", path)

        self.assertEqual(data_of(self.out), data_of(every))
        self.assertNotEqual(data_of(self.out), data_of(self.src))

    def test_a_large_jpeg_2000_that_would_not_fit_in_memory_is_left(self):
        jpx = {"/Filter": "/JPXDecode"}
        self.assertTrue(pdf_shrink.too_much_memory(jpx, 20_000, 14_000))
        self.assertFalse(pdf_shrink.too_much_memory(jpx, 9_933, 11_000))
        self.assertFalse(pdf_shrink.too_much_memory({"/Filter": "/FlateDecode"}, 20_000, 14_000))


if __name__ == "__main__":
    unittest.main()
