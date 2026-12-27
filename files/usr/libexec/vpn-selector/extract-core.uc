import * as fs from 'fs';

// Only called on a pinned, SHA-256-verified archive. Keep the two-argument
// form for the original standalone AArch64 bootstrapper.
const member = ARGV[2] ?? 'xray';
const expected = ARGV[3] == null ? 32637052 : int(ARGV[3]);
if ((member != 'xray' && member != 'xray_softfloat') || !(expected > 0 && expected <= 41943040))
 die('Invalid core specification');

const zip = fs.open(ARGV[0], 'r');
if (!zip || !zip.seek(0, 2)) die('Cannot open archive');
const total = zip.tell();
function read_at(offset, size) {
 if (offset < 0 || size < 1 || offset + size > total || !zip.seek(offset))
  die('Invalid ZIP offset');
 let data = zip.read(size);
 if (data == null || length(data) != size) die('Truncated ZIP');
 return data;
}
function u16(data, p) { return ord(data, p) + (ord(data, p+1) << 8); }
function u32(data, p) { return u16(data, p) + u16(data, p+2) * 65536; }

let tail = read_at(max(0, total - 65557), min(total, 65557));
let end = length(tail) - 22;
while (end >= 0 && substr(tail, end, 4) != 'PK\x05\x06') end--;
if (end < 0) die('ZIP directory not found');
let pos = u32(tail, end+16), count = u16(tail, end+10);
let entry = null;
for (let i = 0; i < count; i++) {
 let hdr = read_at(pos, 46);
 if (substr(hdr, 0, 4) != 'PK\x01\x02') die('Invalid ZIP directory');
 let n = u16(hdr, 28);
 if (n == length(member) && read_at(pos+46, n) == member) {
  entry = hdr;
  break;
 }
 pos += 46 + n + u16(hdr, 30) + u16(hdr, 32);
}
if (!entry) die('Core missing');
if (u16(entry, 10) != 8 || (u16(entry, 8) & 1) || u32(entry, 24) != expected)
 die('Unexpected core entry');
let size = u32(entry, 20), start = u32(entry, 42);
let hdr = read_at(start, 30);
if (substr(hdr, 0, 4) != 'PK\x03\x04' || u16(hdr, 26) != length(member) ||
    read_at(start+30, length(member)) != member) die('Invalid local header');
let payload = start + 30 + u16(hdr, 26) + u16(hdr, 28);
if (!size || payload + size > pos) die('Invalid core bounds');

// Wrap the ZIP deflate stream for BusyBox gzip. Never copy the whole archive
// into the ucode heap, particularly on MIPS where it contains two binaries.
const out = fs.open(ARGV[1], 'w');
function emit(data) {
 if (!out || out.write(data) != length(data)) die('Cannot write gzip');
}
emit('\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\x03');
for (let offset = 0; offset < size; offset += 65536)
 emit(read_at(payload + offset, min(65536, size - offset)));
emit(substr(entry, 16, 4) + substr(entry, 24, 4));
if (!out.flush()) die('Cannot flush gzip');
out.close();
zip.close();
