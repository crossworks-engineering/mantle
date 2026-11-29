---
title: Connectors
---

## Connectors

Connectors lets your agents use tools from an outside MCP server. Each connector becomes a tool group you grant like any other.

1. Click **New**, or pick one of the **Known servers** in the list to start with its details filled in.
2. Enter a **Slug**, a **Name** and the **Server URL**. The tool group will be named `mcp-<slug>`.
3. Pick the **Authentication**: **None (public server)**, **API key from the vault** (then pick the **Credential**), or **OAuth (sign in via browser)**.
4. Click **Connect server** (or **Connect and authorize** for OAuth). The server's tools are synced once.
5. Click **Grant to an agent**.

Click **Sync tools** to pick up changes on the server. Nothing syncs on a schedule. If an OAuth sign-in expires, the connector shows "needs reconnect": click **Re-authorize**.

For OAuth, the **Sign-in app** is usually **Registers itself (most servers)**. Microsoft servers do not allow that: pick the Microsoft app from the Microsoft screen, and add the **Callback URL** shown here to it. **An app I registered myself** takes a **Client id**, an optional **Client secret** and, only when needed, a **Sign-in server**.

This is the opposite of the MCP screen: there, outside clients reach into your memory core. Here, your memory core reaches out.

## Assistant

After you grant the group, ask the agent to use it, for example:

- "Use the weather connector to get tomorrow's forecast for my site."

Grant connector groups to a specialist that cannot write, not to your main assistant. Results from an outside server are marked as untrusted before a model reads them.

## Technical

- A connector is stored as a tool group. Its tools are named `mcp_<connector>_<tool>`.
- Calls time out after 25 seconds, and results are capped in size. Secrets are scrubbed from results.
- Keys and OAuth tokens are kept in the encrypted vault, never on the connector itself.
- A tool that disappears from the server is disabled, not deleted, so grants keep working if it returns.
- Deleting a connector removes its group, tools, tokens and grants.
