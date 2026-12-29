# infra/caddy: the front door

One release-owned `Caddyfile` for every box. What varies per box comes from
the environment or from drop-in files, never from editing the Caddyfile.

| piece                | what                                                                  | who owns it                                     |
| -------------------- | --------------------------------------------------------------------- | ----------------------------------------------- |
| `Caddyfile`          | the site block(s): TLS, access log, body cap, the two imports below   | the release (refreshed by the updater)          |
| `shapes/*.caddy`     | how the two apps share the domain: `same-origin` (default) or `split` | the release (refreshed by the updater)          |
| `conf.d/*.caddy`     | routes a box needs beyond the release                                 | the box (gitignored, never touched by a roll)   |
| `MANTLE_CADDY_SHAPE` | picks the shape file, `.env`                                          | the box (install.sh writes it; default is fine) |

The Caddyfile imports `shapes/{$MANTLE_CADDY_SHAPE:same-origin}.caddy` and
`conf.d/*.caddy` inside its main site block. Compose mounts all three paths
read-only into `mantle_caddy`.

## HTTPS only (HSTS)

Both site blocks send `Strict-Transport-Security: max-age=31536000` on TLS
responses. After one HTTPS visit a browser goes straight to HTTPS for that
host, so a bare hostname still opens where port 80 is closed at the cloud
edge (the plain-http request never reaches the redirect). Plain-HTTP
responses (`:80` local testing) carry no header. One year, this host only:
no `includeSubDomains`, no `preload`. Opening port 80 at the edge is still
the right fix for a first visit; the header covers every visit after it.

## Behind a gateway

Some boxes sit behind a gateway that ends TLS and sends plain HTTP to Caddy
(`MANTLE_SITE_ADDRESS=:80`), for example a cloud application gateway with the
customer's certificate. Caddy ignores the `X-Forwarded-*` headers a caller
sends, so without more the app sees `http://` (the OAuth sign-in redirect,
the Origin check on writes and Secure cookies break) and the gateway's
address for every caller (one rate-limit bucket for all).

Set two lines in `.env`, then recreate caddy and the app services:

```sh
MANTLE_TRUSTED_PROXY_CIDRS=10.20.1.0/24   # the gateway's subnet, space-separated CIDRs
MANTLE_TRUSTED_PROXIES=2                  # the app counts the gateway's hop in X-Forwarded-For
```

Caddy then keeps the `X-Forwarded-For` and `X-Forwarded-Proto` those addresses
send (the global `servers > trusted_proxies` option). From any other address
it ignores them, as before. The default, `127.0.0.1/32`, trusts no caller:
nothing reaches Caddy from its own loopback.

- Name the gateway only. A trusted address can claim any client address and
  any protocol. Never a range that holds the Docker bridge, the host or the
  internet.
- `X-Forwarded-Host` is never taken from a caller, trusted or not: each site
  block drops it (`request_header -X-Forwarded-Host`) and Caddy sends the
  `Host` the request came on. So the gateway must keep the original `Host`
  (no host name override).
- A gateway that writes `ip:port` into `X-Forwarded-For` (Azure Application
  Gateway does) is fine: the app drops the port before it keys a rate limit.
- HSTS: Caddy sends it on its own TLS responses only, so behind a gateway
  that ends TLS the box sends none. Set the header on the gateway.

## Refresh and drift

The updater sidecar (`infra/updater/updater.sh`) treats the Caddyfile and the
shapes like `docker-compose.yml`: on a roll it extracts the release's copy
from the target image and swaps it in when the box copy is byte-identical to
its `.release` baseline. A locally edited copy is left alone, logged loudly,
and shown as drift on `/settings/updates` and in `bun run status`. When a refresh
lands, caddy is recreated so the new file is really read (a bind mount keeps
the old inode until then).

First-time adoption on an existing box, or after a hand edit you want to drop:

```sh
cd <stack dir> && scripts/compose-adopt.sh --apply   # seeds Caddyfile + shapes + baselines
docker compose up -d --no-deps --force-recreate caddy
```

Validate any change before trusting it:

```sh
docker exec mantle_caddy caddy validate --config /etc/caddy/Caddyfile
```

## Why

Every Caddyfile change used to be a hand copy per box, then a caddy restart
someone had to remember. Boxes drifted (one carried its own comment header),
and a route added by hand for a client integration would have been wiped by
the next roll. Now the file is the same everywhere, the shape is a switch, and
the routes a box adds live where a roll cannot reach them.

## The edge guard

`MANTLE_EDGE_GUARD=watch|on` in `.env` swaps the official Caddy image for the
same Caddy with CrowdSec beside it. The Caddyfile imports the guard's lines
from the image (`/etc/caddy/guard/<mode>/`); the official image has none, so
there the import matches nothing. See
[`infra/edge-guard/README.md`](../edge-guard/README.md).

## Calls signalling (LiveKit)

Both shapes route `handle_path /livekit/*` to `livekit:7880` before the
catch-all. The browser connects to `wss://<site>/livekit` (the LiveKit
client appends `/rtc` itself); Caddy strips the prefix and proxies the
WebSocket upgrade as is. Media never passes through Caddy: the `livekit`
compose service (profile `calls`) publishes its own four ports. With the
profile off the upstream does not resolve and the path answers 502, which
is right: there is no Call button then.

The signalling URL carries the call token as `access_token=<jwt>`, so the
access-log filter redacts it exactly as it redacts a sign-in `code=`: one
alternation more in the `request>uri` regexp, `${3}` in the replacement.
Pinned by `server/web/lib/caddy-layout.test.ts`. Found in the P0 spike
(2026-10-28): the release logger printed the full JWT for every signalling
request, and a drop-in cannot change the release logger (a second named
`log` in a drop-in doubled every access-log line).
