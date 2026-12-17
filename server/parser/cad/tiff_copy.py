"""A PNG copy of page 1 of a TIFF, small enough for a thumbnail.

A browser shows no TIFF and the parser's canvas decodes none, so a file's
thumbnail and its view copy (packages/files/src/thumbnail.ts) are made of
this PNG. Any TIFF Pillow reads: 1 bit, gray, colour, strips or tiles.

Run:
    python tiff_copy.py <input> <out.png> <maxDim>

It writes <out.png>, at most <maxDim> on its long edge and never larger than
the image. Exit 0 with the file written, or exit 1 with one line on stderr.

Libraries: the parser's venv (Pillow with libtiff).
"""

from __future__ import annotations

import sys

from PIL import Image

# The most pixels an image may have to be decoded here: 100 MP, the limit of
# the parser's other pictures (packages/files/src/image-read.ts). A scanned
# drawing past it has its Reader's picture as its preview.
# The check is ours (copy, below), made on the header before any decode.
# Pillow's own limit is left as it is: it is one value for the process, and
# the raster reader of this folder sets it for its 1-bit plots.
MAX_PIXELS = 100_000_000


def copy(src, dst, max_dim):
    with Image.open(src) as im:
        if im.format != "TIFF":
            raise ValueError("not a TIFF")
        w, h = im.size
        if w <= 0 or h <= 0:
            raise ValueError("the image has no size")
        if w * h > MAX_PIXELS:
            raise ValueError("the image is %d x %d pixels, past the limit" % (w, h))
        im.seek(0)
        # 1 bit, palette, CMYK, 16 bit: all to what a PNG and a canvas take.
        if im.mode in ("RGBA", "LA", "PA") or "transparency" in im.info:
            out = im.convert("RGBA")
        elif im.mode in ("1", "L", "I;16", "I", "F"):
            out = im.convert("L")
        else:
            out = im.convert("RGB")
        out.thumbnail((max_dim, max_dim), Image.LANCZOS)
        out.save(dst, "PNG")


def main():
    if len(sys.argv) != 4:
        sys.stderr.write("usage: tiff_copy.py <input> <out.png> <maxDim>\n")
        return 1
    try:
        max_dim = max(16, min(4096, int(sys.argv[3])))
        copy(sys.argv[1], sys.argv[2], max_dim)
    except Exception as e:  # one line for the job's failure, never a trace
        sys.stderr.write("tiff_copy: %s\n" % str(e)[:300])
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
