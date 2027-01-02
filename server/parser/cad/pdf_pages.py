"""pdf_pages: the built-in Reader `pdf-pages` (docs/pipelines.md, "The book reader").
Model-free: it asks no model and spends nothing.

It reads a PDF the router named a `book` (a long run of office pages, mostly
scans or typed text), one window of pages a job, page by page:

  text    the page's text layer (pdfplumber) holds TEXT_MIN_CHARS or more
          characters that are not spaces, or fewer on a page with no picture
          over half of it and no vector figure (a section divider, a title
          page): its text is the page's text. A typed page is never sent to
          a model. A scan with an old OCR layer (a picture of a page whose
          text is mostly hidden) is no typed page: its text is not taken.
  vision  else the page is a scan: drawn (pypdfium2, BANDS_DPI) with no OCR,
          and marked for the Agent `pdf-page-read`, which reads it (owner
          decision 2026-11-19: no local OCR in a book, the Scan reader reads
          every scanned page). The column Why says how: `scan` (the Scan
          reader, from the picture; a page it finds mostly a figure goes on to
          vision, in the core) or `failed` (pdfium could not draw it:
          vision). Lines is the page's text lines by the ink bands of its
          picture (band_lines), the free evidence of the Scan reader's
          check. Turn is the degrees clockwise (90 or 270) that make a page
          whose text runs down the paper upright (turn_of); the Agents draw
          the page turned, as a model reads a sideways table badly. The
          Agent draws the page itself and saves its picture with the text it
          read (G1): this Reader writes no page picture.
  blank   no text layer and no ink, or a speck with no line of text: nothing
          to read, and no paid ask for a white page.

The tables of a typed page go into the file's database (the brief, section
4): pdfplumber's `find_tables`, else columns from the left edges of words over
the rows (a whitespace table). A table that runs on over the next page (the
same header, or no header and the same column edges) is ONE tab, named by its
nearest heading and its pages ("SPEC X1 REV 0 p12-14"); every row keeps its
page (the column Page). The tab Tables indexes them with an honest quality:
ok or partial (with a note). A scanned page's tables are in its Scan reader
text (cells split by " | "), not in tabs.

It writes the tabs Pages, Tables, File and one tab a table, and the text of
the window with a `## Page N` line before each page.

Windows: the core may hand the step a part of the file (request.pageFrom, its
first page in the file). A table open at the end of a window goes on in the
next one through the step's `state` ({"open": {...}}): the next window writes
its rows to the same tab, and the window that closes it writes its row of
Tables.

The parser starts this file with the job's folder as its one argument
(pythonStep, server/parser/src/pipeline-job.ts): request.json and in.bin in,
result.json out. Libraries (MIT, Apache-2.0 or BSD only): pdfplumber and
pdfminer.six (MIT), pypdfium2 (Apache-2.0 or BSD-3), numpy, OpenCV and
Pillow; the program Tesseract (Apache-2.0). Never
PyMuPDF, Camelot (Ghostscript) or Tabula.
"""

from __future__ import annotations

import difflib
import io
import json
import math
import os
import re
import subprocess
import sys
import time

import numpy as np
from PIL import Image

# ── options (the manifest's defaults; packages/files/src/pipelines/builtin.ts) ──

TEXT_MIN_CHARS = 40

# ── fixed bounds ────────────────────────────────────────────────────────────

# The page render cap of the brain (MAX_RENDER_PIXELS, packages/files/src/
# rasterize.ts; pdf_eye.py's MAX_PIXELS): a larger sheet is drawn at fewer dots.
MAX_PIXELS = 4096 * 4096
# Ink: a pixel darker than this. A scanned page with ink under this share of
# it and no line of text (a speck, a stamp) is blank; no ink at all is blank.
INK_LEVEL = 128
BLANK_INK_SHARE = 0.001
# A page with a short text layer (1 to TEXT_MIN_CHARS characters) and no
# picture over half of it is a typed page, read from its text layer (a
# section divider, a title page), unless it draws this many lines, boxes
# and curves or more (a vector figure with a few labels: vision reads it).
FIGURE_MIN_OBJECTS = 10
# A page with its pictures over this share of it is a picture of a page
# (IMAGE_PAGE_COVER, packages/files/src/pdf-kind.ts; a test holds them equal).
PICTURE_PAGE_COVER = 0.5
# A picture of a page with this share of its characters hidden, or more, is a
# scan with an old OCR layer. Half, not the 0.8 of the kind rules: a stamp or
# a printed footer is visible text on a scan, and a handwritten page has few
# hidden characters beside it.
HIDDEN_TEXT_SHARE = 0.5
# Text render modes that paint nothing: invisible, and clip only.
HIDDEN_MODES = (3, 7)
# How deep in form objects the text of a page is looked for.
FORM_DEPTH = 5
# A scanned page is drawn at these dots, with no OCR, and its ink bands are
# counted on it (the scan bench, 2026-11-19: 44 of 44 lines on fair and poor
# copies at 150 dpi).
BANDS_DPI = 150
# A band of ink rows this tall or more is a line of text.
BAND_MIN_ROWS = 4
# A page whose text runs down the paper (a wide table on a tall sheet): the
# next letter is above or below. Glyphs of these sides, in pixels at
# BANDS_DPI, tell it; with fewer than the minimum the page counts as upright.
GLYPH_SIDES = (7, 45)
GLYPHS_MIN = 20
GLYPHS_ASKED = 1000
# Which of the two turns makes such a page upright (the one use of local OCR
# here, owner decision 2027-01-02): Tesseract reads it both
# ways and the way with more sure words wins. Its words are only counted and
# thrown away: no text of a page comes from it. Too few words or no clear
# winner (handwriting, a faint copy): the page is not turned.
TURN_WORD_CONF = 60
TURN_WORDS_MIN = 5
TURN_WORDS_RATIO = 2
TURN_TIMEOUT_S = 20
# The time a window spends on it, of its 240 seconds; the pages after it
# are not turned, with a warning.
TURNS_MAX_S = 150
TURNS_CUT = "Some sideways pages were not turned upright: the time of this window for it ended."
# The Why of a scanned page: the Scan reader reads it
# (packages/content/src/book-pages.ts SCAN_WHY).
SCAN_WHY = "scan"
TEXT_LAYER_FAILED = "pdfminer could not read the text layer of this window; its pages are drawn and marked for the Scan reader."
RENDER_FAILED = "Some pages could not be drawn; they are marked for vision."
TABLES_FAILED = "The tables of some text pages could not be found; their text is read."

# Tables.
EDGE_TOLERANCE = 0.02  # column edges of a continued table, share of the page width
EMPTY_CELLS_OK = 0.10  # under this share of empty cells a table is ok
FOOTER_SHARE = 0.92  # words below this share of the page height are its footer
COLUMN_TOLERANCE = 0.015  # left edges of one whitespace column, share of the width
# A title: a line above a table in type this much taller than the table's
# own. A new title on the next page starts a new table, though its header is
# the same (a spec book: one spec a page, each with the same columns); a
# running head in the body's type does not.
TITLE_SCALE = 1.15
TAB_HEADING_MAX = 48  # characters of the heading in a tab's name
COLUMN_NAME_MAX = 60
CELL_STATE_MAX = 120  # characters of a header cell carried in the state
TABLES_TAB = "Tables"
PAGES_TAB = "Pages"
FILE_TAB = "File"
RESERVED_TABS = {TABLES_TAB.lower(), PAGES_TAB.lower(), FILE_TAB.lower(), "page text"}
# The kind rules this Reader's File tab names (PDF_KIND_RULES_VERSION,
# packages/files/src/pdf-drawing-sheets.ts; a test holds them equal).
PDF_KIND_RULES_VERSION = 6

PAPERS = [  # name, short side mm, long side mm
    ("A5", 148, 210),
    ("A4", 210, 297),
    ("Letter", 215.9, 279.4),
    ("Legal", 215.9, 355.6),
    ("A3", 297, 420),
    ("Tabloid", 279.4, 431.8),
    ("A2", 420, 594),
    ("A1", 594, 841),
    ("A0", 841, 1189),
]


def paper_of(w_mm, h_mm):
    """The paper a page is, within 3%, else its size in millimetres."""
    short, long_ = sorted((w_mm, h_mm))
    for name, s, l in PAPERS:
        if abs(short - s) <= 0.03 * s and abs(long_ - l) <= 0.03 * l:
            return name
    return "%.0f x %.0f mm" % (w_mm, h_mm)


def option(opts, name, default, lo, hi):
    v = opts.get(name)
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        return default
    return min(hi, max(lo, v))


def nonspace(s):
    return sum(1 for ch in s if not ch.isspace())


# ── words, lines and headings (one frame: page units, y down) ───────────────


def word(text, x0, top, x1, bottom, conf=None):
    return {"text": text, "x0": x0, "top": top, "x1": x1, "bottom": bottom, "conf": conf}


def cy(w):
    return (w["top"] + w["bottom"]) / 2


def cx(w):
    return (w["x0"] + w["x1"]) / 2


def lines_of(words):
    """Words in rows: a word whose centre is within half a line height of a
    row's centre joins it. Rows top to bottom, words left to right."""
    rows = []
    for w in sorted(words, key=lambda w: (cy(w), w["x0"])):
        h = max(1e-6, w["bottom"] - w["top"])
        if rows and abs(cy(w) - rows[-1]["cy"]) <= 0.5 * max(h, rows[-1]["h"]):
            r = rows[-1]
            r["words"].append(w)
            n = len(r["words"])
            r["cy"] += (cy(w) - r["cy"]) / n
            r["h"] = max(r["h"], h)
        else:
            rows.append({"words": [w], "cy": cy(w), "h": h})
    for r in rows:
        r["words"].sort(key=lambda w: w["x0"])
        r["top"] = min(w["top"] for w in r["words"])
        r["bottom"] = max(w["bottom"] for w in r["words"])
        r["text"] = " ".join(w["text"] for w in r["words"])
        heights = sorted(w["bottom"] - w["top"] for w in r["words"])
        # The lower quartile: a speck joined to a word makes its box taller,
        # never shorter.
        r["size"] = heights[len(heights) // 4]
    return rows


def clean_heading(s):
    s = re.sub(r"[^A-Za-z0-9 .,&()/_+#-]+", " ", s)
    return re.sub(r"\s+", " ", s).strip(" .,-")


def heading_above(lines, top, floor, body=None):
    """The nearest heading above a table: of the lines between `floor` (the
    table above, or the page top) and the table's `top`, the one in the
    largest type; the nearest of those on a tie. None when no line is there.
    With `body` (the table's own type height), only a line in larger type
    than the table's (TITLE_SCALE) counts: a title, not a running head."""
    above = [r for r in lines if r["bottom"] <= top + 1e-6 and r["top"] >= floor - 1e-6]
    above = [r for r in above if clean_heading(r["text"])]
    if body is not None:
        above = [r for r in above if r["size"] >= TITLE_SCALE * body]
    if not above:
        return None
    biggest = max(r["size"] for r in above)
    tall = [r for r in above if r["size"] >= 0.9 * biggest]
    return clean_heading(tall[-1]["text"])


# ── tables: shared parts ────────────────────────────────────────────────────


def norm_header(row):
    """A header as a key: lower case, letters and digits, one space between."""
    return " | ".join(re.sub(r"[^a-z0-9]+", " ", (c or "").lower()).strip() for c in row)


HEADER_SAME = 0.8  # a header read twice by OCR: this alike, or more (difflib)


def same_header(a, b):
    """Two headers (or titles) are one when their keys are this alike: OCR
    reads the same header a letter apart on two pages."""
    x, y = norm_header(a), norm_header(b)
    if x == y:
        return True
    return bool(x) and bool(y) and difflib.SequenceMatcher(None, x, y).ratio() >= HEADER_SAME


def ran_to_bottom(table_bottom, words, page_h):
    """No word of the page sits under the table but in the footer."""
    return not any(cy(w) > table_bottom and cy(w) < FOOTER_SHARE * page_h for w in words)


def edges_match(a, b):
    return len(a) == len(b) and all(abs(x - y) <= EDGE_TOLERANCE for x, y in zip(a, b))


# What an OCR read leaves at the edge of a cell from a ruled line.
CELL_EDGE_NOISE = re.compile(r"^[\s|\[\]{}\u2014\u2013_~\u2018\u2019\u201c\u201d\u00b0]+|[\s|\[\]{}\u2014\u2013_~\u2018\u2019\u201c\u201d\u00b0]+$")
CELL_EDGE_BAR = re.compile(r"^[-\s]*\|+|\|+[-\s]*$")


def clean_cell(c):
    return CELL_EDGE_NOISE.sub("", CELL_EDGE_BAR.sub("", c or ""))


def make_table(rows, confs, edges, top, bottom, page, page_h, words, method, heading, odd=0):
    """A table found on one page: its rows (cells as text), the least word
    confidence of each cell (None: a text layer), the column edges as shares
    of the page width, and where it sits."""
    tidy = clean_cell if method == "ocr" else (lambda c: (c or "").strip())
    rows = [[tidy(c) for c in r] for r in rows]
    keep = [i for i, r in enumerate(rows) if any(r)]
    rows = [rows[i] for i in keep]
    confs = [confs[i] for i in keep]
    if not rows or len(rows[0]) < 2:
        return None
    return {
        "rows": rows,
        "confs": confs,
        "edges": [round(e, 4) for e in edges],
        "top": top,
        "bottom": bottom,
        "page": page,
        "to_bottom": ran_to_bottom(bottom, words, page_h),
        "method": method,
        "heading": heading,
        "odd": odd,
    }


def whitespace_tables(words, page_w, page_h, page, method, lines, used):
    """Tables with no ruled lines: a run of 3 or more rows of 3 or more word
    groups (a gap wider than the row's height splits a group) whose left
    edges fall in the same columns. `used`: boxes of tables found already;
    their words are left out."""
    free = [w for w in words if not any(b[0] <= cx(w) <= b[2] and b[1] <= cy(w) <= b[3] for b in used)]
    rows = lines_of(free)
    segs = []
    for r in rows:
        groups = []
        for w in r["words"]:
            if groups and w["x0"] - groups[-1][-1]["x1"] <= 1.2 * r["size"]:
                groups[-1].append(w)
            else:
                groups.append([w])
        segs.append(groups)
    tables = []
    i = 0
    while i < len(rows):
        if len(segs[i]) < 3:
            i += 1
            continue
        j = i
        while j < len(rows):
            if len(segs[j]) >= 3:
                j += 1
            elif len(segs[j]) == 2 and j + 1 < len(rows) and len(segs[j + 1]) >= 3:
                # One row with an empty cell (two groups) inside a table.
                j += 1
            else:
                break
        if j - i >= 3:
            t = whitespace_block(rows[i:j], segs[i:j], page_w, page_h, page, method, words)
            if t:
                tables.append(t)
        i = j
    return tables


def whitespace_block(rows, segs, page_w, page_h, page, method, words):
    tol = COLUMN_TOLERANCE * page_w
    xs = sorted(g[0]["x0"] for groups in segs for g in groups)
    clusters = []
    for x in xs:
        if clusters and x - clusters[-1][-1] <= tol:
            clusters[-1].append(x)
        else:
            clusters.append([x])
    starts = [min(c) for c in clusters if len(c) >= 0.5 * len(rows)]
    if len(starts) < 3:
        return None
    out, confs, odd = [], [], 0
    for groups in segs:
        cells = [[] for _ in starts]
        merged = False
        for g in groups:
            x = g[0]["x0"]
            k = min(range(len(starts)), key=lambda s: abs(starts[s] - x))
            if abs(starts[k] - x) > 2 * tol:
                k = max([s for s in range(len(starts)) if starts[s] <= x + tol] or [0])
            if cells[k]:
                merged = True
            cells[k].extend(g)
        if merged or sum(1 for c in cells if c) != len(starts):
            odd += 1
        out.append([" ".join(w["text"] for w in c) for c in cells])
        confs.append([min([w["conf"] for w in c if w["conf"] is not None], default=None) for c in cells])
    right = max(w["x1"] for groups in segs for g in groups for w in g)
    edges = [s / page_w for s in starts] + [right / page_w]
    top = min(r["top"] for r in rows)
    bottom = max(r["bottom"] for r in rows)
    # The header row is no odd row: a header may name fewer columns.
    odd = max(0, odd - (1 if sum(1 for c in out[0] if c) != len(starts) else 0))
    return make_table(out, confs, edges, top, bottom, page, page_h, words, method, None, odd)


# ── tables on a text page (pdfplumber) ──────────────────────────────────────


def text_page_tables(pl_page, words, lines, page, page_w, page_h):
    tables, used = [], []
    try:
        found = pl_page.find_tables()
    except Exception:  # noqa: BLE001 - a page pdfplumber cannot cut keeps its text
        found = []
    for t in found:
        try:
            rows = t.extract()
        except Exception:  # noqa: BLE001
            continue
        if not rows:
            continue
        best = max(t.rows, key=lambda r: sum(1 for c in r.cells if c is not None))
        cells = [c for c in best.cells if c is not None]
        if not cells:
            continue
        edges = [c[0] / page_w for c in cells] + [cells[-1][2] / page_w]
        x0, top, x1, bottom = t.bbox
        used.append((x0, top, x1, bottom))
        width = len(rows[0])
        rows = [list(r) + [None] * (width - len(r)) for r in rows]
        tt = make_table(rows, [[None] * width for _ in rows], edges, top, bottom, page, page_h, words, "text", None)
        if tt:
            tables.append(tt)
    tables += whitespace_tables(words, page_w, page_h, page, "text", lines, used)
    return name_headings(sorted(tables, key=lambda t: t["top"]), lines)


def name_headings(tables, lines):
    """Each table's heading (its tab's name) and its title (a heading in
    larger type than its rows, which decides a join: TITLE_SCALE)."""
    floor = 0
    for t in tables:
        t["heading"] = heading_above(lines, t["top"], floor)
        body = [r["size"] for r in lines if r["top"] >= t["top"] - 1e-6 and r["bottom"] <= t["bottom"] + 1e-6]
        size = sorted(body)[len(body) // 2] if body else None
        t["title"] = heading_above(lines, t["top"], floor, size) if size else t["heading"]
        floor = t["bottom"]
    return tables



def picture_cover(pl):
    """The share of the page its pictures are painted over, 0 to 1 (the sum
    over them: a scan may be cut in strips)."""
    w, h = float(pl.width), float(pl.height)
    cover = 0.0
    for im in pl.images:
        iw = min(w, float(im["x1"])) - max(0.0, float(im["x0"]))
        ih = min(h, float(im["bottom"])) - max(0.0, float(im["top"]))
        cover += max(0.0, iw) * max(0.0, ih)
    return min(1.0, cover / (w * h))


def hidden_share(page):
    """The share of the characters of a pdfium page that are never painted
    (text render mode 3 or 7): the text a scanner's OCR lays over its
    picture. 0 with no text."""
    import pypdfium2.raw as raw

    hidden = total = 0
    text_page = page.get_textpage()
    try:
        for obj in page.get_objects(filter=(raw.FPDF_PAGEOBJ_TEXT,), max_depth=FORM_DEPTH):
            # Bytes of UTF-16 with the closing zero.
            n = max(0, raw.FPDFTextObj_GetText(obj.raw, text_page.raw, None, 0) // 2 - 1)
            total += n
            if raw.FPDFTextObj_GetTextRenderMode(obj.raw) in HIDDEN_MODES:
                hidden += n
    finally:
        text_page.close()
    return hidden / total if total else 0.0


def scan_with_hidden_text(pl, pdf, i):
    """Whether a page with a text layer is a scan all the same: a picture of
    a page whose text layer is mostly hidden. That text is what an old OCR
    made of the picture, wrong where a person wrote by hand, and nothing says
    where, so the Scan reader reads the page (owner decision 2026-12-30). A
    page whose facts cannot be read keeps its text layer."""
    try:
        if picture_cover(pl) < PICTURE_PAGE_COVER:
            return False
        page = pdf[i]
        try:
            return hidden_share(page) >= HIDDEN_TEXT_SHARE
        finally:
            page.close()
    except Exception:  # noqa: BLE001 - not known to be a scan: its text layer stands
        return False


def typed_short(pl):
    """Whether a page with a short text layer is a typed page: no picture
    covers half of it or more, and it draws fewer than FIGURE_MIN_OBJECTS
    lines, boxes and curves. A page whose facts cannot be read is not."""
    try:
        area = float(pl.width) * float(pl.height)
        for im in pl.images:
            w = float(im["x1"]) - float(im["x0"])
            h = float(im["bottom"]) - float(im["top"])
            if w * h >= 0.5 * area:
                return False
        return len(pl.lines) + len(pl.rects) + len(pl.curves) < FIGURE_MIN_OBJECTS
    except Exception:  # noqa: BLE001 - not known to be typed: drawn and read
        return False


def runs_down(ink):
    """Whether the text of a page runs down the paper: of its letters, more
    have their next letter above or below than beside them. The letters of a
    word stand closer than its lines, and the digits of a number closer than
    the rows of a table, so this holds for a table and a form too."""
    import cv2

    _, _, stats, centres = cv2.connectedComponentsWithStats(ink.astype(np.uint8), connectivity=8)
    w, h = stats[1:, 2], stats[1:, 3]
    long, short = np.maximum(w, h), np.minimum(w, h)
    at = centres[1:][(long >= GLYPH_SIDES[0]) & (long <= GLYPH_SIDES[1]) & (short >= 3)].astype(np.float32)
    if len(at) < GLYPHS_MIN:
        return False
    beside = below = 0
    asked = np.unique(np.linspace(0, len(at) - 1, min(len(at), GLYPHS_ASKED)).astype(int))
    for part in np.array_split(asked, max(1, len(asked) // 200)):
        apart = np.abs(at[part][:, None, :] - at[None, :, :])
        far = apart.sum(axis=2)
        far[np.arange(len(part)), part] = np.inf
        dx, dy = apart[np.arange(len(part)), far.argmin(axis=1)].T
        beside += int((dx > 2 * dy).sum())
        below += int((dy > 2 * dx).sum())
    return below > beside


def sure_words(arr):
    """How many words of 3 or more letters or digits Tesseract is sure of."""
    png = io.BytesIO()
    Image.fromarray(arr, "L").save(png, "PNG")
    try:
        done = subprocess.run(
            ["tesseract", "stdin", "stdout", "--psm", "11", "--dpi", str(BANDS_DPI), "tsv"],
            input=png.getvalue(),
            capture_output=True,
            timeout=TURN_TIMEOUT_S,
            env={**os.environ, "OMP_THREAD_LIMIT": "1"},
        )
    except (OSError, subprocess.SubprocessError):
        return 0
    cells = (ln.split("\t") for ln in done.stdout.decode("utf-8", "replace").splitlines()[1:])
    return sum(
        1
        for c in cells
        if len(c) == 12 and float(c[10]) >= TURN_WORD_CONF and sum(map(str.isalnum, c[11])) >= 3
    )


def turn_of(arr):
    """The turn, in degrees clockwise, that makes a page whose text runs down
    the paper upright: 90, 270, or None when neither way reads better."""
    words = {90: sure_words(np.rot90(arr, 3)), 270: sure_words(np.rot90(arr))}
    best, other = sorted(words, key=words.get, reverse=True)
    if words[best] < max(TURN_WORDS_MIN, TURN_WORDS_RATIO * words[other]):
        return None
    return best


def band_lines(arr, drawn_dpi):
    """The text lines of a scanned page with no OCR: the ink bands in ten
    vertical strips (a skew of a degree or two keeps its rows), counted on a
    picture of BANDS_DPI after a 3 px median (specks out), a run of
    BAND_MIN_ROWS rows or more a line, the most of any strip. A page whose
    text runs down the paper is turned first (runs_down): its letters would
    count as lines, two to three times too many. Returns (lines, whether the
    text runs down the paper). On a page too
    faint or noisy it finds too few, never too many (the scan bench,
    2026-11-19): a low count only weakens the check it feeds."""
    from PIL import ImageFilter

    im = Image.fromarray(arr, "L")
    k = min(1.0, BANDS_DPI / max(1.0, drawn_dpi))
    if k < 1.0:
        im = im.resize((max(1, round(im.width * k)), max(1, round(im.height * k))), Image.BILINEAR)
    g = np.asarray(im.filter(ImageFilter.MedianFilter(3)))
    ink = g < 150
    down = runs_down(ink)
    if down:
        ink = ink.T
    h, w = ink.shape
    best = 0
    for s in range(10):
        x0 = int(w * s / 10)
        prof = ink[:, x0 : x0 + max(8, w // 10)].mean(axis=1)
        top = float(prof.max()) if prof.size else 0.0
        on = prof > max(0.02, 0.15 * top)
        n, run = 0, 0
        for v in list(on) + [False]:
            if v:
                run += 1
                continue
            if run >= BAND_MIN_ROWS:
                n += 1
            run = 0
        best = max(best, n)
    return best, down


def render(pdf, index, dpi):
    """A gray picture of a page at `dpi`, fewer dots for a sheet past
    MAX_PIXELS. Returns (array, the dots an inch it was drawn at)."""
    page = pdf[index]
    w_pt, h_pt = page.get_size()
    scale = min(dpi / 72.0, math.sqrt(MAX_PIXELS / max(1.0, w_pt * h_pt)))
    bitmap = page.render(scale=scale, grayscale=True)
    im = bitmap.to_pil().convert("L")
    arr = np.asarray(im)
    page.close()
    return arr, scale * 72.0


# ── the joining of tables over pages ────────────────────────────────────────


class Tables:
    """The tables of a run in reading order, with the one rule that joins a
    table to the one on the page before (the brief, section 4.2)."""

    def __init__(self, open_state, names_used=()):
        self.done = []  # closed tables (index rows written here)
        self.parts = []  # every table written in this window: (record, rows)
        self.open = None
        self.used = set(n.lower() for n in names_used)
        if isinstance(open_state, dict) and isinstance(open_state.get("tab"), str):
            self.open = {
                "tab": open_state["tab"],
                "heading": str(open_state.get("heading") or ""),
                "title": str(open_state.get("title") or ""),
                "header": [str(c) for c in (open_state.get("header") or [])],
                "columns": [str(c) for c in (open_state.get("columns") or [])],
                "edges": [float(e) for e in (open_state.get("edges") or [])],
                "first": int(open_state.get("first") or 0),
                "last": int(open_state.get("last") or 0),
                "rows": int(open_state.get("rows") or 0),
                "cells": int(open_state.get("cells") or 0),
                "empty": int(open_state.get("empty") or 0),
                "odd": int(open_state.get("odd") or 0),
                "low": int(open_state.get("low") or 0),
                "methods": [str(m) for m in (open_state.get("methods") or [])],
                "to_bottom": bool(open_state.get("to_bottom", True)),
                "carried": True,
                "data": [],
            }
            self.used.add(self.open["tab"].lower())

    def page(self, page, tables, min_conf):
        """The tables of one page, top to bottom. A page with no table ends
        an open one."""
        if not tables:
            self.close()
            return
        for i, t in enumerate(tables):
            if i == 0 and self.joins(t, page):
                rows, confs = t["rows"], t["confs"]
                if same_header(rows[0], self.open["header"]):
                    rows, confs = rows[1:], confs[1:]
                self.add(self.open, page, rows, confs, t, min_conf)
                self.open["odd"] += t["odd"]
                self.open["last"] = page
                self.open["to_bottom"] = t["to_bottom"]
                self.open["edges"] = t["edges"]
                continue
            self.close()
            # The first row is the header when it reads as one; else the
            # columns are `Column N` and every row is data, so a run on of a
            # table that did not join loses no row to its column names.
            has_header = header_like(t["rows"][0])
            if has_header and len(t["rows"]) < 2:
                # A header with no rows under it that goes on no table: its
                # text stays in the page's text.
                continue
            width = len(t["rows"][0])
            header = t["rows"][0] if has_header else [""] * width
            body, body_confs = (t["rows"][1:], t["confs"][1:]) if has_header else (t["rows"], t["confs"])
            rec = {
                "tab": None,
                "heading": t["heading"] or "",
                "title": t.get("title") or "",
                "header": header,
                "columns": column_names(header),
                "edges": t["edges"],
                "first": page,
                "last": page,
                "rows": 0,
                "cells": 0,
                "empty": 0,
                "odd": t["odd"],
                "low": 0,
                "methods": [],
                "to_bottom": t["to_bottom"],
                "carried": False,
                "data": [],
            }
            self.add(rec, page, body, body_confs, t, min_conf)
            self.open = rec
        if self.open is not None and not self.open["to_bottom"]:
            self.close()

    def joins(self, t, page):
        """The brief's rule (section 4.2): the open table ran to the bottom of
        its page, and this page's first table has its header, or no header
        and its column edges. One more: a new title over it starts a new
        table (TITLE_SCALE)."""
        o = self.open
        # The page right after its last: a window lost in between (the core
        # goes on from the state before it) ends the table.
        if o is None or not o["to_bottom"] or o["last"] != page - 1:
            return False
        if len(t["rows"][0]) != len(o["header"]):
            return False
        # A title is compared whole: "A1 REV 2" and "A2 REV 2" are two specs.
        if t.get("title") and norm_header([t["title"]]) != norm_header([o.get("title") or ""]):
            return False
        if same_header(t["rows"][0], o["header"]):
            return True
        return edges_match(t["edges"], o["edges"])

    def add(self, rec, page, rows, confs, t, min_conf):
        width = len(rec["header"])
        if t["method"] not in rec["methods"]:
            rec["methods"].append(t["method"])
        for r, cr in zip(rows, confs):
            r = (list(r) + [""] * width)[:width]
            rec["data"].append([page] + r)
            rec["rows"] += 1
            rec["cells"] += width
            rec["empty"] += sum(1 for c in r if not c)
            rec["low"] += sum(1 for c in cr if c is not None and c < min_conf)

    def close(self):
        if self.open is None:
            return
        rec = self.open
        self.open = None
        if rec["tab"] is None:
            rec["tab"] = self.name(rec, final=True)
        self.parts.append(rec)
        self.done.append(rec)

    def end(self, last_window):
        """The end of the window. The open table is closed on the last
        window; else its rows are written and it goes on in the next one."""
        if self.open is None:
            return None
        if last_window:
            self.close()
            return None
        rec = self.open
        if rec["tab"] is None:
            rec["tab"] = self.name(rec, final=False)
        self.parts.append(rec)
        self.open = None
        return {
            "tab": rec["tab"],
            "heading": rec["heading"],
            "title": rec["title"],
            "header": [c[:CELL_STATE_MAX] for c in rec["header"]],
            "columns": rec["columns"],
            "edges": rec["edges"],
            "first": rec["first"],
            "last": rec["last"],
            "rows": rec["rows"],
            "cells": rec["cells"],
            "empty": rec["empty"],
            "odd": rec["odd"],
            "low": rec["low"],
            "methods": rec["methods"],
            "to_bottom": rec["to_bottom"],
        }

    def name(self, rec, final):
        """`heading pN-M` (or `pN` for one page; `pN on` for a table that
        goes on past this window), cut, and ` (2)` for a second of a name."""
        head = (rec["heading"] or "Table")[:TAB_HEADING_MAX].strip() or "Table"
        a, b = rec["first"], rec["last"]
        pages = ("p%d" % a if a == b else "p%d-%d" % (a, b)) if final else "p%d on" % a
        base = "%s %s" % (head, pages)
        name, k = base, 2
        while name.lower() in self.used or name.lower() in RESERVED_TABS:
            name = "%s (%d)" % (base, k)
            k += 1
        self.used.add(name.lower())
        return name


HEADER_DIGITS_MAX = 0.15  # a header row is mostly letters: under this share of digits
HEADER_CELL_MAX = 40  # and no cell of it is longer than this


def header_like(row):
    """Whether a table's first row reads as its header: some cell has text,
    under HEADER_DIGITS_MAX of its characters are digits, and no cell is a
    sentence (HEADER_CELL_MAX). A row of data (sizes, codes, numbers) is not."""
    cells = [c or "" for c in row]
    chars = "".join(cells).replace(" ", "")
    if not chars or any(len(c) > HEADER_CELL_MAX for c in cells):
        return False
    return sum(ch.isdigit() for ch in chars) < HEADER_DIGITS_MAX * len(chars)


def column_names(header):
    """The tab's columns: Page, then the header's cells; an empty cell is
    `Column N`, a second of a name gets ` (2)`."""
    out, seen = [], {"page"}
    for i, c in enumerate(header):
        base = re.sub(r"\s+", " ", (c or "")).strip()[:COLUMN_NAME_MAX] or "Column %d" % (i + 1)
        name, k = base, 2
        while name.lower() in seen:
            name = "%s (%d)" % (base, k)
            k += 1
        seen.add(name.lower())
        out.append(name)
    return out


def quality_of(rec):
    """ok, or partial with a note that says why (the brief, section 4.4)."""
    notes = []
    if rec["odd"]:
        notes.append("%d of %d rows do not fill the header's %d columns" % (rec["odd"], rec["rows"], len(rec["header"])))
    if rec["cells"] and rec["empty"] / rec["cells"] >= EMPTY_CELLS_OK:
        notes.append("%d of %d cells are empty" % (rec["empty"], rec["cells"]))
    if rec["low"]:
        notes.append("%d cells read below the OCR confidence floor" % rec["low"])
    return ("partial" if notes else "ok"), "; ".join(notes)


# ── the step ────────────────────────────────────────────────────────────────


def window_of(request, pages_here):
    """Where this part sits in the file: its first page (1 for a whole
    file), the file's page count, and whether it is the last part. In a
    windowed run (`needs.window`) the core says `pageFrom`, `pageTo` and
    `pagesTotal` (PipelineStepRequest); with none, the part is the whole
    file."""

    def whole(v):
        return v if isinstance(v, int) and not isinstance(v, bool) and v >= 1 else None

    first = whole(request.get("pageFrom")) or 1
    total = whole(request.get("pagesTotal"))
    if total is not None:
        return first, total, first + pages_here - 1 >= total
    return first, first + pages_here - 1, True


def read_pages(path, job, opts, request):
    import pdfplumber
    import pypdfium2 as pdfium

    text_min = int(option(opts, "text_min_chars", TEXT_MIN_CHARS, 1, 10_000))
    want_tables = opts.get("tables", True) is not False

    pages = {}
    warnings = []
    tables_by_page = {}
    turns_s = 0.0

    pdf = pdfium.PdfDocument(path)
    try:
        count = len(pdf)
        first, total, last_window = window_of(request, count)

        def note(word_):
            if word_ not in warnings:
                warnings.append(word_)

        try:
            doc = pdfplumber.open(path)
        except Exception:  # noqa: BLE001 - pdfminer cannot parse it: every page is drawn and marked
            doc = None
            note(TEXT_LAYER_FAILED)
        try:
            for i in range(count):
                n = first + i
                pl, raw, text, paper = None, [], "", "unknown"
                try:
                    if doc is not None:
                        pl = doc.pages[i]
                        w_pt, h_pt = float(pl.width), float(pl.height)
                        paper = paper_of(w_pt * 25.4 / 72, h_pt * 25.4 / 72)
                        raw = pl.extract_words(extra_attrs=["size"])
                        text = pl.extract_text() or ""
                except Exception:  # noqa: BLE001 - a page pdfminer cannot read is drawn and marked
                    pl, raw, text = None, [], ""
                # A typed page: its text layer holds text_min characters, or
                # fewer on a page that is no scan and no vector figure (a
                # section divider, a title page). A typed page is never sent
                # to a model. A scan with an old OCR layer is no typed page:
                # its text is not taken.
                if (
                    pl is not None
                    and (nonspace(text) >= text_min or (nonspace(text) > 0 and typed_short(pl)))
                    and not scan_with_hidden_text(pl, pdf, i)
                ):
                    words = [word(w["text"], w["x0"], w["top"], w["x1"], w["bottom"]) for w in raw]
                    pages[n] = {"paper": paper, "method": "text", "text": text.strip()}
                    if want_tables:
                        try:
                            tables_by_page[n] = text_page_tables(pl, words, lines_of(words), n, w_pt, h_pt)
                        except Exception:  # noqa: BLE001 - its text stands; its tables are not found
                            note(TABLES_FAILED)
                    pl.close()
                    continue
                if pl is not None:
                    pl.close()
                # A scanned page (no usable text layer): drawn, with no OCR, to
                # tell a blank page and a figure from a page of text.
                try:
                    arr, drawn = render(pdf, i, BANDS_DPI)
                except Exception:  # noqa: BLE001 - pdfium cannot draw the page: vision tries
                    pages[n] = {"paper": paper, "method": "vision", "why": "failed", "text": ""}
                    note(RENDER_FAILED)
                    continue
                ink = float((arr < INK_LEVEL).mean())
                lines, down = band_lines(arr, drawn) if ink > 0.0 else (0, False)
                if ink == 0.0 or (ink < BLANK_INK_SHARE and lines == 0):
                    # No ink, or a speck with no line of text: no paid read.
                    pages[n] = {"paper": paper, "method": "blank", "text": ""}
                else:
                    # The Scan reader reads it (the Agent); a page its engine
                    # finds mostly a figure goes on to vision (the core).
                    pages[n] = {"paper": paper, "method": "vision", "why": SCAN_WHY, "lines": lines, "text": ""}
                    if down and turns_s < TURNS_MAX_S:
                        began = time.time()
                        pages[n]["turn"] = turn_of(arr)
                        turns_s += time.time() - began
                    elif down:
                        note(TURNS_CUT)
        finally:
            if doc is not None:
                doc.close()
    finally:
        pdf.close()
    return {
        "first": first,
        "count": count,
        "total": total,
        "last_window": last_window,
        "pages": pages,
        "tables": tables_by_page,
        "warnings": warnings,
    }


def heading_of_text(text):
    for ln in text.splitlines():
        h = clean_heading(ln)
        if len(h) >= 4:
            return h[:120]
    return ""


def text_col(name):
    return {"name": name, "type": "text"}


def num_col(name):
    return {"name": name, "type": "number"}


def build(read, state):
    first, count = read["first"], read["count"]
    pages = read["pages"]
    open_state = state.get("open") if isinstance(state, dict) else None
    joined = Tables(open_state)
    for n in range(first, first + count):
        joined.page(n, read["tables"].get(n, []), 0)
    carry = joined.end(read["last_window"])

    tabs = []
    page_rows = [
        [
            n,
            p["paper"],
            p["method"],
            p.get("why"),
            nonspace(p["text"]),
            p.get("lines"),
            p["text"],
            p.get("turn"),
        ]
        for n, p in sorted(pages.items())
    ]
    tabs.append(
        {
            "name": PAGES_TAB,
            "columns": [
                num_col("Page"),
                text_col("Paper"),
                text_col("Method"),
                text_col("Why"),
                num_col("Chars"),
                num_col("Lines"),
                text_col("Text"),
                num_col("Turn"),
            ],
            "rows": page_rows,
        }
    )
    index = []
    partial = 0
    for rec in joined.done:
        q, note = quality_of(rec)
        partial += q == "partial"
        pages_txt = "%d" % rec["first"] if rec["first"] == rec["last"] else "%d-%d" % (rec["first"], rec["last"])
        index.append([rec["tab"], rec["heading"], pages_txt, rec["rows"], len(rec["header"]), ", ".join(rec["methods"]), q, note])
    if index:
        tabs.append(
            {
                "name": TABLES_TAB,
                "columns": [text_col(c) for c in ("Tab", "Title", "Pages")]
                + [num_col("Rows"), num_col("Columns")]
                + [text_col(c) for c in ("Method", "Quality", "Note")],
                "rows": index,
            }
        )
    if not (isinstance(state, dict) and state.get("file") is True):
        # One File row for the file, with its kind: the first window that is
        # read writes it (its state says so after), so a lost window 1 does
        # not lose the kind, and with it the Agent's run.
        tabs.append(
            {
                "name": FILE_TAB,
                "columns": [text_col("Kind"), text_col("Rules kind"), num_col("Rules version"), num_col("Pages")],
                "rows": [["book", "book", PDF_KIND_RULES_VERSION, read["total"]]],
            }
        )
    for rec in joined.parts:
        if not rec["data"]:
            continue
        tabs.append(
            {
                "name": rec["tab"],
                "columns": [num_col("Page")] + [text_col(c) for c in rec["columns"]],
                "rows": rec["data"],
            }
        )

    methods = {m: sum(1 for p in pages.values() if p["method"] == m) for m in ("text", "vision", "blank")}
    scanned = sum(1 for p in pages.values() if p.get("why") == SCAN_WHY)
    counts = dict(methods, scan=scanned, pages=count, tables=len(joined.done), partial=partial)
    # The run's totals so far: the windows before this one (the state), and
    # this one. The last window's description stands for the file
    # (mergeWindowWrite), so it says the whole book.
    before = state.get("totals") if isinstance(state, dict) and isinstance(state.get("totals"), dict) else {}
    totals = {k: v + int(before.get(k) or 0) for k, v in counts.items()}
    desc = "A book of %d pages: %d text, %d scanned (the Scan reader), %d for vision, %d blank; %d tables" % (
        read["total"], totals["text"], totals["scan"], totals["vision"] - totals["scan"], totals["blank"], totals["tables"])
    if totals["partial"]:
        desc += " (%d partial; see the tab Tables)" % totals["partial"]
    desc += "."
    if totals["pages"] < read["total"]:
        desc += " %d pages of %d are in this read." % (totals["pages"], read["total"])
    text = "\n\n".join("## Page %d\n\n%s" % (n, pages[n]["text"]) if pages[n]["text"] else "## Page %d" % n for n in sorted(pages))
    next_state = None
    if not read["last_window"]:
        next_state = {"totals": totals, "file": True}
        if carry is not None:
            next_state["open"] = carry
    return tabs, desc[:300], text, counts, next_state


def step(request, path, job):
    opts = request.get("options") or {}
    ext = str((request.get("file") or {}).get("ext", "")).lower()
    if ext != "pdf":
        return {"status": "not_mine"}
    state = request.get("state") if isinstance(request.get("state"), dict) else {}
    if state.get("facts") is True:
        # The body is a router's page facts, not the file: not a book's.
        return {"status": "not_mine"}
    try:
        read = read_pages(path, job, opts, request)
    except ImportError as e:
        return {"status": "failed", "warnings": ["a library of this Reader is missing: %s" % e.name]}
    except Exception as e:  # noqa: BLE001 - pdfium's own errors: the file is not a PDF it opens
        return {"status": "failed", "warnings": ["the PDF could not be opened: %s" % type(e).__name__]}
    tabs, desc, text, counts, next_state = build(read, state)
    result = {
        "status": "ok",
        "warnings": read["warnings"],
        "counts": counts,
        "calls": [
            {
                "call": "tool",
                "tool": "file_tabs_write",
                "input": {"tabs": tabs, "description": desc, "text": text},
            }
        ],
    }
    if next_state is not None:
        result["state"] = next_state
    return result


def main():
    job = sys.argv[1]
    with open(os.path.join(job, "request.json"), encoding="utf-8") as f:
        request = json.load(f)
    started = time.time()
    result = step(request, os.path.join(job, "in.bin"), job)
    result.setdefault("counts", {})["read_ms"] = int((time.time() - started) * 1000)
    with open(os.path.join(job, "result.json"), "w", encoding="utf-8") as f:
        json.dump(result, f)


if __name__ == "__main__":
    main()
