import * as fs from 'fs';
import { vpn_status, vpn_set } from './routing.uc';
import { import_errors, parse_subscription, build_config, choose } from './model.uc';
import { normalize_settings, select_subscription, change_subscription, subscription_error, valid_url, subscription_host } from './subscriptions.uc';

const RPC_ERROR = 'Could not complete the operation. Check the VPN status.';
const BASE = '/etc/vpn-selector', RUN = '/tmp/vpn-selector';
function read(path, fallback) { try { return json(fs.readfile(path)); } catch (e) { return fallback; } }
function save(path, value) {
 let temp = path + '.new', data = sprintf('%J\n', value);
 if (fs.writefile(temp, data) !== length(data)) {
  fs.unlink(temp);
  die('Cannot write state');
 }
 fs.chmod(temp, 0600);
 if (!fs.rename(temp, path)) die('Cannot commit state');
}
function quote(v) { return "'" + replace('' + v, /'/g, "'\\''") + "'"; }
function get(command) { let f = fs.popen(command, 'r'); if (!f) return ''; let s=f.read('all'); let rc=f.close(); return rc == 0 ? s : ''; }
function core() {
 const own=RUN+'/xray-core/xray';
 if (fs.stat(BASE+'/xray.json') || !fs.access('/tmp/xray-core/xray','x')) return own;
 return '/tmp/xray-core/xray'; // Legacy active API only. The worker never starts this service.
}
function observations(offset) {
 let raw=get('curl -fsS --max-time 3 http://127.0.0.1:'+(20186+(offset||0))+'/debug/vars 2>/dev/null');
 try { return json(raw).observatory || {}; } catch(e) { return {}; }
}
function api_target(id, offset) {
 if (!match(id || '', /^node-[a-f0-9]{20}$/)) die('Invalid server identifier');
 return system(core()+' api bo --server=127.0.0.1:'+(20185+(offset||0))+' --timeout=3 -b vpn-selector '+quote(id)+' >/dev/null 2>&1') == 0;
}
function current_target() {
 let raw=get(core()+' api bi --server=127.0.0.1:20185 --timeout=3 --json vpn-selector 2>/dev/null');
 try { let b=json(raw).balancer; return b.override?.target || b.principleTarget?.tag?.[0] || b.principle_target?.tag?.[0]; } catch(e) { return null; }
}
function healthy_probe(port) {
 for(let url in ['https://www.gstatic.com/generate_204','https://cp.cloudflare.com/generate_204']) {
  let raw=get('curl -fsS --max-time 8 --connect-timeout 5 --socks5-hostname 127.0.0.1:'+port+' -o /dev/null -w "%{http_code}" '+url+' 2>/dev/null');
  if(raw=='204')return true;
 }
 return false;
}
function settings() { return normalize_settings(read(BASE+'/settings.json', {})); }
function save_settings(s) { save(BASE+'/settings.json',normalize_settings(s)); }
function catalog() { return read(BASE+'/catalog.json', {nodes:[]}); }
function runtime() { return read(RUN+'/runtime.json', {quarantine:{}}); }
function node_exists(c,id) { return length(filter(c.nodes,n=>n.id==id)) > 0; }

function tick(force_probe) {
 let c=catalog(), s=settings(), r=runtime(), now=time(), obs=observations(0);
 if (!length(c.nodes)) return;
 let actual=current_target();
 if (!actual) return;
 r.active=actual; r.quarantine ||= {};
 if (s.mode == 'manual') {
  if (node_exists(c,s.manual) && actual != s.manual && api_target(s.manual,0)) {
   r.active=s.manual; r.last_switch=now; r.reason='manual';
  }
 } else {
  if (force_probe || now-(r.last_probe||0)>=30) {
   r.last_probe=now;
   r.probe_ok=healthy_probe(20172);
   r.failures=r.probe_ok ? 0 : (r.failures||0)+1;
   if (r.failures>=2) r.quarantine[r.active]=now;
  }
  let decision=choose(c.nodes,obs,r,now);
  r.candidate=decision.candidate; r.candidate_count=decision.candidate_count; r.candidate_stamp=decision.candidate_stamp;
  r.health=decision.reason;
  if (decision.target && decision.target!=r.active && api_target(decision.target,0)) {
   r.previous=r.active; r.active=decision.target; r.last_switch=now; r.reason=decision.reason; r.failures=0;
   system('logger -t vpn-selector '+quote('Selected '+r.active+' ('+r.reason+')'));
  }
 }
 if (s.mode=='manual' && (force_probe || now-(r.last_probe||0)>=30)) {
  r.last_probe=now; r.probe_ok=healthy_probe(20172);
 }
 r.updated=now; save(RUN+'/runtime.json',r);
}

function worker_running() {
 return !!fs.stat(RUN+'/worker.lock') && system('flock -n -E 75 '+RUN+'/worker.lock true >/dev/null 2>&1')===75;
}
function status() {
 let s=settings(), c=catalog(), r=runtime(), obs=observations(0), now=time();
 let vpn=vpn_status(s);
 if (vpn.vpn_available && !worker_running()) {
  vpn.vpn_available=false;
  vpn.vpn_message='Start the VPN Selector Manager service to change VPN routing.';
 }
 return {
  vpn_enabled:vpn.vpn_enabled, vpn_available:vpn.vpn_available, vpn_message:vpn.vpn_message,
  mode:s.mode||'auto', manual:s.manual||'', active:r.active||'', updated:r.updated||0,
  probe_ok:r.probe_ok, last_probe:r.last_probe||0, last_switch:r.last_switch||0, reason:r.reason||'',
  health:r.health||'', profiles:c.profiles||0, revision:c.revision||'',
  subscription_host:subscription_host(s.url), active_subscription:s.active_subscription,
  subscriptions:map(s.subscriptions,x=>({id:x.id,name:x.name,host:subscription_host(x.url),active:x.id==s.active_subscription,device:!!x.send_hwid})),
  fetched_at:read(BASE+'/update.json',{}).success||0,
  update:read(RUN+'/update.json',read(BASE+'/update.json',{})),
  busy:!!fs.stat(RUN+'/request.json')||!!fs.stat(RUN+'/job.json'),
  job:read(RUN+'/job-status.json',{}),
  nodes:map(c.nodes,n=>{
   let o=obs[n.id]||{},fresh=now-(o.last_try_time||0)<420;
   return {id:n.id,name:n.name,aliases:n.aliases,protocol:n.protocol,transport:n.transport,security:n.security,
    alive:fresh ? !!o.alive : null,delay:fresh&&o.alive ? o.delay : null,checked:o.last_try_time||0};
  })
 };
}

function queue(args) {
 if (type(args)!='object' || type(args.action)!='string') return {error:'Invalid request.'};
 if (index(['vpn_enable','vpn_disable'],args.action)>=0) {
  for (let key in keys(args)) {
   if (key=='action' || key=='ubus_rpc_session' || (index(['id','url','name','device'],key)>=0 && args[key]==='')) continue;
   return {error:'Invalid VPN switch parameters.'};
  }
  let vpn=vpn_status(settings());
  if (!vpn.vpn_available) return {error:vpn.vpn_message};
 }
 if (!worker_running()) return {error:'The VPN Selector Manager service is not running.'};
 if (fs.stat(RUN+'/request.json') || fs.stat(RUN+'/job.json')) return {error:'Another operation is in progress. Wait for it to finish.'};
 if (index(['refresh','auto','manual','probe','switch-subscription','add-subscription','edit-subscription','delete-subscription','vpn_enable','vpn_disable'],args.action)<0) return {error:'Unknown operation.'};
 if (args.action=='manual'&&!node_exists(catalog(),args.id)) return {error:'The server is not in the subscription.'};
 if(index(['add-subscription','edit-subscription','delete-subscription'],args.action)>=0) {
  try { change_subscription(settings(),args); } catch(e) { return {error:subscription_error(e,RPC_ERROR)}; }
 }
 if(args.action=='switch-subscription') {
  try { select_subscription(settings(),args.id); } catch(e) { return {error:subscription_error(e,RPC_ERROR)}; }
 }
 if(args.action=='refresh'&&args.url)return {error:'Add the new URL as a separate subscription.'};
 if (args.url) {
  if (!valid_url(args.url)) return {error:'Enter a valid HTTPS URL.'};
 }
 save(RUN+'/request.json',{action:args.action,id:args.id||'',url:args.url||'',name:args.name||'',device:args.device||'',created:time()});
 return {ok:true};
}

let command=ARGV[0]||'';
try {
 if (command=='migrate') save_settings(settings());
 else if (command=='sync-candidate') save(RUN+'/candidate-settings.json',normalize_settings(read(RUN+'/candidate-settings.json',{})));
 else if (command=='import') {
  let body=fs.readfile(ARGV[1]), c;
  if (body == null) die('Cannot read subscription');
  try { c=parse_subscription(body); }
  catch (e) {
   // Only exit codes cross into the worker. Never forward provider data to LuCI.
   let reason=''+e;
   if (reason == import_errors.empty) exit(10);
   if (reason == import_errors.servers) exit(11);
   if (reason == import_errors.profiles) exit(12);
   if (reason == import_errors.size) exit(13);
   if (reason == import_errors.format) exit(14);
   exit(15);
  }
  try { save(ARGV[2],c); } catch (e) { exit(16); }
  print(length(c.nodes),'\n');
 } else if (command=='build') {
  let c=read(ARGV[1],null),s=read(ARGV[2],{});
  if (!c || !length(c.nodes)) die('Empty catalog');
  if (s.mode=='manual'&&!node_exists(c,s.manual)) die('Pinned server disappeared; select automatic mode before updating');
  save(ARGV[3],build_config(c,s,int(ARGV[4]||'0')));
 } else if (command=='prepare-fetch') {
  let s=settings(),job=read(RUN+'/job.json',{});
  if(job.action=='switch-subscription')s=select_subscription(s,job.id);
  if (!valid_url(s.url)) die('Invalid subscription URL');
  save(RUN+'/candidate-settings.json',s);
  function curlquote(x) { return '"'+replace(replace(x,/\\/g,'\\\\'),/"/g,'\\"')+'"'; }
  let lines=['url = '+curlquote(s.url), 'user-agent = '+curlquote(s.user_agent)];
  if(s.send_hwid) { push(lines,'header = '+curlquote('x-hwid: '+s.hwid));push(lines,'header = "x-device-model: OpenWrt router"'); }
  fs.writefile(RUN+'/fetch.conf',join('\n',lines)+'\n'); fs.chmod(RUN+'/fetch.conf',0600);
 } else if (command=='preview-check') {
  let c=read(ARGV[1],{nodes:[]}),obs=observations(1000),d=choose(c.nodes,obs,{quarantine:{}},time());
  let s=read(RUN+'/candidate-settings.json',settings()); s.bootstrap=d.target;
  if(s.mode=='manual')d.target=s.manual;
  if (!d.target || !api_target(d.target,1000) || !healthy_probe(21172)) exit(1);
  save(RUN+'/candidate-settings.json',s); print(d.target,'\n');
 } else if (command=='tick') tick(false);
 else if (command=='job') {
  let j=read(RUN+'/job.json',{}),s=settings(),c=catalog(),r=runtime();
  if(index(['add-subscription','edit-subscription','delete-subscription'],j.action)>=0)save_settings(change_subscription(s,j));
  else if (j.action=='probe') tick(true);
  else if(j.action=='manual') {
   if(!node_exists(c,j.id)||!api_target(j.id,0)) die('Cannot select this server');
   s.mode='manual';s.manual=j.id;s.bootstrap=j.id;save_settings(s);
   r.active=j.id;r.last_switch=time();r.reason='manual';r.probe_ok=null;save(RUN+'/runtime.json',r);
  } else if(j.action=='auto') {
   let d=choose(c.nodes,observations(0),{quarantine:r.quarantine||{}},time());
   if(d.target&&api_target(d.target,0)) {
    r.active=d.target;r.last_switch=time();r.reason='automatic';r.failures=0;
    r.candidate=null;r.candidate_count=0;r.candidate_stamp=0;
    s.bootstrap=d.target;save(RUN+'/runtime.json',r);
   }
   s.mode='auto';save_settings(s);tick(true);
  }
  else die('Unknown job');
 } else if (command=='vpn-job') {
  let j=read(RUN+'/job.json',{});
  if (index(['vpn_enable','vpn_disable'],j.action)<0) die('Unknown VPN action');
  let result=vpn_set(settings(),j.action=='vpn_enable');
  save(RUN+'/job-status.json',{ok:result.ok,message:result.message,time:time()});
 } else if (command=='result') {
  save(RUN+'/job-status.json',{ok:ARGV[1]=='ok',message:ARGV[2]||'',time:time()});
 } else if (command=='update-result') {
  let old=read(BASE+'/update.json',{}); let data={attempt:time(),success:ARGV[1]=='ok'?time():(old.success||0),ok:ARGV[1]=='ok',message:ARGV[2]||''};
  save(RUN+'/update.json',data); if(data.ok)save(BASE+'/update.json',data);
 } else if (command=='rpc') {
  let input=fs.stdin.read('all'); if(length(input)>8192)die('Request too large');
  let args=json(input||'{}'); print(sprintf('%J\n',ARGV[1]=='status'?status():queue(args)));
 } else die('Unknown command');
} catch(e) {
 if(command=='rpc') print(sprintf('%J\n',{error:RPC_ERROR}));
 else { fs.stderr.write('vpn-selector: '+e+'\n'); exit(1); }
}
