import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { describeWorkbook, writeDocFile } from './engine';
import { schemaDigest, schemaToText } from './schema';
import type { TableDocLike } from './doc-types';

const dir = mkdtempSync(path.join(tmpdir(), 'tabledb-schema-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const META = { nodeId: 'node-s1', ownerId: 'owner-1' };

function carsDoc(): TableDocLike {
  return {
    columns: [
      { id: 'c-model', name: 'Model', type: 'text' },
      { id: 'c-make', name: 'Make', type: 'text' },
      { id: 'c-year', name: 'Year', type: 'number' },
      { id: 'c-ev', name: 'EV', type: 'checkbox' },
      { id: 'c-total', name: 'Total', type: 'formula', formula: '{Year} * 2' },
    ],
    rows: [
      {
        id: 'r1',
        cells: { 'c-model': 'Corolla', 'c-make': 'Toyota', 'c-year': 2024, 'c-ev': false },
      },
      {
        id: 'r2',
        cells: { 'c-model': 'Model 3', 'c-make': 'Tesla', 'c-year': 2025, 'c-ev': true },
      },
    ],
  };
}

function writtenTabs(name: string) {
  const abs = path.join(dir, `${name}.sqlite`);
  writeDocFile(abs, carsDoc(), { ...META, tabName: 'Fleet', fts: true });
  return describeWorkbook(abs);
}

describe('schemaToText', () => {
  it("names file_sql and the file's id for the database of an uploaded file", () => {
    const text = schemaToText(writtenTabs('filedb'), {
      title: 'pump-list.xlsx',
      nodeId: 'node-f1',
      fileDatabase: true,
    });
    expect(text).toContain('# pump-list.xlsx — file database');
    expect(text).toContain('File id: node-f1');
    expect(text).toContain('Query with file_sql');
    expect(text).not.toContain('table_sql');
    expect(text).toContain('Columns: Model (text)');
  });

  it('renders the data dictionary with tab shape, columns, and SQL surface', () => {
    const tabs = writtenTabs('dict');
    const text = schemaToText(tabs, { title: 'Car models', nodeId: 'node-s1' });
    expect(text).toContain('# Car models — table schema');
    expect(text).toContain('Table id: node-s1');
    expect(text).toContain('Fleet (2 rows × 4 cols)');
    expect(text).toContain('## Fleet');
    expect(text).toContain('View "Fleet"');
    expect(text).toContain('FTS shadow');
    expect(text).toContain('Columns: Model (text), Make (text), Year (number), EV (checkbox).');
    // Formula columns have no storage — they must not appear as queryable.
    expect(text).not.toContain('Total');
  });

  it('omits the node id line when not provided and survives empty workbooks', () => {
    const text = schemaToText([], { title: 'Empty' });
    expect(text).toContain('# Empty — table schema');
    expect(text).not.toContain('Table id:');
    expect(text).toContain('Tabs: none.');
  });

  it('puts the description AHEAD of the query instructions', () => {
    // Ordering is the whole point: a caveat a reader meets after they have
    // written the SQL has not done its job.
    const text = schemaToText(writtenTabs('desc'), {
      title: 'Plan',
      description: 'Summary rows already include their children — filter them out of totals.',
      nodeId: 'node-d1',
    });
    expect(text).toContain('> Summary rows already include their children');
    expect(text.indexOf('Summary rows already')).toBeLessThan(text.indexOf('Query with table_sql'));
  });

  it('emits no description line when there is nothing to warn about', () => {
    const text = schemaToText(writtenTabs('nodesc'), { title: 'Plain' });
    expect(text).not.toContain('> ');
    // Whitespace-only must not produce an empty blockquote either.
    expect(schemaToText([], { title: 'Plain', description: '   ' })).not.toContain('> ');
  });
});

describe('schemaDigest', () => {
  it('renders one line of tab shape + column names', () => {
    const tabs = writtenTabs('digest');
    expect(schemaDigest(tabs)).toBe('Fleet(2r): Model, Make, Year, EV');
  });

  it('hard-caps the digest with an ellipsis', () => {
    const tabs = writtenTabs('cap');
    const digest = schemaDigest(tabs, 20);
    expect(digest.length).toBe(20);
    expect(digest.endsWith('…')).toBe(true);
  });
});
