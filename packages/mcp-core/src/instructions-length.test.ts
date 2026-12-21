/**
 * The server instructions fit what a client keeps.
 *
 * Claude desktop cuts a server's instructions at 2,048 characters with no
 * notice (seen 2026-12-02 on a login's tool map connection: the text was
 * 2,241 long, and the last sentences of the tool map were lost). So every
 * text a connection can get stays within MCP_INSTRUCTIONS_MAX, and the tool
 * names the tool map lists in full by name stay in it.
 */
import { describe, expect, it } from 'vitest';
import { MANTLE_MCP_INSTRUCTIONS, MCP_INSTRUCTIONS_MAX } from './build-server';
import {
  MCP_NO_WORKSPACE_INSTRUCTIONS,
  MCP_STATUS_ONLY_INSTRUCTIONS,
  MCP_WORKSPACE_INSTRUCTIONS,
  mcpInstructionsFor,
} from './login-surface';
import { MCP_MAP_INSTRUCTIONS } from './map-surface';

const login = { statusOnly: false } as never;

/** Every text a connection can be given, by what gives it. */
const TEXTS: Record<string, string> = {
  'stdio, the full list': MANTLE_MCP_INSTRUCTIONS,
  'stdio, the tool map': `${MANTLE_MCP_INSTRUCTIONS} ${MCP_MAP_INSTRUCTIONS}`,
  'a login, the full list': mcpInstructionsFor(login),
  'a login, the tool map': mcpInstructionsFor(login, undefined, { toolMap: true }),
  'a status-only linked brain': MCP_STATUS_ONLY_INSTRUCTIONS,
  'a login in no workspace': MCP_NO_WORKSPACE_INSTRUCTIONS,
};

describe('the server instructions', () => {
  it('the limit is the one Claude desktop was seen to keep', () => {
    expect(MCP_INSTRUCTIONS_MAX).toBe(2048);
  });

  for (const [who, text] of Object.entries(TEXTS)) {
    it(`fit in the limit: ${who}`, () => {
      expect(text.length).toBeLessThanOrEqual(MCP_INSTRUCTIONS_MAX);
    });
  }

  it("the longest is a login's tool map text: all three parts, in order", () => {
    const text = TEXTS['a login, the tool map']!;
    expect(text).toBe(
      `${MANTLE_MCP_INSTRUCTIONS} ${MCP_WORKSPACE_INSTRUCTIONS} ${MCP_MAP_INSTRUCTIONS}`,
    );
    expect(Math.max(...Object.values(TEXTS).map((t) => t.length))).toBe(text.length);
  });

  it('the talk comes first: a cut never takes brain_brief or chat_record', () => {
    const head = MANTLE_MCP_INSTRUCTIONS.slice(0, 300);
    expect(head).toContain('brain_brief');
    expect(head).toContain('chat_record');
  });

  // circuit_trace and circuit_verify are named only with the switch cad on
  // (Enterprise Edition): server/web/lib/system-manifest/circuit-steps.test.ts.
  it('names every tool the shorter text named before (the tool map lists a named read in full)', () => {
    const text = TEXTS['a login, the tool map']!;
    for (const name of [
      'brain_brief',
      'chat_record',
      'recall_match',
      'recall_index',
      'recall_open',
      'recall_go',
      'app_authoring_guide',
      'search',
      'folder_list',
      'file_list',
      'file_get',
      'file_sql',
      'workspaces_list',
      'tool_read',
      'tool_write',
      'tool_delete',
      'tool_send',
      'tool_help',
    ]) {
      expect(text.match(/[a-z][a-z0-9]*(?:_[a-z0-9]+)*/g)).toContain(name);
    }
  });
});
