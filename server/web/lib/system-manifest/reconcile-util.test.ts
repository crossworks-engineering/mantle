import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  OWNER_PARAM_KEYS,
  convergeManifestSkills,
  deciderParamsWithMissingUses,
  groupsForAgent,
  missingPersonaGroups,
  promptHistoryIsShippedOnly,
  sameTopLevel,
  shippedPromptUpgrade,
  shippedUpgradeNote,
  specialistParamsTarget,
} from './reconcile-util';

describe('missingPersonaGroups', () => {
  it('returns the manifest groups the agent does not yet hold', () => {
    expect(missingPersonaGroups(['location'], ['location', 'profile'])).toEqual(['profile']);
  });

  it('is empty when the agent already holds every manifest group', () => {
    expect(missingPersonaGroups(['a', 'b', 'c'], ['a', 'b'])).toEqual([]);
  });

  it('only ADDS — never proposes removing an operator-held group not in the manifest', () => {
    // The operator added 'custom-group' and removed default 'email'.
    const result = missingPersonaGroups(
      ['location', 'custom-group'],
      ['location', 'email', 'profile'],
    );
    expect(result).toEqual(['email', 'profile']); // re-adds the removed default + the new one
    expect(result).not.toContain('custom-group'); // never touches operator extras
  });

  it('treats null/undefined current grants as empty', () => {
    expect(missingPersonaGroups(null, ['location'])).toEqual(['location']);
    expect(missingPersonaGroups(undefined, ['location'])).toEqual(['location']);
  });
});

describe('convergeManifestSkills', () => {
  // The manifest owns these slugs; anything else attached is operator-authored.
  const owned = new Set(['tool_grounding', 'chat_writing', 'rich_writing', 'voice_reply']);

  it('drops a manifest-owned skill the agent no longer wants (the rich_writing case)', () => {
    // Persona carried rich_writing; manifest now wants chat_writing instead.
    const next = convergeManifestSkills(
      ['tool_grounding', 'rich_writing'],
      ['tool_grounding', 'chat_writing'],
      owned,
    );
    expect(next).toEqual(['tool_grounding', 'chat_writing']);
    expect(next).not.toContain('rich_writing');
  });

  it('never drops an operator-authored skill (not manifest-owned)', () => {
    const next = convergeManifestSkills(
      ['rich_writing', 'my_custom_skill'],
      ['chat_writing'],
      owned,
    );
    // rich_writing (manifest-owned, unwanted) dropped; custom skill kept; chat_writing added.
    expect(next).toEqual(['my_custom_skill', 'chat_writing']);
  });

  it('adds a newly-wanted manifest skill, keeping order: kept then added', () => {
    const next = convergeManifestSkills(
      ['tool_grounding'],
      ['tool_grounding', 'voice_reply'],
      owned,
    );
    expect(next).toEqual(['tool_grounding', 'voice_reply']);
  });

  it('is a no-op when current already matches wanted', () => {
    const cur = ['tool_grounding', 'chat_writing'];
    expect(convergeManifestSkills(cur, ['tool_grounding', 'chat_writing'], owned)).toEqual(cur);
  });

  it('only attaches wanted skills present in `addable` (row exists + enabled)', () => {
    // voice_reply is wanted but its row is missing/disabled → not attachable yet.
    const next = convergeManifestSkills(
      ['tool_grounding'],
      ['tool_grounding', 'voice_reply'],
      owned,
      ['tool_grounding'], // addable excludes voice_reply
    );
    expect(next).toEqual(['tool_grounding']);
  });

  it('does NOT drop a wanted skill just because it is absent from `addable` (disabled)', () => {
    // chat_writing is wanted + already attached but currently disabled (not addable).
    const next = convergeManifestSkills(
      ['tool_grounding', 'chat_writing'],
      ['tool_grounding', 'chat_writing'],
      owned,
      ['tool_grounding'], // addable excludes chat_writing
    );
    expect(next).toEqual(['tool_grounding', 'chat_writing']);
  });

  it('treats null/undefined current as empty', () => {
    expect(convergeManifestSkills(null, ['chat_writing'], owned)).toEqual(['chat_writing']);
    expect(convergeManifestSkills(undefined, [], owned)).toEqual([]);
  });

  it('converging to an empty wanted set strips all manifest-owned skills, keeps operator ones', () => {
    expect(convergeManifestSkills(['rich_writing', 'custom'], [], owned)).toEqual(['custom']);
  });
});

describe('groupsForAgent (W8c: the workspace, not the level)', () => {
  const adminOnly = new Set(['team-read-admin']);
  const both = ['team-read', 'team-read-admin'];
  it('never re-adds an adminOnly group to an assistant of another workspace', () => {
    expect(groupsForAgent(both, { workspace: 'other', role: 'responder' }, adminOnly)).toEqual([
      'team-read',
    ]);
  });
  it('nor to a responder or assistant on no workspace', () => {
    for (const role of ['responder', 'assistant']) {
      expect(groupsForAgent(both, { workspace: 'none', role }, adminOnly)).toEqual(['team-read']);
    }
  });
  it('nor to the team responder on no workspace (its role is custom)', () => {
    expect(
      groupsForAgent(
        both,
        { workspace: 'none', role: 'custom', slug: 'team-responder' },
        adminOnly,
      ),
    ).toEqual(['team-read']);
  });
  it('keeps everything for the Admin assistant and for a helper', () => {
    expect(groupsForAgent(both, { workspace: 'admin', role: 'responder' }, adminOnly)).toEqual(
      both,
    );
    expect(groupsForAgent(both, { workspace: 'none', role: 'specialist' }, adminOnly)).toEqual(
      both,
    );
  });
});

describe('shippedPromptUpgrade', () => {
  const sha = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');
  const OLD = 'You are the Team Responder. Old default.';
  const NEW = 'You are the Team Responder. New default.';

  it('moves an unedited earlier default to the current one', () => {
    expect(shippedPromptUpgrade(OLD, NEW, [sha(OLD)])).toBe(NEW);
  });

  it('keeps an edited prompt, even a whitespace edit', () => {
    expect(shippedPromptUpgrade(`${OLD} Also greet in Afrikaans.`, NEW, [sha(OLD)])).toBeNull();
    expect(shippedPromptUpgrade(`${OLD}\n`, NEW, [sha(OLD)])).toBeNull();
  });

  it('leaves a prompt that is already current, and does nothing with no history', () => {
    expect(shippedPromptUpgrade(NEW, NEW, [sha(OLD), sha(NEW)])).toBeNull();
    expect(shippedPromptUpgrade(OLD, NEW, undefined)).toBeNull();
    expect(shippedPromptUpgrade(OLD, NEW, [])).toBeNull();
    expect(shippedPromptUpgrade(null, NEW, [sha(OLD)])).toBeNull();
    expect(shippedPromptUpgrade(OLD, undefined, [sha(OLD)])).toBeNull();
  });
});

describe('promptHistoryIsShippedOnly', () => {
  const original = { note: '(original)', author: null };
  const upgrade = { note: shippedUpgradeNote('0.400.12'), author: null };
  // The note the fleet's rows already carry (v0.232.295 on).
  const fleetRow = {
    note: 'Shipped default updated on upgrade to v0.232.295 (the prompt was unedited).',
    author: null,
  };
  const owner = '00000000-0000-4000-8000-000000000001';

  it('no history, or only what the upgrade wrote, may move', () => {
    expect(promptHistoryIsShippedOnly([])).toBe(true);
    expect(promptHistoryIsShippedOnly([original, upgrade, fleetRow])).toBe(true);
  });

  it('a Studio edit or revert is the owner: never moved again', () => {
    expect(
      promptHistoryIsShippedOnly([original, upgrade, { note: 'revert to v1', author: owner }]),
    ).toBe(false);
    expect(promptHistoryIsShippedOnly([original, { note: null, author: owner }])).toBe(false);
  });

  it("an owner's note that copies the upgrade's is still the owner's", () => {
    expect(promptHistoryIsShippedOnly([original, { ...upgrade, author: owner }])).toBe(false);
    expect(promptHistoryIsShippedOnly([original, { note: null, author: null }])).toBe(false);
  });
});

describe('specialistParamsTarget', () => {
  it('keeps the owner switches from the live row, the manifest owns the rest', () => {
    expect(
      specialistParamsTarget(
        { temperature: 0.3, max_tokens: 16000 },
        { temperature: 1.9, tool_loading: 'deferred', suggest_follow_up: true, top_p: 0.8 },
      ),
    ).toEqual({
      temperature: 0.3,
      max_tokens: 16000,
      tool_loading: 'deferred',
      suggest_follow_up: true,
      top_p: 0.8,
    });
  });

  it('drops tuning the manifest does not carry, and works with nothing stored', () => {
    expect(specialistParamsTarget({ temperature: 0.2 }, { max_tokens: 5 })).toEqual({
      temperature: 0.2,
    });
    expect(specialistParamsTarget({ temperature: 0.2 }, null)).toEqual({ temperature: 0.2 });
  });

  it('names exactly the three switches', () => {
    expect([...OWNER_PARAM_KEYS]).toEqual(['tool_loading', 'suggest_follow_up', 'top_p']);
  });
});

describe('sameTopLevel', () => {
  it('ignores key order, not values', () => {
    expect(sameTopLevel({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    expect(sameTopLevel({ a: 1 }, { a: 2 })).toBe(false);
    expect(sameTopLevel(null, {})).toBe(true);
  });
});

describe('deciderParamsWithMissingUses', () => {
  const manifest = {
    zdr: true,
    uses: {
      pdf_kind: { enabled: true, mode: 'live' },
      scan_read_check: { enabled: true, mode: 'live', threshold: 0.5 },
    },
  };

  it('adds a use the row lacks, as the manifest ships it', () => {
    const live = {
      zdr: true,
      timeout_ms: 900,
      uses: { pdf_kind: { enabled: true, mode: 'live' } },
    };
    expect(deciderParamsWithMissingUses(manifest, live)).toEqual({
      zdr: true,
      timeout_ms: 900,
      uses: {
        pdf_kind: { enabled: true, mode: 'live' },
        scan_read_check: { enabled: true, mode: 'live', threshold: 0.5 },
      },
    });
  });

  it("keeps a use the row has: the owner's switch, off or in shadow", () => {
    const live = {
      uses: {
        pdf_kind: { enabled: false },
        scan_read_check: { enabled: true, mode: 'shadow' },
      },
    };
    expect(deciderParamsWithMissingUses(manifest, live)).toBeNull();
  });

  it('a row with no uses gets every use', () => {
    expect(deciderParamsWithMissingUses(manifest, {})?.uses).toEqual(manifest.uses);
    expect(deciderParamsWithMissingUses(manifest, null)?.uses).toEqual(manifest.uses);
  });
});
