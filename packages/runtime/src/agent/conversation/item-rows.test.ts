import { describe, expect, it } from 'vitest';
import { questionWords, renderRows } from './item-rows';

describe('questionWords', () => {
  it('keeps words of 4 characters or more and words with a digit, cuts a plural s', () => {
    expect(questionWords('What does it have to do with that?')).toEqual([]);
    expect(questionWords('Which vessels in Unit 100 are in sour service?')).toEqual([
      'vessel',
      'unit',
      '100',
      'sour',
      'service',
    ]);
  });

  it('keeps tags and numbers whole', () => {
    expect(questionWords('Is 8-DS-2305-010 or V-1101/A on P-101A? Plan 53B.')).toEqual([
      '8-ds-2305-010',
      'v-1101/a',
      'p-101a',
      'plan',
      '53b',
    ]);
  });
});

describe('renderRows', () => {
  const columns = ['Tag', 'Seal arrangement'];
  const rows = [
    ['P-101', 'single'],
    ['P-101A', 'dual pressurised'],
    ['P-102A', 'single'],
    ['P-101B', 'dual pressurised'],
  ];
  const render = (question: string, maxChars = 3000) =>
    renderRows({
      tab: 'Equipment',
      columns,
      rows,
      truncated: false,
      words: questionWords(question),
      maxChars,
    });

  it('picks the rows that hold a word of the question, most words first', () => {
    const out = render('Which pumps have a dual pressurised arrangement?');
    expect(out.text).toBe(
      [
        'Tab Equipment: 4 of 4 rows.',
        'Tag | Seal arrangement',
        'P-101A | dual pressurised',
        'P-101B | dual pressurised',
        'P-101 | single',
        'P-102A | single',
      ].join('\n'),
    );
  });

  it('picks only the rows that name a tag when no column name matches', () => {
    const out = render('What about P-101B?');
    expect(out.shown).toBe(1);
    expect(out.text.split('\n')).toEqual([
      'Tab Equipment: 1 of 4 rows: the rows that hold words of the question, most first.',
      'Tag | Seal arrangement',
      'P-101B | dual pressurised',
    ]);
  });

  it('gives no text when the question holds no word of the tab', () => {
    expect(render('What does MOC-2025-031 change?')).toEqual({ text: '', shown: 0 });
  });

  it('keeps the budget', () => {
    // The header, the head line allowance (120) and two rows.
    const maxChars =
      'Tag | Seal arrangement'.length + 120 + 2 * 'P-101A | dual pressurised\n'.length;
    const out = render('dual pressurised seal', maxChars);
    expect(out.text.split('\n').slice(2)).toEqual([
      'P-101A | dual pressurised',
      'P-101B | dual pressurised',
    ]);
  });

  it('passes over a row too long for the budget, and keeps a shorter one after it', () => {
    const out = renderRows({
      tab: 'T',
      columns: ['Tag', 'Note'],
      rows: [
        ['P-101A', `seal ${'x'.repeat(400)}`],
        ['P-101B', 'seal'],
      ],
      truncated: false,
      words: ['seal'],
      maxChars: 300,
    });
    expect(out.text.split('\n').slice(2)).toEqual(['P-101B | seal']);
  });

  it('says when the rows were picked from the first part of a long tab', () => {
    const out = renderRows({
      tab: 'Lines',
      columns,
      rows,
      truncated: true,
      words: ['seal'],
      maxChars: 3000,
    });
    expect(out.text.split('\n')[0]).toBe(
      'Tab Lines: 4 rows picked from the first 4: the rows that hold words of the question, most first.',
    );
  });

  it('writes an empty cell as nothing, and folds a cell with line breaks', () => {
    const out = renderRows({
      tab: 'T',
      columns: ['A', 'B'],
      rows: [[null, 'two\nlines']],
      truncated: false,
      words: ['line'],
      maxChars: 3000,
    });
    expect(out.text.split('\n')[2]).toBe(' | two lines');
  });
});
