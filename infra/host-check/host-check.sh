#!/bin/sh
# runs-on: linux. The box's own Linux, as root, by its /bin/sh: keep it POSIX.
#
# host-check.sh: the basic security checks of the machine a brain runs on.
# It only reads, and prints one line of JSON (schema 1): words from a fixed
# list, numbers and dates. No address, no host name, no login name, no file
# content.
#
# The updater runs it once an hour in a throwaway container with the host's
# disk mounted read-only (host_check in infra/updater/updater.sh); README.md
# here says what each field means. A check that cannot be read prints null,
# which every screen shows as "Not known": never a guess.
#
# From the updater, all optional: HC_GUARD (off, watch, on: the edge guard of
# the running front door), HC_LISTS (1: it takes its list from a server of the
# owner), HC_SITE (the site's first host name), HC_DIR (the stack folder).
set -u
PATH=/usr/sbin:/usr/bin:/sbin:/bin
LC_ALL=C
# systemctl in a chroot answers nothing without it.
SYSTEMD_IGNORE_CHROOT=1
export PATH LC_ALL SYSTEMD_IGNORE_CHROOT

have() { command -v "$1" > /dev/null 2>&1; }
# word/number/truth: one JSON value, or null.
word() {
  v=$(printf '%s' "$1" | tr -cd 'A-Za-z0-9 ._-' | cut -c1-40)
  if [ -n "$v" ]; then printf '"%s"' "$v"; else printf null; fi
}
number() { case "$1" in '' | *[!0-9]*) printf null ;; *) printf '%s' "$1" ;; esac; }
truth() { case "$1" in yes) printf true ;; no) printf false ;; *) printf null ;; esac; }
day() { date -u -r "$1" +%Y-%m-%d 2> /dev/null; }
# unit <name>: yes (active), no, or nothing when systemd does not answer.
unit() {
  case "$(systemctl is-active "$1" 2> /dev/null)" in
    active | activating | reloading) echo yes ;;
    inactive | failed | deactivating | unknown) echo no ;;
  esac
}

# ── the system ───────────────────────────────────────────────────────────────
os_field() { sed -n "s/^$1=//p" /etc/os-release 2> /dev/null | head -1 | tr -d "\"'"; }
os_id=$(os_field ID)
# "24.04.5 LTS (Noble Numbat)" is 24.04.5 LTS; Debian keeps its point release
# in a file of its own.
os_version=$(os_field VERSION | sed 's/ *(.*//')
[ "$os_id" != debian ] || os_version=$(grep -E '^[0-9.]+$' /etc/debian_version 2> /dev/null || echo "$os_version")
[ -n "$os_version" ] || os_version=$(os_field VERSION_ID)
# The end of free support: from the system itself, else from Debian's table.
os_ends=$(os_field SUPPORT_END)
if [ -z "$os_ends" ] && [ -r "/usr/share/distro-info/$os_id.csv" ]; then
  os_ends=$(awk -F, -v s="$(os_field VERSION_CODENAME)" '
    NR == 1 { for (i = 1; i <= NF; i++) c[$i] = i; next }
    s != "" && $c["series"] == s {
      e = ("eol-server" in c) ? $c["eol-server"] : ""
      print (e != "" ? e : $c["eol"])
    }' "/usr/share/distro-info/$os_id.csv")
fi

# ── the firewall: what the kernel does now, not only what a file says ────────
fw_tool='' fw_state=''
if grep -qi '^ENABLED=yes' /etc/ufw/ufw.conf 2> /dev/null; then
  fw_tool=ufw
elif [ "$(unit firewalld)" = yes ]; then
  fw_tool=firewalld fw_state=on
fi
# drops <iptables|ip6tables>: yes when incoming traffic is refused by default.
drops() {
  have "$1" || return 0
  d=$("$1" -S INPUT 2> /dev/null) || return 0
  case "$d" in '-P INPUT DROP'* | '-P INPUT REJECT'*) echo yes ;; *) echo no ;; esac
}
if [ -z "$fw_state" ]; then
  v4=$(drops iptables)
  if [ "$v4" = yes ]; then
    fw_state=on
    [ -n "$fw_tool" ] || fw_tool=iptables
    # A public IPv6 address beside an open IPv6 side is a half firewall.
    if [ -n "$(ip -6 -o addr show scope global 2> /dev/null | grep -v ' f[cd]')" ] \
      && [ "$(drops ip6tables)" = no ]; then
      fw_state=partial
    fi
  elif have nft && rules=$(nft list ruleset 2> /dev/null); then
    if printf '%s\n' "$rules" | grep -q 'hook input .*policy drop'; then
      fw_state=on
      [ -n "$fw_tool" ] || fw_tool=nftables
    else
      fw_state=off
    fi
  elif [ "$v4" = no ]; then
    fw_state=off
  fi
fi

# ── the guard against password guessing ──────────────────────────────────────
ban_tool='' ban_state='' ban_ssh='' ban_now=''
if have fail2ban-client; then
  ban_tool=fail2ban
  if st=$(fail2ban-client status 2> /dev/null); then
    ban_state=on ban_ssh=no ban_now=0
    for j in $(printf '%s\n' "$st" | sed -n 's/.*Jail list:[[:space:]]*//p' | tr ',' ' '); do
      case "$j" in *ssh*) ban_ssh=yes ;; esac
      n=$(fail2ban-client status "$j" 2> /dev/null | sed -n 's/.*Currently banned:[[:space:]]*//p')
      case "$n" in '' | *[!0-9]*) ;; *) ban_now=$((ban_now + n)) ;; esac
    done
  elif [ "$(unit fail2ban)" = no ]; then
    ban_state=off
  fi
else
  for t in crowdsec sshguard; do
    [ "$(unit $t)" != yes ] || { ban_tool=$t ban_state=on; }
  done
  [ -n "$ban_state" ] || [ -z "$(unit fail2ban)" ] || ban_state=off
fi

# ── SSH: the settings the server runs with ───────────────────────────────────
ssh_on='' ssh_password='' ssh_root=''
for u in ssh.service sshd.service ssh.socket; do
  case "$(unit $u)" in yes) ssh_on=yes ;; no) [ -n "$ssh_on" ] || ssh_on=no ;; esac
done
# -G is for a server that waits on its socket: -T wants the folder it makes.
if have sshd && cfg=$(sshd -T 2> /dev/null || sshd -G 2> /dev/null) && [ -n "$cfg" ]; then
  set_to() { printf '%s\n' "$cfg" | sed -n "s/^$1 //p" | head -1; }
  ssh_password=no
  if [ "$(set_to passwordauthentication)" = yes ] || [ "$(set_to kbdinteractiveauthentication)" = yes ]; then
    ssh_password=yes
  fi
  case "$(set_to permitrootlogin)" in
    no) ssh_root=no ;;
    yes) ssh_root=yes ;;
    prohibit-password | without-password | forced-commands-only) ssh_root=keys ;;
  esac
fi

# ── updates ──────────────────────────────────────────────────────────────────
up_auto='' up_waiting='' up_security='' up_checked='' up_restart='' up_since=''
if have apt-get; then
  case "$(apt-config dump APT::Periodic::Unattended-Upgrade 2> /dev/null)" in
    *'"0"'* | '') up_auto=no ;;
    *) if have unattended-upgrade; then up_auto=yes; else up_auto=no; fi ;;
  esac
  # No package list on the disk: nothing to count from, so not known.
  if ls /var/lib/apt/lists/*_Packages* > /dev/null 2>&1 && sim=$(apt-get -s -o Debug::NoLocking=1 -o Dir::Cache::pkgcache= -o Dir::Cache::srcpkgcache= \
    upgrade 2> /dev/null); then
    up_waiting=$(printf '%s\n' "$sim" | grep -c '^Inst ')
    up_security=$(printf '%s\n' "$sim" | grep '^Inst ' | grep -ci 'security')
  fi
  for f in periodic/update-success-stamp periodic/update-stamp lists; do
    [ -n "$up_checked" ] || up_checked=$(day "/var/lib/apt/$f")
  done
  up_restart=no
  if [ -e /run/reboot-required ]; then
    up_restart=yes
    up_since=$(day /run/reboot-required)
  fi
elif have dnf; then
  up_auto=$(unit dnf-automatic.timer)
  [ "$up_auto" = yes ] || [ "$(unit dnf-automatic-install.timer)" != yes ] || up_auto=yes
  if have needs-restarting; then
    needs-restarting -r > /dev/null 2>&1
    case $? in 0) up_restart=no ;; 1) up_restart=yes ;; esac
  fi
fi

# ── TCP ports that listen on every address (a firewall may still close them) ─
ports=null
if have ss && li=$(ss -Htln 2> /dev/null); then
  ports=$(printf '%s\n' "$li" | awk '
    $4 ~ /^(0\.0\.0\.0|\*|\[::\])(%[a-z0-9]+)?:[0-9]+$/ { sub(/.*:/, "", $4); print $4 }' \
    | sort -nu | head -40 | tr '\n' ',')
  ports="[${ports%,}]"
fi

# ── the disk under the brain, the clock, the certificate ─────────────────────
disk=''
src=$(df --output=source "${HC_DIR:-/}" 2> /dev/null | sed -n 2p)
case "$src" in
  /dev/*)
    if types=$(lsblk -srno TYPE "$src" 2> /dev/null) && [ -n "$types" ]; then
      case "$types" in *crypt*) disk=yes ;; *) disk=no ;; esac
    fi ;;
esac
clock=$(timedatectl show -p NTPSynchronized --value 2> /dev/null)
cert=''
case "${HC_SITE:-}" in
  '' | *[!A-Za-z0-9.-]* | localhost) ;;
  *.*)
    if have openssl && have timeout; then
      end=$(timeout 10 openssl s_client -connect 127.0.0.1:443 -servername "$HC_SITE" \
        < /dev/null 2> /dev/null | openssl x509 -noout -enddate 2> /dev/null)
      [ -z "$end" ] || cert=$(date -u -d "${end#notAfter=}" +%Y-%m-%d 2> /dev/null)
    fi ;;
esac

printf '{"schema":1,"at":"%s",' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
printf '"os":{"id":%s,"version":%s,"supportEnds":%s},' \
  "$(word "$os_id")" "$(word "$os_version")" "$(word "$os_ends")"
printf '"firewall":{"tool":%s,"state":%s},' "$(word "$fw_tool")" "$(word "$fw_state")"
printf '"bans":{"tool":%s,"state":%s,"ssh":%s,"now":%s},' \
  "$(word "$ban_tool")" "$(word "$ban_state")" "$(truth "$ban_ssh")" "$(number "$ban_now")"
printf '"ssh":{"running":%s,"password":%s,"root":%s},' \
  "$(truth "$ssh_on")" "$(truth "$ssh_password")" "$(word "$ssh_root")"
printf '"updates":{"auto":%s,"waiting":%s,"security":%s,"checked":%s,"restart":%s,"restartSince":%s},' \
  "$(truth "$up_auto")" "$(number "$up_waiting")" "$(number "$up_security")" \
  "$(word "$up_checked")" "$(truth "$up_restart")" "$(word "$up_since")"
printf '"ports":%s,"diskEncrypted":%s,"clockSynced":%s,"certEnds":%s,' \
  "$ports" "$(truth "$disk")" "$(truth "$clock")" "$(word "$cert")"
printf '"guard":{"mode":%s,"lists":%s}}\n' \
  "$(word "${HC_GUARD:-}")" "$(case "${HC_LISTS:-}" in 1) echo true ;; *) echo false ;; esac)"
