#!/bin/sh
# The pinned SDK is a build host for one architecture-independent OpenWrt APK.
# On macOS choose a personal Docker daemon explicitly; never use the active context by default.
set -eu
repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
image='ghcr.io/openwrt/sdk:mediatek-filogic-25.12.7@sha256:8b5b8f953496f8ff0550b16ba94ac9c9e198617ee9d5016ba88950dd8ebbad57'
usage() { echo "Usage: $0 --sdk /path/to/official-sdk | --docker-context PERSONAL_CONTEXT" >&2; exit 2; }
[ "$#" = 2 ] || usage
[ -n "${APK_SIGNING_KEY:-}" ] && [ -f "$APK_SIGNING_KEY" ] || {
	echo 'Set APK_SIGNING_KEY to an existing PEM path kept outside the repository' >&2
	exit 2
}
key_dir=$(CDPATH= cd -- "$(dirname -- "$APK_SIGNING_KEY")" && pwd)
key=$key_dir/$(basename -- "$APK_SIGNING_KEY")
case "$key" in "$repo"/*) echo 'Keep the private signing key outside the repository' >&2; exit 2;; esac
umask 077
mkdir -p "$repo/out"

case "$1" in
	--sdk)
		sdk=$(CDPATH= cd -- "$2" && pwd)
		exec "$repo/packaging/sdk-build.sh" "$sdk" "$repo" "$key" "$repo/out"
		;;
	--docker-context)
		# Pass only the allowlisted package sources, not .git, out/, or the complete checkout.
		stage=$(mktemp -d)
		trap 'rm -rf "$stage"' EXIT
		"$repo/packaging/stage-source.sh" "$repo" "$stage"
		# SDK runs the build as its unprivileged user. The private key is piped directly.
		# The container writes only into its own filesystem; public files stream out.
		tarfile="$stage/result.tar"
		docker --context "$2" run --rm -i --platform linux/amd64 \
		  --entrypoint /bin/bash \
		  --mount "type=bind,source=$stage/input,target=/inputs,readonly" \
		  "$image" -ec '
			# Prepare the same SDK feeds as a native build, before reading the key.
			cd /builder
			umask 022
			if [ ! -x ./scripts/feeds ]; then ./setup.sh >&2; fi
			./scripts/feeds update -a >&2
			./scripts/feeds install -p luci luci-base >&2
			umask 077
			key=$(mktemp)
			out=$(mktemp -d)
			trap '\''rm -f "$key"; rm -rf "$out"'\'' EXIT
			cat > "$key"
			/inputs/packaging/sdk-build.sh /builder /inputs "$key" "$out" >&2
			tar -C "$out" -cf - .
		  ' <"$key" >"$tarfile"
		tar -C "$repo/out" -xf "$tarfile"
		;;
	*) usage;;
esac
