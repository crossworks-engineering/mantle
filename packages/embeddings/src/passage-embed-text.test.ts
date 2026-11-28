import { describe, expect, it } from 'vitest';
import { PART_MAX_CHARS, passageEmbedText } from './passage-embed-text';

describe('passageEmbedText', () => {
  it('puts the title, then the heading, before the passage', () => {
    expect(
      passageEmbedText({
        title: 'Thickness survey V-1101/B',
        headingPath: 'Results',
        text: 'Shell course 2: minimum measured 9.1 mm',
      }),
    ).toBe('Thickness survey V-1101/B\nResults\n\nShell course 2: minimum measured 9.1 mm');
  });

  it('is the passage alone when there is no title and no heading', () => {
    expect(passageEmbedText({ title: null, headingPath: null, text: 'body' })).toBe('body');
    expect(passageEmbedText({ title: '  ', text: 'body' })).toBe('body');
  });

  it('leaves out a part the first line already holds as whole words', () => {
    expect(
      passageEmbedText({
        title: 'Pump P-101 datasheet',
        headingPath: 'Seals',
        text: '## Seals\nDouble mechanical seal.',
      }),
    ).toBe('Pump P-101 datasheet\n\n## Seals\nDouble mechanical seal.');
    expect(passageEmbedText({ title: 'Shift log', text: 'Shift log, 3 May\nAll quiet.' })).toBe(
      'Shift log, 3 May\nAll quiet.',
    );
  });

  it('leaves out the title and the heading of a table profile', () => {
    expect(
      passageEmbedText({
        title: 'Unit 100 Equipment List',
        headingPath: 'profile',
        text: '# Unit 100 Equipment List \u2014 table profile\nTabs: Sheet1',
      }),
    ).toBe('# Unit 100 Equipment List \u2014 table profile\nTabs: Sheet1');
  });

  it('reads a title with pattern characters as plain text', () => {
    expect(passageEmbedText({ title: 'P-101 (A+B)', text: 'P-101 (A+B) seals' })).toBe(
      'P-101 (A+B) seals',
    );
  });

  it('keeps a short title that is only inside a word of the first line', () => {
    expect(passageEmbedText({ title: 'Log', text: 'Catalogue of spares' })).toBe(
      'Log\n\nCatalogue of spares',
    );
  });

  it('does not repeat a heading that is the title', () => {
    expect(passageEmbedText({ title: 'Minutes', headingPath: 'Minutes', text: 'x' })).toBe(
      'Minutes\n\nx',
    );
  });

  it('holds each part to its cap, on one line', () => {
    const out = passageEmbedText({ title: `a\n${'b'.repeat(500)}`, text: 'x' });
    expect(out.split('\n\n')[0]!.length).toBe(PART_MAX_CHARS);
    expect(out.split('\n\n')[0]).not.toContain('\n');
  });
});
