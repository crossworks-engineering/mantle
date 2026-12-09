/**
 * The DocLang writer (./doclang-write.ts): made-up answers (no client data)
 * joined into one file, read back by the one parser and the Reader
 * `doclang` (./pipelines/pkg/doclang/dclg.ts).
 */
import { describe, expect, it } from 'vitest';
import { doclangPages, doclangRead, doclangTree, doclangXml, type DoclangNode } from './doclang';
import { doclangAnswerXml, doclangFileXml, type DoclangWriteStamp } from './doclang-write';
import { readDclg } from './pipelines/pkg/doclang/dclg';

const loc = (...v: number[]) => v.map((n) => `<location value="${n}"/>`).join('');
const STAMP: DoclangWriteStamp = {
  model: 'made-up/model',
  format: 1,
  pagesRead: 2,
  pagesCut: [3],
  pagesUnread: [],
  leftOut: [],
};
const A1 =
  `<doclang><heading level="1">${loc(1, 2, 3, 4)}Pump &amp; Valve</heading>` +
  `<text>Flow < 10 and > 2 <!-- not a comment --></text>` +
  `<code><?php echo 1; ?></code>` +
  `<table><ched/>A<ched/>B<nl/><fcel/>1<fcel/>2<nl/></table></doclang>`;
const A3 = '<doclang><text>cut here <bold>open';
const tab = (r: ReturnType<typeof readDclg>, name: string) => {
  const t = r.tabs.find((x) => x.name === name);
  return (t?.rows ?? []).map((row) =>
    Object.fromEntries(t!.columns.map((c, i) => [c.name, row[i]])),
  );
};

describe('doclangFileXml', () => {
  const xml = doclangFileXml(
    4,
    [
      { page: 1, raw: A1 },
      { page: 2, raw: null },
      { page: 3, raw: A3 },
    ],
    STAMP,
  );

  it('the root, the head stamp and one part a page', () => {
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n')).toBe(true);
    expect(xml).toContain('<doclang version="0.9" xmlns="https://www.doclang.ai/ns/v0"><head>');
    expect(xml).toContain('<default_resolution width="512" height="512"/>');
    expect(xml).toContain(
      '<mantle:stamp xmlns:mantle="urn:mantle:doclang:0" model="made-up/model" format="1" pages_read="2" pages_cut="3"/>',
    );
    expect(xml.split('<page_break/>')).toHaveLength(4);
    const f = doclangPages(xml);
    expect(f).toMatchObject({ version: '0.9', namespaced: true });
    expect(f.pages.map((p) => p.read.items.length > 0)).toEqual([true, false, true, false]);
  });

  it('each page reads back as the answer read (the same items)', () => {
    const f = doclangPages(xml);
    expect(f.pages[0]!.read.items).toEqual(doclangRead(A1).items);
    expect(f.pages[2]!.read.items).toEqual(doclangRead(A3).items);
    // Markup in an answer is text, and stays text in the file.
    expect(f.pages[0]!.read.text).toContain('Flow < 10 and > 2 <!-- not a comment -->');
    expect(f.pages[0]!.read.text).toContain('<?php echo 1; ?>');
  });

  it('is well formed: no bare <, & or markup in text, every tag closed', () => {
    const body = xml.slice(xml.indexOf('<doclang'));
    expect(body).not.toMatch(/<(?![a-z_/?]|!--)/i);
    expect(body).not.toMatch(/&(?!amp;|lt;|gt;|quot;)/);
    expect(body).not.toContain('<?php');
    expect(body).not.toContain('<!--');
    expect(body).toContain('<bold>open</bold></text>');
  });

  it('leaves out the wrapper, a head and a page break of an answer; loose text is a text', () => {
    const out = doclangAnswerXml(
      '<doclang><head><x/></head>loose words<text>a</text><page_break/><text>b</text><|end_of_text|></doclang>',
    );
    expect(out).toBe('<text>loose words</text><text>a</text><text>b</text>');
  });

  it('declares a prefix where it is needed; a prefix with no namespace joins the name', () => {
    const t = doclangTree('<doclang xmlns:o="urn:o"><o:note k="1">x</o:note><p:q/></doclang>');
    const root = t.children[0] as DoclangNode;
    expect(doclangXml(root.children)).toBe('<o:note xmlns:o="urn:o" k="1">x</o:note><p_q/>');
  });

  it('merges the form fields and our tags into the page, as the Reader reads them', () => {
    const file = doclangFileXml(
      1,
      [
        {
          page: 1,
          raw: '<doclang><text>Form</text></doclang>',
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
      ],
      STAMP,
    );
    // Our form entry is in the head of its field item (the XSD's place).
    expect(file).toContain(
      '<field_item><custom xmlns:mantle="urn:mantle:doclang:0"><mantle:form kind="text" sure="yes"/></custom><key>Name</key>',
    );
    const r = readDclg(Buffer.from(file));
    expect(tab(r, 'Form fields')).toEqual([
      {
        Page: 1,
        Region: 1,
        Section: 'Owner',
        Label: 'Name',
        Value: 'A. Person',
        Kind: 'text',
        Sure: 'yes',
      },
      {
        Page: 1,
        Region: 1,
        Section: 'Owner',
        Label: 'Date',
        Value: '2026-12-09',
        Kind: 'date',
        Sure: 'no',
      },
      { Page: 1, Region: 1, Section: 'Owner', Label: 'Note', Value: null, Kind: null, Sure: null },
    ]);
    expect(tab(r, 'Tags')).toEqual([
      { Page: 1, Tag: 'FT-101', Type: 'instrument', Region: 'half-1' },
    ]);
    expect(tab(r, 'Title block')).toEqual([{ Page: 1, Field: 'Drawing number', Value: 'D-100' }]);
  });

  it('a page past the answers is an empty part', () => {
    const f = doclangPages(doclangFileXml(3, [{ page: 1, raw: '<text>a</text>' }], STAMP));
    expect(f.pages).toHaveLength(3);
  });
});
