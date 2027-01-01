# VPN Selector for OpenWrt

VPN Selector is a LuCI app that imports Xray JSON subscriptions over HTTPS, monitors server health, and lets you select a server manually or automatically. It ships without subscriptions, device identifiers, routes, PBR policies, or DNS settings. Installing the package does not start the VPN or change network settings.

## Router compatibility

**Use one signed APK for all supported OpenWrt 25.12.7 targets.** Version 1.0.6 is a `noarch` package. LuCI and the manager run as scripts. The first configured start selects the appropriate Linux [Xray release](https://github.com/XTLS/Xray-core/releases/tag/v26.10.31) using the OpenWrt userspace ABI. The package requires APK and does not support OpenWrt 24.10 (`opkg`).

Before installing, run `grep '^DISTRIB_ARCH=' /etc/openwrt_release` on your router. Compare that value with the table below. `uname -m` alone cannot distinguish the two MIPS byte orders.

| CPU family | OpenWrt package architectures | Xray Linux asset |
| --- | --- | --- |
| ARM64 | `aarch64_generic`, `aarch64_cortex-a53`, `aarch64_cortex-a72`, `aarch64_cortex-a76` | `arm64-v8a` |
| ARMv7 with VFP | `arm_cortex-a5_vfpv4`, `arm_cortex-a7_neon-vfpv4`, `arm_cortex-a7_vfpv4`, `arm_cortex-a8_vfpv3`, `arm_cortex-a9_neon`, `arm_cortex-a9_vfpv3-d16`, `arm_cortex-a15_neon-vfpv4` | `arm32-v7a` |
| ARMv6 with VFP | `arm_arm1176jzf-s_vfp` | `arm32-v6` |
| ARMv5 and ARM without guaranteed VFP | `arm_arm926ej-s`, `arm_xscale`, `arm_cortex-a7`, `arm_cortex-a9` | `arm32-v5` |
| x86-64 | `x86_64` | `64` |
| x86 with SSE2 | `i386_pentium4` | `32` |
| MIPS32 big-endian | `mips_24kc`, `mips_mips32` | `mips32`, softfloat |
| MIPS32 little-endian | `mipsel_24kc`, `mipsel_24kc_24kf`, `mipsel_74kc`, `mipsel_mips32` | `mips32le`, softfloat |
| RISC-V 64 | `riscv64_generic` | `riscv64` |
| LoongArch 64 | `loongarch64_generic` | `loong64` |

After installation, run `/usr/libexec/vpn-selector/xray-bootstrap --platform` to see the selected archive and executable without starting the VPN or downloading Xray. APK can install a `noarch` package on an unsupported router. The [platform selector](packaging/openwrt/xray-platform) rejects unlisted architectures before downloading or running a core.

Version 1.0.6 supports the same 26 OpenWrt package architectures as 1.0.5. We tested fresh installs, Xray startup checks and uninstall on OpenWrt 25.12.7 under QEMU for ARM64 and x86-64. We also tested the upgrade from 1.0.4 on ARM64. For 1.0.5 we ran the full installation tests on ARMv7, x86 with SSE2, MIPS32 and MIPS32 little-endian as well. For the other CPU families we checked the pinned executables and a sample configuration under emulation. These checks do not cover every physical router or VPN provider.

MIPS64 is excluded. The upstream 64-bit binaries failed to start on both QEMU Malta OpenWrt images. The 32-bit softfloat binaries are for MIPS32 systems only.

## Interface language

Starting with 1.0.4, VPN Selector follows LuCI’s effective language. Select Russian under **System → System → Language and Style** for the Russian interface, including status and error messages. If LuCI does not offer Russian, install its Russian language pack (`luci-i18n-base-ru`) from the repositories for your firmware. The selector uses English for all other LuCI languages. Reload the page after changing the language.

## Supported subscription formats

Enter an **HTTPS subscription URL that returns native Xray JSON**. The response can be a single profile with an `outbounds` array or a JSON array of profiles, each with its own `outbounds` array. The selector imports proxy connection settings, not the provider's DNS, routing rules, or listeners. Responses are limited to 8 MiB, 256 profiles, and 512 unique usable servers. Repeated entries for the same connection count once. If a limit is exceeded, LuCI identifies the limit and keeps the previous list in full. Large lists need more RAM during Xray validation and health checks.

| | Accepted by the importer |
| --- | --- |
| Outbound protocols | **VLESS, VMess, Trojan, Shadowsocks, Hysteria** (Xray protocol name `hysteria`) |
| Transports | `tcp`, `raw`, `ws`, `xhttp`, `splithttp`, `grpc`, `httpupgrade`, `hysteria` |
| Provider device ID | Optional. Enable it in LuCI only if your provider requires device registration. |

The protocol and transport lists are not a guarantee that every combination works. The imported configuration must also pass Xray validation and the connectivity check. Chained outbounds and custom certificate/key-log settings are not accepted.

**Not supported:** Base64-encoded subscription lists, plain-text lists of share links, individual share links such as `vless://`, `vmess://`, `trojan://`, or `ss://`, Clash/Mihomo YAML, and sing-box JSON. If your provider offers several export formats, choose **Xray JSON**.

## Install on a fresh router

1. Download `luci-app-vpn-selector-1.0.6-r1.apk`, `vpn-selector-signing.pem`, and `SHA256SUMS` from [GitHub Releases](https://github.com/cherushevns/vpn-selector-openwrt/releases). Verify the SHA-256 fingerprint of the PEM file against a trusted source, such as a previously saved publisher fingerprint. A checksum downloaded alongside the key does not establish trust in it. This is the project's key, not an OpenWrt key.
2. Copy the three files to the router's `/tmp`. Replace the username and address below as needed:

   ```sh
   scp -O luci-app-vpn-selector-1.0.6-r1.apk vpn-selector-signing.pem SHA256SUMS root@ROUTER:/tmp/
   ```

3. In an SSH session on the router:

   ```sh
   cd /tmp
   sha256sum -c SHA256SUMS &&
     cp vpn-selector-signing.pem /etc/apk/keys/vpn-selector-signing.pem &&
     chmod 644 /etc/apk/keys/vpn-selector-signing.pem &&
     apk verify ./luci-app-vpn-selector-1.0.6-r1.apk &&
     apk update &&
     apk add ./luci-app-vpn-selector-1.0.6-r1.apk
   ```

4. Enable and start the services on the router:

   ```sh
   /etc/init.d/vpn-selector-xray enable && /etc/init.d/vpn-selector-manager enable && /etc/init.d/vpn-selector-manager start
   ```

   Open **LuCI → Services → VPN Servers** (named **VPN-селектор** in Russian) and add your subscription URL. The first successful import starts a local SOCKS5 proxy on `127.0.0.1:20172`. The external Xray binary is not downloaded until a subscription is configured. If the LuCI menu does not appear, refresh the page or sign in again.

Local ports `20172` (SOCKS), `20185` (API), `20186` (metrics), and the preflight ports `21172`, `21185`, and `21186` must be free. Do not expose them to the LAN or WAN.

Xray **v26.10.31** is downloaded to RAM under `/tmp`. The bootstrapper checks the pinned SHA-256 of both the archive and the extracted executable. It reads the compressed data in 64 KiB chunks and removes the ZIP before decompression. Depending on the CPU, the archive is about 15–25 MB and the binary is about 31–35 MB. Allow at least 55 MiB free in `/tmp` for a fresh extraction, plus RAM for Xray, the manager, your subscriptions and any configuration checks. Check `df -h /tmp` and `free` first. Small routers can run out of memory even with a supported CPU. GitHub access is required again after a reboot. The package leaves a separately installed `xray` package alone.

<a name="как-работает-перевыбор-конфигурации"></a>

## How automatic failover works

In automatic mode the selector looks for a replacement **only within the active subscription**. It does not switch subscriptions or wait for the next refresh.

1. **Check each server.** Xray runs an HTTPS probe roughly every 3 minutes. A server is eligible if the probe succeeded less than 7 minutes ago and measured a latency greater than zero and below 15 seconds. A temporarily excluded server needs a fresh successful probe to become eligible again.
2. **Check the active connection.** About every 30 seconds the manager sends an HTTPS request through the active SOCKS proxy. An HTTP 204 response from either of two probe endpoints counts as success. After two consecutive failures, the manager temporarily excludes the active server until Xray records a fresh measurement. It can switch sooner if Xray already reports the server as down or its last measurement is stale.
3. **Choose a replacement.** The selector picks the eligible server with the lowest measured latency. If the active server is unavailable, the switch does not wait for the cooldown. If it is healthy, a faster candidate must beat it by at least 20% and 30 ms in two distinct measurements, and at least 3 minutes must have passed since the previous switch.
4. **Apply the change.** The manager updates the target through Xray's API without restarting Xray. Existing connections are not guaranteed to move to the new server. If no eligible replacement exists, the selector keeps the current selection and reports that no healthy servers are available. It does not switch to another subscription or fall back to a direct internet connection inside SOCKS.

In **manual mode**, checks continue, but the pinned server does not change automatically even if it fails. Switch back to **Auto** to allow automatic failover.

<a name="обновление-списка-серверов"></a>

## Subscription refresh

The manager reloads the server list for the **active subscription only**, roughly every 30 minutes. On failure it retries after 15 minutes. A server disappears from the list only after a new response that no longer contains it has been imported and validated. If the subscription cannot be fetched or validated, the previous list stays in use. A failed health check alone does not remove a server from the subscription.

If the provider removes a server pinned in manual mode, the manager keeps the previous configuration and shows a refresh error in LuCI. Select a server still offered by the provider or return to **Auto** to allow the new list to take effect.

## Optional: route client traffic with PBR

The APK provides a SOCKS5 proxy. It does not redirect client traffic on its own. To use the selector with router policies, configure **client → PBR → sing-box TUN → VPN Selector SOCKS5** separately.

- In [sing-box](https://sing-box.sagernet.org/configuration/), configure a TUN inbound and a SOCKS5 outbound to `127.0.0.1:20172` using version `5`. Leave global interception off (`auto_route: false`). Run `sing-box check -c /path/to/config.json` before starting it. Set up TUN and firewall rules for your network.
- Create a logical OpenWrt interface for the TUN device and add it to the supported interfaces in [PBR 1.2.4](https://docs.mossdef.org/pbr/1.2.4/). If needed, install `sing-box`, `kmod-tun`, `pbr`, and `luci-app-pbr` from the official repositories for your firmware. Before using the toggle, check that the interface and PBR are running and that at least one enabled policy points to the interface. Start with one test client and verify IPv4, IPv6, and DNS.
- By default the VPN routing toggle affects only PBR policies for the logical interface named `VPN`. For a different name, set the `routing_interface` string in `/etc/vpn-selector/settings.json`. Back up the file and temporarily stop the manager before editing it. The app does not create PBR policies; it pauses or resumes them only when requested. It does not configure DNS, AdGuard, or the default route.
- Resume policies before editing their sources or destinations. Otherwise the toggle restores the enabled state of the edited policy, not its previous sources or destinations. Changing an interface or a policy's enabled state can block toggling. If the app cannot determine a safe outcome, it keeps recovery data in `/etc/config/.vpn-selector-pbr/` instead of overwriting concurrent changes.

## Upgrade, migrate, or uninstall

For an upgrade from 1.0.4 or 1.0.5, keep the trusted project key already on the router. Back up `/etc/vpn-selector/` privately. Copy the new APK and `SHA256SUMS` to `/tmp`. The update restarts enabled selector services and may briefly interrupt VPN connections.

```sh
cd /tmp
pkg=luci-app-vpn-selector-1.0.6-r1.apk
grep -F "  $pkg" SHA256SUMS | sha256sum -c - &&
  apk verify "./$pkg" &&
  apk add "./$pkg" &&
  /usr/libexec/vpn-selector/xray-bootstrap --platform
```

- **Upgrade:** Use a signed APK. **Version 1.0.3 introduced a new project signing key.** The SHA-256 fingerprint of `vpn-selector-signing.pem` is `50831fd3659d30cc81e939676b9f8922d13431ea43f60d582bacd3c1dee26701`. If upgrading from 1.0.2 or earlier, verify the new fingerprint, add the new key to the APK trust store, and verify the package signature before upgrading. Leave OpenWrt's own keys alone. You can remove the old project key after verifying the upgrade. Settings and subscriptions in `/etc/vpn-selector/` are preserved. The APK stops its own running services before replacing its files and starts only services that were previously enabled. After an OpenWrt firmware upgrade, separately check that the APK, signing key, and autostart links are still present. Keep configuration backups private: they contain secrets.
- **Migrate from the legacy scripts:** If `/etc/init.d/vpn-selector` and `/etc/init.d/xray` from an earlier manual deployment are running, schedule a maintenance window. Some ucode and LuCI files use the same paths. Privately back up the old scripts, code, and settings. Stop and disable only the services belonging to the old selector, then install the APK and start the new services. The APK does not stop or replace a separate Xray or sing-box installation. The new Xray instance builds its configuration from the selector catalog and settings; it does not migrate `/etc/xray/config.json` or change PBR. After testing SOCKS, verify the existing sing-box/PBR path. To roll back, stop the new services and restore the old files from the private backup.
- **Uninstall:** If PBR policies or clients use this SOCKS proxy, move them to the intended route before running `apk del luci-app-vpn-selector`. The package stops and removes its own services. sing-box, a separate Xray installation, PBR, and subscription settings remain. Remove `/etc/vpn-selector/` and the project's public key separately only when you no longer need the saved settings or future upgrades.

## Build from source

Use an official [OpenWrt 25.12.7 SDK](https://downloads.openwrt.org/releases/25.12.7/targets/) on Linux/x86_64 or a separate personal Docker Engine. The Docker wrapper pins the mediatek/filogic SDK as a build environment. The resulting APK works across all architectures in the table. On an ARM Mac, the image runs as `linux/amd64` with emulation enabled. Do not use a work Docker context. The SDK needs the matching LuCI feed available to build the host tool `po2lmo` (`luci-base/host`).

For a native build, verify the OpenWrt `sha256sums` GPG signature and the SDK archive's checksum. From the extracted SDK directory, prepare its configured feeds:

```sh
./scripts/feeds update -a
./scripts/feeds install -p luci luci-base
```

The Docker wrapper prepares these feeds in its disposable container and pins the official image by digest. Create the signing key once, outside the repository, and keep it private:

```sh
mkdir -m 700 ~/.vpn-selector-signing
(umask 077; openssl ecparam -name prime256v1 -genkey -noout -out ~/.vpn-selector-signing/key.pem)
export APK_SIGNING_KEY="$HOME/.vpn-selector-signing/key.pem"
./packaging/build-apk.sh --sdk /absolute/path/to/verified-openwrt-sdk
# Or: ./packaging/build-apk.sh --docker-context PERSONAL_CONTEXT
```

The `out/` directory contains the APK, the **public** PEM, `SHA256SUMS`, and `SOURCES.sha256`. Never publish the private key or `/etc/vpn-selector/`. For a new upgrade release, increment the package version or release in `packaging/openwrt/Makefile`.

### Testing the release

Run `node --test tests/*.test.js` and `sh tests/rpc_refresh_interval.sh`. To verify every pinned archive and executable, set `XRAY_RELEASE_DIR` to a directory with the original Linux ZIPs from the Xray release and install `unzip`. Set `LUCI_BOOTSTRAP_DIR` to the LuCI Bootstrap CSS directory for full theme coverage.

On a disposable OpenWrt instance with the package installed, run `sh tests/subscription_import.sh` to test the parser and the worker’s error handling with local fixtures. If the Xray core is already cached, the test also validates a configuration with 512 servers.

The [APK smoke test](packaging/tests/apk-smoke.sh) installs and removes packages. Run it **only on a disposable OpenWrt instance** with official feeds and network access. Set `VPN_SELECTOR_DISPOSABLE_ROOT=yes` and `VPN_SELECTOR_TEST_XRAY=yes`, then pass the APK and public key paths to the script. Supply a newer APK as a third argument to check an upgrade.
