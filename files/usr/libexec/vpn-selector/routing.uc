import * as fs from 'fs';
import { cursor } from 'uci';

const CONF = '/etc/config', PBR = CONF+'/pbr', INIT = '/etc/init.d/pbr';
const RPC = '/var/run/rpcd', JOURNAL = CONF+'/.vpn-selector-pbr';
const MARKER = 'vpn_selector_restore';

function unknown(message) {
 return {vpn_enabled:null,vpn_available:false,vpn_message:message};
}
const CONFLICT='Настройки PBR изменились. Примените или отмените правки PBR, затем повторите.';
const RECOVERY='Состояние PBR не подтверждено после переключения. Проверьте конфигурацию и журнал PBR в LuCI.';
const NOT_RUNNING='Не удалось подтвердить работу правил PBR. Проверьте состояние службы PBR.';
function run_json(command) {
 let f=fs.popen(command+' 2>/dev/null','r');
 if (!f) return null;
 let raw=f.read('all'), rc=f.close();
 if (rc != 0) return null;
 try { return json(raw); } catch (e) { return null; }
}
function pending_edits() {
 let changes=cursor().changes('pbr');
 if (type(changes)=='object' && length(changes.pbr || [])) return true;
 if (fs.stat(RPC+'/snapshot-files/pbr')) return true;
 for (let dir in fs.lsdir(RPC) || []) {
  if (match(dir,/^uci-[A-Za-z0-9_-]+$/) && fs.stat(RPC+'/'+dir+'/pbr')?.size > 0) return true;
 }
 return false;
}
function target(settings) {
 let raw=settings.routing_interface ?? 'VPN';
 return type(raw)=='string' && match(raw,/^[A-Za-z0-9_][A-Za-z0-9_-]{0,14}$/)
  && index(['wan','wan6','lan','loopback','ignore','tor','wgserver'],lc(raw))<0 ? raw : null;
}
function enabled(value) {
 if (value==null) return true; // PBR's policy default.
 if (type(value)!='string') return null;
 if (value==='1') return true;
 if (value==='0') return false;
 return null;
}
function policy_plan(c, iface) {
 let plan={active:[],paused:[],matched:0,error:null};
 if (!c.load('pbr') || enabled(c.get('pbr','config','enabled') ?? '0')!==true) {
  plan.error='Служба PBR не настроена или отключена.'; return plan;
 }
 c.foreach('pbr','policy',function(s) {
  let record=s[MARKER];
  if (record!=null && (s.interface!==iface || s.enabled!=='0'
    || type(record)!='string' || (record!=='unset' && enabled(record)!==true))) {
   plan.error='Приостановленные правила изменены вручную. Проверьте настройки PBR.';
   return;
  }
  if (s.interface!==iface) return;
  plan.matched++;
  let on=enabled(s.enabled), name=s['.name'];
  if (on==null || !match(name || '',/^[A-Za-z0-9_]+$/)) {
   plan.error='Неподдерживаемое правило PBR. Проверьте настройки PBR.';
   return;
  }
  if (record!=null) push(plan.paused,{name,record});
  else if (on) push(plan.active,{name,record:s.enabled ?? 'unset'});
 });
 if (plan.error) return plan;
 if (!plan.matched) plan.error='В PBR нет правил маршрутизации для выбранного VPN.';
 else if (!length(plan.active) && !length(plan.paused))
  plan.error='Все правила VPN отключены вручную в PBR. Включите нужные правила в PBR.';
 else if (length(plan.active) && length(plan.paused))
  plan.error='Настройки правил VPN изменились во время паузы. Проверьте настройки PBR.';
 return plan;
}
function runtime_matches(iface, on) {
 // PBR 1.2.4 exposes the registered interface's mark in procd, even while
 // its policies are disabled. The live rule check is independent of UCI.
 let data=run_json("ubus -t 3 call service list '{\"name\":\"pbr\"}'")?.pbr?.data;
 if (type(data?.gateways)!='array' || type(data?.errors)!='array' || length(data.errors)) return false;
 let vpn=filter(data.gateways,g=>g?.name===iface);
 if (length(vpn)!=1 || vpn[0]['default'] || type(vpn[0].mark)!='string' || !match(vpn[0].mark,/^0x[0-9a-f]{1,8}$/i))
  return false;
 let nft=run_json('nft -j -t list table inet fw4')?.nftables;
 if (type(nft)!='array') return false;
 let mark=hex(substr(vpn[0].mark,2)), chain_present=false, routed=false;
 function marked_chain(name) {
  let m=match(name || '',/^pbr_mark_0x([0-9a-f]{1,8})$/i);
  return m && hex(m[1])===mark;
 }
 for (let object in nft) {
  if (marked_chain(object.chain?.name)) chain_present=true;
  let rule=object.rule;
  if (!rule || marked_chain(rule.chain) || type(rule.expr)!='array') continue;
  for (let expression in rule.expr)
   if (marked_chain(expression.goto?.target || expression.jump?.target)) routed=true;
 }
 return chain_present && routed===on;
}
function inspect(c,iface) {
 if (!iface) return {error:'Некорректное имя VPN-интерфейса в настройках.'};
 if (c.get('network',iface)!=='interface')
  return {error:'Интерфейс VPN не настроен в OpenWrt.'};
 return policy_plan(c,iface);
}
function service_present() {
 return fs.access(INIT,'x') && fs.lstat(PBR)?.type==='file';
}
function same(path, original) { return fs.lstat(path)?.type==='file' && fs.readfile(path)===original; }
export function vpn_status(settings) {
 try {
  if (!service_present()) return unknown('Переключатель не настроен: требуется работающий PBR.');
  if (fs.lstat(JOURNAL)) return unknown(RECOVERY);
  if (pending_edits()) return unknown(CONFLICT);
  let original=fs.readfile(PBR), network=fs.readfile(CONF+'/network');
  let iface=target(settings), plan=inspect(cursor(),iface);
  if (plan.error) return unknown(plan.error);
  let on=length(plan.active)>0;
  if (!runtime_matches(iface,on)) return unknown(NOT_RUNNING);
  if (fs.lstat(JOURNAL) || pending_edits() || !same(PBR,original) || !same(CONF+'/network',network)) return unknown(CONFLICT);
  return {vpn_enabled:on,vpn_available:true,
   vpn_message:on ? 'Правила маршрутизации через VPN включены.' : 'Правила маршрутизации через VPN приостановлены.'};
 } catch(e) { return unknown(NOT_RUNNING); }
}

function cleanup(dir) {
 for (let file in ['pbr','network','previous','previous-publish','candidate','publish']) fs.unlink(dir+'/'+file);
 fs.unlink(dir+'/delta/pbr');fs.rmdir(dir+'/delta');return fs.rmdir(dir);
}
function apply(iface, on) {
 // PBR reload is synchronous. PBR 1.2.4 can emit a failed apply while
 // returning zero, so verify kernel rules and service errors, not only exit.
 return system(INIT+' reload >/dev/null 2>&1')===0 && runtime_matches(iface,on);
}
export function vpn_set(settings, enable) {
 let result=vpn_status(settings);
 if (!result.vpn_available) return {ok:false,message:result.vpn_message};
 if (result.vpn_enabled===enable) return {ok:true,message:result.vpn_message};
 let iface=target(settings), dir=fs.mkdtemp(CONF+'/.vpn-selector-stage-XXXXXX');
 if (!dir) return {ok:false,message:'Не удалось подготовить безопасное изменение PBR.'};
 let journal=false, published=false, candidate=null, original=null, network=null;
 function stage() {
  original=fs.readfile(PBR);network=fs.readfile(CONF+'/network');
  if (!original || !network || !fs.mkdir(dir+'/delta',0700)
   || !fs.writefile(dir+'/pbr',original) || !fs.writefile(dir+'/network',network)
   || !fs.writefile(dir+'/previous',original))
   return {ok:false,message:'Не удалось сохранить копию правил PBR.'};
  let c=cursor(dir,dir+'/delta',''), p=inspect(c,iface);
  if (p.error) return {ok:false,message:p.error};
  if ((length(p.active)>0)!==result.vpn_enabled) return {ok:false,message:CONFLICT};
  for (let rule in (enable ? p.paused : p.active)) {
   let id=rule.name;
   if (enable) {
    if (!(rule.record==='unset' ? c.delete('pbr',id,'enabled') : c.set('pbr',id,'enabled',rule.record))
     || !c.delete('pbr',id,MARKER)) return {ok:false,message:'Не удалось восстановить правила PBR.'};
   } else if (!c.set('pbr',id,MARKER,rule.record) || !c.set('pbr',id,'enabled','0'))
    return {ok:false,message:'Не удалось приостановить правила PBR.'};
  }
  if (!c.commit('pbr')) return {ok:false,message:'Не удалось сохранить правила PBR.'};
  let staged=cursor(dir,dir+'/delta',''), final=inspect(staged,iface);
  if (final.error || (length(final.active)>0)!==enable)
   return {ok:false,message:'Проверка новых правил PBR не пройдена.'};
  candidate=fs.readfile(dir+'/pbr');
  let publish=dir+'/publish';
  if (!candidate || !fs.writefile(dir+'/candidate',candidate) || !fs.writefile(publish,candidate)
   || !fs.chmod(publish,0600)) return {ok:false,message:'Не удалось подготовить публикацию правил PBR.'};
  if (pending_edits() || !same(PBR,original) || !same(CONF+'/network',network) || fs.lstat(JOURNAL))
   return {ok:false,message:CONFLICT};
  if (!fs.rename(dir,JOURNAL)) return {ok:false,message:'Не удалось создать журнал изменения PBR.'};
  dir=JOURNAL;journal=true;
  if (pending_edits() || !same(PBR,original) || !same(CONF+'/network',network))
   return {ok:false,message:CONFLICT};
  if (!fs.rename(dir+'/publish',PBR)) return {ok:false,message:'Не удалось применить правила PBR.'};
  published=true;
  if (same(PBR,candidate) && same(CONF+'/network',network) && !pending_edits()
   && apply(iface,enable) && same(PBR,candidate) && same(CONF+'/network',network) && !pending_edits()) {
   published=false;
   return {ok:true,message:enable ? 'Правила VPN включены.' : 'Правила VPN приостановлены.'};
  }
 }
 let outcome;
 try { outcome=stage(); }
 catch (e) { outcome={ok:false,message:'Не удалось безопасно изменить правила PBR.'}; }
 if (!published) {
  if (!cleanup(dir) && journal) return {ok:false,message:RECOVERY};
  return outcome;
 }
 // Never overwrite another editor's changes. Keep both versions privately
 // if verification/rollback is inconclusive, and never report a binary state.
 try {
  if (journal && same(PBR,candidate) && same(CONF+'/network',network) && !pending_edits()
   && fs.writefile(dir+'/previous-publish',original) && fs.chmod(dir+'/previous-publish',0600)
   && same(PBR,candidate) && same(CONF+'/network',network) && !pending_edits()
   && fs.rename(dir+'/previous-publish',PBR) && apply(iface,!enable)
   && same(PBR,original) && same(CONF+'/network',network) && !pending_edits()) {
   if (!cleanup(dir)) return {ok:false,message:RECOVERY};
   return {ok:false,message:'PBR не применил изменение. Предыдущие правила восстановлены.'};
  }
 } catch (e) {}
 return {ok:false,message:RECOVERY};
}
