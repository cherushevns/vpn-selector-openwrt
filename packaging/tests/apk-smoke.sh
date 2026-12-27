#!/bin/sh
# Run only inside a throwaway OpenWrt 25.12.7 rootfs with network access
# and official feeds configured. This test installs and removes a package.
set -eu
[ "${VPN_SELECTOR_DISPOSABLE_ROOT:-}" = yes ] || {
	echo 'Run only in a disposable OpenWrt rootfs (VPN_SELECTOR_DISPOSABLE_ROOT=yes)' >&2
	exit 2
}
pkg=$1
key=$2
upgrade=${3-}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
network_sums() {
	for path in /etc/config/network /etc/config/firewall /etc/config/dhcp /etc/config/pbr /etc/config/sing-box; do
		[ ! -f "$path" ] || sha256sum "$path"
	done
}
network_sums > "$work/before"
[ ! -e /etc/init.d/vpn-selector-manager ]
[ ! -e /etc/init.d/vpn-selector-xray ]
[ ! -e /etc/apk/keys/vpn-selector-signing.pem ]
if apk verify "$pkg"; then echo 'APK unexpectedly accepted without project key' >&2; exit 1; fi
cp "$key" /etc/apk/keys/vpn-selector-signing.pem
apk verify "$pkg"
apk update
# initramfs is deliberately temporary; this allows local packages but does not bypass signing.
apk --force-non-repository add "$pkg"
apk info --installed luci-app-vpn-selector
[ "$(readlink /etc/init.d/vpn-selector-xray)" = /usr/libexec/vpn-selector/init/vpn-selector-xray ]
[ "$(readlink /etc/init.d/vpn-selector-manager)" = /usr/libexec/vpn-selector/init/vpn-selector-manager ]
[ -z "$(find /etc/rc.d -name '*vpn-selector*' -print)" ]
[ ! -e /tmp/vpn-selector/xray-core ]
[ ! -e /etc/vpn-selector/settings.json ]
[ ! -e /etc/xray/config.json ]
[ -f /www/luci-static/resources/view/vpn-selector/overview.css ]
[ -f /www/luci-static/resources/view/vpn-selector/overview.js ]
check_localization() {
	[ -f /www/luci-static/resources/view/vpn-selector/error-text.js ]
	for catalog in ui errors menu; do
		test -s "/usr/lib/lua/luci/i18n/vpn-selector-$catalog.ru.lmo"
	done
	ucode -e "
		import { load_catalog, change_catalog, translate } from 'luci.core';
		load_catalog('ru', '/usr/lib/lua/luci/i18n');
		change_catalog('ru');
		assert(translate('VPN Servers') == 'VPN-селектор');
	"
}
# If an upgrade follows, the starting package can predate localization.
if [ -z "$upgrade" ]; then check_localization; fi
/usr/libexec/rpcd/luci.vpn-selector list | jq -e 'has("status") and has("action")'
printf '{}' | /usr/libexec/rpcd/luci.vpn-selector call status | jq -es 'length == 1 and (.[0] | type == "object" and (has("error")|not))'
network_sums > "$work/after"
cmp "$work/before" "$work/after"
mkdir -p -m 700 /etc/vpn-selector
printf '%s\n' '{"fixture":true}' >/etc/vpn-selector/settings.json
/etc/init.d/vpn-selector-manager enable
/etc/init.d/vpn-selector-manager start
/etc/init.d/vpn-selector-manager running
/etc/init.d/vpn-selector-xray enable
[ ! -e /tmp/vpn-selector/xray-core ]
if [ -n "$upgrade" ]; then
	apk verify "$upgrade"
	apk --force-non-repository add "$upgrade"
	check_localization
	/etc/init.d/vpn-selector-manager enabled
	/etc/init.d/vpn-selector-manager running
	/etc/init.d/vpn-selector-xray enabled
	grep -qF '{"fixture":true}' /etc/vpn-selector/settings.json
fi
apk list -I luci-app-vpn-selector | grep -q ' noarch '
/usr/libexec/vpn-selector/xray-bootstrap --platform
if [ "${VPN_SELECTOR_TEST_XRAY:-}" = yes ]; then
	/usr/libexec/vpn-selector/xray-bootstrap --prepare
	/tmp/vpn-selector/xray-core/xray version | grep -q '^Xray 26\.10\.31 '
fi
apk del luci-app-vpn-selector
[ -z "$(find /etc/rc.d -name '*vpn-selector*' -print)" ]
[ ! -L /etc/init.d/vpn-selector-manager ]
[ ! -L /etc/init.d/vpn-selector-xray ]
[ ! -f /www/luci-static/resources/view/vpn-selector/overview.js ]
[ ! -f /www/luci-static/resources/view/vpn-selector/error-text.js ]
for catalog in ui errors menu; do
	[ ! -e "/usr/lib/lua/luci/i18n/vpn-selector-$catalog.ru.lmo" ]
done
grep -qF '{"fixture":true}' /etc/vpn-selector/settings.json
network_sums > "$work/after"
cmp "$work/before" "$work/after"
echo 'APK signature, dependency resolution, clean LuCI install, uninstall, and retained settings passed'
