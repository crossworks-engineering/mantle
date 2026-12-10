/**
 * A legacy sheet name over bytes that are no workbook. Web tools "export to
 * Excel" as an HTML page saved with an `.xls` name, and a picture is
 * sometimes saved as `.xls` too. Such a file is read as what its bytes are:
 * the page by the markup reader, the picture by vision.
 *
 * A real `.xls` is a compound file (`d0cf11e0`) and an `.xlsb` a zip
 * (`PK`): neither starts like a page or a picture, so a real workbook is
 * never touched. Two checks, nothing else: the page's head, the picture's
 * magic.
 */
import { LEGACY_SHEET_EXTS } from './slug';

/** The heads of the pictures vision reads, by the extension they are. */
const PICTURE_HEADS: readonly { ext: string; head: Buffer }[] = [
  { ext: 'jpg', head: Buffer.from([0xff, 0xd8, 0xff]) },
  { ext: 'png', head: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
];

/** True when the bytes open as an HTML page: past a UTF-8 BOM and white
 *  space, `<html`, `<!doctype html` or `<table` (an export of one table). */
export function isHtmlBytes(bytes: Buffer): boolean {
  const head = bytes
    .subarray(0, 1024)
    .toString('latin1')
    .replace(/^\xef\xbb\xbf/, '')
    .trimStart()
    .toLowerCase();
  return /^<(!doctype html|html|table)\b/.test(head);
}

/** The extension a legacy sheet's bytes are when they are no workbook:
 *  `html` for a page, `jpg` or `png` for a picture. Any other extension,
 *  and a real workbook, keep the extension given. */
export function sheetBytesExt(bytes: Buffer, ext: string): string {
  if (!LEGACY_SHEET_EXTS.has(ext)) return ext;
  if (isHtmlBytes(bytes)) return 'html';
  return PICTURE_HEADS.find((p) => bytes.subarray(0, p.head.length).equals(p.head))?.ext ?? ext;
}
