#!/usr/bin/env bash
# runs-on: mac.
# smoke.sh <edge guard image>: start secwall as compose.yml has it (another image
# name and port) and one box that takes its list there, and check what the
# register writes down. Needs docker and curl. Each check prints one line; the
# exit code is the number that failed.
set -u
IMAGE=${1:?image}
HERE=$(cd "$(dirname "$0")" && pwd); INFRA=$HERE/..
P=sw-smoke-$$; PORT=$((20000 + $$ % 20000)); BAD=0; TMP=$(mktemp -d)
dc() { docker compose -p $P --project-directory "$TMP" -f "$TMP/compose.yml" -f "$TMP/test.yml" "$@"; }
cleanup() { docker rm -f $P-box $P-src > /dev/null 2>&1; docker run --rm -v "$TMP:/t" --entrypoint sh "$IMAGE" -c 'rm -rf /t/data /t/config /t/register'; dc down > /dev/null 2>&1; rm -rf "$TMP"; }
trap cleanup EXIT
is() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: want $2, got $3"; BAD=$((BAD + 1)); fi; }
S=http://127.0.0.1:$PORT; READ=read-$$; SCOPED=scoped-$$
sed "s#titanwest/mantle-edge-guard:[^ ]*#$IMAGE#; s#\['80:80', '443:443'\]#['127.0.0.1:$PORT:80']#; s#container_name: .*#container_name: $P-caddy#" "$HERE/compose.yml" > "$TMP/compose.yml"
# Without CrowdSec itself: its registration restarts the engine during the checks.
printf 'services: { caddy: { extra_hosts: ["api.crowdsec.net:127.0.0.1"] } }\n' > "$TMP/test.yml"
cp "$HERE/Caddyfile" "$HERE/register.ts" "$HERE/register.html" "$TMP/"
printf 'MANTLE_SITE_ADDRESS=:80\nREGISTER_READ_KEY=%s\nREGISTER_SCOPED_KEYS="%s=box-b x=box-a"\n' "$READ" "$SCOPED" > "$TMP/.env"
mkdir "$TMP/register" "$TMP/data" "$TMP/data/crowdsec" "$TMP/country-list"
echo signed > "$TMP/country-list/country-list"
docker run --rm -v "$TMP:/t" --entrypoint sh "$IMAGE" -c 'chown 8421:8421 /t/register /t/data/crowdsec'
dc up -d > /dev/null 2>&1
for _ in $(seq 60); do docker exec $P-caddy guard lapi status > /dev/null 2>&1 && break; sleep 0.5; done

# A list, as CrowdSec's service would have left it in the engine: put there by the
# guard's own pull, from a stand-in.
cat > "$TMP/src.caddy" <<'A'
:3000 {
	header Content-Type application/json
	respond `{"new": [{"duration":"24h","id":1,"origin":"CAPI","scenario":"http:scan","scope":"Ip","type":"ban","value":"203.0.113.5"},{"duration":"24h","id":2,"origin":"lists","scenario":"scanners","scope":"Ip","type":"ban","value":"203.0.113.6"}], "deleted": []}`
}
A
docker run -d --name $P-src --network ${P}_default -v "$TMP/src.caddy:/etc/caddy/Caddyfile:ro" --entrypoint caddy "$IMAGE" run --config /etc/caddy/Caddyfile > /dev/null
sleep 1
docker exec $P-caddy su -s /bin/sh guard -c "MANTLE_EDGE_GUARD_LIST=http://$P-src:3000/ MANTLE_EDGE_GUARD_LIST_KEY=x edge-guard-pull-list" > "$TMP/pull.log" 2>&1
is "secwall has a list" "2 known attackers from the list server" "$(tail -n 1 "$TMP/pull.log")"
KEY=$(docker exec $P-caddy guard bouncers add box-a -o raw); docker exec $P-caddy guard bouncers add box-b -o raw > /dev/null

GW=$(docker network inspect ${P}_default -f '{{(index .IPAM.Config 0).Gateway}}')
docker run -d --name $P-box --network ${P}_default -p 127.0.0.1:$((PORT + 1)):80 -m 512m \
  -v "$INFRA/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$INFRA/caddy/shapes:/etc/caddy/shapes:ro" \
  -e MANTLE_TRUSTED_PROXY_CIDRS="$GW/32" -e MANTLE_EDGE_GUARD=on -e EDGE_GUARD_REPORT_SECONDS=5 \
  -e MANTLE_EDGE_GUARD_LIST=http://$P-caddy/guard-list -e MANTLE_EDGE_GUARD_LIST_KEY="$KEY" "$IMAGE" > /dev/null
get() { curl -s -m 20 -o /dev/null -w '%{http_code}' --path-as-is -H "X-Forwarded-For: $1" "http://127.0.0.1:$((PORT + 1))$2"; }
report() { curl -s -m 20 -o /dev/null -w '%{http_code}' -H "Authorization: $1" --data-binary "$2" "$S/guard-report"; }
register() { curl -s -m 20 -H "Authorization: Bearer $READ" "$S/register/$1"; }
is "a listed address is refused" 403 "$(for _ in $(seq 60); do r=$(get 203.0.113.5 '/x?code=SECRETCODE'); [ "$r" = 403 ] && break; sleep 1; done; echo "$r")"
get 203.0.113.5 '/a%09b"c' > /dev/null
is "an attack is refused" 403 "$(get 192.0.2.4 /vendor/phpunit/phpunit/src/Util/PHP/eval-stdin.php)"
is "a share link is refused to the other listed address" 403 "$(get 203.0.113.6 /s/abcdefghijklmnopqrstuv)"
get 192.0.2.5 / > /dev/null
sleep 11
B=$(register blocks)
has() { case "$B" in *"$1"*) echo yes ;; *) echo no ;; esac; }
is "the register has the listed address, with its list" yes "$(has '"address":"203.0.113.5","reason":"list","lists":"community (')"
is "and the attack" yes "$(has '"address":"192.0.2.4","reason":"attack","lists":"","path":"/vendor/phpunit/')"
is "under the name of the key" yes "$(has '"box":"box-a"')"
is "a listed address is not called a ban of the box" no "$(has '"reason":"ban"')"
is "no query string" no "$(has SECRETCODE)"
is "no secret of a share link" no "$(has abcdefghijklmnopqrstuv)"
is "nothing about a caller who got in" no "$(has 192.0.2.5)"
is "a filter works" 1 "$(register 'blocks?reason=attack&box=box-a&hours=1' | grep -o '"box"' | wc -l | tr -d ' ')"
B=$(register boxes)
is "the box reports" yes "$(has '"box":"box-a","hasKey":true,"mode":"on","listSize":2')"
is "a box that never reported is there" yes "$(has '"box":"box-b","hasKey":true,"mode":null')"
is "guard blocked says it on the box" 1 "$(docker exec $P-box guard blocked | grep -c '192.0.2.4 .* attack ')"
is "a scoped key reads its own box only" '"box":"box-b"' "$(curl -s -H "Authorization: Bearer $SCOPED" "$S/register/boxes" | grep -o '"box":"[^"]*"')"
is "and no block of another box" '[]' "$(curl -s -H "Authorization: Bearer $SCOPED" "$S/register/blocks?box=box-a")"
is "no read key, no answer" 403 "$(curl -s -o /dev/null -w '%{http_code}' "$S/register/boxes")"
is "a box's key does not read" 403 "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: $KEY" "$S/register/blocks")"
is "the page opens" 200 "$(curl -s -o /dev/null -w '%{http_code}' "$S/register")"
is "a report without a key" 403 "$(report '' "$(printf 'box\ton\t2')")"
is "the list still comes with the key" 200 "$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: $KEY" "$S/guard-list")"
is "the country list needs no key" signed "$(curl -s "$S/country-list")"
is "the register cannot write in the engine's folder" 1 "$(dc exec -T register sh -c 'touch /crowdsec/x' > /dev/null 2>&1; echo $?)"
docker rm -f $P-box > /dev/null
docker exec $P-caddy guard bouncers delete box-a > /dev/null 2>&1
is "a deleted key stops at once" 403 "$(report "$KEY" "$(printf 'box\ton\t2')")"
echo "$BAD failed"; exit $BAD
