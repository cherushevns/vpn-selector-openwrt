import { sha256 } from 'digest';

export function canonical(v) {
 if (type(v) == 'object') {
  let a = []; for (let k in sort(keys(v))) push(a, sprintf('%J:%s', k, canonical(v[k])));
  return '{' + join(',', a) + '}';
 }
 if (type(v) == 'array') return '[' + join(',', map(v, canonical)) + ']';
 return sprintf('%J', v);
}

const max_servers = 512;
export const import_errors = {
 size: 'Subscription exceeds 8 MiB',
 format: 'Expected an Xray JSON subscription',
 profiles: 'Subscription exceeds 256 profiles',
 servers: 'Subscription exceeds ' + max_servers + ' unique servers',
 empty: 'No usable servers'
};

export function parse_subscription(body) {
 if (length(body) > 8388608) die(import_errors.size);
 let profiles;
 try { profiles = json(body); } catch (e) { die(import_errors.format); }
 if (type(profiles) == 'object' && type(profiles.outbounds) == 'array') profiles = [profiles];
 if (type(profiles) != 'array') die(import_errors.format);
 if (length(profiles) > 256) die(import_errors.profiles);
 let nodes = [], seen = {}, skipped = 0;
 for (let profile in profiles) {
  if (type(profile) != 'object' || type(profile.outbounds) != 'array') die(import_errors.format);
  let label = trim(profile.remarks || profile.name || 'VPN');
  if (type(label) != 'string' || length(label) > 400) die('Invalid profile name');
  let proxies = filter(profile.outbounds, o => index(['vless', 'vmess', 'trojan', 'shadowsocks', 'hysteria'], o.protocol) >= 0);
  for (let original in proxies) {
   let o = json(sprintf('%J', original));
   let old_tag = o.tag || 'proxy'; delete o.tag;
   // Import connection data only. Subscription DNS, routes and listeners never reach the router.
   for (let key in keys(o)) if (index(['protocol', 'settings', 'streamSettings', 'mux'], key) < 0) die('Unsupported outbound field');
   let stream = o.streamSettings || {};
   if (stream.sockopt?.dialerProxy || o.proxySettings || o.sendThrough) die('Chained outbounds require explicit support');
   if (index(['tcp', 'raw', 'ws', 'xhttp', 'splithttp', 'grpc', 'httpupgrade', 'hysteria'], stream.network || 'tcp') < 0) die('Unsupported transport');
   for (let sec in ['tlsSettings', 'realitySettings']) {
    let s = stream[sec] || {};
    if (s.keyLog || s.masterKeyLog || s.certificates) die('Local certificate/key files are not accepted');
   }
   let endpoint = o.settings?.vnext?.[0] || o.settings?.servers?.[0] || o.settings || {};
   if (!endpoint.address || !endpoint.port || endpoint.address == '0.0.0.0' || endpoint.port == 1 || endpoint.address == '127.0.0.1') { skipped++; continue; }
   if (type(endpoint.address) != 'string' || length(endpoint.address) > 253 || int(endpoint.port) < 1 || int(endpoint.port) > 65535) die('Invalid server endpoint');
   let id = 'node-' + substr(sha256(canonical(o)), 0, 20);
   let name = label + (length(proxies) > 1 ? ' · ' + old_tag : '');
   if (seen[id] != null) {
    let n = nodes[seen[id]]; if (index(n.aliases, label) < 0) push(n.aliases, label);
    if (length(proxies) == 1) n.name = label;
    continue;
   }
   // Count only new connections, even when aliases follow the last allowed server.
   if (length(nodes) >= max_servers) die(import_errors.servers);
   seen[id] = length(nodes); o.tag = id;
   push(nodes, { id, name, aliases: [label], protocol: o.protocol, transport: stream.network || 'tcp', security: stream.security || 'none', outbound: o });
  }
 }
 if (!length(nodes)) die(import_errors.empty);
 nodes = sort(nodes, (a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
 return { version: 1, profiles: length(profiles), skipped, revision: sha256(canonical(nodes)), nodes };
}

export function build_config(catalog, settings, offset) {
 let ids = map(catalog.nodes, n => n.id);
 let preferred = settings.mode == 'manual' ? settings.manual : settings.bootstrap;
 if (index(ids, preferred) < 0) preferred = ids[0];
 return {
  log: { loglevel: 'error', access: 'none' },
  inbounds: [
   { tag: 'local-socks', listen: '127.0.0.1', port: 20172 + offset, protocol: 'socks', settings: { auth: 'noauth', udp: true, ip: '127.0.0.1' } },
   { tag: 'selector-api', listen: '127.0.0.1', port: 20185 + offset, protocol: 'dokodemo-door', settings: { address: '127.0.0.1' } }
  ],
  api: { tag: 'selector-api', services: ['RoutingService'] },
  metrics: { tag: 'selector-metrics', listen: '127.0.0.1:' + (20186 + offset) },
  outbounds: [ ...map(catalog.nodes, n => n.outbound), { tag: 'unavailable', protocol: 'blackhole' } ],
  routing: {
   domainStrategy: 'AsIs',
   rules: [
    { type: 'field', inboundTag: ['selector-api'], outboundTag: 'selector-api' },
    { type: 'field', inboundTag: ['local-socks'], balancerTag: 'vpn-selector' }
   ],
   // The worker overrides this single startup target without restarting Xray.
   balancers: [{ tag: 'vpn-selector', selector: [preferred], strategy: { type: 'random' }, fallbackTag: 'unavailable' }]
  },
  observatory: { subjectSelector: ['node-'], probeUrl: 'https://www.gstatic.com/generate_204', probeInterval: '180s', enableConcurrency: true }
 };
}

export function choose(nodes, observations, runtime, now) {
 let alive = [];
 for (let n in nodes) {
  let o = observations[n.id];
  if (o?.alive && o.delay > 0 && o.delay < 15000 && now - o.last_try_time < 420 && o.last_try_time > (runtime.quarantine?.[n.id] || 0))
   push(alive, { id: n.id, delay: o.delay, stamp: o.last_try_time });
 }
 alive = sort(alive, (a,b) => a.delay - b.delay);
 if (!length(alive)) return { target: runtime.active, reason: 'no_healthy' };
 let best = alive[0], current = filter(alive, n => n.id == runtime.active)[0];
 if (!current) return { target: best.id, reason: 'failover' };
 if (best.id == current.id || now - (runtime.last_switch || 0) < 180 || best.delay > current.delay * 0.8 || current.delay - best.delay < 30)
  return { target: current.id, reason: 'stable' };
 let count = runtime.candidate == best.id ? (runtime.candidate_count || 0) : 0;
 if (runtime.candidate_stamp != best.stamp) count++;
 return { target: count >= 2 ? best.id : current.id, reason: count >= 2 ? 'faster' : 'confirming', candidate: best.id, candidate_count: count, candidate_stamp: best.stamp };
}
