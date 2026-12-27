#!/bin/sh
# Run only in a disposable, unprivileged container, with the checkout read-only:
# docker run --rm -v "$PWD:/fixture:ro" openwrt/rootfs:aarch64_generic-25.12.7 \
#   sh -c 'apk add ucode-mod-digest jq flock && sh /fixture/tests/rpc_vpn.sh'
set -eu
[ -f /.dockerenv ] && [ -f /fixture/files/usr/libexec/rpcd/luci.vpn-selector ] || exit 99
[ ! -e /etc/vpn-selector ] && [ ! -e /etc/config/pbr ] || exit 99
mkdir -p /usr/libexec/vpn-selector /usr/libexec/rpcd /fixture-bin
cp /fixture/files/usr/libexec/vpn-selector/*.uc /usr/libexec/vpn-selector
cp /fixture/files/usr/libexec/vpn-selector/worker /usr/libexec/vpn-selector
cp /fixture/files/usr/libexec/rpcd/luci.vpn-selector /usr/libexec/rpcd
chmod +x /usr/libexec/rpcd/luci.vpn-selector
export PATH="/fixture-bin:$PATH"
RUN=/tmp/vpn-selector
BASE=/etc/vpn-selector
RPC=/usr/libexec/rpcd/luci.vpn-selector
trap 'rc=$?; [ "$rc" = 0 ] || { printf "Fixture failed\n"; cat "$RUN/fixture-worker.log" "$RUN/job.log" 2>/dev/null || true; }; if [ -n "${pid:-}" ]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi' EXIT
status() { "$RPC" call status </dev/null; }
action() { printf '%s\n' "$1" | "$RPC" call action; }
assert() { printf '%s\n' "$1" | jq -e "$2" >/dev/null || { printf 'Assertion %s failed: %s\n' "$2" "$1" >&2; exit 1; }; }
await_job() {
 for i in $(seq 1 25); do
  state=$(status)
  if printf '%s' "$state" | jq -e '.busy == false and (.job | has("ok"))' >/dev/null; then
   printf '%s\n' "$state"; return
  fi
  sleep 1
 done
 printf 'Worker timeout: %s\n' "$state" >&2
 return 1
}
cat > /fixture-bin/curl <<'SH'
#!/bin/sh
case "$*" in
 *'--config '*) printf 'fetch\n' >> /tmp/fixture-fetch; exit 22;;
 *'/debug/vars'*) printf '{"observatory":{}}';;
 *'--socks5-hostname'*) printf '204';;
 *) exit 99;;
esac
SH
chmod +x /fixture-bin/curl
assert "$("$RPC" list)" 'has("status") and has("action")'
assert "$(status)" '.vpn_enabled == null and (.vpn_available | not) and (.subscriptions == []) and (.nodes == []) and .vpn_message == "The VPN switch is not configured. PBR must be running."'
assert "$(action '{"action":"vpn_enable"}')" '.error == "The VPN switch is not configured. PBR must be running."'
assert "$(action '{"action":"vpn_disable","url":"https://malformed.example/"}')" '.error == "Invalid VPN switch parameters."'
assert "$(action '{"action":["vpn_disable"]}')" '.error == "Invalid request."'
sh /usr/libexec/vpn-selector/worker > "$RUN/fixture-worker.log" 2>&1 &
pid=$!
sleep 1
[ ! -e /tmp/fixture-fetch ]
assert "$(action '{"action":"add-subscription","name":"","url":"https://unit-test.invalid/SECRET"}')" '.error == "Enter a name of up to 80 characters."'
assert "$(action '{"action":"add-subscription","name":"Fixture","url":"http://unit-test.invalid/SECRET"}')" '.error == "Enter a valid HTTPS URL."'
assert "$(action '{')" '.error == "Could not complete the operation. Check the VPN status."'
assert "$(action '{"action":"add-subscription","name":"Fixture","url":"https://unit-test.invalid/SECRET","device":"no"}')" '.ok == true'
state=$(await_job)
assert "$state" '(.subscriptions | length) == 1 and .subscriptions[0].active and .subscriptions[0].host == "unit-test.invalid"'
case "$state" in *SECRET*) exit 1;; esac
[ ! -e /tmp/xray-core ] && [ ! -e "$RUN/xray-core" ]
# Stop automatic fixture fetch retries without changing the configured subscription.
printf '{"attempt":%s,"ok":true}\n' "$(date +%s)" > "$RUN/update.json"

cat > /etc/config/network <<'UCI'
config interface 'VPN'
 option proto 'none'
 option device 'tun0'
config interface 'wan'
 option proto 'dhcp'
UCI
cat > /etc/config/pbr <<'UCI'
config pbr 'config'
 option enabled '1'
 list supported_interface 'VPN'
config policy 'direct'
 option interface 'wan'
 option src_addr '192.0.2.70'
config dns_policy 'localdns'
 option dest_dns '192.0.2.1'
 option src_addr '192.0.2.71'
config policy 'preoff'
 option enabled '0'
 option interface 'VPN'
 option dest_addr 'never.example'
config policy 'normal'
 option interface 'VPN'
 option enabled '1'
 list dest_addr 'scope.example'
 list dest_addr 'scope2.example'
 option src_addr '192.0.2.42'
UCI
for i in $(seq 1 16); do
 cat >> /etc/config/pbr <<UCI
config policy
 option interface 'VPN'
 option src_addr '192.0.2.$((i+80))'
 option dest_addr 'fixture-$i.example'
UCI
done
mkdir -p /var/run/rpcd
cat > /fixture-bin/ubus <<'SH'
#!/bin/sh
case "$*" in
 *'service list'*)
  printf '%s\n' '{"pbr":{"data":{"gateways":[{"name":"VPN","mark":"0x020000","device_ipv4":"tun0","default":false},{"name":"wan","mark":"0x010000","default":true}],"errors":[]}}}';;
 *) exit 99;;
esac
SH
cat > /fixture-bin/nft <<'SH'
#!/bin/sh
[ "$*" = '-j -t list table inet fw4' ] || exit 99
if [ -e /tmp/fixture-active ]; then
 printf '%s\n' '{"nftables":[{"chain":{"name":"pbr_mark_0x020000"}},{"chain":{"name":"pbr_mark_0x010000"}},{"rule":{"chain":"pbr_prerouting","expr":[{"goto":{"target":"pbr_mark_0x020000"}}]}},{"rule":{"chain":"pbr_prerouting","expr":[{"goto":{"target":"pbr_mark_0x010000"}}]}}]}'
else
 printf '%s\n' '{"nftables":[{"chain":{"name":"pbr_mark_0x020000"}},{"chain":{"name":"pbr_mark_0x010000"}},{"rule":{"chain":"pbr_prerouting","expr":[{"goto":{"target":"pbr_mark_0x010000"}}]}}]}'
fi
SH
cat > /etc/init.d/pbr <<'SH'
#!/bin/sh
[ "$*" = reload ] || exit 99
printf 'reload\n' >> /tmp/fixture-reloads
if [ -e /tmp/fixture-fail-once ]; then
 rm /tmp/fixture-fail-once
 exit 0 # PBR may return success despite no change to the live rules.
fi
if [ -e /tmp/fixture-edit ]; then
 rm /tmp/fixture-edit
 uci set pbr.direct.src_addr=192.0.2.199
 uci commit pbr
fi
if [ "$(uci -q get pbr.normal.enabled)" = 1 ]; then touch /tmp/fixture-active
else rm -f /tmp/fixture-active; fi
SH
chmod +x /fixture-bin/ubus /fixture-bin/nft /etc/init.d/pbr
touch /tmp/fixture-active
uci show pbr > /tmp/fixture-baseline
assert "$(status)" '.vpn_enabled == true and .vpn_available'
# Ignore unrelated text while refusing changes staged in both cli and LuCI.
uci set pbr.direct.src_addr=192.0.2.198
assert "$(action '{"action":"vpn_disable"}')" 'has("error")'
uci revert pbr
mkdir /var/run/rpcd/uci-fixture
printf 'fixture\n' > /var/run/rpcd/uci-fixture/pbr
assert "$(status)" '.vpn_enabled == null and (.vpn_available | not)'
rm -r /var/run/rpcd/uci-fixture
assert "$(action '{"action":"vpn_disable","id":"wan"}')" 'has("error")'

assert "$(action '{"action":"vpn_disable"}')" '.ok == true'
assert "$(await_job)" '.job.ok and .vpn_enabled == false and .vpn_available'
[ "$(uci show pbr | grep -c vpn_selector_restore)" = 17 ]
[ "$(uci get pbr.preoff.enabled)" = 0 ]
[ "$(uci get pbr.direct.src_addr)" = 192.0.2.70 ]
[ "$(uci get pbr.localdns.dest_dns)" = 192.0.2.1 ]
[ "$(uci get pbr.normal.src_addr)" = 192.0.2.42 ]
[ "$(uci get pbr.normal.dest_addr)" = 'scope.example scope2.example' ]
assert "$(action '{"action":"vpn_disable"}')" '.ok == true'
assert "$(await_job)" '.job.ok and .vpn_enabled == false'
[ "$(wc -l < /tmp/fixture-reloads)" = 1 ]

assert "$(action '{"action":"vpn_enable"}')" '.ok == true'
assert "$(await_job)" '.job.ok and .vpn_enabled == true'
uci show pbr > /tmp/fixture-reenabled
cmp /tmp/fixture-baseline /tmp/fixture-reenabled
[ "$(wc -l < /tmp/fixture-reloads)" = 2 ]

cp /etc/config/pbr /tmp/fixture-before-failure
touch /tmp/fixture-fail-once
assert "$(action '{"action":"vpn_disable"}')" '.ok == true'
assert "$(await_job)" '(.job.ok | not) and .vpn_enabled == true'
cmp /tmp/fixture-before-failure /etc/config/pbr
[ "$(wc -l < /tmp/fixture-reloads)" = 4 ]
touch /tmp/fixture-edit
assert "$(action '{"action":"vpn_disable"}')" '.ok == true'
assert "$(await_job)" '(.job.ok | not) and .vpn_enabled == null and (.vpn_available | not)'
[ "$(uci get pbr.direct.src_addr)" = 192.0.2.199 ]
[ -s /etc/config/.vpn-selector-pbr/previous ]
[ -s /etc/config/.vpn-selector-pbr/candidate ]
[ "$(wc -l < /tmp/fixture-reloads)" = 5 ]
printf 'OpenWrt RPC fixture passed: clean install, 17-policy pause/restore, idempotency, protected edits, rollback\n'
