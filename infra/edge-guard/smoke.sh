#!/usr/bin/env bash
# runs-on: mac.
# smoke.sh <image> [off|watch|on|fault|wrong|list ...]: run the image in every mode, or
# the named ones (they can run side by side), behind the repo's Caddyfile,
# with a stand-in for the apps, and check what gets through. Needs docker and
# curl. The callers are X-Forwarded-For addresses from the documentation
# ranges. Each check prints one line; the exit code is the number that failed.
set -u
IMAGE=${1:?image}
HERE=$(cd "$(dirname "$0")" && pwd); CADDY=$HERE/../caddy
shift; MODES=${*:-off watch on fault wrong list}
STOCK=$(sed -n 's/^ARG CADDY_IMAGE=//p' "$HERE/Dockerfile")
NET=eg-smoke-$$; PORT=$((20000 + $$ % 20000)); BAD=0; N=0
TMP=$(mktemp -d)
cleanup() { docker rm -f $NET-app $(docker ps -aq --filter "name=$NET-c") > /dev/null 2>&1; docker network rm $NET > /dev/null 2>&1; rm -rf "$TMP"; }
trap cleanup EXIT
docker network create $NET > /dev/null
GW=$(docker network inspect $NET -f '{{(index .IPAM.Config 0).Gateway}}')
# The apps: 401 under /api/secret and on a wrong sign-in, 404 under /none, else 200.
cat > "$TMP/app.caddy" <<'A'
:3000 {
	@no path /api/secret/* /api/auth/login /api/mcp
	@none path *.php
	# CrowdSec's service, for the list mode: a sign-in and a list.
	handle /v3/watchers/login {
		header Content-Type application/json
		respond `{"code":200,"expire":"2100-01-01T00:00:00Z","token":"eyJhbGciOiJIUzI1NiJ9.eyJleHAiOjQxMDI0NDQ4MDB9.x"}`
	}
	handle /v3/decisions/stream {
		header Content-Type application/json
		respond `{"new":[{"scenario":"scan","scope":"Ip","decisions":[{"value":"203.0.113.5","duration":"24h"},{"value":"203.0.113.6","duration":"24h"},{"value":"2001:db8::5","duration":"24h"}]},{"scenario":"scan","scope":"Range","decisions":[{"value":"203.0.113.64/28","duration":"24h"}]}],"deleted":[],"links":{}}`
	}
	handle @no {
		respond 401
	}
	handle @none {
		respond 404
	}
	handle {
		request_body {
			max_size 1GB
		}
		respond "ok"
	}
}
A
docker run -d --name $NET-app --network $NET --network-alias web --network-alias client-web -v "$TMP/app.caddy:/etc/caddy/Caddyfile:ro" "$STOCK" > /dev/null

# start <image> <mode> [docker args]: the front door as compose runs it. It does
# not reach CrowdSec: a registration 15 seconds after the start restarts the
# engine and loads the real list, in the middle of the checks.
start() {
  local img=$1 mode=$2; shift 2
  [ -z "${C:-}" ] || docker rm -f "$C" > /dev/null
  N=$((N + 1)); C=$NET-c$N
  docker run -d --name "$C" --network $NET -p 127.0.0.1:$PORT:80 -m 512m \
    -v "$CADDY/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$CADDY/shapes:/etc/caddy/shapes:ro" \
    -e MANTLE_TRUSTED_PROXY_CIDRS="$GW/32" -e MANTLE_EDGE_GUARD="$mode" \
    --add-host api.crowdsec.net:127.0.0.1 "$@" "$img" > /dev/null
  for _ in $(seq 60); do [ "$(get 192.0.2.250 /)" = 200 ] && break; sleep 0.5; done
}
engine_up() { for _ in $(seq 60); do docker exec "$C" guard lapi status > /dev/null 2>&1 && docker exec "$C" wget -qO- http://127.0.0.1:7423/metrics 2> /dev/null | grep -q cs_ && { sleep 3; return 0; }; sleep 0.5; done; return 1; }
get() { local ip=$1 path=$2; shift 2; curl -s -m 20 -o /dev/null -w '%{http_code}' --path-as-is -H "X-Forwarded-For: $ip" "$@" "http://127.0.0.1:$PORT$path"; }
is() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: want $2, got $3"; BAD=$((BAD + 1)); fi; }
alerts() { docker exec "$C" guard alerts list -o raw 2> /dev/null; }
# seen <address>: waits up to 20 s for an alert on it.
seen() { for _ in $(seq 40); do alerts | grep -q "$1" && { echo yes; return; }; sleep 0.5; done; echo no; }
EXPLOIT='/vendor/phpunit/phpunit/src/Util/PHP/eval-stdin.php'
scan() { for i in $(seq 1 130); do echo "url = \"http://127.0.0.1:$PORT/api/secret/x$i\""; echo 'output = /dev/null'; done > "$TMP/scan"; curl -s -H "X-Forwarded-For: $1" -K "$TMP/scan"; }

echo "== modes: $MODES"
wants() { case " $MODES " in *" $1 "*) return 0 ;; esac; return 1; }

if wants off; then
start "$STOCK" off;  is "stock image serves" 200 "$(get 192.0.2.1 /)"
is "stock image passes an attack path" 404 "$(get 192.0.2.1 $EXPLOIT)"
start "$IMAGE" off;  is "guard image, off, serves" 200 "$(get 192.0.2.1 /)"
is "no engine runs when off" "" "$(docker exec "$C" pidof crowdsec)"
fi

if wants watch; then
start "$IMAGE" watch; is "engine answers" 0 "$(engine_up; echo $?)"
is "attack path passes" 404 "$(get 192.0.2.2 $EXPLOIT)"
scan 192.0.2.3
is "attack is written down" yes "$(seen 192.0.2.2)"
is "scan is written down" yes "$(seen 192.0.2.3)"
is "the scanner is not blocked" 200 "$(get 192.0.2.3 /)"
fi

if wants on; then
start "$IMAGE" on -e MANTLE_EDGE_GUARD_ALLOW="198.51.100.0/24 2001:db8::7"; is "engine answers" 0 "$(engine_up; echo $?)"
is "the engine is not root" guard "$(docker exec "$C" ps -o user,comm | awk '$2=="crowdsec"{print $1; exit}')"
is "the engine cannot read certificates" denied "$(docker exec "$C" sh -c 'mkdir -p /data/caddy; chmod 700 /data/caddy; su -s /bin/sh guard -c "ls /data/caddy" 2>&1 | grep -q denied && echo denied')"
is "nor reach Caddy's admin port" closed "$(docker exec "$C" sh -c 'su -s /bin/sh guard -c "wget -qO- http://127.0.0.1:2019/config/" > /dev/null 2>&1 || echo closed')"
is "nor write where root writes" denied "$(docker exec "$C" sh -c 'su -s /bin/sh guard -c "touch /run/edge-guard/x" 2>&1 | grep -q denied && echo denied')"
is "a rolled log stays readable for the engine" guard "$(docker exec "$C" sh -c 'touch /run/edge-guard/r; stat -c %G /run/edge-guard/r; rm /run/edge-guard/r')" # portability: box-side
is "the documented validate command works" 0 "$(docker exec "$C" caddy validate --config /etc/caddy/Caddyfile > /dev/null 2>&1; echo $?)"
is "attack path is refused" 403 "$(get 192.0.2.4 $EXPLOIT)"
is "one attack is no ban" 200 "$(get 192.0.2.4 /)"
is "allowed office passes" 404 "$(get 198.51.100.9 $EXPLOIT)"
is "allowed IPv6 address passes" 404 "$(get 2001:db8::7 $EXPLOIT)"
is "a private address passes" 404 "$(get 10.9.8.7 $EXPLOIT)"
for n in 12 60; do head -c ${n}000000 /dev/zero > "$TMP/big"; is "upload of $n MB" 200 "$(get 192.0.2.5 /api/files -F "file=@$TMP/big")"; done
is "raw upload" 200 "$(get 192.0.2.5 /api/files --data-binary "@$TMP/big" -H 'Content-Type: application/octet-stream')"
python3 -c 'import json;print(json.dumps({"doc":"SELECT * FROM users; <script>alert(1)</script> ${7*7} <#assign x=1> "*4000}))' > "$TMP/doc.json"
is "a page of code, 280 KB" 200 "$(get 192.0.2.5 /api/pages --data-binary "@$TMP/doc.json" -H 'Content-Type: application/json')"
python3 -c 'import json;p={"type":"paragraph","attrs":{"id":"x"},"content":[{"type":"text","text":"a","marks":[{"type":"bold"}]}]};print(json.dumps({"doc":{"type":"doc","content":[p]*4000}}))' > "$TMP/long.json"
is "a page of 4,000 paragraphs" 200 "$(get 192.0.2.5 /api/pages/x/draft -X PUT --data-binary "@$TMP/long.json" -H 'Content-Type: application/json')"
is "none of this is written down as an attack" "" "$(sleep 2; alerts | grep 192.0.2.5)"
is "a file called .env" 200 "$(get 192.0.2.5 /api/files/abc/.env)"
for _ in $(seq 30); do get 192.0.2.6 /api/mcp -X POST > /dev/null; done
for i in $(seq 60); do get 192.0.2.7 "/api/secret/tab$i" > /dev/null; done
for _ in $(seq 30); do get 192.0.2.8 /api/auth/login -X POST > /dev/null; done
scan 192.0.2.9; scan 198.51.100.10
is "sign-in guessing is seen" yes "$(seen 192.0.2.8)"
is "scan is seen" yes "$(seen 192.0.2.9)"
docker exec "$C" guard decisions add --ip 192.0.2.10 -d 1h > /dev/null 2>&1
sleep 12 # Caddy asks the engine for new bans every 10 seconds
is "the guesser is blocked" 403 "$(get 192.0.2.8 /)"
is "the scanner is blocked" 403 "$(get 192.0.2.9 /)"
is "30 x 401 on the connector is no ban" 200 "$(get 192.0.2.6 /)"
is "an expired app with 60 calls is no ban" 200 "$(get 192.0.2.7 /)"
is "an allowed office that scans is no ban" 200 "$(get 198.51.100.10 /)"
is "nor is it reported" "" "$(alerts | grep 198.51.100)"
is "a ban by hand works" 403 "$(get 192.0.2.10 /)"
is "a banned address still reaches the connector" 401 "$(get 192.0.2.10 /api/mcp -X POST)"
docker exec "$C" guard decisions delete --ip 192.0.2.10 > /dev/null 2>&1; sleep 12
is "and can be lifted" 200 "$(get 192.0.2.10 /)"
is "guard blocked says whom and why" 1 "$(docker exec "$C" guard blocked | grep -c '192.0.2.4 .* attack ')"
# 25,000 requests fill the log's 10 MB, so Caddy rolls it.
for i in $(seq 25000); do echo "url = \"http://127.0.0.1:$PORT/x$i\""; echo 'output = /dev/null'; done > "$TMP/roll"; curl -s --parallel -H 'X-Forwarded-For: 10.9.8.7' -A "$(head -c 400 /dev/zero | tr '\0' a)" -K "$TMP/roll"
is "the log rolled" 2 "$(docker exec "$C" sh -c 'ls /run/edge-guard/access*.log | wc -l')" # portability: box-side
is "and guard blocked still says it" 1 "$(docker exec "$C" guard blocked | grep -c '192.0.2.4 .* attack ')"
is "no query string in the guard's log" "" "$(get 192.0.2.11 '/x?code=SECRETCODE' > /dev/null; docker exec "$C" grep SECRETCODE /run/edge-guard/access.log)"
fi

if wants fault; then
start "$IMAGE" on; is "engine answers" 0 "$(engine_up; echo $?)"
docker exec "$C" sh -c 'kill -STOP $(pidof crowdsec)'
is "engine hangs: requests pass" 200 "$(get 192.0.2.11 / -m 1)"
docker exec "$C" sh -c 'kill -KILL $(pidof crowdsec)'
is "engine gone: requests pass" 200 "$(get 192.0.2.11 /)"
is "engine comes back" 0 "$(sleep 11; engine_up; echo $?)"
# A registered box restarts while CrowdSec's service takes calls and never answers.
docker exec -d $NET-app nc -lk -p 3999 -e sleep 600
docker exec "$C" su -s /bin/sh guard -c 'printf "url: http://web:3999/\nlogin: x\npassword: x\n" > /data/crowdsec/online.yaml'
docker restart "$C" > /dev/null
is "CrowdSec's service hangs: the front door opens" 200 "$(for _ in $(seq 20); do r=$(get 192.0.2.11 / -m 1); [ "$r" = 200 ] && break; sleep 0.5; done; echo "$r")"
is "and the guard is not switched off" 0 "$(docker logs "$C" 2>&1 | grep -c 'THE GUARD IS OFF')"
is "account settings can be saved" 0 "$(docker exec "$C" guard console disable context > /dev/null 2>&1; echo $?)"
fi

if wants wrong; then
for wrong in not-an-address private_ranges '1.2.3.4 # office'; do
  start "$IMAGE" on -e MANTLE_EDGE_GUARD_ALLOW="$wrong"
  is "allow list '$wrong' still serves" 200 "$(get 192.0.2.1 /)"
  is "and the log says the guard is off" 1 "$(docker logs "$C" 2>&1 | grep -c 'THE GUARD IS OFF')"
done
fi
# Two boxes: one serves its list, the other fetches it.
if wants list; then
start "$IMAGE" watch -e MANTLE_EDGE_GUARD_SERVE=on --network-alias front; is "engine answers" 0 "$(engine_up; echo $?)"
S=$C
docker exec "$S" guard decisions add --ip 203.0.113.99 -d 24h > /dev/null 2>&1
docker exec "$S" su -s /bin/sh guard -c 'printf "url: http://web:3000/\nlogin: x\npassword: x\n" > /data/crowdsec/online.yaml'
docker restart "$S" > /dev/null
is "engine answers" 0 "$(engine_up; echo $?)"
KEY=$(docker exec "$S" guard bouncers add box -o raw); KEY2=$(docker exec "$S" guard bouncers add box2 -o raw)
is "no key, no list" 403 "$(get 192.0.2.1 /guard-list)"
is "a wrong key, no list" 403 "$(get 192.0.2.1 /guard-list -H 'Authorization: x')"
is "the engine's own header does not help" 403 "$(get 192.0.2.1 /guard-list -H "X-Api-Key: $KEY2")"
is "the key gets the list" 200 "$(get 192.0.2.1 /guard-list -H "Authorization: $KEY")"
is "no other method reaches the engine" 405 "$(get 192.0.2.1 /guard-list -X DELETE -H "Authorization: $KEY")"
is "the log leaves out the header that holds the key" 1 "$(docker exec "$C" caddy adapt --config /etc/caddy/Caddyfile 2> /dev/null | grep -c 'X-Api-Key":{"filter":"delete"')"
is "but cannot write" 405 "$(get 192.0.2.1 /guard-list -X POST -H "Authorization: $KEY")"
is "and gets no bans of the box itself" 0 "$(curl -s -H "Authorization: $KEY" "http://127.0.0.1:$PORT/guard-list?origins=cscli" | grep -c 203.0.113.99)"
C=; PORT=$((PORT + 1))
start "$IMAGE" on -e MANTLE_EDGE_GUARD_LIST=http://front/guard-list -e MANTLE_EDGE_GUARD_LIST_KEY="$KEY"
is "the other box blocks an address on the list" 403 "$(for _ in $(seq 60); do r=$(get 203.0.113.5 /); [ "$r" = 403 ] && break; sleep 1; done; echo "$r")"
is "an IPv6 address too" 403 "$(get 2001:db8::5 /)"
is "and a range" 403 "$(get 203.0.113.70 /)"
is "not the first box's own ban" 200 "$(get 203.0.113.99 /)"
is "it does not register with CrowdSec" no "$(docker exec "$C" test -e /data/crowdsec/online.yaml && echo yes || echo no)"
is "the key is in no log" 0 "$( (docker logs "$S"; docker logs "$C"; docker exec "$S" cat /run/edge-guard/access.log) 2>&1 | grep -c "$KEY")"
pull() { docker exec "$C" su -s /bin/sh guard -c edge-guard-pull-list > /dev/null 2>&1; echo $?; }
docker exec "$S" guard decisions delete --ip 203.0.113.5 > /dev/null 2>&1
is "a second pull" 0 "$(pull)"; sleep 12
is "a list never fills the guard's own lists" "" "$( (docker exec "$C" guard alerts list -o raw; docker exec "$C" guard decisions list -o raw) 2> /dev/null | grep 203.0.113)"
is "an address off the list is let in" 200 "$(get 203.0.113.5 /)"
is "one still on it stays blocked" 403 "$(get 203.0.113.6 /)"
docker exec "$S" guard decisions delete --all > /dev/null 2>&1
is "an empty list is refused" 1 "$(pull)"
docker stop "$S" > /dev/null
is "no server: the pull fails" 1 "$([ "$(pull)" = 0 ] || echo 1)"
docker restart "$C" > /dev/null; engine_up; sleep 12
is "and after a restart the old list holds" 403 "$(get 203.0.113.6 /)"
fi
echo "$BAD failed"; exit $BAD
