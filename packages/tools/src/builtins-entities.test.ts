/**
 * No entity tool returns a vector (the memory audit of 2026-11-28). An entity row and
 * a fact row hold a 768 number embedding: ten hits were about 90 KB of
 * numbers, so the reply spilled and its preview was numbers.
 */
import { describe, expect, it, vi } from 'vitest';

const VECTOR = Array.from({ length: 768 }, (_, i) => i / 1000);
const entity = (name: string) => ({
  id: `e-${name}`,
  ownerId: 'o1',
  name,
  kind: 'project',
  aliases: [],
  embedding: VECTOR,
});

vi.mock('@mantle/search', () => ({
  searchEntities: vi.fn(async () => [{ ...entity('Unit 300'), similarity: 1 }]),
  entityNeighbors: vi.fn(async () => [
    { entity: entity('Pump station'), relation: 'part_of', direction: 'out', edgeId: 'x1' },
  ]),
  entityFacts: vi.fn(async () => [
    { id: 'f1', content: 'Unit 300 has two pumps.', kind: 'factual', embedding: VECTOR },
  ]),
  entityMentions: vi.fn(async () => []),
  graphPath: vi.fn(async () => []),
}));

import { ENTITY_TOOLS, withoutVector } from './builtins-entities';
import type { ToolHandlerContext } from './types';

const ctx = { ownerId: 'o1' } as ToolHandlerContext;
const run = async (slug: string, input: Record<string, unknown>) => {
  const res = await ENTITY_TOOLS.find((t) => t.slug === slug)!.handler(input, ctx);
  if (!res.ok) throw new Error(res.error);
  return res.output;
};

describe('the entity tools return no vector', () => {
  it('entity_search keeps the row and its similarity, without the embedding', async () => {
    const out = (await run('entity_search', { q: 'unit 300' })) as Array<Record<string, unknown>>;
    expect(out).toEqual([
      {
        id: 'e-Unit 300',
        ownerId: 'o1',
        name: 'Unit 300',
        kind: 'project',
        aliases: [],
        similarity: 1,
      },
    ]);
  });

  it('entity_neighbors and entity_facts answer no embedding at any depth', async () => {
    for (const [slug, input] of [
      ['entity_neighbors', { entity_id: 'e-1' }],
      ['entity_facts', { entity_id: 'e-1' }],
    ] as const) {
      const out = await run(slug, input);
      const text = JSON.stringify(out);
      expect(text, slug).not.toContain('embedding');
      expect(text.length, slug).toBeLessThan(500);
    }
    expect(((await run('entity_neighbors', { entity_id: 'e-1' })) as never[])[0]).toMatchObject({
      entity: { name: 'Pump station' },
      relation: 'part_of',
    });
  });

  it('withoutVector leaves a row with no vector as it is', () => {
    const plain: { id: string; name: string; embedding?: unknown } = { id: 'a', name: 'b' };
    expect(withoutVector(plain)).toEqual({ id: 'a', name: 'b' });
  });
});
