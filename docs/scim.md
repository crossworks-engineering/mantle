# SCIM user provisioning

SCIM 2.0 (RFC 7643, RFC 7644) is an open standard. With it, a company's
identity provider (Entra ID, Okta, OneLogin, or any SCIM client) tells a
box who may have access: it creates logins for the people it assigns, and
disables the login of a person it blocks or unassigns. A leaver then loses
Mantle access the same day, not when an admin remembers.

SCIM runs on a Control Center only ([control-center.md](control-center.md),
owner decision B, 2026-11-09). On the CC, SCIM manages the CC's own
logins, and every SCIM disable there also makes sure a fleet ban names the
person, so the leaver is dropped on every linked box
([control-center.md](control-center.md), "The SCIM trigger"). On a box without
the edition switch `control-center` on (base has no such switch), SCIM is off whatever the lines below hold:
every SCIM route answers the plain 404 before SCIM's code is loaded, the
setup screen's SCIM-token route answers 404 and the screen shows no SCIM
step, and `MANTLE_SCIM_TOKEN_HASH`, a token made on the screen and
`MANTLE_SCIM_AUTO_LINK` count for nothing. The boot logs one warning when
such a box still holds a SCIM token, so a box that used SCIM before does not
lose it without a word: point the provider at the CC, or remove the line. The
pin test is `server/web/lib/control/cc-only.test.ts`.

On a Control Center, it is off unless the operator turns it on in the box `.env`, or a token is
made on the setup screen while `MANTLE_OIDC_MODE=setup`
([oidc-sign-in.md](oidc-sign-in.md), "The setup screen"). Off, every
SCIM route answers a plain 404, and nothing reads or writes the SCIM table
(corporate plan section 2.1; the acceptance test is
`server/web/lib/scim/scim-off.test.ts`).

| `MANTLE_SCIM_TOKEN_HASH` | `MANTLE_OIDC_MODE`              | SCIM                                                                                                                                                                                                                                                  |
| ------------------------ | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 64 hex characters        | any                             | On, with that hash. No read                                                                                                                                                                                                                           |
| Any other value          | any                             | Off, no read. `off` is the owner's stop for a screen token, while the line stays. Remove it only in a `setup` window with the admin ready, and make the new token at once, because the old one is live again until then. Another value is logged once |
| Empty                    | off                             | Off, no read. So mode off stops a screen token too, and a person blocked in Entra keeps access until an Admin disables them                                                                                                                           |
| Empty                    | `setup`, `optional`, `required` | One read per request of the setup row. A hash: on                                                                                                                                                                                                     |

A read that fails answers an error, never the 404 of SCIM off. SCIM needs no particular provider
and works with company sign-in on or off ([oidc-sign-in.md](oidc-sign-in.md)).
A provider guide: [scim-entra.md](scim-entra.md).

Code: `server/web/lib/scim/` (settings, shapes, store, service, discovery),
the routes under `server/web/app/scim/v2/`, the users area's
`server/web/app/api/users/scim/route.ts` and
`server/web/app/api/users/[id]/left-behind/route.ts`, the report
`server/web/lib/leaver-report.ts`, migration
`packages/db/migrations/0359_scim_users.sql`.

## Why SCIM, and not company sign-in alone

Company sign-in alone does not stop a leaver. A block in the provider ends
their company sign-in when that session ends (`MANTLE_OIDC_SESSION_HOURS`,
12 hours by default), but an API key or an MCP grant they made lives on,
and so does a password where one still works, until Mantle hears of it.
SCIM is how Mantle hears of it: the provider's disable is the users area's
own disable, which ends every way in at once.

## Turn it on

1. Make a token, on the box or anywhere with the repo:

   ```bash
   bun run --cwd server/web scim-token
   ```

   It writes a new token (256 random bits) once, to the terminal only, and
   the `.env` line that holds its sha256. Mantle keeps only the hash.

2. Add the line to the box `.env` and run `docker compose up -d`:

   ```bash
   MANTLE_SCIM_TOKEN_HASH=<64 hex characters>
   ```

   `docker-compose.yml` passes it to the app. A value that is not 64 hex
   characters is off, with one log line (`off` says nothing). On, the boot logs
   one line, and a second naming who made a token on the setup screen.

3. In the provider, set the SCIM URL (the tenant URL) to
   `MANTLE_PUBLIC_URL/scim/v2` and the secret token to the token from step
   1. Then clear the terminal.

With the setting in the `.env` (decision D2), a box admin cannot turn it off,
or read the token, from the app. A token made on the setup screen keeps only
its hash in the database. A plain restart does not apply a `.env` change, so
run `docker compose up -d` after each one. To replace the token, run step 1
again, put the new hash in the `.env`, run `docker compose up -d`, and give the
provider the new token. The old one stops then. To turn SCIM off, set
`MANTLE_SCIM_TOKEN_HASH=off` and run `docker compose up -d`. Removing the line
turns it off only when no token was made on the setup screen, or the mode is off:
otherwise that token is live again.

Without a token at hand, the same two values come from:

```bash
token=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')
echo "$token"
printf '%s' "$token" | sha256sum
```

## What the provider can do

| Provider asks                                  | Mantle does                                                                                                                                                            |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| create a user                                  | makes a **member** login with **no password** and **no workspace**. It reaches nothing until an admin adds it to a workspace. Never an admin, whatever the body says.  |
| find a user (`userName eq`, `externalId eq`)   | answers the login with that externalId, or the **enabled** login with that email (see "Matching people to logins")                                                     |
| set `active` to false (PATCH or PUT), DELETE   | the users area's disable (below), first, before anything else the request asks. DELETE removes nothing.                                                                |
| set `active` to true                           | enables the login again, only if the provider itself disabled it and it is not an Admin user. Otherwise the login stays disabled, and the audit row says `enableKept`. |
| change `displayName` (or `name.formatted`)     | renames the login, unless it is an Admin user (whose name reaches the prompts): the audit row says `renameKept`                                                        |
| set `externalId`                               | keeps the provider's id for the person, once. A different one later, or removing it, is a 409 `mutability`: the id names the person.                                   |
| change `userName`                              | accepted and left as it was: SCIM never changes a login's email. The audit row says `userNameKept`. An admin changes it on the Users screen.                           |
| PUT with no `active`                           | leaves the login active or disabled as it is                                                                                                                           |
| anything else (emails, name parts, title, ...) | accepted and left alone                                                                                                                                                |

A disable is the same one an admin makes (`server/web/lib/login-update.ts`
`applyLoginChange`): every session, device bearer, API key, MCP grant,
linked peer and open pairing code of the login ends; its push devices go;
its personal assistant is released (kept). The login, its links and
everything it made stay.

A disable comes first in every request. An attribute the memory core cannot
read, a refused externalId or an operation it does not know is answered as
a SCIM error after the disable is done, so nothing else a provider sends in
the same request can keep a leaver in.

The provider undoes only its own disable (`scim_users.scim_disabled_at`,
the login's `disabled_at` when the provider disabled it). A login an admin
disabled stays disabled whatever the provider sends, and so does any Admin
user the provider disabled: an admin enables those by hand, on the Users
screen.

Every change writes the users area's own audit row (`user.create`,
`user.update`) with `scim` as the actor and `via: 'scim'` in its detail.
The rows a disable writes for the keys and linked peers it ended
(`key.revoked`, `peer.unbound`, as on the Users screen) carry
`session-end` and the memory core's own id as their actor: read them beside the
`scim` row of the same moment.

### What SCIM never touches

- **The original account** (the emergency admin): never listed, never
  found, never changed (404). Do not assign it in the provider. Keep its
  password in the company's vault.
- A login with a role this code does not know.
- Groups: there is no `/Groups` route. Turn group provisioning off in the
  provider; give people access with workspaces, in Mantle.
- Admin rights: SCIM creates members only, and never adds anyone to a
  workspace. An admin is made in **Settings > Workspaces > Admin**.

### Signing in the first time

A login SCIM made has no password. It signs in with the company account one
of two ways.

**Auto-link (`MANTLE_SCIM_AUTO_LINK=on`).** Off unless set, and only while
SCIM and company sign-in ([oidc-sign-in.md](oidc-sign-in.md)) are both on.
A company sign-in whose account is linked to no login is linked to the login
SCIM made for the same person, and signed in, when all of these hold:

- the issuer is Entra's (`login.microsoftonline.com`, or its US
  Government or China host) and names a tenant id in its path, and the ID
  token's tenant (`tid`) is that tenant;
- the token's object id (`oid`) equals the login's SCIM externalId (no case),
  and exactly one login holds it;
- SCIM **made** the login with that externalId in its `POST /Users`
  (`scim_users.made_by_scim`), never a login made by hand that SCIM only
  matched by its email, and never one whose externalId was set later;
- the externalId is a GUID (an Entra object id, never a mail alias);
- the login has **never signed in** (`last_login_at` is empty: every way
  in stamps it) and has **no password** (an unlink needs one). So the
  auto-link is for the first sign-in only: after an unlink, by the person
  or an admin, it never links the account again by itself;
- the login is enabled, is not the original account and is no Admin user;
- the login has no link to this provider yet. A login linked to another
  account is refused (`?oidc=has-other`), never relinked.

Every condition is checked again under the login row's lock, in the
link's own transaction, so an add to Admin or a disable made at the same
moment wins. Nothing is ever matched on an email or a user name. The link is a normal
company sign-in link (issuer plus subject, with `tid` and `oid` kept
beside it): later sign-ins use it, and an admin removes it as any other.
The login is told, as for any link, and the audit row
(`auth.oidc_linked`) says `via: 'scim-auto-link'` with the `oid` and `tid`.
Turn it on only once the provider sends its immutable id as externalId
(Entra: `objectId`, [scim-entra.md](scim-entra.md)): a reusable value
there would let a new person sign in as an old one.

**Without it**, a person links a company account to a login in that login's
own session (never by email), so the first sign-in needs a password: an
admin sets one (**Reset password**), the person signs in with it once and
links, and then signs in with the company account. In required mode that
first password sign-in leads straight to the link step.

## Matching people to logins

The provider names a login by its SCIM `id`, which is the login's id. Before
it creates anyone, a provider asks for the person by `userName` (the email):
a login made by hand is found that way (plan section 9.3: the one match on a
name, allowed because the box operator gave the provider the token). The
first write the provider makes to a login marks it as the provider's
(`scim_users`), with its `externalId`.

An email finds an **enabled** login only. A leaver is disabled, so an
address the company hands on to a new person never finds the leaver's
login: the new person's create answers 409 (the email is taken), and an
admin decides what to do. A disabled login is found by its id or its
externalId, never by its email.

The plain list (`GET /Users` with no filter, what Okta's Import Users
reads) holds enabled logins only, by the same rule, so an import never
matches a new person to a leaver's login either.

A rehire, or a person the provider assigns again after a leave, is not
found by email (the login is disabled), so the provider's create answers
409: an admin enables the old login by hand, or decides on a new one. This
fails closed: no leaver is ever left enabled by it.

A disable or an enable checks the login again under its row lock, in the
change's own transaction: an admin's change made while the provider's
request runs always wins (the provider's disable then records nothing as
its own, and its enable leaves the login as the admin left it).

The externalId never changes once set. Map the provider's immutable id to
externalId before the first sync (for Entra, `objectId`), and make
externalId a matching attribute too: a provider that starts its sync again
finds its active people by email and its disabled ones by externalId.

On a box with no original account yet, every Users route answers 503: a
provider's first sync never makes the box's first login.

A read never marks a login. The users area's status (`GET /api/users/scim`)
counts the logins the provider manages, the disabled ones, and the enabled
ones it gave no externalId (`noExternalId`: those are found only by their
email if the provider ever matches again, so map an externalId).

The auto-link (above) reads `scim_users.external_id` only for a login SCIM
made: a login the provider matched by email once is never linked through it,
so no link rests on an email ([oidc-sign-in.md](oidc-sign-in.md), "Links").

## The routes

All under `MANTLE_PUBLIC_URL/scim/v2`, each answering
`application/scim+json`, `Cache-Control: no-store`. Every route takes the
bearer token (`Authorization: Bearer <token>`); a missing or wrong one is a
SCIM 401. Off, every route is a plain 404 `{ "error": "not found" }`.

| Route                                | What                                                                               |
| ------------------------------------ | ---------------------------------------------------------------------------------- |
| `GET /Users`                         | a page of logins (`startIndex`, `count` up to 200), or the one a filter names      |
| `POST /Users`                        | create (201, `Location`); a userName or externalId in use is a 409 `uniqueness`    |
| `GET /Users/:id`                     | one login; not a login SCIM may see is a 404                                       |
| `PATCH /Users/:id`                   | a PatchOp: `add`, `replace`, `remove`, in any case, with or without a path         |
| `PUT /Users/:id`                     | a whole User (Okta): `active` (absent: left as it is), `displayName`, `externalId` |
| `DELETE /Users/:id`                  | a disable (204); nothing is removed, and the login reads as inactive after         |
| `GET /ServiceProviderConfig`         | PATCH and filter supported; no bulk, sort, ETag or password change                 |
| `GET /ResourceTypes`, `GET /Schemas` | one resource type, User                                                            |

Filters: `userName eq "…"`, `externalId eq "…"` and `id eq "…"` only. Any
other filter is a 400 `invalidFilter`, never a list of everyone. The
shapes Entra and Okta send are read as they come: `Replace` or `replace`,
`"False"` or `false`, a path with the core schema's URN in front, and an
operation with no path whose value is an object.

Rate limit: 600 requests a minute per address (`scim` in
`server/web/lib/route-limits.ts`), a machine's 429 with `Retry-After`. A
first sync of thousands of people stays under it at one or two calls each
per second. The limit is taken before the token is read, so a box with
SCIM off answers 429 under a flood as well.

The front door routes `/scim` to the server app in both Caddy shapes
(`infra/caddy/shapes/same-origin.caddy`).

## Leavers: what a login leaves behind

A disable ends what the login could do. It removes nothing it made: its
tasks, agents, private items and comments stay, and so do the share links
of its items. An open share link keeps working after the disable (decision
D7: a share link is often a business record). An admin decides what to keep
or revoke from the report:

`GET /api/users/:id/left-behind` (the users area; served while company
sign-in or SCIM is on, else 404; for a disabled login only, else 409: a
login still in use is its own) answers:

- `live`: the API keys, MCP grants and device bearers that can still act as
  the login (each 0 after a disable);
- `privateItems`: the items whose home is the login's private workspace, by
  type;
- `shares`: the live open links of those
  items, with their views (the first 500; `sharesTruncated` says when there
  are more);
- `moderates`: the workspaces the login moderates, and whether it was the
  only Moderator there (an Admin user should name another);
- `ownRows`: its own chats and what was learned from them;
- `login.scim`: whether the provider manages the login, and its externalId.

A share link of an item whose home is another workspace belongs to that
workspace, not to the person, and is not listed.

The Mantle disable covers one box. Each box needs its own SCIM app (or its
own app assignment) in the provider, or a person stays active on the
others.

## Tests

- `server/web/lib/scim/scim-shapes.test.ts`: the shapes and the token gate.
- `server/web/lib/scim/scim-off.test.ts`: off, every route answers 404 and
  reads nothing; on, a wrong token reads nothing.
- `server/web/lib/scim/scim-routes.db.test.ts`: through the app on a real
  database: create, the filter, the disable ending sessions, keys and
  grants, DELETE keeping data, an Admin user, the original account out of
  reach, the report and the rate limit.
