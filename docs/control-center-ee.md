# The Control Center in the Enterprise Edition

The contract is base `docs/control-center.md`: what a Control Center (CC)
may do on a linked box, the signed call, each Fleet feature and the accepted
risks. This page says only what the Enterprise Edition holds and how a box
becomes a CC.

Owner decisions, 2026-12-16:

- The CC is one EE feature behind one switch, `control-center`. It is off by
  default. There is no separate CC image.
- The box half stays in base, on every box: `POST /api/control/call`, its
  fixed cases and the two `.env` lines of a subject box. A base box can be
  linked to an EE Control Center.
- SCIM stays in base for now and reads the same switch. It moves here in a
  second step.

## What EE holds

| Part                | Files (under `server/`, at their base paths)                                                 |
| ------------------- | -------------------------------------------------------------------------------------------- |
| The Fleet routes    | `server/web/app/api/(ee)/fleet/**` (22 ledger lines in `route-mcp-ledger.edition.json`)      |
| The CC's own code   | `server/web/lib/control/{fleet,run,key,key-lines,collect,tool-calls,invite-keys}.ts`         |
| The CC store        | `packages/db/src/ee/control-center.ts` (`@mantle/db/ee/control-center`)                      |
| The tools           | `packages/tools/src/ee/builtins-control.ts`, `builtins-control-tools.ts`, in `EDITION_TOOLS` |
| The Default Model   | `packages/tools/src/ee/fleet-default-model.ts`                                               |
| Secwall             | `packages/tools/src/ee/fleet-secwall.ts`                                                     |
| The tool group      | `control`, in `server/web/lib/system-manifest/edition.ts`                                    |
| The control service | `server/web/workers/control.ts` (base ships a stub that idles; EE replaces it)               |
| Person-only rows    | `packages/tools/src/person-only-acts.edition.ts`: archive, broadcast send, the invite        |

Base keeps the six control tables, their migrations, and the part of the
store that makes a ban (`@mantle/db/control-bans`), because SCIM's disable
makes one.

With the switch off, every Fleet route answers 404, no `control_*` tool is
in any process, the tool group is not seeded, and the control service
idles. `server/web/lib/ee/control/cc-only-fleet.test.ts` pins this.

## Make a box a Control Center

The box runs an EE image. In its `.env`:

```sh
MANTLE_EDITION_FEATURES=control-center=on
COMPOSE_PROFILES=...,control
```

A settings pack can set `"features": { "control-center": true }` instead of
the first line. The `.env` line wins. Then follow base
`docs/control-center.md`, "Set it up".

A box that was a CC before this move had `MANTLE_IS_CONTROL_CENTER=on`.
That line does nothing now. Such a box must move to an EE image and get the
switch line in the same step, or its Fleet screen, its tools and its control
service stop. Its bans and box rows stay in the database.

## Tests

The CC's tests are here, beside the code: the store, the tools, the whole
ban path through the app on a real database (`control.db.test.ts`), the
channels, the key status, the broadcast. They set the switch themselves
(`MANTLE_EDITION_FEATURES=control-center=on` or `=off`). The build keeps
this one switch off (the EE build script, `EE_BUILD_OFF`): base's sweeps
measure a box that is not a CC, as they did when the code was in base.

What holds the pins that left base with the code:

- the three person-only rows: `person-only-acts.edition.test.ts`;
- the ledger's person-only lines: `route-mcp-ledger.edition.test.ts`;
- the Fleet routes' policy rows, their limits among them:
  `route-policy.edition.test.ts`.

The Switchboard ([switchboard.md](switchboard.md)) is a second EE feature on the
same box, with its own switch and its own service. The control service only
tells each box its company switch.

Accepted: the control service's timer and the store's wait loop are no
longer in base's process inventory, and no list here holds them.
