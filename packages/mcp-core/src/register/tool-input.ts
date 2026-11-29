/**
 * The input schema every Mantle tool goes onto an `McpServer` with (the one
 * registration, gated-tools.ts): a zod raw shape, wrapped so the JSON
 * Schema `tools/list` advertises is the one SDK 1.x advertised.
 *
 * SDK 2.x converts a tool's input schema itself, with zod's draft-2020-12
 * output, so a plain `z.object(shape)` would change every schema the
 * assistant sees on the upgrade (a different `$schema`, among others). This
 * wrapper keeps validation on zod and pins the advertised schema to SDK 1.x's
 * conversion: `z.toJSONSchema(…, { target: 'draft-7', io: 'input' })`, which
 * declares draft-07, so clients still validate it as draft-07. Moving the
 * surface to 2020-12 is its own decision, not a side effect of a dependency.
 *
 * An argument the tool does not take is an error (the memory audit of 2026-11-28).
 * zod drops an unknown key without a word, so `search({ query: "P-101A" })`
 * ran with no query and answered the 20 newest items as if they were the
 * hits. The error names the argument, the nearest real one (the in-brain
 * validator's closestMatch, @mantle/tools validate-args.ts) and the whole
 * list. The advertised schema does not change. A common alias of a
 * declared name is renamed before that check (applyArgAliases,
 * validate-args.ts: `id` for the one `*_id`, `q` for `query`, `pageId` for
 * `page_id`), so the guess an agent makes on the tool map runs.
 */

import { z } from 'zod';
import type { StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import { applyArgAliases, closestMatch } from '@mantle/tools';

export type ShapeSchema<S extends z.ZodRawShape> = StandardSchemaWithJSON<
  z.input<z.ZodObject<S>>,
  z.output<z.ZodObject<S>>
>;

/** The error for arguments a tool does not take: each one named, with the
 *  nearest declared argument, then the whole list. Null when all are known. */
export function unknownArgumentsError(
  value: unknown,
  declared: readonly string[],
  taken: readonly string[] = declared,
): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const unknown = Object.keys(value).filter((k) => !taken.includes(k));
  if (unknown.length === 0) return null;
  const each = unknown.map((key) => {
    const near = closestMatch(key, declared);
    return `'${key}' is not a parameter of this tool${near ? ` (did you mean '${near}'?)` : ''}`;
  });
  return `${each.join('; ')}. Declared parameters: ${declared.join(', ') || 'none'}.`;
}

/** `shape` as the Standard Schema `registerTool` takes, advertising the
 *  SDK 1.x JSON Schema. `open`: the tool takes arguments its shape does not
 *  name (a connector's tool, whose schema is its own server's; a builtin
 *  that says `additionalProperties: true`), so an unknown one is no error.
 *  `alsoTakes`: names the tool does not advertise here and still takes with
 *  no error (they are dropped, as before): a create's `workspace` on a
 *  connection with no home for an item, so the call reaches the refusal
 *  that says why. `alsoDeclares`: names a wrapper around this schema
 *  advertises and takes (a create's `workspace`, create-home.ts), so the
 *  error lists them and can name one as the nearest. */
export function toolInputSchema<S extends z.ZodRawShape>(
  shape: S,
  opts: { open?: boolean; alsoTakes?: readonly string[]; alsoDeclares?: readonly string[] } = {},
): ShapeSchema<S> {
  const obj = z.object(shape);
  const declared = [...Object.keys(shape), ...(opts.alsoDeclares ?? [])];
  const taken = [...declared, ...(opts.alsoTakes ?? [])];
  const advertised = () =>
    z.toJSONSchema(obj, { target: 'draft-7', io: 'input' }) as Record<string, unknown>;
  return {
    '~standard': {
      version: 1,
      vendor: 'zod',
      validate: (raw) => {
        // A common alias of a declared name (`id` for `page_id`, `q` for
        // `query`) is renamed first, as in the brain (validate-args.ts).
        // Only to a name of the tool's own shape: an extra one the call
        // takes (`workspace` on a create) is read from the raw args by its
        // exact key, so a renamed one would be dropped with no error.
        const value =
          opts.open || !raw || typeof raw !== 'object' || Array.isArray(raw)
            ? raw
            : applyArgAliases(raw as Record<string, unknown>, Object.keys(shape)).input;
        const unknown = opts.open ? null : unknownArgumentsError(value, declared, taken);
        return unknown ? { issues: [{ message: unknown }] } : obj['~standard'].validate(value);
      },
      jsonSchema: { input: advertised, output: advertised },
    },
  };
}
