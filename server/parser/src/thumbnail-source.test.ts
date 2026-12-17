/**
 * The picture a thumbnail is made of (./thumbnail-source.ts): which files
 * are drawn to a PNG first, and a PDF's page 1 drawn for real.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { thumbnailImage } from '@mantle/files/readers/image';
import { isPdfMime, isTiffMime, pdfThumbScale, thumbnailSource } from './thumbnail-source';

/** A PDF of `pages` pages of 200 x 100 points, each with one filled box. */
function pdfOf(pages: number): Buffer {
  const objs: string[] = [];
  const kids = Array.from({ length: pages }, (_, i) => `${3 + i * 2} 0 R`).join(' ');
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`);
  for (let i = 0; i < pages; i++) {
    const content = '0 0 1 rg 20 20 160 60 re f';
    objs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents ${4 + i * 2} 0 R /Resources << >> >>`,
    );
    objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  }
  let out = '%PDF-1.4\n';
  const at: number[] = [];
  objs.forEach((o, i) => {
    at.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const a of at) out += `${String(a).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

async function jobWith(bytes: Buffer): Promise<{ dir: string; input: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'thumb-src-'));
  const input = path.join(dir, 'in.bin');
  await fs.writeFile(input, bytes);
  return { dir, input };
}

const pngSize = (b: Buffer) => [b.readUInt32BE(16), b.readUInt32BE(20)];

describe('thumbnailSource', () => {
  it('knows a PDF and a TIFF by their type', () => {
    expect(isPdfMime('application/pdf')).toBe(true);
    expect(isPdfMime('Application/PDF; charset=binary')).toBe(true);
    expect(isPdfMime('application/pdfx')).toBe(false);
    expect(isTiffMime('image/tiff')).toBe(true);
    expect(isTiffMime('image/tif')).toBe(true);
    expect(isTiffMime('image/png')).toBe(false);
  });

  it('draws a tile at 72 dpi and a view copy at twice that', () => {
    expect(pdfThumbScale(512)).toBe(1);
    expect(pdfThumbScale(2048)).toBe(2);
  });

  it('an image of another type is its own source', async () => {
    const job = await jobWith(Buffer.from('the bytes'));
    expect((await thumbnailSource(job, 'image/png', 512, 60_000)).toString()).toBe('the bytes');
  });

  it('a PDF gives a PNG of its page 1 only, and a thumbnail is made of it', async () => {
    const job = await jobWith(pdfOf(3));
    const tile = await thumbnailSource(job, 'application/pdf', 512, 60_000);
    expect(tile.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect(pngSize(tile)).toEqual([200, 100]);
    const view = await thumbnailSource(job, 'application/pdf', 2048, 60_000);
    expect(pngSize(view)).toEqual([400, 200]);
    const jpeg = await thumbnailImage(tile, false, 64, 'jpeg');
    expect(jpeg.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  }, 60_000);

  // With the CAD tier's venv only (Pillow): the image, or a bench with
  // PARSER_PYTHON. cad/tests/test_tiff_copy.py holds the copy itself.
  it.skipIf(!process.env.PARSER_PYTHON)(
    'a TIFF gives a PNG of at most the size asked; bytes that are no TIFF fail',
    async () => {
      // A 1-bit TIFF of 64 x 32 with no compression: 8 bytes a row.
      const w = 64;
      const h = 32;
      const tags: [number, number, number][] = [
        [256, 4, w],
        [257, 4, h],
        [258, 3, 1],
        [259, 3, 1],
        [262, 3, 1],
        [273, 4, 8],
        [277, 3, 1],
        [278, 4, h],
        [279, 4, (w / 8) * h],
      ];
      const pixels = Buffer.alloc((w / 8) * h, 0xaa);
      const ifd = Buffer.alloc(2 + tags.length * 12 + 4);
      ifd.writeUInt16LE(tags.length, 0);
      tags.forEach(([tag, type, value], i) => {
        const at = 2 + i * 12;
        ifd.writeUInt16LE(tag, at);
        ifd.writeUInt16LE(type, at + 2);
        ifd.writeUInt32LE(1, at + 4);
        if (type === 3) ifd.writeUInt16LE(value, at + 8);
        else ifd.writeUInt32LE(value, at + 8);
      });
      const head = Buffer.alloc(8);
      head.write('II*\0', 0, 'latin1');
      head.writeUInt32LE(8 + pixels.length, 4);
      const job = await jobWith(Buffer.concat([head, pixels, ifd]));
      const png = await thumbnailSource(job, 'image/tiff', 16, 60_000);
      expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
      expect(pngSize(png)).toEqual([16, 8]);
      expect(await fs.readdir(job.dir)).toEqual(['in.bin']);
      const bad = await jobWith(Buffer.from('not a tiff at all'));
      await expect(thumbnailSource(bad, 'image/tiff', 16, 60_000)).rejects.toThrow(/TIFF copy/);
    },
    60_000,
  );

  it('bytes that are no PDF fail, so the file keeps its type icon', async () => {
    const job = await jobWith(Buffer.from('not a pdf at all'));
    await expect(thumbnailSource(job, 'application/pdf', 512, 60_000)).rejects.toThrow();
  }, 60_000);
});
