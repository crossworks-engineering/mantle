#!/bin/sh
# runs-on: box.
# The front door with the edge guard. Caddy is the container's main process.
# The CrowdSec engine runs beside it as its own user, which cannot read
# Caddy's certificates. Whatever fails in the guard, Caddy starts and serves:
# a guard that does not load is switched off, and the log says so.
set -u
RUN=/run/edge-guard
say() { echo "[edge-guard] $*" >&2; }
as_guard() { su -s /bin/sh guard -c "$1"; }

case "${MANTLE_EDGE_GUARD:-off}" in
  watch | on) ;;
  *) MANTLE_EDGE_GUARD=off; export MANTLE_EDGE_GUARD; exec "$@" ;;
esac

# $RUN is root's: the engine's user reads it and writes only in its own
# database folder, so it cannot plant a link that root then writes through.
# The group bit (2750) gives each new log file to the guard: Caddy makes one
# when it rolls the log, and the engine must be able to open it at once.
prepare() {
  grep -q '/etc/caddy/guard/' /etc/caddy/Caddyfile \
    || { say "this Caddyfile does not import the guard: it is hand-edited or old"; return 1; }
  mkdir -p "$RUN" /data/crowdsec && chown root:guard "$RUN" && chmod 2750 "$RUN" || return 1
  chown guard:guard /data/crowdsec && chmod 700 /data/crowdsec || return 1
  # The Caddy image leaves these open to every user.
  for d in /data/caddy /config/caddy; do [ ! -d "$d" ] || chmod go-w "$d" || return 1; done
  as_guard "cp /usr/share/edge-guard/* /data/crowdsec/" || return 1 # the lists the rules read
  touch "$RUN/access.log" && chgrp guard "$RUN/access.log" && chmod 640 "$RUN/access.log" || return 1
  EDGE_GUARD_KEY=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
  export EDGE_GUARD_KEY
  share=false; [ "${MANTLE_EDGE_GUARD_SHARE:-off}" = on ] && share=true
  sed "s/@MODE@/$MANTLE_EDGE_GUARD/" /etc/crowdsec/config.yaml > "$RUN/config.yaml" || return 1
  sed "s/@SHARE@/$share/" /etc/crowdsec/online.yaml > "$RUN/online.yaml" || return 1
  rm -f "$RUN/config.yaml.local"
  # The engine must not judge the addresses Caddy lets by: it would report them.
  {
    echo 'name: mantle/allow'
    echo 'whitelist:'
    echo '  reason: own networks and MANTLE_EDGE_GUARD_ALLOW'
    echo '  cidr:'
    for a in 127.0.0.0/8 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 ::1/128 fd00::/8 ${MANTLE_EDGE_GUARD_ALLOW:-}; do
      case "$a" in */*) ;; *:*) a=$a/128 ;; *) a=$a/32 ;; esac
      echo "    - \"$a\""
    done
  } > "$RUN/allow.yaml"
}

# Both halves load their settings, or the guard stays off. The engine needs a
# login for itself and one for Caddy, new at each start. This runs before Caddy,
# so it must not call CrowdSec's service: the online part is added after it.
loads() {
  cs="cscli -c $RUN/config.yaml"
  caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile > "$RUN/check.log" 2>&1 \
    && as_guard "rm -rf /data/crowdsec/engine.yaml; $cs machines add front-door --auto --force -f /data/crowdsec/engine.yaml \
      && { $cs bouncers delete caddy; $cs bouncers add caddy -k $EDGE_GUARD_KEY > /dev/null; } \
      && crowdsec -t -c $RUN/config.yaml" > "$RUN/check.log" 2>&1
}

# Runs the engine and starts it again when it stops.
engine() {
  while :; do
    as_guard "exec crowdsec -c $RUN/config.yaml"
    say "the engine stopped; requests pass; next start in 10 seconds"
    sleep 10
  done
}

# The list of known attackers needs one registration per box. Until it is
# there the engine works without the list.
register() {
  sleep 15
  # cscli registers only with a config that has the online part already.
  cp "$RUN/config.yaml" "$RUN/register.yaml"
  cp "$RUN/online.yaml" "$RUN/register.yaml.local"
  until as_guard "cscli -c $RUN/register.yaml capi register -f /data/crowdsec/online.yaml" > "$RUN/register.log" 2>&1; do
    say "no list of known attackers, next try in 1 hour: $(grep -m 1 Error "$RUN/register.log")"
    sleep 3600
  done
  cp "$RUN/online.yaml" "$RUN/config.yaml.local"
  pkill -u guard -x crowdsec
}

# With MANTLE_EDGE_GUARD_LIST the list comes from another box of ours, and this
# box does not talk to CrowdSec at all. A list holds for 3 days without a new one.
follow() {
  sleep 15
  while :; do
    if as_guard edge-guard-pull-list 2> "$RUN/pull.log"; then pause=21600; else pause=600; fi
    say "$(tail -n 1 "$RUN/pull.log"); next pull in $((pause / 60)) minutes"
    sleep $pause
  done
}

# And tells that server what it refused (report.sh).
report() {
  while :; do as_guard edge-guard-report; sleep 60; done
}

if prepare && loads; then
  say "mode $MANTLE_EDGE_GUARD"
  if [ -n "${MANTLE_EDGE_GUARD_LIST:-}" ]; then
    follow &
    report &
  elif [ -s /data/crowdsec/online.yaml ]; then
    cp "$RUN/online.yaml" "$RUN/config.yaml.local"
  else
    register &
  fi
  engine &
else
  say "THE GUARD IS OFF: it does not load with these settings"
  [ ! -s "$RUN/check.log" ] || tail -n 3 "$RUN/check.log" >&2
  MANTLE_EDGE_GUARD=off
  export MANTLE_EDGE_GUARD
fi
exec "$@"
