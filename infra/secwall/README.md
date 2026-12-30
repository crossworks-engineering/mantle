# Secwall

One small security server for your MantleOS boxes. It does two things:

- it fetches the list of known attackers from CrowdSec and gives it to each box;
- it keeps a register of what each box refused, which you or an agent can read.

It can also hand out your signed list of sign-in countries
([docs/policy.md](../../docs/policy.md), "One list for many boxes").

Boxes work without it: the [edge guard](../edge-guard/README.md) of one box
fetches the list itself, and `guard blocked` shows what that box refused.
Secwall pays off from the second box on: one server to look at, one engine in a
CrowdSec account, and boxes that need no other address outside.

**Set it up:** [the user guide](../../docs/guide/05-admin/14-secwall.md). This
page says how it works.

## The parts

| File                          | What it is                                                                                                     |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `compose.yml`, `Caddyfile`    | The server: the edge guard's image with `MANTLE_EDGE_GUARD_SERVE=on`, and the register beside it. No MantleOS. |
| `register.ts`                 | The register: one file on Bun, no package, one SQLite file in `./register`.                                    |
| `register.html`               | The status page. It asks for the read key and holds no data itself.                                            |
| `../edge-guard/report.sh`     | The box's side: every 5 minutes what it refused goes to `/guard-report`, beside its `MANTLE_EDGE_GUARD_LIST`.  |
| `smoke.sh <edge guard image>` | Starts secwall and one box and checks both. CI runs it with each change of either folder.                      |

## Enrolment

A key made with `guard bouncers add <box>` is the enrolment, for the list and for
the register. CrowdSec keeps the name and a hash of the key. The register reads
the two from CrowdSec's database, through a read-only mount, so it keeps no box's key of its own,
a deleted key stops at once, and a box writes under its own name only. (The folder also
holds the engine's own login files. The register does not open them.) The same
database says which list an address is on. The register uses the columns
`bouncers.name`, `api_key`, `revoked`, `auto_created` and
`decisions.value`, `origin`, `scenario`, `until`: `smoke.sh` fails when a new CrowdSec
version changes them.

## What a box sends

For each refused address and reason, in 5 minutes: the time, the address, the
reason, the number of requests and the first path. Not the query string, and `*`
in place of each word of 20 characters or more, which can be the secret part of
a share link. Also its mode and the size of its list. A box in `watch` refuses
nobody, so it sends the last two only. At most 2,000 rows go in one report:
in a flood from more addresses than that, the rest is not counted either. In the
`split` shape the owner UI's own hostname is not counted.

A report that does not arrive is dropped. Nothing waits for secwall.

| Reason   | What happened                                                        |
| -------- | -------------------------------------------------------------------- |
| `list`   | The address is on a list from secwall. `lists` says which.           |
| `attack` | The request matched an attack rule.                                  |
| `ban`    | The box banned the address itself, or somebody did it there by hand. |

A range on a list matches no single address in the register, so `lists` is then
empty. Addresses stay 30 days and at most 1,000,000 rows, for all boxes together. The
counts stay one year. The register forgets when a report comes in and at a start.

## Reading it

With `Authorization: Bearer <REGISTER_READ_KEY>`; without a read key in the
settings nobody can read.

- `GET /register/boxes`: each box with a key, its mode, the size of its list, its
  last report, and the requests refused today, in 7 and in 30 days (UTC days).
- `GET /register/blocks`: the newest first. `box`, `address`, `reason`, `list`
  (a part of the name), `hours` (24) and `limit` (200, at most 2,000).
- `GET /register`: the status page.

`REGISTER_READ_KEY` reads every box. For somebody who may see some boxes only,
make a key of their own in `REGISTER_SCOPED_KEYS`, each with the names of its
boxes, and a space between two keys:

```sh
REGISTER_SCOPED_KEYS="<key>=box-a,box-b <another key>=box-c"
```

Such a key gets the same answers and the same page, without a word about any
other box. A new box is in none of them until you add its name.

## Who can do what

- A box's key: get the list, and add rows under that box's name. A box that
  somebody took over can send wrong rows about itself. With many of
  them it can push out the older rows of other boxes: their counts stay. It cannot read a row, or
  change the list.
- A read key: read, every box or its own boxes. It changes nothing.
- Whoever controls the server can put any address on every box's list.
