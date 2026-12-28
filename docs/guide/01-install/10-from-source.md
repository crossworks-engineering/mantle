# Run from source

Run the memory core from a git checkout and the owner UI from the mantle-client repo, for working on MantleOS itself.

This repo is the memory core only: it serves the API on `http://localhost:3000` and has no screens. For everyday use, install on a [server](03-server.md) instead. A laptop sleeps, so mail sync and reminders stop with it.

## Before you start

- Bun at the version in `.bun-version` (the memory core runs on Bun)
- Node.js 26 or newer (pnpm and the other tools run on Node)
- Docker, running (the database, object store and PDF-export browser run in containers)
- For video transcripts: ffmpeg on the machine (everything else reads without it)
- Git

## Start the memory core

1. Get the code and the pinned Bun:

   ```bash
   git clone https://github.com/crossworks-engineering/mantle && cd mantle
   curl -fsSL https://bun.sh/install | bash -s "bun-v$(cat .bun-version)"
   bun install
   ```

2. Create the env file. It goes in `server/web`, not the repo root:

   ```bash
   cp .env.example server/web/.env.local
   ```

3. In `server/web/.env.local`, set three values:

   | Variable                  | Value                                                             |
   | ------------------------- | ----------------------------------------------------------------- |
   | `MANTLE_MASTER_KEY`       | the output of `openssl rand -base64 32`                           |
   | `SESSION_SECRET`          | the output of `openssl rand -base64 48`                           |
   | `MANTLE_API_CORS_ORIGINS` | `http://localhost:3001`, so the UI below can call the memory core |

4. Start everything:

   ```bash
   bun run start
   ```

   It starts the containers, runs the database migrations, and starts the API, MCP server and workers.

## Start the UI

1. In another terminal, next to the mantle checkout:

   ```bash
   git clone https://github.com/crossworks-engineering/mantle-client && cd mantle-client
   bun install
   echo "MANTLE_REMOTE=http://localhost:3000" > client/web/.env.detached.local
   bun run dev:fe --port 3001
   ```

2. Open `http://localhost:3001` and [create your account](../02-first-steps/01-create-account.md). A dev memory core asks for no setup code.

## Daily commands

Run these in the mantle checkout:

| Command      | What it does                                                         |
| ------------ | -------------------------------------------------------------------- |
| `bun run start` | Start from cold: containers, migrations, servers                     |
| `bun run dev`   | Servers only, when the containers already run                        |
| `bun run stop`  | Stop the containers and keep the data                                |
| `bun run reset` | Wipe the dev memory core and rebuild it (asks first, backs up first) |

## Next

- [Create your account](../02-first-steps/01-create-account.md)
- [Architecture](../04-concepts/07-architecture.md)
