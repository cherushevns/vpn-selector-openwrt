#!/bin/sh
# Runs only on the Linux/x86_64 SDK host. Output directory contains public files only.
set -eu
umask 077
sdk=$1
repo=$2
key=$3
out=$4
[ "$(uname -s)/$(uname -m)" = Linux/x86_64 ] || {
	echo 'The official SDK requires a Linux/x86_64 host or linux/amd64 container' >&2
	exit 2
}
[ -x "$sdk/staging_dir/host/bin/apk" ] || { echo 'Missing host apk from the official OpenWrt SDK' >&2; exit 2; }
apk="$sdk/staging_dir/host/bin/apk"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
"$repo/packaging/stage-source.sh" "$repo" "$stage"
pkg="$sdk/package/luci-app-vpn-selector"
[ ! -L "$pkg" ] || exit 1
mkdir -p "$pkg"
cp -R "$stage/input/packaging/openwrt/." "$pkg/"
cp -R "$stage/input/files" "$pkg/"

cd "$sdk"
# SDK archive's official build configuration and dependency feeds remain authoritative.
# Local Lua/LuCI data has no binary build-time dependencies.
make defconfig CONFIG_PACKAGE_luci-app-vpn-selector=m
grep -qx 'CONFIG_USE_APK=y' .config || { echo 'Not an OpenWrt APK SDK' >&2; exit 2; }
# Scripts, static resources and LuCI catalogs can be packaged with any 25.12.7 SDK.
# 25.12's BuildPackage calls mkpkg without a key. Feed the key into that
# official invocation itself so the APK is signed at creation, not "trusted"
# after ingesting an unsigned file with checks disabled.
pack_rules=include/package-pack.mk
cp "$pack_rules" "$stage/package-pack.mk"
restore_sdk_rule() {
	cp "$stage/package-pack.mk" "$sdk/include/package-pack.mk"
	rm -rf "$stage"
}
trap restore_sdk_rule EXIT
awk '
  index($0, "/bin/apk mkpkg") {
    n++
    sub(/mkpkg /, "mkpkg --sign-key \"$(VPN_SELECTOR_SIGN_KEY)\" ")
  }
  { print }
  END { if (n != 1) exit 2 }
' "$stage/package-pack.mk" > "$pack_rules"
export VPN_SELECTOR_SIGN_KEY="$key"
make package/luci-app-vpn-selector/clean package/luci-app-vpn-selector/compile CONFIG_PACKAGE_luci-app-vpn-selector=m V=s

set -- $(find bin -type f -name 'luci-app-vpn-selector-*.apk')
[ "$#" = 1 ] || { echo "Expected exactly one SDK APK, found $#" >&2; exit 1; }
filename=$(basename "$1")
staging="$stage/signed"
trust="$stage/trust"
mkdir -p "$staging" "$trust"
cp "$1" "$staging/$filename"
openssl pkey -in "$key" -pubout -out "$trust/vpn-selector-signing.pem"
"$apk" --keys-dir "$trust" verify "$staging/$filename"
mkdir "$stage/empty"
if "$apk" --keys-dir "$stage/empty" verify "$staging/$filename" >/dev/null 2>&1; then
	echo 'APK unexpectedly verifies without a trusted key' >&2; exit 1
fi
# Ensure only expected router paths and dependencies are in the signed manifest.
"$apk" --keys-dir "$trust" adbdump "$staging/$filename" > "$stage/manifest"
grep -Eq '^[[:space:]]*arch: noarch$' "$stage/manifest" || { echo 'Expected a noarch APK' >&2; exit 1; }
grep -q 'name: xray-platform$' "$stage/manifest" || { echo 'Missing platform table' >&2; exit 1; }
for dep in luci-base rpcd ucode ucode-mod-fs ucode-mod-digest ucode-mod-uci curl ca-bundle jq flock; do
	grep -Eq "(^|[[:blank:]])$dep([,[:blank:]]|$)" "$stage/manifest" || {
		echo "Missing runtime dependency in APK: $dep" >&2
		exit 1
	}
done
mkdir -p "$out"
install -m 644 "$staging/$filename" "$out/$filename"
install -m 644 "$trust/vpn-selector-signing.pem" "$out/"
(cd "$stage/input" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum) > "$out/SOURCES.sha256"
(cd "$out" && sha256sum "$filename" vpn-selector-signing.pem > SHA256SUMS)
