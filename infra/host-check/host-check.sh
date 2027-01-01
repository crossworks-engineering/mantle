#!/bin/sh
# runs-on: box. The box's own Linux, as root, by its /bin/sh: keep it POSIX.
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
# owner), HC_SITE (the site's first host name), HC_DIR (the brain's data folder),
# HC_DISK (the device that folder is on, as the updater sees it).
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
# closed <iptables|ip6tables> <ip|ip6>: yes when that kind of incoming traffic
# is refused by default, no when it is let in, nothing when neither tool answers.
closed() {
  c='' families="inet $2"
  if have "$1" && d=$("$1" -S INPUT 2> /dev/null); then
    c=no
    case "$d" in '-P INPUT DROP'*) c=yes ;; esac
    # Or it lets all in, but for a last rule that refuses the rest.
    case "$(printf '%s\n' "$d" | tail -1)" in '-A INPUT -j DROP'* | '-A INPUT -j REJECT'*) c=yes ;; esac
    if printf '%s\n' "$d" | grep -qx -e '-A INPUT -j ACCEPT'; then c=no families=inet; fi
  fi
  if [ "$c" != yes ] && have nft; then
    # inet is for both kinds; a rule of another family closes nothing here.
    for f in $families; do
      n=$(nft list ruleset "$f" 2> /dev/null) || continue
      if printf '%s\n' "$n" | grep -q 'hook input .*policy drop'; then c=yes; else c=${c:-no}; fi
    done
  fi
  echo "$c"
}
if [ "$(unit firewalld)" = yes ]; then
  fw_tool=firewalld fw_state=on
  # The one zone of firewalld that refuses nothing.
  ! grep -qi '^DefaultZone=trusted' /etc/firewalld/firewalld.conf 2> /dev/null || fw_state=off
else
  case "$(closed iptables ip)" in
    yes)
      fw_state=on
      # A public IPv6 address beside an open IPv6 side is a half firewall.
      if [ -n "$(ip -6 -o addr show scope global 2> /dev/null | grep -v ' f[cd]')" ] \
        && [ "$(closed ip6tables ip6)" != yes ]; then
        fw_state=partial
      fi ;;
    no) fw_state=off ;;
  esac
  if grep -qi '^ENABLED=yes' /etc/ufw/ufw.conf 2> /dev/null; then
    fw_tool=ufw
  elif [ "$fw_state" = on ] || [ "$fw_state" = partial ]; then
    if have iptables; then fw_tool=iptables; else fw_tool=nftables; fi
  fi
fi

# ── the guard against password guessing ──────────────────────────────────────
ban_tool='' ban_state='' ban_ssh='' ban_now=''
# A fail2ban that hangs must not cost the other checks.
f2b() { timeout 5 fail2ban-client "$@" 2> /dev/null; }
if have fail2ban-client; then
  ban_tool=fail2ban
  if st=$(f2b status); then
    ban_state=on ban_ssh=no ban_now=0
    for j in $(printf '%s\n' "$st" | sed -n 's/.*Jail list:[[:space:]]*//p' | tr ',' ' '); do
      case "$j" in *ssh*) ban_ssh=yes ;; esac
      n=$(f2b status "$j" | sed -n 's/.*Currently banned:[[:space:]]*//p')
      case "$n" in '' | *[!0-9]*) ;; *) ban_now=$((ban_now + n)) ;; esac
    done
  elif [ "$(unit fail2ban)" = no ]; then
    ban_state=off
  fi
else
  # CrowdSec only decides; its firewall bouncer is what refuses.
  if [ "$(unit crowdsec)" = yes ]; then
    ban_tool=crowdsec
    [ "$(unit crowdsec-firewall-bouncer)" != yes ] || ban_state=on
  elif [ "$(unit sshguard)" = yes ]; then
    ban_tool=sshguard ban_state=on
  elif [ -n "$(unit fail2ban)" ]; then
    ban_state=off
  fi
fi

# ── SSH: its settings, as the server reads them ───────────────────────────────────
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
  # That is for everyone. A Match block can open it again for some people or
  # addresses: a password that one of them can use is a password it takes.
  opened=$(cat /etc/ssh/sshd_config /etc/ssh/sshd_config.d/*.conf 2> /dev/null | tr 'A-Z"=' 'a-z  ' \
    | awk '$1 == "match" { m = ($2 != "all") } m && $2 == "yes" { print $1 }')
  case "$opened" in *passwordauthentication* | *kbdinteractiveauthentication* | *challengeresponseauthentication*) ssh_password=yes ;; esac
  case "$opened" in *permitrootlogin*) ssh_root=yes ;; esac
fi

# ── updates ──────────────────────────────────────────────────────────────────
up_auto='' up_waiting='' up_security='' up_checked='' up_restart='' up_since=''
if have apt-get; then
  # All four, or nothing installs by itself: the program, its setting, the
  # switch over all of apt's daily work, and the timer that starts it.
  up_auto=no
  if have unattended-upgrade && [ "$(unit apt-daily-upgrade.timer)" != no ]; then
    case "$(apt-config dump APT::Periodic::Enable 2> /dev/null)$(apt-config dump APT::Periodic::Unattended-Upgrade 2> /dev/null)" in
      *'"0"'*) ;;
      *Unattended-Upgrade*) up_auto=yes ;;
    esac
  fi
  # No package list on the disk: nothing to count from, so not known.
  if ls /var/lib/apt/lists/*_Packages* > /dev/null 2>&1 && sim=$(apt-get -s -o Debug::NoLocking=1 -o Dir::Cache::pkgcache= -o Dir::Cache::srcpkgcache= \
    --with-new-pkgs upgrade 2> /dev/null); then
    up_waiting=$(printf '%s\n' "$sim" | grep -c '^Inst ')
    up_security=$(printf '%s\n' "$sim" | grep '^Inst ' | grep -ci 'security')
  fi
  for f in periodic/update-success-stamp periodic/update-stamp lists; do
    [ -n "$up_checked" ] || up_checked=$(day "/var/lib/apt/$f")
  done
  # The mark is made by a package of its own; without one no mark says nothing.
  ! ls /etc/kernel/postinst.d 2> /dev/null | grep -qE '^(unattended-upgrades|update-notifier|reboot-notifier)$' || up_restart=no
  if [ -e /run/reboot-required ]; then
    up_restart=yes
    up_since=$(day /run/reboot-required)
  fi
elif have dnf; then
  up_auto=$(unit dnf-automatic-install.timer)
  # The plain timer installs only when its settings say so; else it downloads.
  if [ "$(unit dnf-automatic.timer)" = yes ] || [ "$(unit dnf5-automatic.timer)" = yes ]; then
    ! grep -qiE '^[[:space:]]*apply_updates[[:space:]]*=[[:space:]]*(yes|true|1)' \
      /etc/dnf/automatic.conf /etc/dnf/dnf5-plugins/automatic.conf 2> /dev/null || up_auto=yes
  fi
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
# A data folder in a closed home folder is out of reach here; then the updater,
# which has the folder, says which disk it is on.
src=$(df --output=source "${HC_DIR:-/}" 2> /dev/null | sed -n 2p)
[ -n "$src" ] || src=${HC_DISK:-}
case "$src" in
  /dev/*)
    if types=$(lsblk -srno TYPE "$src" 2> /dev/null) && [ -n "$types" ]; then
      case "$types" in *crypt*) disk=yes ;; *) disk=no ;; esac
    fi ;;
esac
clock=$(timedatectl show -p NTPSynchronized --value 2> /dev/null)
# timedatectl asks over the system bus, and AppArmor keeps a container off it.
# Then the time service itself: timesyncd touches its file at every sync (34
# minutes apart at most), chrony answers on the loopback.
if [ -z "$clock" ]; then
  if [ "$(unit systemd-timesyncd)" = yes ]; then
    clock=no
    [ -z "$(find /run/systemd/timesync/synchronized -mmin -1440 2> /dev/null)" ] || clock=yes
  elif have chronyc && have timeout; then
    # A newer chronyc gives up root at its start, which this container may not
    # do, and stops; `-u root` keeps it. An older one does not know the option.
    case "$(timeout 5 chronyc -u root -h 127.0.0.1 -n tracking 2> /dev/null ||
      timeout 5 chronyc -h 127.0.0.1 -n tracking 2> /dev/null)" in
      *'Leap status'*'Not synchronised'*) clock=no ;;
      *'Leap status'*) clock=yes ;;
    esac
  fi
fi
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
