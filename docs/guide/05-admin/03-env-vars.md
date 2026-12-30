# Environment variables

This page maps the `.env` settings an operator most often sets or changes. The installer writes the required ones, and most other things are set in the app.

`.env` sits in the stack directory, next to `docker-compose.yml`. After you edit it, run `docker compose up -d` there so the changed containers restart. A change to `MANTLE_SERVER_ORIGIN` or `MANTLE_CLIENT_IMAGE_TAG` also needs the interface stack restarted, as in [Update MantleOS](01-update.md). Keep your changes in `.env`: an edited `docker-compose.yml` stops receiving release changes.

The full list, with a note on each setting, is the template [`.env.prod.example`](../../../.env.prod.example). Every variable the server reads is named in [Configuration](../../configuration.md), and the installer's flags are in [Install options](../01-install/07-options.md).

## Secrets (written once by the installer)

| Variable                         | What it is                                                                                                                |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `MANTLE_MASTER_KEY`              | Encrypts stored API keys, passwords and secrets. Never change it on a running memory core. Lose it and that data is gone. |
| `SESSION_SECRET`                 | Signs login sessions.                                                                                                     |
| `POSTGRES_PASSWORD`              | Database password.                                                                                                        |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY` | Object store credentials.                                                                                                 |
| `MANTLE_SETUP_CODE`              | The code sign-up asks for until the first account exists. `scripts/install.sh --setup-code` prints it.                    |

## Address and network

| Variable                                | What it does                                                                                                |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `MANTLE_SITE_ADDRESS`                   | The hostname the memory core answers on. A hostname gets HTTPS automatically.                               |
| `MANTLE_PUBLIC_URL`                     | The full public address, used in share and email links.                                                     |
| `MANTLE_SERVER_ORIGIN`                  | The address the web app uses to reach the API. Usually the same as `MANTLE_PUBLIC_URL`.                     |
| `MANTLE_SERVER_ORIGIN_ALIASES`          | Optional. Other site names of the box: a comma list, each with `https://`. The web app works on each.       |
| `MANTLE_BIND_ADDR`                      | `127.0.0.1` keeps the memory core off the network. Default `0.0.0.0`.                                       |
| `MANTLE_HTTP_PORT`, `MANTLE_HTTPS_PORT` | Host ports for the front door. Default 80 and 443, which HTTPS certificates need.                           |
| `MANTLE_WEB_DEBUG_PORT`                 | Loopback-only debug port, default 3000. Change it if something else holds 3000.                             |
| `MANTLE_TRUSTED_PROXIES`                | Proxy hops in front of MantleOS, default 1. Raise it if you add a proxy in front of Caddy (the front door). |
| `MANTLE_TRUSTED_PROXY_CIDRS`            | The addresses of a gateway that ends HTTPS in front of Caddy. Set `MANTLE_TRUSTED_PROXIES` to 2 with it.    |
| `MANTLE_EDGE_GUARD`                     | The [edge guard](10-security.md#the-edge-guard): `watch` or `on`. Unset means off.                          |
| `MANTLE_EDGE_GUARD_ALLOW`               | Addresses the edge guard never blocks, with spaces between them.                                            |
| `MANTLE_EDGE_GUARD_SHARE`               | `on` reports attacking addresses to CrowdSec. Unset means no report.                                        |
| `MANTLE_EDGE_GUARD_LIST`                | The address of your own server that gives this box the list of known attackers.                             |
| `MANTLE_EDGE_GUARD_LIST_KEY`            | This box's key on that server.                                                                              |
| `MANTLE_EDGE_GUARD_SERVE`               | `on` makes this box that server.                                                                            |

To change the domain, run `scripts/install.sh --domain <host>` instead of editing these by hand. See [Add a domain and HTTPS](../01-install/05-domain-https.md).

## Stack

| Variable                  | What it does                                                                                                 |
| ------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `MANTLE_STACK_DIR`        | Full path of the stack directory. The updater needs it.                                                      |
| `MANTLE_DATA_DIR`         | Where all state is stored. Default `./data`.                                                                 |
| `MANTLE_IMAGE_TAG`        | Server version: `latest`, or a release tag to stay on one version.                                           |
| `MANTLE_CLIENT_IMAGE_TAG` | Web app version. The updater sets it.                                                                        |
| `MANTLE_CLIENT_ENABLED`   | `0` runs no web app on the box. Missing means on.                                                            |
| `COMPOSE_PROFILES`        | Optional services. Prefer **Settings > Services** ([Optional services](04-services.md)).                     |
| `PARSER_MEM_LIMIT`        | Memory for the parser, which reads every uploaded file (default `3g`). Raise it for very large drawing sets. |

## Company sign-in (optional)

Off unless set. `MANTLE_OIDC_MODE` is `off` (default), `setup`, `optional` or `required`. With `setup`, sign-in stays off and an Admin enters the client secret at Admin > Company sign-in, sealed and never shown; set `optional` or `required` to lock the screen. `MANTLE_OIDC_ISSUER`, `MANTLE_OIDC_CLIENT_ID` and `MANTLE_OIDC_CLIENT_SECRET` name the provider. The other settings and the set-up are in [docs/oidc-sign-in.md](../../oidc-sign-in.md). What people see: [Add users](07-logins.md#let-people-sign-in-with-their-company-account).

## SCIM (optional)

A Control Center only: on any other box SCIM is off and these lines count for nothing ([docs/control-center.md](../../control-center.md)). Off unless set. `MANTLE_SCIM_TOKEN_HASH` is the sha256 of the token the company's directory sends; make both with `pnpm -C server/web scim-token`, and give the token to the directory, never to `.env`. Or make the token at Admin > Company sign-in while the mode is `setup`. With neither: the SCIM routes answer 404. `off` stops a token made on the screen. `MANTLE_SCIM_AUTO_LINK=on` (off by default; needs SCIM and company sign-in on) lets a person whose login the directory made sign in with the company account at once. Set-up: [docs/scim.md](../../scim.md). What it does: [Add users](07-logins.md#let-the-companys-directory-add-and-remove-people).

## Control Center (optional)

Off unless set. A Control Center (CC) bans a person on every linked box at once. The CC itself is an edition's feature. On the CC: `MANTLE_EDITION_FEATURES=control-center=on`, and `control` in `COMPOSE_PROFILES`. On each box it manages: `MANTLE_CONTROL_CENTER` (the CC's https URL) and `MANTLE_CONTROL_CENTER_KEY` (the CC's public key, from its Fleet screen). Both lines, or neither. With none of them a box works as before. `MANTLE_CONTROL_CENTER_LABEL` (optional, default `IT`) is the CC's name on a box's **Send to** button for a bug or request. `MANTLE_CONTROL_CENTER_SCOPE` (optional) is what the CC may run of the box's own tools over its signed call: absent, `admin` (the settings and management tools only); `full`, every tool, data reads too; `none`, no tool. Any other word counts as `none`, and the boot line names it. See [docs/control-center.md](../../control-center.md).

## MCP connector

Every MCP connection gets the short tool list, the tool map, by default; `MANTLE_MCP_TOOL_MAP=0` lists every tool. `MANTLE_MCP_TERMINAL=1` offers the shell tool over the network connector, to Admin users only. See [Connect Claude over MCP](../07-api/01-connect-claude.md#list-fewer-tools-the-tool-map).

## Updater

| Variable                 | What it does                                                       |
| ------------------------ | ------------------------------------------------------------------ |
| `MANTLE_PRE_ROLL_BACKUP` | `0` skips the backup before each update. Take your own then.       |
| `MANTLE_PRE_ROLL_KEEP`   | How many pre-update backups to keep. Default 3.                    |
| `MANTLE_IMAGE_PRUNE`     | `0` keeps old images after an update. By default they are removed. |
| `MANTLE_HOST_CHECK`      | `off` stops the hourly security checks of the machine. |

## Box policy

Rules for a company box. Nobody can change them from the app; **Settings** shows them read only. Empty means no rule. See [Security](10-security.md#box-policy).

| Variable                         | What it does                                                                                        |
| -------------------------------- | --------------------------------------------------------------------------------------------------- |
| `MANTLE_POLICY_TELEGRAM`         | `off` switches Telegram off. The bots and chats are kept.                                           |
| `MANTLE_POLICY_EMAIL_SEND`       | `off` stops sending from the box's mail accounts. Reading and syncing still work.                   |
| `MANTLE_POLICY_MODEL_DENY`       | Models nothing may use, for example `deepseek/*,qwen/*`. Auto routers are blocked too.              |
| `MANTLE_POLICY_PROVIDER_ALLOW`   | The only providers anything may use, for example `foundry,local`.                                   |
| `MANTLE_POLICY_ENDPOINT_ALLOW`   | With a provider list: the servers a model route may name. Empty: the box's own endpoints only.      |
| `MANTLE_POLICY_PASSWORD_MIN`     | The shortest password allowed (8 to 64). A person whose password is too weak changes it at sign-in. |
| `MANTLE_POLICY_SIGNIN_COUNTRIES` | The only countries people may sign in from, for example `US,ZA`. Put your own country on the list.  |
| `MANTLE_POLICY_SIGNIN_COUNTRIES_WATCH` | The same list on trial. It refuses nobody and writes sign-ins from other countries in the audit log. |
| `MANTLE_POLICY_SIGNIN_COUNTRIES_URL` and `_KEY` | Fetch the list, signed, from one server for many boxes. Set both. A list in this file wins over it. |

## Next

- [Optional services](04-services.md)
- [Security](10-security.md)
