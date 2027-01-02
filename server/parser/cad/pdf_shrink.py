"""The pictures of a PDF that are past the pixel cap of its readers, made
smaller in place (server/parser/src/pdf-shrink.ts).

pdfjs leaves an embedded picture out when it declares more pixels than its
cap, with no error. A large sheet scanned as one picture is such a picture
(A0 at 300 dpi is about 139 M pixels), so its page read as blank. Here each
such picture is drawn again under the cap, and takes the place of the old one
in the same object of the file. Nothing else changes: the page, its text
layer, its lines and stamps, and the place of the picture on it stay as they
are, so every reader reads the file as it is, with its scan.

How: qpdf lists the objects as JSON; a PDF of one page a picture is made of
the same objects (qpdf again), pypdfium2 draws each page (it takes a picture
of any size, line by line), and qpdf writes the new pictures into the file.
A soft mask or a stencil mask past the cap is a picture of its own object and
gets the same. A stencil stays a stencil (1 bit), so what is under it shows.

Kept simple on purpose:
  - a picture that cannot be drawn, or whose decode could take more memory
    than the job has (MAX_JPX_BYTES), stays as it is: the read then says
    "Large image not read", as before;
  - no new picture is started after `seconds`: those done are written.

Usage: pdf_shrink.py <in.pdf> <out.pdf> <max_pixels> <seconds> [pages].
`pages` (1,2,7): only the pictures on these pages; left out, all of them.
Prints one JSON line: {"found": n, "shrunk": m}. out.pdf is written only when
m > 0.
"""

from __future__ import annotations

import json
import math
import os
import re
import subprocess
import sys
import tempfile
import time
import zlib

import pypdfium2 as pdfium

# The share of the cap a picture is drawn to: its sides are whole numbers.
FIT_SHARE = 0.97
QUALITY = 85
# The longest side of a page of the drawing PDF, in points (the PDF limit).
MAX_SIDE_PT = 14_400
# A JPEG 2000 picture is decoded whole, at 4 bytes a sample; every other
# filter is read line by line.
MAX_JPX_BYTES = 1_500_000_000
# A stencil's dot is ink from this share of ink on: a thin line stays.
STENCIL_INK = 0.25


def qpdf(*args: str) -> bytes:
    """qpdf's output. Exit 3 is "done, with warnings" (a repaired xref)."""
    done = subprocess.run(["qpdf", "--no-warn", *args], capture_output=True)
    if done.returncode not in (0, 3):
        raise RuntimeError("qpdf: " + done.stderr.decode("utf8", "replace").strip()[-300:])
    return done.stdout


def update(src: str, out: str, head: dict, objects: dict, work: str) -> None:
    """`src` with `objects` in place of its own, written to `out`."""
    at = os.path.join(work, "update.json")
    with open(at, "w", encoding="utf8") as f:
        json.dump({"version": 2, "qpdf": [head, objects]}, f)
    qpdf("--decrypt", "--update-from-json=" + at, src, out)


def large_images(objects: dict, max_pixels: int) -> list[tuple[str, dict, int, int]]:
    """The pictures past the cap: the object, its dictionary, its sides."""

    def value(v):
        return objects.get("obj:" + v, {}).get("value") if isinstance(v, str) else v

    out = []
    for name, obj in objects.items():
        d = (obj.get("stream") or {}).get("dict") if isinstance(obj, dict) else None
        if not d or d.get("/Subtype") != "/Image":
            continue
        w, h = value(d.get("/Width")), value(d.get("/Height"))
        if isinstance(w, int) and isinstance(h, int) and w > 0 and h > 0 and w * h > max_pixels:
            out.append((name, d, w, h))
    return out


def on_pages(objects: dict, pages: set[int]) -> set[str]:
    """The names of the objects the pages `pages` (from 1) use: all that a page
    names, but its parent and another page."""

    def value(name: str):
        obj = objects.get(name) or {}
        return obj["value"] if "value" in obj else (obj.get("stream") or {}).get("dict")

    def refs(v) -> list[str]:
        if isinstance(v, str):
            return ["obj:" + v] if re.fullmatch(r"\d+ \d+ R", v) else []
        if isinstance(v, dict):
            return [r for k, x in v.items() if k != "/Parent" for r in refs(x)]
        return [r for x in v for r in refs(x)] if isinstance(v, list) else []

    def walk(start: list[str], is_page) -> set[str]:
        seen: set[str] = set()
        todo = list(start)
        while todo:
            name = todo.pop()
            if name not in seen and not is_page(name):
                seen.add(name)
                todo += refs(value(name))
        return seen

    # The pages in order: the leaves of the page tree, each with its
    # resources: its own, or those nearest above it.
    leaves: list[tuple[str, list[str]]] = []
    root = value("obj:" + objects["trailer"]["value"]["/Root"]) or {}
    todo = [(r, []) for r in refs(root.get("/Pages"))]
    seen: set[str] = set()
    while todo:
        name, above = todo.pop()
        node = value(name)
        if name in seen or not isinstance(node, dict):
            continue
        seen.add(name)
        if "/Resources" in node:
            above = refs(node["/Resources"])
        kids = node.get("/Kids")
        if kids is None:
            leaves.append((name, above))
            continue
        kids = value("obj:" + kids) if isinstance(kids, str) else kids
        todo += [(r, above) for r in reversed(refs(kids))]
    names = {name for name, _ in leaves}
    start = [r for n, (name, above) in enumerate(leaves, 1) if n in pages for r in above + refs(value(name))]
    return walk(start, names.__contains__)


def is_gray(d: dict) -> bool:
    return d.get("/ImageMask") is True or d.get("/ColorSpace") in ("/DeviceGray", "/CalGray")


def too_much_memory(d: dict, w: int, h: int) -> bool:
    filters = d.get("/Filter")
    jpx = "/JPXDecode" in (filters if isinstance(filters, list) else [filters])
    return jpx and w * h * (1 if is_gray(d) else 3) * 4 > MAX_JPX_BYTES


def draw(page, d: dict, scale: float, at: str) -> dict:
    """The picture of `page` as the data of an image at `at`, and the image's
    new dictionary."""
    gray = is_gray(d)
    pic = page.render(scale=scale, grayscale=gray).to_pil().convert("L" if gray else "RGB")
    new = {
        "/Type": "/XObject",
        "/Subtype": "/Image",
        "/Width": pic.width,
        "/Height": pic.height,
    }
    if d.get("/ImageMask") is True:
        # The page is drawn black on white. A 0 bit of a stencil is ink.
        line = round(255 * (1 - STENCIL_INK))
        bits = pic.point([0 if v <= line else 255 for v in range(256)]).convert("1", dither=0)
        with open(at, "wb") as f:
            f.write(zlib.compress(bits.tobytes(), 6))
        return {**new, "/ImageMask": True, "/BitsPerComponent": 1, "/Filter": "/FlateDecode"}
    pic.save(at, "JPEG", quality=QUALITY)
    # Its masks are pictures of their own objects, of any size. A colour key
    # (a list) names the old samples: a JPEG has no exact ones, so it goes.
    masks = {k: d[k] for k in ("/SMask", "/Mask") if isinstance(d.get(k), str)}
    return {
        **new,
        **masks,
        "/ColorSpace": "/DeviceGray" if gray else "/DeviceRGB",
        "/BitsPerComponent": 8,
        "/Filter": "/DCTDecode",
    }


def shrink(src: str, out: str, max_pixels: int, seconds: float, pages: set[int] | None = None) -> dict:
    end = time.monotonic() + seconds
    head, objects = json.loads(qpdf("--json=2", "--json-key=qpdf", src))["qpdf"]
    found = large_images(objects, max_pixels)
    if found and pages is not None:
        used = on_pages(objects, pages)
        found = [f for f in found if f[0] in used]
    todo = [f for f in found if not too_much_memory(*f[1:])]
    if not todo:
        return {"found": len(found), "shrunk": 0}
    with tempfile.TemporaryDirectory(dir=os.path.dirname(os.path.abspath(out))) as work:
        # A PDF of one page a picture, of the file's own objects: each
        # picture without its masks, over the whole page.
        last = head["maxobjectid"]
        root = objects["trailer"]["value"]["/Root"]
        pages = f"{last + 1} 0 R"
        kids = [f"{last + 2 + 2 * i} 0 R" for i in range(len(todo))]
        one = {
            "obj:" + root: {"value": {"/Type": "/Catalog", "/Pages": pages}},
            "obj:" + pages: {"value": {"/Type": "/Pages", "/Kids": kids, "/Count": len(kids)}},
        }
        scales = []
        for i, (name, d, w, h) in enumerate(todo):
            pt = min(1.0, MAX_SIDE_PT / max(w, h))
            scales.append(math.sqrt(max_pixels * FIT_SHARE / (w * h)) / pt)
            content = f"{last + 3 + 2 * i} 0 R"
            text = os.path.join(work, f"{i}.txt")
            with open(text, "w", encoding="ascii") as f:
                f.write(f"0 g {w * pt:.4f} 0 0 {h * pt:.4f} 0 0 cm /Im Do")
            one["obj:" + kids[i]] = {
                "value": {
                    "/Type": "/Page",
                    "/Parent": pages,
                    "/MediaBox": [0, 0, round(w * pt, 4), round(h * pt, 4)],
                    "/Resources": {"/XObject": {"/Im": name[len("obj:") :]}},
                    "/Contents": content,
                }
            }
            one["obj:" + content] = {"stream": {"dict": {}, "datafile": text}}
            bare = {k: v for k, v in d.items() if k not in ("/SMask", "/Mask")}
            one[name] = {"stream": {"dict": bare}}
        drawing = os.path.join(work, "pictures.pdf")
        update(src, drawing, head, one, work)

        new = {}
        pdf = pdfium.PdfDocument(drawing)
        try:
            for i, (name, d, _, _) in enumerate(todo):
                if time.monotonic() >= end:
                    break
                at = os.path.join(work, f"{i}.bin")
                try:
                    page = pdf[i]
                    try:
                        new[name] = {"stream": {"dict": draw(page, d, scales[i], at), "datafile": at}}
                    finally:
                        page.close()
                except (pdfium.PdfiumError, MemoryError, OSError, ValueError):
                    continue  # it stays as it is, and the read says so
        finally:
            pdf.close()
        if new:
            update(src, out, head, new, work)
    return {"found": len(found), "shrunk": len(new)}


def main(argv: list[str]) -> int:
    if len(argv) not in (5, 6):
        print("usage: pdf_shrink.py <in.pdf> <out.pdf> <max_pixels> <seconds> [pages]", file=sys.stderr)
        return 2
    pages = {int(n) for n in argv[5].split(",")} if len(argv) == 6 else None
    print(json.dumps(shrink(argv[1], argv[2], int(argv[3]), float(argv[4]), pages)))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
