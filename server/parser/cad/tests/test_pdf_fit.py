"""Tests for pdf_fit.py: one page of a PDF drawn again as a smaller
one-page PDF that one Scan reader call may send. Every PDF here is made up
by this test (the repo is public): an A0-size page holding one 300 dpi grey
scan of noise and lines, about 114 M pixels and past 10 MB, as a large
scanned drawing is; and clean sheets (white paper, dark lines, no grain) of
the large paper sizes, which fit the bytes at the first try and so are held
by the pixel cap alone; and a 1-bit A0 sheet of few bytes (a bitonal scan)
with a stamp or a hidden text layer over it, which the fit must draw with
its scan.

Run (stdlib unittest; skipped when pypdfium2 or Pillow is missing, unless
PARSER_TESTS_REQUIRE_CAD is set):
    /opt/cad/bin/python -m unittest discover -s server/parser/cad/tests -v
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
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

    import pdf_fit

    HAVE = True
except ImportError:  # pragma: no cover - depends on the environment
    if os.environ.get("PARSER_TESTS_REQUIRE_CAD"):
        raise
    HAVE = False

SCRIPT = os.path.join(os.path.dirname(HERE), "pdf_fit.py")
TEN_MB = 10 * 1024 * 1024
# The page of the large scans this was made for: 2160 x 3035 pt.
A0_DPI = 300
A0_PX = (9000, 12646)


def scan_pdf(path, size_px, dpi, seed=1):
    """A one-page PDF of one grey JPEG: noise (a scanner's grain, which a
    JPEG cannot pack small) with dark lines over it."""
    rng = np.random.default_rng(seed)
    w, h = size_px
    arr = rng.integers(170, 256, size=(h, w), dtype=np.uint8)
    for y in range(400, h - 400, 600):
        arr[y : y + 6, 300 : w - 300] = 20
    for x in range(400, w - 400, 900):
        arr[300 : h - 300, x : x + 6] = 20
    Image.fromarray(arr, "L").save(path, "PDF", resolution=dpi, quality=92)


def clean_pdf(path, size_px, dpi):
    """A one-page PDF of one clean grey JPEG: white paper with dark lines,
    no grain, as a clean or bitonal scan of a drawing. A JPEG packs it
    small, so the fit takes its first try: the one held by the pixel cap."""
    w, h = size_px
    arr = np.full((h, w), 255, dtype=np.uint8)
    for y in range(400, h - 400, 600):
        arr[y : y + 6, 300 : w - 300] = 20
    for x in range(400, w - 400, 900):
        arr[300 : h - 300, x : x + 6] = 20
    Image.fromarray(arr, "L").save(path, "PDF", resolution=dpi, quality=92)


def picture_px(path):
    """The pixels of the one picture a fitted PDF holds, as the file says
    them (/Width and /Height): what a reader tests against its cap."""
    with open(path, "rb") as f:
        raw = f.read()
    widths = re.findall(rb"/Width (\d+)", raw)
    heights = re.findall(rb"/Height (\d+)", raw)
    assert len(widths) == 1 and len(heights) == 1, (widths, heights)
    return int(widths[0]), int(heights[0])


def page_of(path):
    pdf = pdfium.PdfDocument(path)
    try:
        w, h = pdf[0].get_size()
        return len(pdf), w, h
    finally:
        pdf.close()


@unittest.skipUnless(HAVE, "pypdfium2 or Pillow missing")
class FitLargeScan(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix="pdf-fit-")
        cls.src = os.path.join(cls.dir, "a0.pdf")
        scan_pdf(cls.src, A0_PX, A0_DPI)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.dir, ignore_errors=True)

    def test_the_made_up_scan_is_the_case(self):
        # Past what one call may send, and its picture past the 75 M pixels
        # pdfjs decodes (PDF_MAX_IMAGE_PIXELS): the page as cut is unread.
        self.assertGreater(os.path.getsize(self.src), TEN_MB)
        self.assertGreater(A0_PX[0] * A0_PX[1], pdf_fit.MAX_PIXELS)
        n, w, h = page_of(self.src)
        self.assertEqual(n, 1)
        self.assertAlmostEqual(w, 2160, delta=1)
        self.assertAlmostEqual(h, 3035, delta=1)

    def test_drawn_again_under_both_limits_same_size_on_paper(self):
        out = os.path.join(self.dir, "fit.pdf")
        r = pdf_fit.fit(self.src, out, TEN_MB)
        self.assertIsNotNone(r["dpi"])
        self.assertLess(r["dpi"], A0_DPI)
        self.assertGreaterEqual(r["dpi"], pdf_fit.MIN_DPI)
        self.assertLessEqual(r["bytes"], TEN_MB)
        self.assertEqual(os.path.getsize(out), r["bytes"])
        self.assertLessEqual(r["width_px"] * r["height_px"], pdf_fit.MAX_PIXELS)
        with open(out, "rb") as f:
            self.assertEqual(f.read(5), b"%PDF-")
        n, w, h = page_of(out)
        self.assertEqual(n, 1)
        self.assertAlmostEqual(w, 2160, delta=2)
        self.assertAlmostEqual(h, 3035, delta=2)
        # The dots an inch it says are those of its picture on that page.
        self.assertAlmostEqual(r["width_px"] / (w / 72.0), r["dpi"], delta=1)

    def test_no_fit_writes_nothing_and_says_so(self):
        out = os.path.join(self.dir, "none.pdf")
        self.assertEqual(pdf_fit.fit(self.src, out, 1000), {"dpi": None})
        self.assertFalse(os.path.exists(out))

    def test_the_script_prints_one_json_line(self):
        out = os.path.join(self.dir, "cli.pdf")
        done = subprocess.run(
            [sys.executable, SCRIPT, self.src, out, str(TEN_MB)],
            capture_output=True,
            text=True,
            check=True,
        )
        r = json.loads(done.stdout.strip())
        self.assertLessEqual(r["bytes"], TEN_MB)
        self.assertTrue(os.path.exists(out))


# Large paper at 300 dpi, each past MAX_PIXELS: (name, pixels wide, high).
CLEAN_SHEETS = (
    ("A0", 9933, 14043),  # 841 x 1189 mm
    ("ANSI E", 10200, 13200),  # 34 x 44 in
    ("ARCH D", 7200, 10800),  # 24 x 36 in
)


@unittest.skipUnless(HAVE, "pypdfium2 or Pillow missing")
class FitCleanLargeSheet(unittest.TestCase):
    """A clean sheet fits the bytes at the first try, so its picture is the
    one drawn at the pixel cap. Drawn to the cap itself, pypdfium2's rounding
    put it a few thousand pixels past (A0: 7284 x 10298 = 75,010,632), pdfjs
    dropped it, and the page was never read."""

    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="pdf-fit-")

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_each_large_sheet_is_fitted_under_the_pixel_cap(self):
        for name, w, h in CLEAN_SHEETS:
            with self.subTest(sheet=name):
                self.assertGreater(w * h, pdf_fit.MAX_PIXELS)
                src = os.path.join(self.dir, "sheet.pdf")
                out = os.path.join(self.dir, "fit.pdf")
                clean_pdf(src, (w, h), 300)
                r = pdf_fit.fit(src, out, TEN_MB)
                self.assertIsNotNone(r["dpi"])
                self.assertLessEqual(r["bytes"], TEN_MB)
                px = r["width_px"] * r["height_px"]
                self.assertLessEqual(px, pdf_fit.MAX_PIXELS)
                # The first try, not a step down (a step is 0.8 a side, 0.64
                # of the pixels): the case the noise scan never reaches.
                self.assertGreater(px, 0.9 * pdf_fit.MAX_PIXELS)
                # And the picture in the file is that one.
                self.assertEqual(picture_px(out), (r["width_px"], r["height_px"]))

    def test_a_picture_past_the_cap_is_never_written(self):
        # With no margin the first picture is past the cap (the old fault):
        # the check after the fit steps it down; it is not written as it is.
        _, w, h = CLEAN_SHEETS[0]
        src = os.path.join(self.dir, "sheet.pdf")
        out = os.path.join(self.dir, "fit.pdf")
        clean_pdf(src, (w, h), 300)
        old = pdf_fit.FIT_SHARE
        pdf_fit.FIT_SHARE = 1.0
        try:
            r = pdf_fit.fit(src, out, TEN_MB)
        finally:
            pdf_fit.FIT_SHARE = old
        self.assertIsNotNone(r["dpi"])
        got = picture_px(out)
        self.assertEqual(got, (r["width_px"], r["height_px"]))
        self.assertLessEqual(got[0] * got[1], pdf_fit.MAX_PIXELS)


# A 1-bit A0 sheet at 300 dpi and its page in points.
BITONAL_PX = (9933, 14043)
BITONAL_PT = (2384, 3370)
# What is drawn over the scan: nothing, a visible stamp, a hidden text layer
# (text render mode 3, as an OCR layer is).
BITONAL_PAGES = (
    ("the scan alone", ""),
    ("a visible stamp", "BT /F1 60 Tf 150 150 Td (MADE UP STAMP) Tj ET\n"),
    ("a hidden text layer", "BT 3 Tr /F1 40 Tf 300 3000 Td (MADE UP TEXT) Tj ET\n"),
)


def bitonal_bits():
    """The sheet's 1-bit rows, deflated: white paper (1) with a grid of dark
    lines (0), and the share of its pixels that are dark."""
    w, h = BITONAL_PX
    arr = np.ones((h, w), dtype=np.uint8)
    for y in range(400, h - 400, 300):
        arr[y : y + 8, 300 : w - 300] = 0
    for x in range(400, w - 400, 450):
        arr[300 : h - 300, x : x + 8] = 0
    return zlib.compress(np.packbits(arr, axis=1).tobytes(), 6), float((arr == 0).mean())


def bitonal_pdf(path, bits, more):
    """A one-page PDF, written by hand: the sheet as one image over the page
    (few bytes, 139 M pixels), then `more` (content stream text)."""
    w, h = BITONAL_PX
    pw, ph = BITONAL_PT
    content = (f"q {pw} 0 0 {ph} 0 0 cm /Im0 Do Q\n" + more).encode()
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        (
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {pw} {ph}] "
            f"/Resources << /XObject << /Im0 4 0 R >> /Font << /F1 5 0 R >> >> "
            f"/Contents 6 0 R >>"
        ).encode(),
        (
            f"<< /Type /XObject /Subtype /Image /Width {w} /Height {h} "
            f"/ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /FlateDecode "
            f"/Length {len(bits)} >>\nstream\n"
        ).encode()
        + bits
        + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        f"<< /Length {len(content)} >>\nstream\n".encode() + content + b"\nendstream",
    ]
    buf = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, o in enumerate(objs, 1):
        offsets.append(len(buf))
        buf += f"{i} 0 obj\n".encode() + o + b"\nendobj\n"
    xref = len(buf)
    buf += f"xref\n0 {len(objs) + 1}\n".encode() + b"0000000000 65535 f \n"
    for o in offsets:
        buf += f"{o:010d} 00000 n \n".encode()
    buf += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    with open(path, "wb") as f:
        f.write(buf)


def dark_share(path):
    """The share of dark pixels (grey under 128) of a PDF's first page,
    drawn at 144 dpi."""
    pdf = pdfium.PdfDocument(path)
    try:
        a = np.asarray(pdf[0].render(scale=2.0, grayscale=True).to_pil().convert("L"))
        return float((a < 128).mean())
    finally:
        pdf.close()


@unittest.skipUnless(HAVE, "pypdfium2 or Pillow missing")
class FitBitonalSheetPastTheCap(unittest.TestCase):
    """A bitonal scan of a large sheet is few bytes and many pixels: past the
    pixel cap, never past the bytes. pdfjs drops its picture and draws what
    else the page holds (a stamp, or nothing of a hidden text layer), so the
    parser fits such a cut too (pdf-split.ts). The fit must hold the scan."""

    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix="pdf-fit-")
        cls.bits, cls.source_dark = bitonal_bits()

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.dir, ignore_errors=True)

    def test_each_page_is_fitted_under_the_cap_with_its_scan(self):
        self.assertGreater(BITONAL_PX[0] * BITONAL_PX[1], pdf_fit.MAX_PIXELS)
        self.assertGreater(self.source_dark, 0.03)
        for name, more in BITONAL_PAGES:
            with self.subTest(page=name):
                src = os.path.join(self.dir, "sheet.pdf")
                out = os.path.join(self.dir, "fit.pdf")
                bitonal_pdf(src, self.bits, more)
                # Few bytes: the byte limit alone never sends it to the fit.
                self.assertLess(os.path.getsize(src), 1024 * 1024)
                r = pdf_fit.fit(src, out, TEN_MB)
                self.assertIsNotNone(r["dpi"])
                self.assertLessEqual(r["bytes"], TEN_MB)
                # One picture, under the cap, on a page of the same size.
                got = picture_px(out)
                self.assertEqual(got, (r["width_px"], r["height_px"]))
                self.assertLessEqual(got[0] * got[1], pdf_fit.MAX_PIXELS)
                n, w, h = page_of(out)
                self.assertEqual(n, 1)
                self.assertAlmostEqual(w, BITONAL_PT[0], delta=2)
                self.assertAlmostEqual(h, BITONAL_PT[1], delta=2)
                # The picture holds the grid of the scan (a stamp alone is a
                # thousandth dark, a hidden text layer nothing).
                self.assertGreater(dark_share(out), 0.5 * self.source_dark)


@unittest.skipUnless(HAVE, "pypdfium2 or Pillow missing")
class FitSmallPage(unittest.TestCase):
    def test_a_small_page_that_fits_keeps_300_dpi(self):
        d = tempfile.mkdtemp(prefix="pdf-fit-")
        try:
            src = os.path.join(d, "a4.pdf")
            scan_pdf(src, (1240, 1754), 150)
            out = os.path.join(d, "fit.pdf")
            r = pdf_fit.fit(src, out, TEN_MB)
            self.assertEqual(r["dpi"], 300.0)
            n, w, h = page_of(out)
            self.assertEqual(n, 1)
            self.assertAlmostEqual(w, 1240 / 150 * 72, delta=1)
        finally:
            shutil.rmtree(d, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
