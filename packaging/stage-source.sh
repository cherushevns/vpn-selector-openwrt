#!/bin/sh
# Single explicit allowlist; no live settings or old service scripts.
set -eu
umask 022
repo=$1
input=$2/input
install -d -m 755 "$input"
chmod 755 "$2" "$input"
for f in \
	packaging/openwrt/Makefile packaging/openwrt/xray-bootstrap packaging/openwrt/xray-platform \
	packaging/openwrt/po/ui.ru.po packaging/openwrt/po/errors.ru.po packaging/openwrt/po/menu.ru.po \
	packaging/openwrt/init.d/vpn-selector-manager packaging/openwrt/init.d/vpn-selector-xray \
	packaging/sdk-build.sh packaging/stage-source.sh \
	files/usr/libexec/vpn-selector/worker \
	files/usr/libexec/vpn-selector/extract-core.uc files/usr/libexec/vpn-selector/manager.uc \
	files/usr/libexec/vpn-selector/model.uc files/usr/libexec/vpn-selector/subscriptions.uc \
	files/usr/libexec/vpn-selector/routing.uc \
	files/usr/libexec/rpcd/luci.vpn-selector \
	files/usr/share/luci/menu.d/luci-app-vpn-selector.json \
	files/usr/share/rpcd/acl.d/luci-app-vpn-selector.json \
	files/www/luci-static/resources/view/vpn-selector/overview.js \
	files/www/luci-static/resources/view/vpn-selector/error-text.js \
	files/www/luci-static/resources/view/vpn-selector/overview.css
do
	[ ! -L "$repo/$f" ] || { echo "Refusing link: $f" >&2; exit 1; }
	install -d -m 755 "$input/$(dirname "$f")"
	mode=644
	[ ! -x "$repo/$f" ] || mode=755
	install -m "$mode" "$repo/$f" "$input/$f"
done
