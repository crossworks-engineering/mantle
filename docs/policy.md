# The box policy

The box policy is a small set of rules an operator puts in the box `.env`.
The app reads them once when each process starts. No screen in the app can
change them, so a box admin cannot turn a rule off. A company can put the
same block on every site.

An empty or missing value is no rule. A box with every value empty works
exactly as a box without this feature: the same sign-in, the same setup, the
same agents, workers and MCP tools, the new-password rule below, no Policy
panel and no boot check. `packages/config/src/policy.test.ts` and
`server/web/lib/policy-empty.test.ts` pin this.

```sh
MANTLE_POLICY_TELEGRAM=off
MANTLE_POLICY_EMAIL_SEND=off
MANTLE_POLICY_MODEL_DENY=deepseek/*,qwen/*,qwq/*,moonshotai/*,kimi/*,z-ai/*,glm/*,minimax/*
MANTLE_POLICY_PROVIDER_ALLOW=foundry,local
MANTLE_POLICY_ENDPOINT_ALLOW=llm.example.internal:1234,corp-ai.openai.azure.com
MANTLE_POLICY_PASSWORD_MIN=12
MANTLE_POLICY_SIGNIN_COUNTRIES=US,ZA
MANTLE_POLICY_SIGNIN_COUNTRIES_WATCH=US,ZA
MANTLE_POLICY_SIGNIN_COUNTRIES_URL=https://lists.example.com/country-list
MANTLE_POLICY_SIGNIN_COUNTRIES_KEY=ed25519:BASE64
```

A value that is set but cannot be read (a typo such as `of`, a minimum of 6)
stops the web and API processes at start-up with the name of the setting
(`assertEnvShape`). A worker that starts anyway reads the strictest meaning
(Telegram off, email sending off, a deny list that blocks every model, the
strictest password rule the value allows, only the countries it could read),
never a looser one.

The one reader is `packages/config/src/policy.ts`. Each rule then has one
gate, and every path goes through it.

## Telegram

`MANTLE_POLICY_TELEGRAM=off` switches Telegram off for the whole box.

- The poll worker (`server/web/workers/telegram-poll.ts`) logs one line and
  polls nothing.
- The Bot API transport (`botFor`, `packages/telegram/src/client.ts`) refuses,
  so no path sends, edits or reads anything on Telegram. A reminder whose
  channel is Telegram fails to send and is tried again each tick until
  Telegram is on again or its channel changes; a heartbeat on a Telegram
  chat still runs its turn and drops the reply.
- The `telegram_*` tools leave every agent's tool list
  (`effectiveToolSlugs`) and the MCP tool list (`buildMantleMcpServer`). The
  grants stay.
- Every Telegram settings route answers `403 { error, code:
'policy_telegram_off' }` (the route switch `telegram-policy`,
  `server/web/lib/auth/route-switches.ts`).
- Every bot, channel, chat and pairing row stays. Remove the setting and
  restart, and Telegram works as before.

`on` or empty: Telegram works as configured.

## Email sending

`MANTLE_POLICY_EMAIL_SEND=off` closes MantleOS's own mail transports: the
mail accounts people connected, sending over their SMTP server or over
Microsoft Graph `sendMail` ([email-send.md](_archive/email-send.md)). Every Mantle
path to those two transports meets the refusal. Reading and syncing mail
keep working (IMAP and Microsoft accounts, `email_list`, `email_get`, the
inbox routes, new contacts' backfill).

- **The gate.** Sending left the memory core with the old mail sync (Sync plan
  M4); it returns in the Sync service, where this switch gates it again.
  Until then the old gate, `assertEmailSendAllowed` in the SMTP and Graph
  send paths, is described in `docs/_archive/email-send.md`. While sending
  is off it throws
  `EmailSendPolicyOffError` before a connection is opened or a Graph call is
  made, whichever Mantle path called it: a tool call in a turn, a
  heartbeat, a sub-agent, a run, an app's declared tool, an MCP call or a
  linked memory core's call into this box. It answers
  `403 { error, code: 'policy_email_send_off' }` wherever an error reaches
  a route.
- **The tools.** The send tools, `email_send` and `email_page`
  (`EMAIL_SEND_TOOL_SLUGS`), leave every agent's tool list
  (`effectiveToolSlugs`, and `resolveAgentTools` for a tool row under
  another name that runs one) and the MCP tool list (`registerBuiltinTools`;
  MCP lists builtins by their own names only). The grants stay, and the
  `email` group keeps its reads. A send tool named anyway (an app, a run)
  answers that sending is off and reads nothing.
- **A queued send is kept, not sent.** A send waiting for approval (a tool
  with `requiresConfirm`, the heartbeat egress gate) stays pending: its
  approval, in the app or from a Telegram card,
  is refused with `403 { error, code: 'policy_email_send_off' }` and the row
  is not claimed. Once sending is on again it can be approved as before, or
  rejected. This holds for `email_send`, `email_page` and a row under
  another name that runs one of them. A queued call of a tool that is no
  builtin but sends inside it (a recipe tool with a send step) is approved
  and runs: its send is refused by the gate, so no mail leaves, but the
  call is used up rather than kept pending. Nothing else queues mail:
  reminders go to Telegram or the app, and the email workers only read.
- **No route switch.** No route of the memory core sends mail itself (sending is
  only ever a tool), so no route is switched off. The account settings
  stay open: an account's SMTP server can still be set and tested (the test
  signs in and sends nothing).
- **System mail.** The box sends no mail of its own: no password reset
  mail, no sign-in code (email-code sign-in is gone; `client-code-mail.ts`
  only keeps old code mails out of the memory core), no invite mail (an invite is
  a link an Admin hands over). So the policy has no exception to make. A
  later system mail must go through the same gate unless it can reach only
  the box's own logins, and must say so here.
- Every account, message, contact and pending row stays. Remove the setting
  and restart, and sending works as before.

**Not covered.** Mail that does not go through MantleOS's own transports
is outside this switch:

- an external MCP connector whose tools include one that sends mail;
- an HTTP tool (`api_tool_create`) that calls a mail API with a stored key,
  or Microsoft Graph with client credentials of its own;
- a sandbox (`sandbox_exec`) with network access, talking SMTP itself;
- the terminal (`run_terminal`, Admin only), a shell on the memory core's own
  host that can talk SMTP or run the mail code directly;
- an outgoing `peer_call` to a linked memory core whose own policy allows sending.

These are governed by who may add connectors, HTTP tools, sandboxes and
linked memory cores or use the terminal (Admins), and by network egress control
at the box's edge. A
corporate box that must send no mail at all needs both.

A Microsoft account still asks for the `Mail.Send` permission when it is
connected; the box's own transport does not use it while sending is off.

`on` or empty: sending works as configured.

## Models

Two settings, used together (one is fine too):

- `MANTLE_POLICY_PROVIDER_ALLOW`: the only provider ids any route may call
  (the ids of `packages/voice-client/src/providers.ts`: `openrouter`,
  `local`, `foundry`, `anthropic`, and the rest). This catches aggregators
  and model names a deny list does not know yet. An allow-list that names
  nothing allows nothing; an id it does not know (a typo) allows nothing
  either. This is the primary control: a deny list only knows the names it
  lists.
- `MANTLE_POLICY_ENDPOINT_ALLOW` (read only with a provider allow-list):
  the hosts a route's own base URL may name (`host`, `host:port` or
  `*.domain`). Name exact hosts for a shared cloud: anyone can make a
  resource under `*.openai.azure.com`, so that wildcard would admit any
  tenant's deployment. Without it an allowed provider could be pointed at any API
  (a `local` or `custom` route at a vendor's servers). With a provider
  allow-list and no endpoint list, no route may name a base URL: only the
  box-level endpoints (`MANTLE_LOCAL_CHAT_URL`, `MANTLE_FOUNDRY_ENDPOINT`,
  the local embedder's) are used. OpenRouter never honours a base URL.
- `MANTLE_POLICY_MODEL_DENY`: model patterns no route may call. A pattern is
  a glob on the model id (`deepseek/deepseek-chat`, `qwen/*`); one with no
  `:tag` also blocks the id's variants (`:free`, `:nitro`); a bare word is a
  family (`deepseek` is `deepseek/*`), the safest form. A family
  pattern `<family>/*` also blocks the provider of that name (the direct
  `deepseek` provider), a model id with the family as a path segment, and a
  local model name that starts with the family (`qwen2.5:7b`). While a deny
  list is set, a model that picks its model per call is blocked too:
  `openrouter/auto`, any `openrouter/` id, an id ending in `/auto`,
  `router` or `recommended` (Mammouth's own pick), and an OpenRouter preset
  (`@preset/...`). Family names do not
  catch a model sold under another name (`glm` for `z-ai`, `kimi` for
  `moonshotai`): list those too, or rely on the provider allow-list. A
  speech or vision call that names no model uses its adapter's default,
  which only the provider rules check.

A Foundry deployment name says nothing about the base model behind it. For
Foundry, the list of deployments IT makes is the allow-list.

**One check, every inference path.** `assertModelAllowed`
(`packages/voice/src/adapters/model-policy.ts`) runs in the recording wrappers
every adapter the registry hands out goes through
(`packages/voice/src/adapters/spend.ts`), before each call: chat, the backup
route and failover, sub-agents and `invoke_agent`, the summarizer and the
extractor, the decider, embeddings, vision, speech and images, on every
provider (the direct `deepseek` adapter too). Web search builds its own
client and asks the same check by hand
(`packages/tools/src/builtins-research.ts`). The check covers the box's own
model routes. Model lists, the OpenRouter catalog and data tools, and
anything that makes its own HTTP calls (API tools, sandboxes, MCP
connectors, `web_fetch`) are not model calls: a corporate box that must
reach no other model API also needs egress control at its network edge.

A refused call throws `ModelPolicyError` before any byte leaves the box. The
person, the agent or the tool reads which setting refused it (never a host
or the matching pattern: those are in the boot log and the Policy panel). The memory core opens a
provider alert with subject `model_policy` and code `policy`. On a chat route
with a backup the policy allows, the turn fails over to it. An embedding or
extraction failure also shows on its own alert, with the policy reason, and
the extract queue pauses as for any lasting provider failure.

**Pick lists and saves.** The model lists (`GET /api/models`,
`/api/models/explore`, `/api/ai-workers/models`, `GET /api/model-pools`, the
`model_catalog` tool) leave blocked models out, and do not ask a provider
off the allow-list for its list at all. A save of a blocked model is
refused with `403 { error, code: 'model_policy' }` (assistants, workers, model
combos, model pools, the embedder; `server/web/lib/model-policy-save.ts`).
Seeded defaults, the onboarding Models step and an agent clone are not
checked at save: the boot check names them, and every call is checked.

**The boot check.** With a policy set, the web process logs the rules at
start-up, then one line for every enabled assistant, worker and embedder
whose primary route (or a backup that is on) is blocked, and opens the
`model_policy` alert while any is (`server/web/lib/policy-check.ts`). Run it
before the policy goes on a live box: a blocked model breaks the agent that
uses it until it is moved.

## Passwords

**The new-password rule (every box, 2026-11).** A new password has at
least 8 characters and at most 72 UTF-8 bytes (bcrypt keeps no more). Below
20 characters it uses 3 of the 4 kinds: small letters (and letters of a
script with no capitals), capitals, digits, symbols (spaces count). From 20
characters a passphrase needs no mix. It is not a common password from a
list bundled in the image (`server/web/lib/auth/common-passwords.ts`; no
outside call). A password that is half runs or more (`123456789012`,
`qwertyuiop12`, `Xy7!2345678`), one short piece said again (`Ab1!Ab1!`), or
has fewer than 4 different characters counts as common too. The list holds
the short shapes the 8-character floor lets in (`Pass1234`, `Q1w2e3r4`,
`Zaq1@wsx`). The 72-byte cap counts bytes, not letters: a letter
of Cyrillic or Greek takes 2, of Chinese or Japanese 3, so a policy minimum
of 37 or more cannot be met in Cyrillic alone, nor 25 or more in Chinese
alone. A password set before keeps working: a sign-in never
refuses one for this rule. `GET /api/auth/bootstrap-state` carries the rule
(`passwordRule`), so a form can show it as the person types.

`MANTLE_POLICY_PASSWORD_MIN=<n>` (8 to 64) raises the minimum to `n` when `n`
is over 8, and turns on the forced change below. The forced change looks at
the policy's minimum and the common list only: a password set before the
72-byte cap or the mix of kinds is not held for them.

**One function.** Every new password goes through `passwordProblem` and the
one hash, `hashLoginPassword`, which refuses a password the rule refuses
(`server/web/lib/auth/password-rule.ts`): signup, an invite accept, an
Admin's new login and password reset, a login's own change, and the
`onboard` script. A refused password answers `400 { error, code, min }`
with `code` one of `password_too_short`, `password_too_long`,
`password_weak` (too few kinds), `password_common`.

**Checked once under the rule.** Each login records the minimum its
password was last checked against (`auth.users.password_checked_min`,
migration 0348): at a password sign-in (the web sign-in and the device token
routes), at a password prompt (making an API key, MCP consent) and with a
new password. A new password set while no rule is in force records none,
so it is checked when a rule comes back. While a rule is set, a login whose password was never checked
under it (the rule went on, or up, since) answers as signed out on every
route but sign-out:

`401 { error: 'unauthorized', code: 'password_recheck_required', message }`

Its sessions, API keys, MCP connectors and linked memory cores wait until the
person signs in with the password once (the sign-in routes and the token
refresh act as no login, so they stay open; a refreshed token is still
held). So turning the rule on makes every login sign in once,
and that sign-in checks the password. A login used only through API keys
or a linked memory core must also sign in once. The Policy panel and the boot log
count the logins still to check.

**The forced change.** When the password checked fails the rule, the
login's `must_change_password` flag is set (migration 0348), and a password
prompt grants nothing (no key, no consent). The login then reaches only the
routes whose declaration says `passwordHold: 'change-step'` or `'sign-out'`
(`server/web/lib/auth/route-declaration.ts`; only a row that acts as the
login declares one), and the public rows that act as no login:

- `POST /api/auth/change-password`
- `GET /api/auth/whoami` (answers `mustChangePassword: true` and
  `passwordRule: { min, maxBytes, kinds, passphrase, commonList }`)
- `POST /api/auth/logout`, `POST /api/auth/mobile-logout`
- `POST /api/auth/token/refresh`, `POST /api/auth/sso`

Every other route answers `403 { error: 'password_change_required', code:
'password_change_required', message, min, commonList }`
(`server/web/lib/auth/password-hold.ts`, asked once per request by the
gate). MCP refuses the login's connectors, keys and linked memory cores, and a
Telegram chat paired to it is refused with a short reply but stays paired,
until the change. A new password clears the flag. With no rule set neither
column is read (a new password and the first owner write the values a box
without a rule already holds: false and null), so a box whose operator
removes the rule lets every login through again.

**With company sign-in.** The hold is about the login's password, so it
applies by how a credential came (`server/web/lib/oidc/hold.ts`
`credentialPasswordHold`, the table in `@mantle/config` `passwordHoldFor`;
docs/oidc-sign-in.md):

| Credential                                         | Password no way in (required, linked) | `change` | `recheck`                        |
| -------------------------------------------------- | ------------------------------------- | -------- | -------------------------------- |
| password session (a plain cookie, a device bearer) | nothing                               | held     | held                             |
| company sign-in session (marked cookie)            | nothing                               | held     | never                            |
| a grant (API key, MCP grant, Telegram chat)        | nothing                               | held     | held, unless the login is linked |

A login company sign-in's required mode keeps to its company account is
outside the rule: nothing holds it, and a password typed for it (a refused
sign-in, a prompt) writes nothing. An SSO session never meets the recheck,
which only a password sign-in clears. A linked login's grant may have been
made in an SSO session, so it is not rechecked either; its password is
still checked at its next use. Company sign-in's callback is open under
every hold (`passwordHold: 'sign-out'`): a held cookie in the browser does
not stop a sign-in, and the new session meets the hold by its own kind. The Policy panel's counts leave out the logins outside the rule.

A password change ends the login's other sessions and revokes its API keys,
MCP connectors and linked memory cores, as every password change does; a forced
change too. A person held on turning the rule on makes new keys after the
change.

Not held: a `?at=` file link (two hours at most), a print's render cookie
and an app frame ticket (minutes) minted before the hold, a public share
link, and work the login scheduled earlier (heartbeats, runs) or messages
sent to it (push, reminders).

## Sign-in countries

`MANTLE_POLICY_SIGNIN_COUNTRIES=US,ZA` lets a person sign in only from the
countries it names (ISO two-letter codes; the United Kingdom is `GB`). From
anywhere else every way to sign in answers `403` before a password is read or
the company sign-in begins: the web sign-in, the token sign-ins of the phone
and desktop apps, company sign-in (start, callback and code exchange), a pair
code, an invite and the first signup. The answer is `{ error, code:
'policy_signin_country' }`, and `error` is for the person: "The country of your
IP address is France. Sign-in from this country is blocked." A browser that
opens company sign-in gets a page with the same words.

**Put your own country on the list.** A list without it locks you out. The way
back in is the box `.env`: correct the line and restart. A territory has its
own code: `US` does not hold Puerto Rico (`PR`).

**Try it first.** `MANTLE_POLICY_SIGNIN_COUNTRIES_WATCH=US,ZA` takes the same
list and refuses nobody. A sign-in from elsewhere goes on, and the audit log
gets an `auth.login_country_watch` row with the country and the address. It is
no rule: the Policy panel does not appear for it. The row is written before the
password is read, so guesses from outside are in it too. The people the list
would refuse are the ones who then signed in from the same address:

```sql
select w.detail->>'country' as country, count(distinct s.id) as sign_ins,
       count(distinct s.actor_email) as people
  from audit_log w
  join audit_log s on s.ip = w.ip
   and s.action in ('auth.login', 'auth.invite_accepted')
   and s.created_at between w.created_at - interval '1 minute'
                        and w.created_at + interval '15 minutes'
 where w.action = 'auth.login_country_watch'
 group by 1 order by 2 desc;
```

Two people on one IPv6 network who sign in within the same minute can count as
one. No rows is good news only if the box sees public addresses: check that
first ("Behind a gateway", below). A code it cannot read stops the box, as in
every policy value, so try the line on one box before the others.

Then move the list to `MANTLE_POLICY_SIGNIN_COUNTRIES`. With both set, each
does its own work.

**One check.** The gate asks it on the rows whose route file says
`limits: { signIn: true }`, after the row's rate limits
(`server/web/lib/auth/sign-in-country.ts`). A new route that begins a session
declares it too; `sign-in-country.test.ts` holds the list. A refusal is in the
audit log as `auth.login_refused`, with the country, at most one row a minute
per address.

**What it does not do.**

- It does not end a session that is already there, a token refresh included.
  To hold everyone to a new list at once, end the sessions. A signed-in person
  is asked only where the company sign-in runs again: to link the account, or
  to confirm an API key or a connector with it.
- It does not ask connectors (MCP, OAuth tokens), API keys, linked boxes, the
  Control Center, share links or a certificate renewal. Claude and ChatGPT call
  from data centres in many countries, so a list for people would break them.
- It does not stop someone who uses a VPN in a country on the list. It takes
  away most of the password guessing from outside. It is not a second factor.

**Which country.** A file in the image answers (`sign-in-country.mmdb`: the
`user-country` data of
[sapics/ip-location-db](https://github.com/sapics/ip-location-db), public
domain, PDDL 1.0). No address leaves the box. An address the file does not know
is refused. A private address (the office network, a VPN such as Tailscale) is
in no country and passes.

Ranges move between countries, so each image build gets the newest file and
checks it (its published checksum, and a few addresses whose country is known).
If that fails, the build keeps the file in the repo and says so in its log. The
checksum comes from the same project, so the list trusts that project for the
ranges. A box gets new ranges when it is updated. By hand:
`bun run --cwd server/web sign-in-country:update`.

**Behind a gateway.** The check reads the address the rate limits read. If
something stands in front of Caddy that the box does not know, every person has
that proxy's private address and **the list lets everyone in**. So it is with a
cloud gateway until `MANTLE_TRUSTED_PROXY_CIDRS` and `MANTLE_TRUSTED_PROXIES`
are set ([configuration.md](configuration.md)), with an
`install.sh --behind-proxy` box and with a tunnel that ends on the host. Before
you count on the rule, sign in once from outside and look at the address in the
audit log: it must be your public address, not a private one.

### One list for many boxes

One server can hand the list out to many boxes, so a change needs no edit and no
restart on each box. We sign the list, the server only holds the file, and each
box checks the signature. Two lines on each box:

```sh
MANTLE_POLICY_SIGNIN_COUNTRIES_URL=https://lists.example.com/country-list
MANTLE_POLICY_SIGNIN_COUNTRIES_KEY=ed25519:BASE64
```

The list has one rule for all boxes (`off`, `watch` or `on`, and the countries)
and a rule of its own for a box that needs one, found by the hostname in
`MANTLE_PUBLIC_URL`. A box that moves to another hostname gets the default until
the list has its new name. `on` does what `MANTLE_POLICY_SIGNIN_COUNTRIES` does,
`watch` what the trial list does.

- **When.** The box fetches it at start and every ten minutes. A new list makes a
  `policy.country_list` audit row with its number and the rule for this box.
- **The server is away.** The box goes on with the last good list, which it keeps
  in its database. A box that never had one, or that got a new key line, has no
  rule until the first fetch that works.
- **The server's address** must be a public one: the box does not fetch from a
  private address.
- **Somebody takes the server.** They cannot sign, so they cannot lock people out
  or open the list. An older list has a lower number, and a box refuses it. They
  can hold a change back, and `check` (below) shows that, because it asks the
  boxes and not the server. A new box has no number yet and takes an old list; a
  box whose database was restored goes back to the number in the backup.
- **The `.env` wins.** With `MANTLE_POLICY_SIGNIN_COUNTRIES` or
  `MANTLE_POLICY_SIGNIN_COUNTRIES_WATCH` set, the box does not fetch a list. That
  is the way out for one box. `check` still shows the last list it fetched.

The list is made on one machine, which holds the signing key. That key can lock
people out of every box or open them all, so it is never on the server:

```sh
alias list='bun run --cwd server/web country-list'
list init US,ZA                        # once: the key; every list must hold these
list set default watch US,ZA,IN        # shows the old rule and the new one
list add NL                            # one more country, for all boxes
list remove NL
list add NL brain.example.com          # for one box, which now has its own rule
list set brain.example.com on US,ZA
list reset brain.example.com           # back to the default
list show
list push user@server:/opt/mantle-list/country-list
list check user@box1 user@box2         # which list each box has
```

`check` says for each box if it follows its own rule or the default. A hostname
with a typo gives no error at `set`: it shows here, as a box on the default. Keep
a copy of `~/.mantle-country-list` after each change. If you go back to an old
copy, set `number` in its `list.json` above the number the boxes have.

Our own mistake reaches every box within ten minutes. So turn `on` for one box
first, look, and then change the default. The server is the one of
[One list for many boxes](../infra/edge-guard/README.md) in the edge guard
(`infra/edge-guard/list-server`), or any web server with the file on it. A list
server from before this needs the new `Caddyfile` and `compose.yml`, the folder
`country-list` made by the user who pushes, and `docker compose up -d`.

## The Policy panel

`GET /api/policy` (Admin users with the settings area) answers the policy in
force (`telegram.off`, `emailSend.off`, the model rules, the password rule, the
sign-in countries),
every blocked route and how many logins the password rule holds
(`BoxPolicyReport` in `@mantle/client-types`). With no policy set it answers 404, so the panel
does not appear. It is read only: nothing in the app changes a rule.

## Rollback

Migration 0348 adds `auth.users.must_change_password` and
`password_checked_min` and the provider alert subject `model_policy`. Before
pinning an older image, run its revert,
`packages/db/rollback/0348_must_change_password.revert.sql` (required, not
optional): it clears every login's checked rule (the older image writes a
new password without one, so the roll forward checks every login again),
removes the `model_policy` alerts and narrows the subject check; the columns
stay. An
older image has no hold: a login that was held signs in as before.
