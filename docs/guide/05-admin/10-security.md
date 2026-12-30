# Keep a box secure

A MantleOS box has one way in from the network, and its secrets live in `.env`. Here is what is exposed, what leaves the box and what to keep safe.

## What is exposed

- Only the front door (Caddy, the built-in web server) listens on the network, on ports 80 and 443.
- The debug port (3000) listens on `127.0.0.1` only.
- Docker's published ports bypass the host firewall. To keep a memory core off the network, install with `--localhost`, which sets `MANTLE_BIND_ADDR=127.0.0.1`. A firewall rule alone does not do it.
- Give any box on the internet a domain with HTTPS. See [Add a domain and HTTPS](../01-install/05-domain-https.md).

## What leaves the box

- Prompts and retrieved context, to the model providers you set up (none, with local models only).
- Email you send.
- Telegram messages on a paired bot.
- Calls to MCP or OpenAPI connectors you connect.
- Update checks (version numbers only).

## The secrets in `.env`

| Secret                              | Why it matters                                                                                                                                        |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MANTLE_MASTER_KEY`                 | Decrypts stored API keys, mail passwords and secrets. Lose it and they are gone for good, backups included. Never change it on a running memory core. |
| `SESSION_SECRET`                    | Signs every login session.                                                                                                                            |
| `MANTLE_SETUP_CODE`                 | Claims a fresh box. It stops working once the first account exists.                                                                                   |
| Database and object store passwords | Access to all data.                                                                                                                                   |

The installer generates these, and re-running it never replaces an existing key.

## What to keep safe

1. Keep a copy of `.env` off the box, apart from your backups. A backup stored with its key is readable by anyone who takes both.
2. Keep `.env` readable by its owner only. The installer sets mode 600.
3. Copy backups off the box. See [Back up and restore](02-backups.md).

## Logins and access

- A login gives no rights by itself. Each user reads what the workspaces they are in hold, and the database enforces it. Admins manage the memory core but read only their workspaces. See [Who can use a memory core](../04-concepts/05-access-tiers.md).
- Groups that must not share admins need separate memory cores.
- End a login's access in **Settings > Users** with **Disabled** or **Sign out everywhere**. It takes effect on the next request. See [Add users](07-logins.md).
- Check **Settings > Audit log** when something appears that nobody remembers making.

## Box policy

A company can lock a few things for every site with a few lines in `.env` ([Environment variables](03-env-vars.md#box-policy)). The app cannot turn them off.

- **Telegram off.** No bot polls or sends. The bots and chats are kept.
- **Email sending off.** The box's own mail accounts send nothing: no agent, person or app can send through them. The send tools leave every agent, and an email waiting for approval stays waiting. Reading and syncing mail still work. Mail sent another way (an MCP connector, an HTTP tool with its own mail key, a sandbox, the Admin terminal, a linked memory core) is not covered: control who may add those, and block outgoing mail at your network edge.
- **Models.** Block model families or allow only some providers. A blocked model fails with a clear message and an alert, and the model lists show only allowed models.
- **Passwords.** A longer minimum than the usual 8 characters. Common passwords are refused on every box anyway. After you turn it on, every login signs in once more, and a person whose password is too weak changes it then. That also ends their API keys and connectors, as any password change does.
- **Sign-in countries.** People sign in only from the countries you list. Put your own on the list, or you lock yourself out until the `.env` line is corrected. People who are signed in stay signed in. Connectors, API keys and share links are not asked. A VPN in a listed country gets past it. To try a list first, set `MANTLE_POLICY_SIGNIN_COUNTRIES_WATCH`: it refuses nobody and writes sign-ins from other countries in the audit log.

At start-up the log names every agent and worker on a blocked model. Fix those first.

## The edge guard

The edge guard is an optional guard at the front door, built on the open source CrowdSec engine. It is off until you set `MANTLE_EDGE_GUARD` in `.env`. Nobody installs anything on their own device.

- It refuses addresses on CrowdSec's public list of known attackers.
- It refuses requests that match known attacks on web software.
- It blocks an address for 4 hours when it scans the box, guesses passwords or uses an attack tool.

Turn it on in two steps:

1. Set `MANTLE_EDGE_GUARD=watch` and run `docker compose up -d --no-deps caddy`. The guard blocks nothing. It writes down what it would do.
2. After a week, run `docker exec mantle_caddy guard alerts list`. Put any address of your own people that is on that list in `MANTLE_EDGE_GUARD_ALLOW`. Then set `MANTLE_EDGE_GUARD=on` and run the same command as in step 1.

To let an address back in, run `docker exec mantle_caddy guard decisions delete --ip <address>`. To turn the guard off, remove the line and run the command from step 1.

If the guard fails, the memory core stays reachable. The guard does not stop a person who has a stolen password: use company sign-in for that. Connectors, linked boxes and user sync from your identity provider are never blocked, because each call carries its own key.

The box fetches the list from `api.crowdsec.net`. It reports no attack to CrowdSec unless you set `MANTLE_EDGE_GUARD_SHARE=on`. Then it sends the attacker's address, the time and the kind of attack.

To see whom the box refused, and why, run `docker exec mantle_caddy guard blocked`.

If you run many boxes, one small server of yours can fetch the list for all of them and show what each one refused. See [One security server for your boxes](14-secwall.md).

## The security checks of the machine

Once an hour the box looks at how its own machine is protected: the Linux version, the firewall, fail2ban, the SSH settings, waiting updates, a waiting restart, open ports and the certificate. It only reads, and it changes nothing. You install nothing for it.

On a Control Center, **Control Center > Security** shows the result of every linked box, with the boxes that need a look first. A check that could not be read says "Not known". To stop the checks on a box, set `MANTLE_HOST_CHECK=off` in its `.env`.

## The updater

The updater container controls Docker on the host. It opens no ports and takes only two requests from the app: update to a version, or switch an optional service. If you do not want that, stop the `updater` service and update from the command line. See [Update MantleOS](01-update.md).

## Next

- [Environment variables](03-env-vars.md)
- [Deep security reference](../../security.md)
