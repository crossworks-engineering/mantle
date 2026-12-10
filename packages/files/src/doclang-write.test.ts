/**
 * The DocLang writer (./doclang-write.ts): made-up pages (no client data)
 * joined into one file, read back by the one parser and the Reader
 * `doclang` (./pipelines/pkg/doclang/dclg.ts), and checked against the
 * official XSD of DocLang 0.11 (./pipelines/pkg/doclang/fixtures) with
 * xmllint, where it is on the path (a dev host, the workstations, CI).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { doclangPages } from './doclang';
import {
  DOCLANG_WRITE_VERSION,
  doclangFileXml,
  type DoclangWritePage,
  type DoclangWriteStamp,
} from './doclang-write';
import { readDclg } from './pipelines/pkg/doclang/dclg';

const STAMP: DoclangWriteStamp = { format: 1, pagesRead: 3, pagesUnread: [4] };
const XSD = join(import.meta.dirname, 'pipelines/pkg/doclang/fixtures/doclang-0.11.xsd');

const PAGES: DoclangWritePage[] = [
  {
    page: 1,
    blocks: [
      { el: 'heading', text: 'Pump & Valve <list>', level: 1 },
      { el: 'text', text: 'Flow < 10 and > 2 <!-- not a comment --> <?php echo 1; ?>' },
      {
        el: 'table',
        rows: [
          ['Tag', 'Size'],
          ['P-101', '4 in'],
          ['P-102', ''],
        ],
        heads: 1,
        thread: 1,
      },
    ],
  },
  {
    page: 2,
    blocks: [
      {
        el: 'table',
        rows: [
          ['Tag', 'Size'],
          ['P-103', '6 in'],
        ],
        heads: 1,
        thread: 1,
      },
      { el: 'table', rows: [['a', 'b'], ['c']], heads: 0, caption: 'Small & table' },
    ],
    fields: [
      { section: 'Owner', label: 'Name', value: 'A. Person', kind: 'text', sure: 'yes' },
      { section: 'Owner', label: 'Date', value: '2026-12-09', kind: 'date', sure: 'no' },
      { section: null, label: 'Note', value: null, kind: null, sure: null },
    ],
    custom: [
      { el: 'tag', value: 'FT-101', type: 'instrument', region: 'half-1' },
      { el: 'title', name: 'Drawing number', value: 'D-100' },
    ],
  },
];

const tab = (r: ReturnType<typeof readDclg>, name: string) => {
  const t = r.tabs.find((x) => x.name === name);
  return (t?.rows ?? []).map((row) =>
    Object.fromEntries(t!.columns.map((c, i) => [c.name, row[i]])),
  );
};

describe('doclangFileXml', () => {
  const xml = doclangFileXml(4, PAGES, STAMP);

  it('the root names 0.11, the head stamp, one part a page', () => {
    expect(DOCLANG_WRITE_VERSION).toBe('0.11');
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n')).toBe(true);
    expect(xml).toContain('<doclang version="0.11" xmlns="https://www.doclang.ai/ns/v0"><head>');
    expect(xml).toContain('<default_resolution width="512" height="512"/>');
    expect(xml).toContain(
      '<mantle:stamp xmlns:mantle="urn:mantle:doclang:0" format="1" pages_read="3" pages_unread="4"/>',
    );
    expect(xml.split('<page_break/>')).toHaveLength(4);
    const f = doclangPages(xml);
    expect(f).toMatchObject({ version: '0.11', namespaced: true });
    expect(f.pages.map((p) => p.read.items.length > 0)).toEqual([true, true, false, false]);
  });

  it('is well formed: markup in a text is text', () => {
    const body = xml.slice(xml.indexOf('<doclang'));
    expect(body).not.toMatch(/&(?!amp;|lt;|gt;|quot;)/);
    expect(body).not.toContain('<?php');
    expect(body).not.toContain('<!--');
    const page = doclangPages(xml).pages[0]!.read;
    expect(page.text).toContain('Pump & Valve <list>');
    expect(page.text).toContain('Flow < 10 and > 2 <!-- not a comment --> <?php echo 1; ?>');
    expect(page.items[0]).toMatchObject({ kind: 'heading', level: 1, box: null });
  });

  it('a table: its thread, its caption, heads ched, empty ecel, every row as wide as the widest', () => {
    expect(xml).toContain(
      '<table><thread thread_id="1"/><ched/>Tag<ched/>Size<nl/><fcel/>P-101<fcel/>4 in<nl/><fcel/>P-102<ecel/><nl/></table>',
    );
    expect(xml).toContain(
      '<table><caption>Small &amp; table</caption><fcel/>a<fcel/>b<nl/><fcel/>c<ecel/><nl/></table>',
    );
  });

  it('reads back: a table over two pages is one tab; fields and tags as rows', () => {
    const r = readDclg(Buffer.from(xml));
    expect(tab(r, 'Tables')).toEqual([
      { Tab: 'Table 1', Title: 'Pump & Valve <list>', Pages: '1-2', Rows: 3, Columns: 2 },
      // Table 2 of the file is the part on page 2 of Table 1: no tab of its own.
      { Tab: 'Table 3', Title: 'Small & table', Pages: '2', Rows: 2, Columns: 2 },
    ]);
    expect(tab(r, 'Table 1')).toEqual([
      { Page: 1, Tag: 'P-101', Size: '4 in' },
      { Page: 1, Tag: 'P-102', Size: null },
      { Page: 2, Tag: 'P-103', Size: '6 in' },
    ]);
    expect(tab(r, 'Form fields')).toEqual([
      {
        Page: 2,
        Region: 1,
        Section: 'Owner',
        Label: 'Name',
        Value: 'A. Person',
        Kind: 'text',
        Sure: 'yes',
      },
      {
        Page: 2,
        Region: 1,
        Section: 'Owner',
        Label: 'Date',
        Value: '2026-12-09',
        Kind: 'date',
        Sure: 'no',
      },
      { Page: 2, Region: 1, Section: 'Owner', Label: 'Note', Value: null, Kind: null, Sure: null },
    ]);
    expect(tab(r, 'Tags')).toEqual([
      { Page: 2, Tag: 'FT-101', Type: 'instrument', Region: 'half-1' },
    ]);
    expect(tab(r, 'Title block')).toEqual([{ Page: 2, Field: 'Drawing number', Value: 'D-100' }]);
  });

  it('a part of another width is a table of its own', () => {
    const r = readDclg(
      Buffer.from(
        doclangFileXml(
          2,
          [
            { page: 1, blocks: [{ el: 'table', rows: [['a', 'b']], heads: 0, thread: 7 }] },
            { page: 2, blocks: [{ el: 'table', rows: [['a', 'b', 'c']], heads: 0, thread: 7 }] },
          ],
          STAMP,
        ),
      ),
    );
    expect(tab(r, 'Tables').map((t) => [t.Tab, t.Pages])).toEqual([
      ['Table 1', '1'],
      ['Table 2', '2'],
    ]);
  });

  it('a page past the pages given is an empty part', () => {
    const f = doclangPages(
      doclangFileXml(3, [{ page: 1, blocks: [{ el: 'text', text: 'a' }] }], STAMP),
    );
    expect(f.pages).toHaveLength(3);
  });

  const xmllint = spawnSync('xmllint', ['--version']).status === 0;
  it.skipIf(!xmllint)('passes the official XSD of DocLang 0.11 (xmllint)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dclg-xsd-'));
    try {
      const files = {
        'full.dclg': xml,
        'empty.dclg': doclangFileXml(0, [], { format: 1, pagesRead: 0, pagesUnread: [] }),
        'blank-pages.dclg': doclangFileXml(2, [], { format: 1, pagesRead: 0, pagesUnread: [1, 2] }),
      };
      for (const [name, body] of Object.entries(files)) {
        const path = join(dir, name);
        writeFileSync(path, body);
        const out = spawnSync('xmllint', ['--noout', '--schema', XSD, path], { encoding: 'utf8' });
        expect(`${name}: ${out.status} ${out.stderr}`).toBe(`${name}: 0 ${path} validates\n`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
