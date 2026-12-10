/**
 * The page map of a `.dclg` written from a PDF (./doclang-page-map.ts):
 * made-up pages (no client data), written by the one writer and read back.
 */
import { describe, expect, it } from 'vitest';
import { doclangFileXml } from './doclang-write';
import { PAGE_MAP_LINE_MAX_CHARS, doclangPageMapOf } from './doclang-page-map';

const PDF = '00000000-0000-4000-8000-000000000001';

const xml = doclangFileXml(
  4,
  [
    {
      page: 1,
      blocks: [
        { el: 'heading', text: 'Pump List', level: 1 },
        { el: 'text', text: 'The pumps of area 2, rev 3, dated 2026-12-09.' },
        {
          el: 'table',
          rows: [
            ['Tag', 'Rating'],
            ['P-101', '4 kW'],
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
            ['Tag', 'Rating'],
            ['P-102A', '7.5 kW'],
          ],
          heads: 1,
          thread: 1,
        },
      ],
      fields: [
        { section: 'Sign-off', label: 'Checked by', value: 'A. Person', kind: null, sure: null },
      ],
      custom: [
        { el: 'tag', value: 'FT-101' },
        { el: 'title', name: 'Drawing number', value: 'D-100' },
      ],
    },
    { page: 4, blocks: [{ el: 'text', text: 'Only words here.' }] },
  ],
  { format: 1, pagesRead: 3, pagesUnread: [] },
);

describe('doclangPageMapOf', () => {
  const map = doclangPageMapOf(Buffer.from(xml), PDF);

  it('a head that names the PDF and where its full text and rows are', () => {
    const head = map.split('\n\n')[0]!;
    expect(head).toContain(`file id ${PDF}`);
    expect(head).toContain('file_sql');
    expect(head).toContain('Page text');
  });

  it('one short entry a page: headings, tables, fields, tags, title block, numbers', () => {
    expect(map).toContain(
      '## Page 1\nHeadings: Pump List\nTables: Pump List (Tag, Rating)\nNumbers: 2026-12-09; P-101',
    );
    // A table that runs on: on each of its pages. Numbers are of the
    // page's text; its tags and title block have lines of their own.
    expect(map).toContain(
      '## Page 2\nTables: Pump List (Tag, Rating)\nFields: Checked by\nTags: FT-101\nTitle block: Drawing number D-100\nNumbers: P-102A; 7.5',
    );
    // A page with no heading, table, field or number has no entry; nor a
    // blank page.
    expect(map).not.toContain('## Page 3');
    expect(map).not.toContain('## Page 4');
    // The body text is not in the map: the PDF holds it.
    expect(map).not.toContain('The pumps of area');
  });

  it('the same bytes give the same map; a long line is cut', () => {
    expect(doclangPageMapOf(Buffer.from(xml), PDF)).toBe(map);
    const many = doclangFileXml(
      1,
      [
        {
          page: 1,
          blocks: Array.from({ length: 200 }, (_, i) => ({
            el: 'heading' as const,
            text: `Section ${i} of the made-up book`,
            level: 1,
          })),
        },
      ],
      { format: 1, pagesRead: 1, pagesUnread: [] },
    );
    const line = doclangPageMapOf(Buffer.from(many), PDF)
      .split('\n')
      .find((l) => l.startsWith('Headings: '))!;
    expect(line.length).toBe(PAGE_MAP_LINE_MAX_CHARS);
    expect(line.endsWith('...')).toBe(true);
  });

  it('a file with no page read gives the head alone', () => {
    expect(doclangPageMapOf(Buffer.from('not xml'), PDF).split('\n\n')).toHaveLength(1);
  });
});
