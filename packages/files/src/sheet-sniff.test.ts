/**
 * A legacy sheet name over a page or a picture takes the type of its bytes;
 * a real workbook, and any other name, keep theirs. Made-up bytes only.
 */
import { describe, expect, it } from 'vitest';
import { isHtmlBytes, sheetBytesExt } from './sheet-sniff';

const CFB = Buffer.concat([
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
  Buffer.alloc(504, 0),
]);
const ZIP = Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.alloc(100, 0)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 1)]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(100, 1),
]);
const page = (s: string) => Buffer.from(s);

describe('sheetBytesExt', () => {
  it('an HTML page saved as .xls is html, past white space and a BOM', () => {
    expect(sheetBytesExt(page('\r\n  \t<html><body><table></table></body></html>'), 'xls')).toBe(
      'html',
    );
    expect(sheetBytesExt(page('﻿<!DOCTYPE html><html></html>'), 'xls')).toBe('html');
    expect(sheetBytesExt(page('<TABLE><tr><td>1</td></tr></TABLE>'), 'xlsb')).toBe('html');
  });

  it('a picture saved as .xls is the picture it is', () => {
    expect(sheetBytesExt(JPEG, 'xls')).toBe('jpg');
    expect(sheetBytesExt(PNG, 'xls')).toBe('png');
  });

  it('a real .xls and .xlsb keep their extension', () => {
    expect(sheetBytesExt(CFB, 'xls')).toBe('xls');
    expect(sheetBytesExt(ZIP, 'xlsb')).toBe('xlsb');
  });

  it('bytes that are neither keep the extension (the converter says no)', () => {
    expect(sheetBytesExt(page('this is not a legacy workbook'), 'xls')).toBe('xls');
    expect(sheetBytesExt(page('<?xml version="1.0"?><Workbook/>'), 'xls')).toBe('xls');
    expect(sheetBytesExt(Buffer.alloc(0), 'xls')).toBe('xls');
  });

  it('only a legacy sheet name is looked at: an .xlsx or a .png keep theirs', () => {
    expect(sheetBytesExt(page('<html></html>'), 'xlsx')).toBe('xlsx');
    expect(sheetBytesExt(JPEG, 'png')).toBe('png');
    expect(sheetBytesExt(page('<html></html>'), 'doc')).toBe('doc');
  });

  it('isHtmlBytes wants a tag of a page at the head, not text with a tag later', () => {
    expect(isHtmlBytes(page('Report\n<html></html>'))).toBe(false);
    expect(isHtmlBytes(page('<htmlx>'))).toBe(false);
  });
});
