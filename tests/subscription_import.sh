#!/bin/sh
# Exercise the installed OpenWrt parser and a private copy of the worker.
# All settings are fixtures. No subscription requests or service changes.
set -eu
umask 077
lib=/usr/libexec/vpn-selector
tmp=$(mktemp -d /tmp/vs-import.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
mkdir base run
cp "$lib"/*.uc .
sed -i "s|/etc/vpn-selector|$tmp/base|g; s|/tmp/vpn-selector|$tmp/run|g" manager.uc
grep -qF "BASE = '$tmp/base', RUN = '$tmp/run'" manager.uc
manager() { ucode ./manager.uc "$@"; }
servers() {
 jq -nc --argjson n "$1" '
  [range(0;$n) | {tag:("server-"+tostring),protocol:"trojan",
    settings:{servers:[{address:"fixture.invalid",port:(10000+.),password:"test"}]}}] as $nodes |
  [{remarks:"first",outbounds:$nodes},{remarks:"alias",outbounds:[$nodes[0]]}]' > body
}
printf '%s\n' '{"url":"https://fixture.invalid/list","user_agent":"test","mode":"auto"}' > base/settings.json
for n in 192 193 512; do
 servers "$n"
 [ "$(manager import body catalog)" = "$n" ]
 jq -e --argjson n "$n" '(.nodes|length)==$n and ([.nodes[].id]|unique|length)==$n and
  any(.nodes[]; .aliases==["first","alias"])' catalog >/dev/null
done
manager build catalog base/settings.json preview.json 1000
jq -e '(.outbounds|length)==513' preview.json >/dev/null
if [ -x /tmp/vpn-selector/xray-core/xray ]; then
 /tmp/vpn-selector/xray-core/xray run -test -config "$tmp/preview.json"
fi
cp catalog base/catalog.json
# Run only refresh(), with fake curl and no access to the real runtime or Xray.
sed -e "s|^BASE=.*|BASE=$tmp/base|" -e "s|^RUN=.*|RUN=$tmp/run|" \
    -e "s|^LIB=.*|LIB=$tmp|" -e "s|/tmp/xray-core|$tmp/legacy|" \
    -e "s|^XRAY_SERVICE=.*|XRAY_SERVICE=$tmp/unused|" \
    -e '/^if .*BASE.*transaction/,$d' "$lib/worker" > check
cat >>check <<'EOF'
curl() {
 [ "$curl_rc" = 0 ] || return "$curl_rc"
 cp body "$RUN/body.json"
}
refresh
EOF
check_error() {
 printf '{"action":"refresh"}\n' > run/job.json
 rm -f run/update.json run/job-status.json
 if curl_rc=${2:-0} sh ./check; then echo 'Unexpected success' >&2; exit 1; fi
 for file in run/update.json run/job-status.json; do
  jq -e --arg needle "$1" '.ok==false and (.message|contains($needle)) and
    (.message|contains("fixture")|not)' "$file" >/dev/null
 done
 cmp catalog base/catalog.json
 [ ! -e run/body.json ] && [ ! -e run/fetch.conf ] || exit 1
}
servers 513
check_error '512 unique servers'
jq -nc '[range(257)|{outbounds:[]}]' > body
check_error '256 profiles'
echo '{"outbounds":[{"protocol":"freedom"}]}' > body
check_error 'no supported servers'
echo 'fixture-secret' > body
check_error 'Expected Xray JSON'
echo '{"outbounds":[{"protocol":"trojan","fixture-secret":true}]}' > body
check_error 'invalid or unsupported'
check_error '8 MiB' 63
check_error 'unavailable' 28
dd if=/dev/zero of=body bs=1024 count=8193 2>/dev/null
check_error '8 MiB'
servers 1
mkdir run/candidate-catalog.json.new
check_error 'Could not save'
echo 'Subscription limits, duplicates, worker errors and catalog preservation passed'
