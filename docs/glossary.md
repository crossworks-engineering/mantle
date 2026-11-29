# Glossary: one name per thing

Product audit item T15 (2026-11-28) found things with more than one name.
This page gives each thing one name. A screen, a button, a tool text, a
help page and an error say that name, and no other.

How to use it:

- Pick the name from this page. If a thing is not here, add it here first.
- Tool names, argument names, env vars, table and column names, file paths
  and repo names do not change (`peer_list`, `page_commit`, `api_key_set`,
  `brain_id`): agents, saved prompts and the boxes use them. Only the words
  a person or the model reads change.
- Error codes are in `packages/std/src/error-codes.ts`. A code does not change
  once it is out; its text can.

## The names

| Thing                                                                                                 | The name                                                 | It replaces                        | Why this word                                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One Mantle install (its memory, agents and API)                                                       | **Memory core** (plural: memory cores)                   | brain                              | Owner's word (2026-11-29): "Memory core everywhere." It says what an install is. No short form (no MC).                                                                    |
| A link between two memory cores (each side holds a token, can share items and call the other's tools) | **Linked memory cores** (button: **Link a memory core**) | Peers, Link a brain                | Owner's word (2026-11-29). It says what is linked, in the install's own name.                                                                                              |
| A box a Control Center manages (signed calls through the control service)                             | **Linked memory cores** (button: **Link a memory core**) | Add box, Link box, Linked boxes    | Owner's word (2026-11-29), the same row as Peers. Note: it is a different link (the control service), so the two screens share one name; the owner may want to split them. |
| The mail reader (mail by account and folder)                                                          | **Email** (nav and screen title)                         | Inbox (as the screen name)         | The nav already says Email. "Inbox" stays only for the mail folder of that name.                                                                                           |
| Make a draft the live version (page, table, drawing, app)                                             | **Publish**                                              | Commit                             | Plain English for "make it live"; "commit" is a developer word. The server tools already say Publish.                                                                      |
| Keep changes as a draft that is not live yet                                                          | **Save**                                                 | Save (no change)                   | Save never makes a thing live; only Publish does.                                                                                                                          |
| Make a Recall map visible to agents                                                                   | **Publish**                                              | Publish (no change)                | It is the same act: the map goes live for its readers.                                                                                                                     |
| Take the changes of the system template into this memory core (Config screen)                         | **Apply**                                                | Commit, Commit all, Commit changes | It is not a draft going live; it is a change taken from outside.                                                                                                           |
| This memory core's panels of worker agents (Settings)                                                 | **Worker groups**                                        | Worker groups (no change)          | The list of the groups themselves keeps the plain name.                                                                                                                    |
| The Control Center form that sends one worker group to many boxes                                     | **Send worker groups**                                   | Worker groups                      | It is a send form, not a list; the name says what it does.                                                                                                                 |
| The keys this memory core uses to call model providers and other services (the outbound vault)        | **Provider keys**                                        | API keys, Keys, the API-key vault  | They are the keys of the providers we call. "API key" alone could mean either direction.                                                                                   |
| The Control Center form that sends one provider key to many boxes                                     | **Send provider keys**                                   | Provider keys                      | Same pattern as Send worker groups: a send form.                                                                                                                           |
| The Control Center board of which provider key each box uses, with test results                       | **Provider key status**                                  | Key status                         | It says whose keys: the provider keys above.                                                                                                                               |
| The keys a script or an MCP client uses to reach this memory core (inbound)                           | **Access keys**                                          | API access, API key (inbound)      | They give access to this memory core. A different word from Provider keys, so the two never mix.                                                                           |
| A person's or a workspace's sealed passwords and codes, kept as items                                 | **Secrets**                                              | Secrets (no change)                | Not keys of a provider: things a person keeps. A vault entry of Provider keys is never called a secret.                                                                    |

## Words that stay as they are

- **Workspace**, **Desk**, **Files**, **Pages**, **Tables**, **Apps**, **Tasks**:
  one name each already.
- **Inbox** is the mail folder name only (from the mail server).
- **Draft** is what Save keeps; **live** is what Publish makes.

## Where the renames land

1. The mantle server (this repo): the tool texts, route texts and help texts
   that name these things (branch of T15, its rename commit).
2. The mantle client: the screen titles, nav names, buttons and toasts. This
   goes in a second branch after T13 lands, together with the server rename
   commit, so a screen and its help text change in the same release.
