---
title: Audit log
---

## Audit log

The audit log lists what signed-in people did on this memory core, and when.

- Filter by **Login**, by **Action**, and by a **From** and **To** date.
- Each row shows the time, the login, the action, the request and the IP address.
- Results come 50 to a page. The filters live in the address, so you can keep or share a view as a link.

Use it when something changed and you want to know who did it: a sign-in, a new login, a sharing change, a service switched on or off, or a change made through the API.

## Assistant

The assistant in the app cannot read the audit log. An admin's own MCP client (for example Claude desktop) can, with the `audit_list` tool. Ask it, for example, "who changed this page this week?".

- `audit_list` reads the same log as this screen. It also filters by one **item**: give the item's id and it lists who touched that item.
- With `source: mcp` it lists the MCP calls of every login, reads too: who, when, the tool, the items and the workspace. It never shows what the call sent (its arguments). Each login still reads its own full calls (`GET /api/mcp-calls`).
- The same filters work on `GET /api/audit` (`source`, `item`).

## Technical

- Entries are stored in the `audit_log` table. Nothing in the app edits or deletes them.
- The log records actions, not content. It shows that something was deleted and by whom, not what it held.
- The login's email is stored as text, so entries remain after the login is removed. The MCP call log keeps the email too: a removed login's calls stay.
- A refused MCP sign-in (a revoked or unknown token, a login that may no longer connect, a refused peer) is logged as `auth.mcp_refused`, at most one entry a minute per address. An expired token is not logged: the client renews it.
- What the assistant and its tools did is recorded in traces, not here. See [Traces, debug and integrity](../05-admin/09-observability.md).
