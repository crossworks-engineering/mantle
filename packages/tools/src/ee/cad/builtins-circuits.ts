/**
 * circuit_trace: one piping circuit across the uploaded DWG/DXF/DGN drawings,
 * from their bones tabs (Segments, Nodes, Inserts, Blocks, Texts, Circuits).
 * Read-only. The walk is ./circuit-trace/walk.ts (pure), the read
 * ./circuit-trace/read.ts (the caller's own scope, file by file).
 *
 * The output carries drawing text (labels, attribute values, layer names)
 * that whoever uploaded the drawing wrote, so the policy marks it
 * `outside.untrusted`: the tool loop fences every result as data before a
 * model reads it, as it does a web page's. The rights are the read's own.
 */
import { errorMessage, VISION_READ_TEMPERATURE } from '@mantle/std';
import { log } from '@mantle/tracing';
import type { BuiltinToolDef } from '../../types';
import { str } from '../../coerce';
import { dwgSheets, readCircuitChecks, readSheet, type CandidateSheet } from './circuit-trace/read';
import { dwgReindexCommand as reindexCommand } from '@mantle/files/dwg';
import {
  appliedChecks,
  CHECK_KINDS,
  VERIFY_MAX,
  type AppliedCheck,
  type CheckKind,
} from './circuit-trace/check';
import {
  claimVerifyRun,
  readVerifyRuns,
  storeChecks,
  storeRefusal,
} from './circuit-trace/checks-store';
import { callerHash } from './circuit-trace/check-seal';
import { verifyCircuit } from './circuit-trace/verify';
import { bumpWorkerUsage, currentActor, type AiWorker } from '@mantle/db';
import { resolveDefaultWorker } from '@mantle/api-keys';
import { readFileById } from '@mantle/files';
import { parserDwgCrop } from '@mantle/files/parser-cad';
import { extractImages, multiImageProvider, type ProviderCredential } from '@mantle/voice';
import { dwg_render } from './builtins-dwg-render';
import { CS } from '../../client-sourced-rule';
import { traceCircuit, type RegisterInput, type SheetInput } from './circuit-trace/walk';
import { CIRCUIT_DRAWING_STEPS, VERIFY_ONCE } from '../../circuit-workflow';
import { toolError } from '../../errors';

/** The register's size, held both in the schema and here (a schema in
 *  warn mode lets more through): lines and sheets read, and the longest
 *  text kept per field. */
export const REGISTER_MAX = { lines: 2000, sheets: 200, text: 120 } as const;

/** A register field as text: control characters out, trimmed, capped. */
const field = (v: unknown) =>
  str(v)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .trim()
    .slice(0, REGISTER_MAX.text)
    .trim();

/** The register input, read loosely: the agent fills it from a site tool.
 *  `cut` says what was past the caps. */
export function registerOf(raw: unknown): { register?: RegisterInput; cut: string[] } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { cut: [] };
  const r = raw as Record<string, unknown>;
  const cut: string[] = [];
  const rawLines = Array.isArray(r.lines) ? r.lines : [];
  if (rawLines.length > REGISTER_MAX.lines)
    cut.push(
      `the register gave ${rawLines.length} lines; the first ${REGISTER_MAX.lines} were compared`,
    );
  const lines = rawLines
    .slice(0, REGISTER_MAX.lines)
    .map((l) => {
      if (typeof l === 'string') return field(l) ? { number: field(l) } : null;
      if (!l || typeof l !== 'object') return null;
      const o = l as Record<string, unknown>;
      const number = field(o.number);
      if (!number) return null;
      return {
        number,
        ...(field(o.sheet) ? { sheet: field(o.sheet) } : {}),
        ...(typeof o.deadleg === 'boolean' ? { deadleg: o.deadleg } : {}),
      };
    })
    .filter((l): l is NonNullable<typeof l> => l !== null);
  const rawSheets = Array.isArray(r.sheets) ? r.sheets : [];
  if (rawSheets.length > REGISTER_MAX.sheets)
    cut.push(
      `the register gave ${rawSheets.length} sheets; the first ${REGISTER_MAX.sheets} were compared`,
    );
  const sheets = rawSheets.slice(0, REGISTER_MAX.sheets).map(field).filter(Boolean);
  return {
    register: {
      ...(field(r.source) ? { source: field(r.source) } : {}),
      ...(field(r.from) ? { from: field(r.from) } : {}),
      ...(field(r.to) ? { to: field(r.to) } : {}),
      lines,
      sheets,
      ...(typeof r.deadlegs === 'number' && Number.isFinite(r.deadlegs)
        ? { deadlegs: r.deadlegs }
        : {}),
    },
    cut,
  };
}

/** Drawings with no sheet named one by one in a trace's limits; past them, a count. */
export const NO_SHEET_LINES_MAX = 10;

/**
 * The sheets of one circuit the caller reads, with what the read could not
 * do said in `limits`: one drawing that cannot be opened (its database or
 * workbook file missing, a store refusal) is skipped and named, never the end
 * of the whole trace, and one that gives no sheet is named with why, so a trace
 * never looks complete when it is not. Shared by circuit_trace and circuit_verify.
 */
export async function readCircuitSheets(
  ownerId: string,
  circuit: string,
): Promise<{ sheets: SheetInput[]; tables: CandidateSheet[]; limits: string[] }> {
  const { sheets: tables, gaps, more } = await dwgSheets(ownerId);
  const sheets: SheetInput[] = [];
  const limits: string[] = [];
  const preBones: string[] = [];
  const unreadable: string[] = [];
  for (const t of tables) {
    const r = await readSheet(ownerId, t, circuit).catch((err: unknown) => {
      // The reason stays in the log: it can hold a storage path.
      log('circuit_trace').warn(`drawing ${t.id} not read: ${errorMessage(err)}`);
      return null;
    });
    if (!r) unreadable.push(t.title);
    else if (r.kind === 'sheet') sheets.push(r.sheet);
    else if (r.kind === 'no-bones') preBones.push(r.title);
  }
  // The answers come from each file row, whichever data source the sheet read.
  for (const s of sheets) {
    const checks = await readCircuitChecks(ownerId, s.tableId, circuit).catch((err: unknown) => {
      log('circuit_trace').warn(`answers of ${s.tableId} not read: ${errorMessage(err)}`);
      limits.push(
        `${s.title}: its image checks could not be read; the trace goes on without them.`,
      );
      return null;
    });
    if (checks?.length) s.checks = checks;
  }
  if (more) {
    limits.push(
      `only the ${tables.length} most recently changed drawing files were looked at; older sheets of this circuit may be missing.`,
    );
  }
  limits.push(...gaps.slice(0, NO_SHEET_LINES_MAX));
  if (gaps.length > NO_SHEET_LINES_MAX) {
    limits.push(
      `${gaps.length - NO_SHEET_LINES_MAX} more drawings gave no sheet, so if one carries this circuit the trace is missing it.`,
    );
  }
  for (const title of unreadable) {
    limits.push(
      `${title}: its rows could not be opened, so it was skipped; if it carries this circuit, the trace is missing that sheet.`,
    );
  }
  for (const s of sheets) {
    if (s.source === 'stale')
      limits.push(
        `${s.title}: its drawing file was replaced after its table was built, so this sheet's geometry is the older revision; an owner can rebuild it with ${reindexCommand(s.sourceFileId)}, then trace again.`,
      );
    else if (s.source === 'unreadable')
      limits.push(
        `${s.title}: whether its table still matches its drawing file could not be checked (you cannot read the source file, or it is gone), so the sheet may hold an older revision of the drawing.`,
      );
  }
  for (const title of preBones) {
    limits.push(
      `${title}: has the circuit's layers but its rows predate the geometry tabs; an owner can rebuild them with the dwg-reindex maintenance task.`,
    );
  }
  return { sheets, tables, limits };
}

/** The applied checks as circuit_trace reports them, with a count line. */
function checksSummary(applied: AppliedCheck[]) {
  const n = (v: string) => applied.filter((c) => c.answer === v).length;
  return {
    note: `${applied.length} guess${applied.length === 1 ? '' : 'es'} checked by image (circuit_verify): ${n('yes')} confirmed (CHECKED BY IMAGE: a help, not a guarantee), ${n('no')} contradicted (still a guess), ${n('unsure')} unsure (still a guess). Each is the latest sealed answer on the drawing's file.`,
    items: applied.map((c) => ({
      sheet: c.sheet,
      kind: c.kind,
      ...(c.node !== null ? { node: c.node } : {}),
      guess: c.guess,
      trust: c.trust,
      ...(c.alt ? { image_says: c.alt } : {}),
      reason: c.reason,
      model: c.model,
      checked_at: c.checkedAt,
    })),
  };
}

export async function circuitTraceHandler(
  input: Record<string, unknown>,
  ownerId: string,
): Promise<{ ok: true; output: unknown } | { ok: false; error: string }> {
  const circuit = str(input.circuit).trim();
  if (!circuit) {
    return {
      ok: false,
      error:
        "circuit is required: the circuit's name as the drawings write it, e.g. '10000-001-01' (the part after 'Circuit ' in the layer name).",
    };
  }
  const { register, cut } = registerOf(input.register);
  try {
    const read = await readCircuitSheets(ownerId, circuit);
    const { sheets } = read;
    // The image check's stored answers (circuit_verify): matched to this
    // trace's guesses before the drawing is made.
    const applied: AppliedCheck[] = [];
    const checkLimits: string[] = [];
    const result = traceCircuit(circuit, sheets, register, {
      checks: (walked, links) =>
        appliedChecks(walked, links, sheets, applied, checkLimits, register),
    });
    result.limits.push(...cut, ...read.limits, ...checkLimits);
    const { estimateMeasurer, render, validate } = await import('@mantle/diagram-templates');
    const pid = result.pid;
    const checked = validate('pid', pid);
    // The data check, then the layout of every page with the estimate
    // measurer: a page that passes the check but cannot be laid out is an
    // error here, named by its page, not a broken page on the saved canvas.
    const drawn = checked.ok ? render('pid', pid, estimateMeasurer) : null;
    const errors = !checked.ok
      ? checked.errors
      : drawn && !drawn.ok
        ? drawn.errors
        : (drawn?.failed ?? []).map(
            (f) =>
              `${f.path}: page '${f.page}' passes the data check but its layout failed (${f.error}); the canvas would show an error panel there. This is a template bug; report it with the circuit.`,
          );
    return {
      ok: true,
      output: {
        summary: result.summary,
        circuit: result.circuit,
        sheets: result.sheets,
        links: result.links,
        pid,
        pid_check: {
          ok: errors.length === 0,
          ...(errors.length ? { errors } : {}),
          warnings: checked.warnings,
        },
        ...(result.register ? { register: result.register } : {}),
        guesses: result.guesses,
        ...(applied.length ? { checks: checksSummary(applied) } : {}),
        limits: result.limits,
        ...(result.sheets.every((x) => x.runs.length === 0)
          ? {
              hint: `No readable drawing has geometry on 'Circuit ${circuit}' layers. Check the name with file_sql on a drawing's Circuits tab, or search_nodes for the drawing.`,
            }
          : {
              next:
                (result.guesses.length && !applied.length
                  ? `The guesses are not checked by image yet: circuit_verify on circuit ${JSON.stringify(circuit)} checks them (spends the owner's vision key; dry_run lists the questions for free), then call circuit_trace again and save THAT pid. ${VERIFY_ONCE} `
                  : '') +
                ('pages' in pid
                  ? `Save it as ONE canvas: present_create with template "pid" and the pid object, unchanged, as data (a drawing set: page 1 the overview, then a page per sheet named after it, linked; pid_check must be ok first). diagram_render shows page 1; present_render with slide N shows page N; present_export writes every page stacked, links printed as page references. Never drop or reword its GUESS, CHECKED BY IMAGE, IMAGE: NO or FROM IMAGE words.`
                  : `Save it as a canvas: present_create with template "pid" and the pid object, unchanged, as data (one drawing; pid_check must be ok first); present_export writes it for a page. Never drop or reword its GUESS, CHECKED BY IMAGE, IMAGE: NO or FROM IMAGE words.`),
              workflow: CIRCUIT_DRAWING_STEPS,
            }),
      },
    };
  } catch (err) {
    return toolError(err, 'circuit_trace', `circuit_trace failed: `);
  }
}

/** The register input, shared by circuit_trace and circuit_verify. */
const REGISTER_SCHEMA = {
  type: 'object',
  description:
    'What an outside register says belongs to the circuit, from a site register tool when the memory core has one; the trace reports every difference. Leave it out when there is none.',
  properties: {
    source: {
      type: 'string',
      maxLength: REGISTER_MAX.text,
      description: "Where it came from, e.g. 'site register tool'.",
    },
    from: {
      type: 'string',
      maxLength: REGISTER_MAX.text,
      description:
        "The circuit's upstream end as the register names it, an equipment tag, e.g. 'E-101'. Fixes the main line's start.",
    },
    to: {
      type: 'string',
      maxLength: REGISTER_MAX.text,
      description: "The circuit's downstream end, an equipment tag, e.g. 'V-201'.",
    },
    lines: {
      type: 'array',
      maxItems: REGISTER_MAX.lines,
      description: 'The line numbers on the circuit.',
      items: {
        type: 'object',
        properties: {
          number: {
            type: 'string',
            maxLength: REGISTER_MAX.text,
            description: "A line number, e.g. '2\"-P-0001-A1'.",
          },
          sheet: {
            type: 'string',
            maxLength: REGISTER_MAX.text,
            description: 'The drawing it is on, e.g. a sheet number.',
          },
          deadleg: { type: 'boolean', description: 'The register marks it a deadleg.' },
        },
        required: ['number'],
        additionalProperties: false,
      },
    },
    sheets: {
      type: 'array',
      maxItems: REGISTER_MAX.sheets,
      items: { type: 'string', maxLength: REGISTER_MAX.text },
      description: 'Drawings the register lists for the circuit.',
    },
    deadlegs: {
      type: 'integer',
      minimum: 0,
      description: 'How many deadlegs the register lists.',
    },
  },
  additionalProperties: false,
} as const;

const circuit_trace: BuiltinToolDef = {
  slug: 'circuit_trace',
  policy: {
    effect: 'read',
    spends: 'none',
    scope: 'any',
    keyArea: 'files',
    // Drawing text is the uploader's: fenced as data (the header says why).
    outside: { untrusted: true },
  },
  name: 'Trace a piping circuit',
  description:
    "Trace one piping circuit across every uploaded DWG/DXF/DGN drawing you can read, from the geometry on its `Circuit <name>` layers: per sheet the runs as ordered chains, tees, ends, deadlegs, valves, line numbers with their DWG handles and equipment at the ends; links between sheets (certain only when both ends' labels name each other's sheet and both ends carry the same line number; else `guessed`); guesses marked GUESS on the drawing; `pid`, the drawing (a linked set past one page), with the image check's answers in plain words; and, with `register`, every difference against it. Reads only. Then `circuit_verify`, trace again, and save that `pid` with `present_create`. For one drawing's raw tabs use `file_sql`.",
  inputSchema: {
    type: 'object',
    properties: {
      circuit: {
        type: 'string',
        description:
          "The circuit's name exactly as the layer writes it after 'Circuit ', e.g. '10000-001-01'.",
      },
      register: REGISTER_SCHEMA,
    },
    required: ['circuit'],
  },
  handler: (input, ctx) => circuitTraceHandler(input, ctx.ownerId),
};

/** A flag the agent may send as a boolean or as its word. */
export const verifyFlag = (v: unknown) =>
  v === true || (typeof v === 'string' && v.trim().toLowerCase() === 'true');

/** The reply's token budget, and the part a reasoning model may think with
 *  (OpenRouter `reasoning.max_tokens`): the answers for 16 questions take
 *  about 1,500 tokens, so the rest is room for the model's thinking. */
export const VERIFY_TOKENS = { max: 8000, reasoning: 4000 } as const;

export async function circuitVerifyHandler(
  input: Record<string, unknown>,
  ownerId: string,
): Promise<{ ok: true; output: unknown } | { ok: false; error: string }> {
  const circuit = str(input.circuit).trim();
  if (!circuit) {
    return {
      ok: false,
      error:
        "circuit is required: the circuit's name as the drawings write it, e.g. '10000-001-01' (the part after 'Circuit ' in the layer name).",
    };
  }
  const { register, cut } = registerOf(input.register);
  let kinds: CheckKind[] | undefined;
  if (input.kinds !== undefined && input.kinds !== null) {
    const given = (Array.isArray(input.kinds) ? input.kinds : [input.kinds]).map((k) =>
      str(k).trim().toLowerCase(),
    );
    kinds = given.filter((k): k is CheckKind => CHECK_KINDS.includes(k as CheckKind));
    if (given.length && !kinds.length) {
      return {
        ok: false,
        error: `kinds named no kind of guess (got ${given
          .slice(0, 4)
          .map((k) => `'${k.slice(0, 20)}'`)
          .join(
            ', ',
          )}): use any of ${CHECK_KINDS.map((k) => `'${k}'`).join(', ')}, or leave kinds out for all.`,
      };
    }
  }
  let max = VERIFY_DEFAULT_QUESTIONS;
  if (input.max_questions !== undefined && input.max_questions !== null) {
    const n = Number(input.max_questions);
    if (!Number.isFinite(n) || n < 1) {
      return {
        ok: false,
        error: `max_questions must be a whole number from 1 to ${VERIFY_MAX.questions} (got ${JSON.stringify(input.max_questions).slice(0, 20)}); leave it out for ${VERIFY_DEFAULT_QUESTIONS}, or use dry_run to list the questions without asking.`,
      };
    }
    max = Math.min(Math.floor(n), VERIFY_MAX.questions);
  }
  // Who calls: filed with each answer and in the call's claim; the guard
  // against a second call reads the claims (verify.ts verifyAgainRefusal).
  const by = callerOf();
  // The resolved worker and its key, for the asks of this call only.
  let route: { worker: AiWorker; credential: ProviderCredential } | null = null;
  try {
    const r = await verifyCircuit(
      ownerId,
      {
        circuit,
        ...(register ? { register } : {}),
        ...(kinds?.length ? { kinds } : {}),
        maxQuestions: max,
        dryRun: verifyFlag(input.dry_run),
        recheck: verifyFlag(input.recheck),
        by,
      },
      {
        readSheets: readCircuitSheets,
        fileBytes: async (owner, fileId) =>
          (await readFileById({ ownerId: owner, fileId }))?.bytes ?? null,
        crop: parserDwgCrop,
        worker: async (owner) => {
          // The one resolution (@mantle/api-keys, as runVisionWorker); a
          // provider that cannot take several images is refused by verify
          // before its key is opened.
          const r = await resolveDefaultWorker(owner, 'vision', (w) =>
            multiImageProvider(w.provider),
          );
          if (!r.ok) {
            if (r.why === 'unusable') {
              const w = r.worker;
              return {
                ok: true,
                worker: { slug: w.slug, provider: w.provider, model: w.model },
                multiImage: false,
              };
            }
            return {
              ok: false,
              error:
                r.why === 'none'
                  ? 'No vision worker is set up: add one in Settings > AI workers (an OpenRouter model that reads images), then call again.'
                  : r.why === 'no_key'
                    ? `The default vision worker '${r.worker.slug}' has no API key attached; attach one in Settings > AI workers, then call again.`
                    : `The API key of the default vision worker '${r.worker.slug}' could not be read; check it in Settings > Provider keys, then call again.`,
            };
          }
          route = { worker: r.worker, credential: r.credential };
          return {
            ok: true,
            worker: { slug: r.worker.slug, provider: r.worker.provider, model: r.worker.model },
            multiImage: true,
          };
        },
        ask: async (images, prompt) => {
          const { worker, credential } = route!;
          // The prompt carries every instruction the check needs (the
          // guard and the reply's JSON shape: promptFor); the worker's own
          // system prompt, when it has one, only rides along.
          const r = await extractImages(
            worker.provider,
            images,
            {
              ...credential,
              mimeType: 'image/png',
              prompt,
              ...(worker.systemPrompt ? { systemPrompt: worker.systemPrompt } : {}),
              model: worker.model,
              maxTokens: VERIFY_TOKENS.max,
              // A read of the drawing: the one low temperature.
              temperature: VISION_READ_TEMPERATURE,
            },
            { reasoningMaxTokens: VERIFY_TOKENS.reasoning },
          );
          void bumpWorkerUsage(worker.id);
          return r;
        },
        storable: storeRefusal,
        claim: claimVerifyRun,
        runs: readVerifyRuns,
        store: (owner, sheet, c, answers, overview, checkedAt) =>
          storeChecks(owner, sheet, c, answers, overview, checkedAt, by),
        now: () => new Date(),
      },
    );
    if (r.ok && cut.length) (r.output.limits as string[] | undefined)?.push(...cut);
    return r;
  } catch (err) {
    return toolError(err, 'circuit_verify', `circuit_verify failed: `);
  }
}

/** Who runs a circuit_verify call, as its answers and its claim record it:
 *  the kind of caller (login, assistant, system, peer, owner) and a keyed
 *  hash of its id (check-seal.ts callerHash, so the row holds no login or
 *  agent id and no one without the key can tell whose it is), or the kind
 *  alone when it has no id or the brain no master key. */
export function callerOf(): string {
  const a = currentActor();
  const [kind, id] = !a
    ? ['owner', '']
    : a.kind === 'login'
      ? ['login', a.loginId]
      : a.kind === 'assistant'
        ? ['assistant', a.agentId ?? 'none']
        : a.kind === 'system'
          ? ['system', a.reason]
          : a.kind === 'peer'
            ? ['peer', a.peerId ?? 'none']
            : [a.kind, ''];
  if (!id) return kind;
  const hash = callerHash(kind, id);
  return hash ? `${kind}:${hash}` : kind;
}

/** Questions asked when the call does not say. */
export const VERIFY_DEFAULT_QUESTIONS = 20;

const circuit_verify: BuiltinToolDef = {
  slug: 'circuit_verify',
  policy: {
    effect: 'write',
    matrix: {
      none: 'checks one circuit across every drawing the caller reads; writes only its answers on a drawing file it may edit, and crop files',
    },
    spends: 'ownerKey',
    startsModelWork: true,
    scope: 'any',
    keyArea: 'files',
    // Drawing text reaches the result as in circuit_trace: fenced as data.
    outside: { untrusted: true },
    peerRisky: true,
    memberApp: 'refused',
    // Explicit calls only: never a recipe step or a run item.
    recipe: { step: 'forbidden', runItem: 'banned' },
    clientSourced: CS.always("spends the owner's vision key and writes check rows"),
  },
  name: 'Check a traced circuit with an image model',
  description: `Ask a vision model about each guess of \`circuit_trace\` on one circuit: every inferred join, end only near equipment, guessed sheet link and block-name valve type is a yes/no question on a close-up crop; a no names what it is from a closed list. Answers go on the drawing's file, with crops in Auto-filed; trace again to write them on the drawing. **Spends the owner's vision key**, never automatic; \`dry_run\` is free. ${VERIFY_ONCE}`,
  inputSchema: {
    type: 'object',
    properties: {
      circuit: {
        type: 'string',
        description:
          "The circuit's name exactly as the layer writes it after 'Circuit ', e.g. '10000-001-01'.",
      },
      register: REGISTER_SCHEMA,
      kinds: {
        type: 'array',
        items: { type: 'string', enum: [...CHECK_KINDS] },
        uniqueItems: true,
        description:
          "Which guesses to ask about: 'join' (inferred joins), 'end' (ends only near equipment), 'link' (guessed sheet links), 'valve' (valve types read from block names). Leave it out for all.",
      },
      max_questions: {
        type: 'integer',
        minimum: 1,
        maximum: VERIFY_MAX.questions,
        default: VERIFY_DEFAULT_QUESTIONS,
        description: 'Questions to ask in this call; the rest are counted in `limits`.',
      },
      dry_run: {
        type: 'boolean',
        description: 'List the questions only: no crops, no model call, nothing stored.',
      },
      recheck: {
        type: 'boolean',
        description:
          "Ask again guesses already answered at the drawing's current revision (by default they are skipped and the next unanswered ones asked). It asks every guess up to `max_questions`: `dry_run` first shows what it would pay for.",
      },
    },
    required: ['circuit'],
  },
  handler: (input, ctx) => circuitVerifyHandler(input, ctx.ownerId),
};

export const CIRCUIT_TOOLS: BuiltinToolDef[] = [circuit_trace, circuit_verify, dwg_render];
export const CIRCUIT_TOOL_SLUGS: readonly string[] = CIRCUIT_TOOLS.map((t) => t.slug);
