#!/bin/sh
# Execute one iteration of the worker with a fixed clock, temporary paths,
# and a mocked manager. No root, services, router, or network required.
set -eu
repo=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
tmp=$(mktemp -d /tmp/vsr-interval.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
base="$tmp/settings"
run="$tmp/run"
mkdir "$base" "$run" "$tmp/bin"
uid=$(id -u)

# Redirect all runtime paths and bypass only the wrapper's root check and
# repeat loop. The scheduler, pending-job checks, and refresh call are real.
sed -e "s|/etc/vpn-selector|$base|g" \
    -e "s|/tmp/vpn-selector|$run|g" \
    -e "s|/tmp/xray-core|$tmp/legacy-core|g" \
    -e "s|/etc/init.d/vpn-selector-xray|$tmp/unused-service|g" \
    -e "s|\\[ \"\\\$(id -u)\" = 0 \\]|[ \"\\\$(id -u)\" = $uid ]|" \
    -e 's/^ sleep 3$/ exit 0/' \
    "$repo/files/usr/libexec/vpn-selector/worker" > "$tmp/worker"

cat > "$tmp/bin/ucode" <<'SH'
#!/bin/sh
printf '%s\n' "$2" >> "$TEST_LOG"
# Never let the fixture proceed beyond prepare-fetch.
[ "$2" != prepare-fetch ]
SH
cat > "$tmp/bin/date" <<'SH'
#!/bin/sh
[ "$*" = '+%s' ] || exit 1
printf '%s\n' "$TEST_NOW"
SH
cat > "$tmp/bin/flock" <<'SH'
#!/bin/sh
[ "$*" = '-n 9' ]
SH
cat > "$tmp/bin/curl" <<'SH'
#!/bin/sh
printf 'unexpected curl\n' >> "$TEST_LOG"
exit 1
SH
chmod +x "$tmp/bin/"*
export PATH="$tmp/bin:$PATH" TEST_LOG="$tmp/log"
printf '{"url":"https://active.example.invalid/list","active_subscription":"sub-fixture"}\n' > "$base/settings.json"

check() {
 label=$1 now=$2 expected=$3
 : > "$TEST_LOG"
 TEST_NOW="$now" sh "$tmp/worker"
 actual=$(grep -c '^prepare-fetch$' "$TEST_LOG" || :)
 if [ "$actual" != "$expected" ] || grep -q '^unexpected curl$' "$TEST_LOG"; then
  printf '%s: expected %s refresh attempt(s), got %s\n' "$label" "$expected" "$actual" >&2
  exit 1
 fi
}
printf '{"attempt":20000,"ok":true}\n' > "$base/update.json"
check '1 second before 30 minutes' 21799 0
check 'exactly 30 minutes' 21800 1

printf '{"attempt":20000,"success":10000,"ok":false}\n' > "$run/update.json"
check '1 second before 15-minute retry' 20899 0
check 'exactly 15-minute retry' 20900 1

rm -f "$base/settings.json"
check 'no active subscription' 25000 0
printf 'VPN Selector refresh scheduler: 5 checks passed\n'
