# The edge guard

An optional guard at the front door of one box. It is off until the box's
`.env` says so, and a box without it runs the official Caddy image, unchanged.

It is one image, `titanwest/mantle-edge-guard`: the Caddy version that
`docker-compose.yml` pins, built with the
[CrowdSec plugin](https://github.com/hslatman/caddy-crowdsec-bouncer), and the
[CrowdSec engine](https://github.com/crowdsecurity/crowdsec) in the same
container. The two talk over loopback.

## The switch

| `.env` line                                     | What it does                                                                   |
| ----------------------------------------------- | ------------------------------------------------------------------------------ |
| `MANTLE_EDGE_GUARD=watch`                       | Blocks nothing. Writes down each attack and each ban it would make.            |
| `MANTLE_EDGE_GUARD=on`                          | Blocks.                                                                        |
| no line, or an empty one                        | No guard: the official Caddy image.                                            |
| `MANTLE_EDGE_GUARD=off`                         | No guard, but still this image. To go back to the official one, drop the line. |
| `MANTLE_EDGE_GUARD_ALLOW=198.51.100.0/24 ::...` | Addresses it never blocks and never reports, with spaces between them.         |
| `MANTLE_EDGE_GUARD_SHARE=on`                    | Reports attackers to CrowdSec: address, time, kind of attack. Else: no report. |
| `MANTLE_EDGE_GUARD_LIST=https://.../guard-list` | Takes the list of known attackers from a server of yours, not from CrowdSec.   |
| `MANTLE_EDGE_GUARD_LIST_KEY=...`                | This box's key on that server.                                                 |
| `MANTLE_EDGE_GUARD_SERVE=on`                    | Makes this box that server.                                                    |

Apply a change with `docker compose up -d --no-deps caddy`. The front door is
away for about a second. Start with `watch` for a week.

Behind a gateway that ends TLS, set `MANTLE_TRUSTED_PROXY_CIDRS` first
(`infra/caddy/README.md`). Without it every caller has the gateway's private
address, and the guard lets private addresses by.

## What it does

1. **Known attackers.** The engine fetches CrowdSec's community list, about
   15,000 addresses, and Caddy refuses them. CrowdSec may give a shorter list
   to a box that does not share. The box registers by itself with
   `api.crowdsec.net`: no account and no name of yours. It then signs in there
   and gives the engine's version; with sharing off it sends no attack.
2. **Attack requests.** Caddy shows each request, with the first 64 KB of its
   body, to the engine, which knows about 220 published attacks. A match is
   refused. Two different ones ban the address.
3. **Behaviour.** The engine reads the access log. A scan, sign-in guessing,
   an attack tool or a search for secret files bans the address for 4 hours.

A caller in the first two groups gets `403`.

## Who it never blocks

One matcher, in `guard/*/site.caddy`:

- private addresses, and those in `MANTLE_EDGE_GUARD_ALLOW`;
- the paths another machine calls with its own token: the MCP connectors and
  their token calls, SCIM, linked boxes, the Switchboard. AI services call
  from cloud addresses they share with strangers, so an address says nothing
  there. The token does.

The engine gets the same allow list, so an allowed address is not reported.

## A CrowdSec account

Optional. A box that joins a paid account gets a longer list of known attackers
and any other list the account subscribes to. Take the enrollment key from
CrowdSec's Console, wait a minute after the first start of the guard, then:

```sh
docker exec mantle_caddy guard console enroll --name <box> --disable context <key>
# accept the box in the Console (app.crowdsec.net), then
docker restart mantle_caddy
```

The box shows up in the Console with its lists. It shows no attacks there
unless `MANTLE_EDGE_GUARD_SHARE=on`. Whoever can sign in to the account can ban
and unban addresses on every box in it: protect that login. A ban from there
does not touch the allow list or the paths above.

A box behind an outgoing firewall needs port 443 to `api.crowdsec.net`,
`blocklists.api.crowdsec.net` and `papi.api.crowdsec.net`.

## One list for many boxes

Optional. One server fetches the list from CrowdSec, and the other boxes fetch
it from that server. Then only one engine is in the CrowdSec account, and a box
behind an outgoing firewall needs one address: port 443 of that server.

The server is [secwall](../secwall/README.md), a small server that does nothing
else and also keeps a register of what each box refused. Or it is a box with
`MANTLE_EDGE_GUARD_SERVE=on`, in `watch` or `on`: that one gives out the list and
keeps no register. Join it to the account as above. Then make a key there for
each box:

```sh
docker exec mantle_caddy guard bouncers add <box>     # prints the key once
docker exec mantle_caddy guard bouncers list          # who fetched, and when
docker exec mantle_caddy guard bouncers delete <box>  # that key stops
```

On the box, set `MANTLE_EDGE_GUARD_LIST` and `MANTLE_EDGE_GUARD_LIST_KEY`. It
fetches the list 15 seconds after a start and then every 6 hours, up to 80,000
addresses. `docker logs mantle_caddy` says how many. While the server is away
the box asks every 10 minutes and keeps the last list for 3 days. A server that
is new and still has a short list gives out the short list: the next pull puts
that right.

- Every 5 minutes the box tells the server whom it refused: address, time,
  reason, number of requests, first path. Nothing about a caller who got in. It
  does not register with CrowdSec, so `MANTLE_EDGE_GUARD_SHARE` does nothing
  there.
- It gets CrowdSec's lists only, not the server's own bans and not a ban
  somebody types in the Console. Bans are never shared between boxes: people in
  one office share an address, and one false ban would lock them out everywhere.
- Whoever controls the server can put any address on the list. The allow list
  and the paths above still pass.

## The rules

`rules.txt` names each rule the image takes from CrowdSec's hub, and the ones
left out because they stop normal Mantle work. Two are ours, in
`crowdsec/scenarios/`:

- `mantle/scan`: over 100 different paths refused for one address. The hub's
  scan rule does not count `401`, which is what Mantle answers a stranger.
- `mantle/sign-in-guessing`: over 20 refused sign-ins from one address.

The rules are fixed in the image. New ones come with a release. The list of
known attackers is live.

## When something fails

The front door stays open:

- the engine is down, hangs or has no list: requests pass, and it starts again
  after 10 seconds;
- CrowdSec's own service is down: a running engine goes on. An engine that
  starts at that moment waits for the service, and requests pass until then;
- the guard does not load (a typing mistake in the allow list, a damaged
  database, a Caddyfile edited by hand without the guard's import lines):
  Caddy starts without the guard, and `docker logs mantle_caddy` says
  `THE GUARD IS OFF` and why. For a database that is damaged, or
  restored from a backup with another owner, delete
  `<data>/caddy/data/crowdsec/crowdsec.db*` and restart the container;
- the log repeats `the engine stopped`: CrowdSec's service is down, or the box's
  registration is damaged. For the second, delete
  `<data>/caddy/data/crowdsec/online.yaml` and restart; the box registers again;
- the mode is a wrong word: there is no such image tag, so compose cannot pull
  it. The running Caddy stays, but `docker compose up` and updates stop with an
  error until the word is right.

The engine runs as its own user and cannot read Caddy's certificates. Caddy's
admin port is closed. The engine's database is in `<data>/caddy/data/crowdsec`,
which only that user can open. For a refused attack it keeps the full address
the caller asked for, a code in it included, for up to 30 days.

## Commands

```sh
docker exec mantle_caddy guard blocked                  # whom it refused, and why
docker exec mantle_caddy guard alerts list              # what it saw
docker exec mantle_caddy guard decisions list           # who is banned now ("(simul)" in watch)
docker exec mantle_caddy guard decisions delete --ip A  # let A back in
docker exec mantle_caddy guard decisions add --ip A -d 24h
docker exec mantle_caddy guard metrics                  # counters
```

`guard` is `cscli`, CrowdSec's own command. Only `guard blocked` is ours. It reads
the last 10 to 20 MB of the access log, since the container was made: the time of the first
request, the address, `list`, `attack` or `ban`, the number of requests, and the
first path. In the access log itself a refused request has
`"guard":"CAPI"` (CrowdSec's list), `"lists"` (a list of the account), `"appsec"`
(an attack rule) or `"crowdsec"` (a ban of this box).

## Limits

- It does not stop a person with a stolen password. Company sign-in does.
- In the `split` shape the owner UI's own hostname has the list and the attack
  rules, but the engine does not read its log, and `guard blocked` and secwall
  do not count what is refused there.
- An attack in a body past the first 64 KB, or in an HTTP/2 body sent with no
  length, is not seen.
- Many costly requests at once keep the engine busy. From about 32 at a time,
  requests wait up to half a second and pass without a check.
- A page on another site can make a visitor's browser ask this box for two
  attack addresses, which bans that visitor for 4 hours. Put offices on the
  allow list.
- `watch` cannot show who on the list of known attackers would be refused.

## Change the image

Change the files, raise `TAG`, and put the same number in the `caddy` image
line of `docker-compose.yml` and in `../secwall/compose.yml`. A new Caddy version goes in three places: the
two compose files, `CADDY_IMAGE` in the `Dockerfile`, and `caddy/go.mod`.
Merge to main builds, tests and pushes it (`edge-guard-image.yml`). Wait for
that run before you cut the release that names the new tag.

`smoke.sh <image>` starts the image in each mode and checks what gets through.
