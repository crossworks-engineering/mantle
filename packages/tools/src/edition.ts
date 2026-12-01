/**
 * The edition slot for tools (docs/editions.md). Base ships this file empty.
 * An edition build replaces it, and only it, with the edition's own builtin
 * tool definitions; the registry (registry.ts) registers them after the
 * base builtins, and the MCP surface lists them (mcp-core build-server.ts).
 *
 * An edition adds tools here. It never changes a base tool: a slug that a
 * base builtin already holds fails the load (registry.ts).
 */
import type { BuiltinToolDef } from './types';

export const EDITION_TOOLS: readonly BuiltinToolDef[] = [];
