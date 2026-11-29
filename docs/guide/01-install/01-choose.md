# Choose how to install

MantleOS is self-hosted: it runs on a machine you own. Pick the line that fits you, then follow its page.

## A server with a domain

The usual choice. One command installs MantleOS on a Linux server, and your domain gets HTTPS by itself. It is always on and reachable from anywhere.

No server yet? [Get a server](02-get-a-server.md) first. Then [install on a server](03-server.md), or [let an AI assistant do it](04-ai-assistant.md), and [add a domain and HTTPS](05-domain-https.md).

## A server on your home network

The same one command, without a domain. MantleOS answers on plain HTTP at the server's network address, for use at home or over a VPN.

[Install on a server](03-server.md) and choose "This machine's network".

## A small server

The core shape is a smaller install that fits a 2 vCPU / 4 GB server. It keeps memory, file ingest, the API and MCP, and drops the email and Telegram workers.

[Install on a small server](06-small-server.md).

## Headless, with no UI

A memory core driven only by MCP or the API, with no web screens on the server. You finish setup from the desktop app or the terminal.

[Install options](07-options.md).

## The desktop app

MantleOS Desktop, for Linux, macOS and Windows. It opens a memory core that is already installed somewhere; it does not install one.

[Desktop app](09-desktop-app.md).

## From source, for developers

Run the memory core from a git checkout on your own machine, with the UI from the jackdaw repo. For working on MantleOS itself.

[Run from source](10-from-source.md).
