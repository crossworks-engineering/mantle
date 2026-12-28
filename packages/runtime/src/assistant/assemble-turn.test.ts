/**
 * Unit tests for the shared responder-turn assembly (audit #5c) — the
 * drift-prone middle all three conversational surfaces now run through.
 * Collaborators are mocked at their module boundaries; these tests pin the
 * assembly CONTRACT: prompt composition + gating, volatile ordering, the
 * heartbeat affordance, the loop-override clamps, and the image-routing pair.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Agent } from '@mantle/db';

const h = vi.hoisted(() => ({
  identity: '' as string,
  identityError: null as Error | null,
  openHeartbeats: [] as Array<{ slug: string; name: string; state: Record<string, unknown> }>,
  openHeartbeatsError: null as Error | null,
  hasHeartbeats: false,
  resolvedToolSlugs: [] as string[][],
  visionOk: true,
  maxImageBytes: 1000,
  catalogWarms: 0,
  thinkingBudget: 2048,
  /** The open workspace scope the assembly reads (null: none), and
   *  whether it holds the Admin workspace. */
  scope: null as null | {
    kind: 'assistant';
    loginId: string | null;
    ws: string[];
    modWs: string[];
  },
  holdsAdmin: true,
}));

vi.mock('@mantle/db/viewer', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  currentWorkspaceScope: () => h.scope,
}));
vi.mock('@mantle/db', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  adminOrSystemScope: async () => !h.scope || h.holdsAdmin,
}));

vi.mock('@mantle/decisions', () => ({
  // The decider is off by default; the assembler must behave exactly as
  // before when it answers nothing.
  loadDelegates: vi.fn(async () => []),
  suggestDelegate: vi.fn(async () => null),
  delegationHintLine: vi.fn(() => null),
}));

vi.mock('../agent', () => ({
  // Arbitrary stand-in so these tests can control the split: '-tool-a' reads,
  // everything else writes. The REAL classification is tested where it lives,
  // in packages/tools/src/read-only.test.ts.
  isBuiltinReadOnly: (slug: string) => slug.endsWith('-tool-a'),
  // Renders EVERY argument so a call site that silently drops one (the
  // house-style regression this mock previously could not see, and now the
  // agent name that `{{name}}` resolves from) goes red.
  composeSystemPromptWithSkills: (
    prompt: string,
    skills: Array<{ slug: string }>,
    opts: { agentName: string; houseStyle?: string },
  ) => {
    const base =
      skills.length > 0 ? `${prompt}\n\n[skills:${skills.map((s) => s.slug).join(',')}]` : prompt;
    const styled = opts.houseStyle ? `${base}\n\n[house-style:${opts.houseStyle}]` : base;
    return opts.agentName ? styled.split('{{name}}').join(opts.agentName) : styled;
  },
  effectiveToolSlugs: (groups: Array<{ toolSlugs: string[] }>) =>
    groups.flatMap((g) => g.toolSlugs),
  resolveAgentSkills: vi.fn(async (_owner: string, slugs: string[]) =>
    slugs.map((slug) => ({ slug })),
  ),
  resolveAgentToolGroups: vi.fn(async (_owner: string, slugs: string[]) =>
    slugs.map((slug) => ({ slug, toolSlugs: [`${slug}-tool-a`, `${slug}-tool-b`] })),
  ),
  resolveAgentTools: vi.fn(async (_owner: string, slugs: string[]) => {
    h.resolvedToolSlugs.push(slugs);
    return slugs.map((slug) => ({ slug }));
  }),
}));

vi.mock('@mantle/content', async () => {
  // The precedence rule itself is the real one (content-core); only the
  // profile half is stubbed from the hoisted budget.
  const real = await vi.importActual<typeof import('@mantle/content-core/profile-projections')>(
    '@mantle/content-core/profile-projections',
  );
  const profileThinking = (prefs: unknown) =>
    prefs && h.thinkingBudget > 0
      ? { budget: h.thinkingBudget, effort: 'medium' as const }
      : { budget: 0, effort: undefined };
  return {
    profileThinking,
    resolveAgentThinking: (agent: { thinkingEffort?: string | null }, prefs: unknown) =>
      real.applyAgentThinking(agent, profileThinking(prefs)),
    buildIdentityContext: vi.fn(async () => {
      if (h.identityError) throw h.identityError;
      return h.identity;
    }),
    buildJournalTier1: vi.fn(async () => 'TIER1'),
    journalTiersOf: (m?: { journal_tiers?: string; notes_target?: string }) =>
      m?.notes_target !== 'persona'
        ? 'live'
        : m?.journal_tiers === 'off' || m?.journal_tiers === 'live'
          ? m.journal_tiers
          : 'shadow',
    buildTimeContextLine: () => 'TIME-LINE',
    resolveThinkingBudget: () => h.thinkingBudget,
    // Mirrors the real tier mapping (1024→low, 4096→medium, 8000→high) closely
    // enough for the gate assertions below; the mapping itself is unit-tested in
    // @mantle/content, not here.
    resolveThinkingEffort: () => (h.thinkingBudget > 0 ? 'medium' : undefined),
  };
});

vi.mock('../heartbeats', () => ({
  buildOpenHeartbeatContext: (open: Array<{ slug: string }>) =>
    open.length > 0 ? `HEARTBEAT-BLOCK(${open.map((o) => o.slug).join(',')})` : '',
  HEARTBEAT_RESPONDER_TOOLS: ['heartbeat_update_state', 'heartbeat_complete', 'heartbeat_snooze'],
  hasActiveHeartbeatsOnSurface: vi.fn(async () => h.hasHeartbeats),
  openHeartbeatsForSurface: vi.fn(async () => {
    if (h.openHeartbeatsError) throw h.openHeartbeatsError;
    return h.openHeartbeats;
  }),
}));

vi.mock('@mantle/tools/shared-search', () => ({ sharedWorkspacesBlock: async () => '' }));
vi.mock('@mantle/tracing', () => ({
  maxImageBytesFor: () => h.maxImageBytes,
  modelSupportsVision: () => h.visionOk,
  refreshModelCatalog: vi.fn(async () => {
    h.catalogWarms++;
  }),
}));

import {
  assembleResponderTurn,
  base64Bytes,
  decideImageRouting,
  runWithImageFallback,
} from './assemble-turn';

function agent(overrides: Record<string, unknown> = {}): Agent {
  return {
    id: 'agent-1',
    ownerId: 'owner-1',
    slug: 'saskia',
    model: 'anthropic/claude-sonnet-4.5',
    provider: 'openrouter',
    systemPrompt: 'PERSONA',
    skillSlugs: [],
    toolGroupSlugs: [],
    memoryConfig: {},
    params: {},
    ...overrides,
  } as unknown as Agent;
}

const BASE = {
  ownerId: 'owner-1',
  prefs: { timezone: 'Africa/Johannesburg', locale: 'en-GB' },
  logPrefix: '[test]',
  surface: { kind: 'web' },
} as const;

beforeEach(() => {
  h.scope = null;
  h.holdsAdmin = true;
  h.identity = '';
  h.identityError = null;
  h.openHeartbeats = [];
  h.openHeartbeatsError = null;
  h.hasHeartbeats = false;
  h.resolvedToolSlugs = [];
  h.visionOk = true;
  h.maxImageBytes = 1000;
  h.catalogWarms = 0;
  h.thinkingBudget = 2048;
});

describe('assembleResponderTurn — prompt composition', () => {
  it('cached prefix = identity + skills prompt + suffix; volatile = time + extras + heartbeat', async () => {
    h.identity = 'IDENTITY';
    h.openHeartbeats = [{ slug: 'hb-1', name: 'HB', state: {} }];
    // The legacy identity block only rides a persona-notes agent now.
    const a = await assembleResponderTurn({
      ...BASE,
      agent: agent({ skillSlugs: ['recall'], memoryConfig: { notes_target: 'persona' } }),
      systemPromptSuffix: '\n\nAUDIO-TAGS',
      volatileExtras: ['LOCATION-LINE', '', null, 'TZ-NOTE'],
      heartbeatSurface: { kind: 'web' },
    });
    expect(a.effectiveSystemPrompt).toBe('IDENTITY\n\nPERSONA\n\n[skills:recall]\n\nAUDIO-TAGS');
    // Ordering matters: time line first, extras in caller order, heartbeat
    // block last. Falsy extras are dropped.
    expect(a.volatileContext).toBe(
      'TIME-LINE\n\nLOCATION-LINE\n\nTZ-NOTE\n\nHEARTBEAT-BLOCK(hb-1)',
    );
    expect(a.relatedHeartbeatSlugs).toEqual(['hb-1']);
  });

  it("resolves {{name}} from the AGENT's name, not the source it was cloned from", async () => {
    // A per-login assistant (migration 0143) is a COPY of another agent's
    // prompt. Before the token it inherited that agent's identity verbatim —
    // an assistant named Tommy opening "You are Mira". The turn must resolve
    // the token from the row it is actually running as.
    const a = await assembleResponderTurn({
      ...BASE,
      agent: agent({ name: 'Tommy', systemPrompt: 'You are {{name}}.' }),
    });
    expect(a.effectiveSystemPrompt).toContain('You are Tommy.');
    expect(a.effectiveSystemPrompt).not.toContain('{{name}}');
  });

  it('passes prefs.houseStyle through to composition; unset adds nothing', async () => {
    // The pure compose function has its own tests — this pins the CALL SITE:
    // assemble-turn must actually hand the preference over, on every surface
    // that routes through it (web, Telegram, team, forum, sim, runner resume).
    const styled = await assembleResponderTurn({
      ...BASE,
      prefs: { ...BASE.prefs, houseStyle: 'Never use em dashes.' },
      agent: agent({ skillSlugs: ['recall'] }),
    });
    expect(styled.effectiveSystemPrompt).toBe(
      'PERSONA\n\n[skills:recall]\n\n[house-style:Never use em dashes.]',
    );
    const unstyled = await assembleResponderTurn({ ...BASE, agent: agent() });
    expect(unstyled.effectiveSystemPrompt).not.toContain('house-style');
  });

  it('memory_config.inject_journal=false skips the identity block', async () => {
    h.identity = 'IDENTITY';
    const a = await assembleResponderTurn({
      ...BASE,
      agent: agent({ memoryConfig: { inject_journal: false } }),
    });
    expect(a.effectiveSystemPrompt).toBe('PERSONA');
  });

  it('tiers live (the default): no Journal in the persona prompt, tier 1 returned for the notes block', async () => {
    h.identity = 'IDENTITY';
    const live = await assembleResponderTurn({ ...BASE, agent: agent() });
    expect(live.effectiveSystemPrompt).toBe('PERSONA');
    expect(live.journalBlock).toBe('TIER1');
    const shadow = await assembleResponderTurn({
      ...BASE,
      agent: agent({ memoryConfig: { notes_target: 'persona' } }),
    });
    expect(shadow.effectiveSystemPrompt).toContain('IDENTITY');
    expect(shadow.journalBlock).toBe('');
    const team = await assembleResponderTurn({
      ...BASE,
      agent: agent({ memoryConfig: { journal_tiers: 'live' } }),
      includeIdentity: false,
    });
    expect(team.journalBlock).toBe('');
  });

  it('notes_target=journal switches the tiers live, scoped to this agent', async () => {
    h.identity = 'IDENTITY';
    const { buildJournalTier1 } = await import('@mantle/content');
    (buildJournalTier1 as ReturnType<typeof vi.fn>).mockClear();
    const r = await assembleResponderTurn({
      ...BASE,
      agent: agent({ memoryConfig: { notes_target: 'journal' } }),
    });
    expect(r.effectiveSystemPrompt).toBe('PERSONA');
    expect(r.journalBlock).toBe('TIER1');
    expect((buildJournalTier1 as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]).toBeTruthy();
  });

  it('includeIdentity=false (team isolation) never calls the identity builder', async () => {
    h.identity = 'IDENTITY';
    const { buildIdentityContext } = await import('@mantle/content');
    (buildIdentityContext as ReturnType<typeof vi.fn>).mockClear();
    const a = await assembleResponderTurn({ ...BASE, agent: agent(), includeIdentity: false });
    expect(a.effectiveSystemPrompt).toBe('PERSONA');
    expect(buildIdentityContext).not.toHaveBeenCalled();
  });

  it('identity + heartbeat lookups are best-effort — failures never sink the turn', async () => {
    h.identityError = new Error('journal query blew up');
    h.openHeartbeatsError = new Error('heartbeats down');
    const a = await assembleResponderTurn({
      ...BASE,
      agent: agent(),
      heartbeatSurface: { kind: 'web' },
    });
    expect(a.effectiveSystemPrompt).toBe('PERSONA');
    expect(a.volatileContext).toBe('TIME-LINE');
    expect(a.relatedHeartbeatSlugs).toEqual([]);
  });
});

describe('assembleResponderTurn — tools', () => {
  it('resolves group tools and injects the heartbeat affordance only when active', async () => {
    h.hasHeartbeats = true;
    const a = await assembleResponderTurn({
      ...BASE,
      agent: agent({ toolGroupSlugs: ['memory-core'] }),
      heartbeatSurface: { kind: 'telegram', chatId: '777' },
    });
    expect(a.allowedTools.map((t) => t.slug)).toEqual([
      'memory-core-tool-a',
      'memory-core-tool-b',
      'heartbeat_update_state',
      'heartbeat_complete',
      'heartbeat_snooze',
    ]);
  });

  it('no heartbeat surface (team) → no heartbeat queries, no affordance', async () => {
    h.hasHeartbeats = true; // would inject if the surface were passed
    const a = await assembleResponderTurn({
      ...BASE,
      agent: agent({ toolGroupSlugs: ['memory-core'] }),
    });
    expect(a.allowedTools.map((t) => t.slug)).toEqual(['memory-core-tool-a', 'memory-core-tool-b']);
  });

  it('excludeToolSlugs (team private-reads gate) strips before resolution', async () => {
    const a = await assembleResponderTurn({
      ...BASE,
      agent: agent({ toolGroupSlugs: ['team-read'] }),
      excludeToolSlugs: ['team-read-tool-b'],
    });
    expect(h.resolvedToolSlugs[0]).toEqual(['team-read-tool-a']);
    expect(a.allowedTools.map((t) => t.slug)).toEqual(['team-read-tool-a']);
  });

  it('readOnly keeps only registry-marked reads', async () => {
    const a = await assembleResponderTurn({
      ...BASE,
      agent: agent({ toolGroupSlugs: ['memory-core'] }),
      readOnly: true,
    });
    expect(a.allowedTools.map((t) => t.slug)).toEqual(['memory-core-tool-a']);
  });

  it('readOnly is applied LAST — it strips the heartbeat write tools too', async () => {
    // The heartbeat affordance is injected AFTER the exclude filter. If the
    // read-only filter ran before it, a probe would silently regain
    // heartbeat_update_state / _complete / _snooze — all writes.
    h.hasHeartbeats = true;
    const a = await assembleResponderTurn({
      ...BASE,
      agent: agent({ toolGroupSlugs: ['memory-core'] }),
      heartbeatSurface: { kind: 'web' },
      readOnly: true,
    });
    expect(a.allowedTools.map((t) => t.slug)).toEqual(['memory-core-tool-a']);
  });

  it('offers the agent UI tools only when the turn asks for them (window + setting)', async () => {
    const off = await assembleResponderTurn({
      ...BASE,
      agent: agent({ toolGroupSlugs: ['memory-core'] }),
    });
    expect(off.allowedTools.map((t) => t.slug)).toEqual([
      'memory-core-tool-a',
      'memory-core-tool-b',
    ]);
    const on = await assembleResponderTurn({
      ...BASE,
      agent: agent({ toolGroupSlugs: ['memory-core'] }),
      agentUiTools: true,
    });
    expect(on.allowedTools.map((t) => t.slug)).toEqual([
      'memory-core-tool-a',
      'memory-core-tool-b',
      'ui_screen',
      'ui_look',
      'ui_navigate',
      'ui_click',
      'ui_type',
      'ui_select',
      'ui_point',
      'ui_wait',
    ]);
    // ui_look answers with a picture: a model that reads text only is not
    // offered it, and keeps the rest.
    const was = h.visionOk;
    h.visionOk = false;
    const textOnly = await assembleResponderTurn({
      ...BASE,
      agent: agent({ toolGroupSlugs: ['memory-core'] }),
      agentUiTools: true,
    });
    h.visionOk = was;
    const slugs = textOnly.allowedTools.map((t) => t.slug);
    expect(slugs).not.toContain('ui_look');
    expect(slugs).toContain('ui_screen');
  });

  it('readOnly strips the agent UI tools too (they write)', async () => {
    const a = await assembleResponderTurn({
      ...BASE,
      agent: agent({ toolGroupSlugs: ['memory-core'] }),
      agentUiTools: true,
      readOnly: true,
    });
    expect(a.allowedTools.map((t) => t.slug)).toEqual(['memory-core-tool-a']);
  });

  it('readOnly composes with excludeToolSlugs — both narrow', async () => {
    const a = await assembleResponderTurn({
      ...BASE,
      agent: agent({ toolGroupSlugs: ['alpha', 'beta'] }),
      excludeToolSlugs: ['alpha-tool-a'],
      readOnly: true,
    });
    expect(a.allowedTools.map((t) => t.slug)).toEqual(['beta-tool-a']);
  });
});

describe('assembleResponderTurn — budgets, delegation, loop overrides', () => {
  it('clamps max_iterations to 30, forwards tool-volume caps raw', async () => {
    const a = await assembleResponderTurn({
      ...BASE,
      agent: agent({
        memoryConfig: { max_iterations: 50, max_tool_calls: 40, max_calls_per_tool: 9 },
      }),
    });
    expect(a.loopOverrides).toEqual({
      maxIterations: 30,
      maxToolCallsPerTurn: 40,
      maxCallsPerToolPerTurn: 9,
    });
  });

  it('non-positive / absent overrides are omitted (runToolLoop defaults apply)', async () => {
    const a = await assembleResponderTurn({
      ...BASE,
      agent: agent({ memoryConfig: { max_iterations: 0 } }),
    });
    expect(a.loopOverrides).toEqual({});
  });

  it('withThinking=false (team) suppresses the owner thinking budget', async () => {
    const on = await assembleResponderTurn({ ...BASE, agent: agent() });
    const off = await assembleResponderTurn({ ...BASE, agent: agent(), withThinking: false });
    expect(on.thinkingBudget).toBe(2048);
    expect(off.thinkingBudget).toBeUndefined();
  });

  describe('per-agent thinking effort', () => {
    it('inherit (null) keeps the profile budget + effort exactly', async () => {
      const a = await assembleResponderTurn({ ...BASE, agent: agent({ thinkingEffort: null }) });
      expect(a.thinkingBudget).toBe(2048);
      expect(a.thinkingEffort).toBe('medium');
      expect(a.inheritThinkingBudget).toBe(2048);
    });

    it('inherit with the profile at Off sends no reasoning', async () => {
      h.thinkingBudget = 0;
      const a = await assembleResponderTurn({ ...BASE, agent: agent() });
      expect(a.thinkingBudget).toBe(0);
      expect(a.thinkingEffort).toBeUndefined();
    });

    it('an own tier wins over the profile, and the profile still goes to delegates', async () => {
      const a = await assembleResponderTurn({ ...BASE, agent: agent({ thinkingEffort: 'high' }) });
      expect(a.thinkingBudget).toBe(8000);
      expect(a.thinkingEffort).toBe('high');
      expect(a.inheritThinkingBudget).toBe(2048);
    });

    it('an own tier applies even when the profile is at Off', async () => {
      h.thinkingBudget = 0;
      const a = await assembleResponderTurn({ ...BASE, agent: agent({ thinkingEffort: 'low' }) });
      expect(a.thinkingBudget).toBe(1024);
      expect(a.thinkingEffort).toBe('low');
      expect(a.inheritThinkingBudget).toBe(0);
    });

    it("own 'off' turns reasoning off over a profile that has it on", async () => {
      const a = await assembleResponderTurn({ ...BASE, agent: agent({ thinkingEffort: 'off' }) });
      expect(a.thinkingBudget).toBe(0);
      expect(a.thinkingEffort).toBeUndefined();
    });

    it('team (withThinking=false): inherit stays off, an own tier applies', async () => {
      const inherit = await assembleResponderTurn({
        ...BASE,
        agent: agent(),
        withThinking: false,
      });
      expect(inherit.thinkingBudget).toBeUndefined();
      expect(inherit.thinkingEffort).toBeUndefined();
      expect(inherit.inheritThinkingBudget).toBeUndefined();
      const own = await assembleResponderTurn({
        ...BASE,
        agent: agent({ thinkingEffort: 'medium' }),
        withThinking: false,
      });
      expect(own.thinkingBudget).toBe(4096);
      expect(own.thinkingEffort).toBe('medium');
      expect(own.inheritThinkingBudget).toBeUndefined();
    });
  });

  it('allowDelegation=false empties delegate_to', async () => {
    const cfg = { memoryConfig: { delegate_to: ['researcher'] } };
    const on = await assembleResponderTurn({ ...BASE, agent: agent(cfg) });
    const off = await assembleResponderTurn({ ...BASE, agent: agent(cfg), allowDelegation: false });
    expect(on.delegateTo).toEqual(['researcher']);
    expect(off.delegateTo).toEqual([]);
  });

  it('a workspace turn is shown its workspace delegates only; an Admin turn its whole list', async () => {
    const cfg = {
      memoryConfig: { delegate_to: ['researcher', 'presenter', 'toolsmith', 'appsmith', 'coder'] },
    };
    h.scope = { kind: 'assistant', loginId: 'u1', ws: ['w1'], modWs: [] };
    h.holdsAdmin = false;
    const ws = await assembleResponderTurn({ ...BASE, agent: agent(cfg) });
    expect(ws.delegateTo).toEqual(['presenter', 'appsmith']);
    h.holdsAdmin = true;
    const admin = await assembleResponderTurn({ ...BASE, agent: agent(cfg) });
    expect(admin.delegateTo).toEqual(cfg.memoryConfig.delegate_to);
  });

  it('the turn is read by delegationTurnOf: a team or missing surface is a workspace turn, whatever the scope', async () => {
    const cfg = { memoryConfig: { delegate_to: ['researcher', 'presenter'] } };
    h.holdsAdmin = true;
    const team = await assembleResponderTurn({
      ...BASE,
      agent: agent(cfg),
      surface: { kind: 'team', loginId: 'u1' },
    });
    expect(team.delegateTo).toEqual(['presenter']);
    const none = await assembleResponderTurn({ ...BASE, agent: agent(cfg), surface: undefined });
    expect(none.delegateTo).toEqual(['presenter']);
  });
});

describe('decideImageRouting', () => {
  const base = { model: 'm', hasImage: true, imageBytes: 500, hasTranscript: false };

  it('routes the raw image only when: image, no transcript, vision model, within limit', () => {
    expect(decideImageRouting({ ...base, logPrefix: '[t]' })).toBe(true);
  });

  it('no image → false, and the model catalog is not warmed', () => {
    expect(decideImageRouting({ ...base, hasImage: false, logPrefix: '[t]' })).toBe(false);
    expect(h.catalogWarms).toBe(0);
  });

  it('a usable transcript wins over raw pixels (transcript-default)', () => {
    expect(decideImageRouting({ ...base, hasTranscript: true, logPrefix: '[t]' })).toBe(false);
    expect(h.catalogWarms).toBe(1); // warmed for next time even on the text path
  });

  it('non-vision model → false', () => {
    h.visionOk = false;
    expect(decideImageRouting({ ...base, logPrefix: '[t]' })).toBe(false);
  });

  it('oversized image → false (the pre-Bedrock size guard)', () => {
    expect(decideImageRouting({ ...base, imageBytes: 1001, logPrefix: '[t]' })).toBe(false);
  });
});

describe('runWithImageFallback', () => {
  it('no image → straight to the text path, not flagged as a retry', async () => {
    const withImage = vi.fn();
    const textOnly = vi.fn(async (retry: boolean) => ({ retry }));
    const r = await runWithImageFallback({
      canSeeImage: false,
      logPrefix: '[t]',
      withImage,
      textOnly,
    });
    expect(withImage).not.toHaveBeenCalled();
    expect(r).toEqual({ retry: false });
  });

  it('image success → single attempt', async () => {
    const textOnly = vi.fn();
    const r = await runWithImageFallback({
      canSeeImage: true,
      logPrefix: '[t]',
      withImage: async () => 'ok',
      textOnly,
    });
    expect(r).toBe('ok');
    expect(textOnly).not.toHaveBeenCalled();
  });

  it('image failure → one text-only retry flagged retryAfterImageError', async () => {
    const r = await runWithImageFallback({
      canSeeImage: true,
      logPrefix: '[t]',
      withImage: async () => {
        throw new Error('Could not process image');
      },
      textOnly: async (retry) => ({ retry }),
    });
    expect(r).toEqual({ retry: true });
  });
});

describe('base64Bytes', () => {
  it('decodes plain and data-URL base64 sizes without allocating', () => {
    const bytes = Buffer.from('hello world!'); // 12 bytes
    const b64 = bytes.toString('base64');
    expect(base64Bytes(b64)).toBe(12);
    expect(base64Bytes(`data:image/png;base64,${b64}`)).toBe(12);
    expect(base64Bytes(Buffer.from('hi').toString('base64'))).toBe(2); // padded
    expect(base64Bytes('')).toBe(0);
  });
});
