# host-check: the basic security checks of a box's machine

`host-check.sh` reads how the Linux machine under a brain is protected and
prints one line of JSON. It only reads. Control Center > Security shows it for
every linked box ([control-center.md](../../docs/control-center.md),
"Security").

## How it runs

Nobody installs anything. The script ships in the server image
(`/app/release/host-check.sh`). The updater, which already controls Docker on
the host, runs it at its own start and then once an hour, with the host's own
tools, in a container that lives for a second:

| Setting | Why |
|---|---|
| the host's disk at `/host`, read only | the checks read settings files and use the host's own commands. Docker before 25, or a kernel before 5.12, leaves the disks mounted below it writable; the script writes to none |
| `--network host`, `--pid host` | the firewall and the open ports of the host, and an answer from systemd |
| all rights dropped but `SYS_CHROOT`, `NET_ADMIN`, `NET_RAW` | step into `/host`; the kernel shows its firewall rules to no one without the other two |
| `no-new-privileges`, 256 MB, low CPU weight, 60 seconds at most | it cannot slow the box |

The container is as trusted as the updater that starts it, which holds Docker
itself. What keeps it safe is that it runs this one script and nothing else: no
request starts it and no request gives it input: a Control Center only reads
the last result. The result is `host.json` in the updater's signal folder. When a
run fails the last result stays, and its own time says how old it is.

`MANTLE_HOST_CHECK=off` in `.env` stops the checks and removes the result.

## What it says

Words of a fixed list, numbers and dates. Never an address, a host name, a login
name or the content of a file. `null` means that it could not be read, and a
screen says "Not known": the script never guesses.

| Field | What it means |
|---|---|
| `at` | when it ran (UTC) |
| `os` | the system's id and version, and the day its free support ends |
| `firewall` | `on`: the kernel refuses incoming traffic by default. `partial`: only for IPv4, while the machine has a public IPv6 address. `off`: it lets everything in |
| `bans` | the program that bans who guesses passwords (fail2ban, CrowdSec or SSHGuard), whether it watches SSH, and how many addresses are banned now. CrowdSec without its firewall bouncer refuses no one, so its state is then `null` |
| `ssh` | whether SSH runs, whether it takes a password, and whether root may sign in (`no`, `keys`, `yes`), as `sshd` itself reads its settings. A `Match` block that opens either for some people counts as `yes` |
| `updates` | whether security updates install by themselves, how many updates wait (security ones apart), when the list was last fetched, and whether a restart waits |
| `ports` | TCP ports that listen on every address |
| `diskEncrypted` | whether the disk under the data is encrypted by the system. The check may not enter a closed home folder, so the updater names the disk of a stack that lives in one |
| `clockSynced` | whether the clock follows a time server. From `timedatectl`, or, where AppArmor keeps the check off the system bus (Ubuntu), from systemd-timesyncd or chrony itself |
| `certEnds` | the last day of the certificate the front door shows |
| `guard` | the [edge guard](../edge-guard/README.md) of the running front door: `off` (also when it did not load), `watch` or `on`, and whether it takes its list from your own [secwall](../secwall/README.md) |

## What it cannot see

- SSH settings changed on the disk while the server still runs with the old
  ones, and options given on the server's command line.
- What single firewall rules let in: it looks at the default, not at each rule.
- A firewall outside the machine (a cloud provider's network rules).
- Docker's published ports pass the host's firewall. So `ports` lists them also
  when the firewall is on. Docker with `userland-proxy: false` hides them from
  this list.
- Disk encryption by the hosting company: `diskEncrypted` is then `false`.
- Behind a gateway that ends TLS, `certEnds` is the certificate of the box, not
  of the gateway.
- `updates` counts on Debian and Ubuntu. On a system with `dnf` it says whether
  updates install by themselves and whether a restart waits; the counts are
  `null`. Any other system gets `null` for the whole part.
- A machine without systemd (a Mac with Docker, some containers) gets `null` for
  most parts.

## Change it

The shape is held by `packages/config/src/host-check.ts`, on the box and again
on the Control Center. A new field goes there, in the script and in
`HostCheck` (`packages/client-types/src/dto/box-status.ts`); an older Control
Center drops it. Try the script on a machine: `sudo sh infra/host-check/host-check.sh`.
