/**
 * An argument an MCP tool does not take is an error that names the right
 * one (the memory audit of 2026-11-28). Before, zod dropped it without a word:
 * `search({ query: "P-101A" })` ran with no query and answered the 20
 * newest items as if they were the hits.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { toolInputSchema, unknownArgumentsError } from './tool-input';

const SEARCH = {
  q: z.string().optional(),
  branch: z.string().optional(),
  limit: z.number().int().optional(),
};

type Result = { value?: unknown; issues?: ReadonlyArray<{ message: string }> };
const validate = (schema: ReturnType<typeof toolInputSchema>, value: unknown) =>
  schema['~standard'].validate(value) as Result;

describe('unknownArgumentsError', () => {
  it('names the wrong argument, the nearest real one and the whole list', () => {
    expect(unknownArgumentsError({ query: 'P-101A' }, Object.keys(SEARCH))).toBe(
      "'query' is not a parameter of this tool (did you mean 'q'?). Declared parameters: q, branch, limit.",
    );
  });

  it('names each unknown argument, with no guess when none is near', () => {
    const msg = unknownArgumentsError({ fileId: 'x', zzz: 1 }, ['file_id', 'full'])!;
    expect(msg).toContain("'fileId' is not a parameter of this tool (did you mean 'file_id'?)");
    expect(msg).toContain("; 'zzz' is not a parameter of this tool. Declared");
    expect(msg).toContain('Declared parameters: file_id, full.');
  });

  it('is nothing for known arguments, no arguments, or a value that is no object', () => {
    expect(unknownArgumentsError({ q: 'x', limit: 3 }, Object.keys(SEARCH))).toBeNull();
    expect(unknownArgumentsError({}, Object.keys(SEARCH))).toBeNull();
    expect(unknownArgumentsError(undefined, Object.keys(SEARCH))).toBeNull();
    expect(unknownArgumentsError(['q'], Object.keys(SEARCH))).toBeNull();
  });
});

describe('toolInputSchema', () => {
  it('refuses an unknown argument and never runs the call with it dropped', () => {
    const r = validate(toolInputSchema(SEARCH), { query: 'P-101A' });
    expect(r.value).toBeUndefined();
    expect(r.issues?.[0]?.message).toContain("(did you mean 'q'?)");
  });

  it('takes the declared arguments as before', () => {
    expect(validate(toolInputSchema(SEARCH), { q: 'pumps', limit: 5 })).toEqual({
      value: { q: 'pumps', limit: 5 },
    });
    expect(validate(toolInputSchema(SEARCH), { limit: 'five' }).issues).toBeDefined();
  });

  it('an open tool (a connector, an open builtin) keeps its own rule', () => {
    const r = validate(toolInputSchema(SEARCH, { open: true }), { q: 'x', extra: 1 });
    expect(r.issues).toBeUndefined();
  });

  it('takes a name it does not advertise when told to, and drops it as before', () => {
    const schema = toolInputSchema(SEARCH, { alsoTakes: ['workspace'] });
    expect(validate(schema, { q: 'x', workspace: 'Team' })).toEqual({ value: { q: 'x' } });
    expect(validate(schema, { q: 'x', other: 1 }).issues?.[0]?.message).toContain(
      'Declared parameters: q, branch, limit.',
    );
  });

  it('lists a name its wrapper advertises, and can name it as the nearest', () => {
    const schema = toolInputSchema(SEARCH, { alsoDeclares: ['workspace'] });
    expect(validate(schema, { q: 'x', workspce: 'Team' }).issues?.[0]?.message).toBe(
      "'workspce' is not a parameter of this tool (did you mean 'workspace'?). Declared parameters: q, branch, limit, workspace.",
    );
  });

  it('advertises the same schema: no key is added for the strict check', () => {
    const json = toolInputSchema(SEARCH)['~standard'].jsonSchema.input({ target: 'draft-07' });
    expect(json).toEqual(
      toolInputSchema(SEARCH, { open: true })['~standard'].jsonSchema.input({ target: 'draft-07' }),
    );
    expect((json as { additionalProperties?: unknown }).additionalProperties).toBeUndefined();
  });
});
