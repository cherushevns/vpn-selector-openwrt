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
grep -qx 'CONFIG_TARGET_mediatek_filogic=y' .config || { echo 'Unexpected OpenWrt SDK target' >&2; exit 2; }
make package/luci-app-vpn-selector/clean package/luci-app-vpn-selector/compile CONFIG_PACKAGE_luci-app-vpn-selector=m V=s

set -- $(find bin -type f -name 'luci-app-vpn-selector-*.apk')
[ "$#" = 1 ] || { echo "Expected exactly one SDK APK, found $#" >&2; exit 1; }
filename=$(basename "$1")
staging="$stage/signed"
trust="$stage/trust"
mkdir -p "$staging" "$trust"
cp "$1" "$staging/$filename"
openssl pkey -in "$key" -pubout -out "$trust/vpn-selector-signing.pem"
"$apk" adbsign --sign "$key" "$staging/$filename"
"$apk" --keys-dir "$trust" verify "$staging/$filename"
mkdir "$stage/empty"
if "$apk" --keys-dir "$stage/empty" verify "$staging/$filename" >/dev/null 2>&1; then
	echo 'APK unexpectedly verifies without a trusted key' >&2; exit 1
fi
# Ensure only expected router paths and dependencies are in the signed manifest.
"$apk" adbdump "$staging/$filename" > "$stage/manifest"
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
