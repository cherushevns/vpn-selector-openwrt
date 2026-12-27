'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const platform = path.join(__dirname, '../packaging/openwrt/xray-platform');

const targets = {
 'arm64-v8a': ['aarch64_generic', 'aarch64_cortex-a53', 'aarch64_cortex-a72', 'aarch64_cortex-a76'],
 '64': ['x86_64'],
 '32': ['i386_pentium4'],
 'arm32-v7a': ['arm_cortex-a5_vfpv4', 'arm_cortex-a7_neon-vfpv4', 'arm_cortex-a7_vfpv4',
  'arm_cortex-a8_vfpv3', 'arm_cortex-a9_neon', 'arm_cortex-a9_vfpv3-d16', 'arm_cortex-a15_neon-vfpv4'],
 'arm32-v6': ['arm_arm1176jzf-s_vfp'],
 'arm32-v5': ['arm_arm926ej-s', 'arm_xscale', 'arm_cortex-a7', 'arm_cortex-a9'],
 mips32: ['mips_24kc', 'mips_mips32'],
 mips32le: ['mipsel_24kc', 'mipsel_24kc_24kf', 'mipsel_74kc', 'mipsel_mips32'],
 riscv64: ['riscv64_generic'],
 loong64: ['loongarch64_generic']
};

function resolve(arch) {
 const result = spawnSync(platform, [arch], { encoding: 'utf8' });
 assert.equal(result.status, 0, arch + ': ' + result.stderr);
 return result.stdout.trim().split(/\s+/);
}

test('OpenWrt package ABI selects the release asset, member and exact integrity pins', () => {
 const seen = new Set();
 for (const [asset, arches] of Object.entries(targets)) {
  const spec = resolve(arches[0]);
  for (const arch of arches) {
   assert.ok(!seen.has(arch), arch);
   seen.add(arch);
   assert.deepEqual(resolve(arch), spec);
  }
  assert.equal(spec.length, 6);
  const [suffix, member, archiveSize, size, zipHash, hash] = spec;
  assert.equal(suffix, asset);
  assert.equal(member, asset.startsWith('mips32') ? 'xray_softfloat' : 'xray');
  assert.ok(+archiveSize > 0 && +archiveSize <= 32 * 1024 * 1024);
  assert.ok(+size > 0 && +size <= 40 * 1024 * 1024);
  for (const value of [zipHash, hash]) assert.match(value, /^[0-9a-f]{64}$/);
 }
 assert.equal(seen.size, 26);
});

test('reject unsupported, ambiguous and malformed architecture values', () => {
 for (const arch of ['mips', 'mips64_mips64r2', 'mips64_octeonplus', 'mips64el_mips64r2',
  'arm', 'armeb_xscale', 'arm_fa526', 'i386_pentium-mmx',
  'powerpc_464fp', 'powerpc_8548', 'powerpc64_e5500', 'aarch64_unknown', '', '../64', 'x86_64 extra']) {
  const r = spawnSync(platform, [arch], { encoding: 'utf8' });
  assert.equal(r.status, 1, arch);
  assert.equal(r.stdout, '');
 }
});

const release = process.env.XRAY_RELEASE_DIR;
test('official Xray ZIPs match all pinned members, lengths and SHA-256 values',
 { skip: !release && 'Set XRAY_RELEASE_DIR to a local copy of the Linux ZIPs' }, () => {
 const digest = data => createHash('sha256').update(data).digest('hex');
 for (const [asset, arches] of Object.entries(targets)) {
  const [, member, archiveSize, size, zipHash, hash] = resolve(arches[0]);
  const file = path.resolve(release, 'Xray-linux-' + asset + '.zip');
  const buf = readFileSync(file);
  assert.equal(buf.length, +archiveSize, asset);
  assert.equal(digest(buf), zipHash, asset);
  const result = spawnSync('unzip', ['-p', file, member], { maxBuffer: +size + 1024 });
  assert.equal(result.status, 0, asset);
  assert.equal(result.stdout.length, +size, asset);
  assert.equal(digest(result.stdout), hash, asset);
 }
});
