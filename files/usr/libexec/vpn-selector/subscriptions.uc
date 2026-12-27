import { readfile } from 'fs';
import { sha256 } from 'digest';

// Only these application validation errors may cross the RPC boundary.
const errors = {
 savedInvalid: 'The saved subscription is invalid.',
 activeMissing: 'The active subscription was not found.',
 missing: 'Subscription not found.',
 activeDelete: 'You cannot delete the active subscription.',
 nameLength: 'Enter a name of up to 80 characters.',
 nameInvalid: 'Invalid name.',
 urlInvalid: 'Enter a valid HTTPS URL.',
 urlDuplicate: 'This URL is already saved.',
 limit: 'You can save up to 12 subscriptions.',
 activeChange: 'Switch to another subscription before changing these connection settings.',
 hwid: 'Could not create a device identifier.'
};
export function subscription_error(error, fallback) {
 let text=''+error;
 return index(values(errors),text)>=0 ? text : fallback;
}

const fields = ['url','hwid','user_agent','send_hwid','mode','manual','bootstrap'];
export function valid_url(v) {
 if(type(v)!='string'||length(v)>2048||!match(v,/^https:\/\/[a-zA-Z0-9.-]+(:[0-9]+)?(\/|$)/))return false;
 for(let i=0;i<length(v);i++){let ch=ord(v,i);if(ch<=32||ch==127||ch==34||ch==92)return false;}
 return true;
}
export function subscription_host(url) { return match(url||'',/^https:\/\/([^\/]+)/)?.[1]||''; }
export function normalize_settings(input) {
 let s=type(input)=='object' ? json(sprintf('%J',input)) : {};
 if (!length(s.subscriptions||[]) && !s.url) {
  s.subscriptions=[]; s.active_subscription=''; s.mode='auto'; s.version=2;
  s.user_agent ||= 'vpn-selector/1.0';
  return s;
 }
 if (!length(s.subscriptions||[])) {
  if(!valid_url(s.url))die(errors.savedInvalid);
  s.active_subscription='sub-'+substr(sha256(s.url),0,16);
  s.subscriptions=[{id:s.active_subscription,name:subscription_host(s.url)=='sub.kavkazvpn.ru'?'KavkazVPN':subscription_host(s.url)}];
  s.send_hwid=true;
 }
 let active=filter(s.subscriptions,x=>x.id==s.active_subscription)[0];
 if(!active)die(errors.activeMissing);
 for(let key in fields)active[key]=s[key];
 s.version=2;
 return s;
}
export function select_subscription(input,id) {
 let s=normalize_settings(input), target=filter(s.subscriptions,x=>x.id==id)[0];
 if(!target)die(errors.missing);
 for(let key in fields)s[key]=target[key];
 s.active_subscription=id;
 return s;
}
export function change_subscription(input,job) {
 let s=normalize_settings(input), item=filter(s.subscriptions,x=>x.id==job.id)[0];
 if(job.action=='delete-subscription') {
  if(!item)die(errors.missing);
  if(item.id==s.active_subscription)die(errors.activeDelete);
  s.subscriptions=filter(s.subscriptions,x=>x.id!=item.id);
  return s;
 }
 let name=trim(job.name||'');
 if(!length(name)||length(name)>160)die(errors.nameLength);
 for(let i=0;i<length(name);i++)if(ord(name,i)<32||ord(name,i)==127)die(errors.nameInvalid);
 let url=job.url||(item?.url||'');
 if(!valid_url(url))die(errors.urlInvalid);
 if(length(filter(s.subscriptions,x=>x.url==url&&x.id!=job.id)))die(errors.urlDuplicate);
 if(job.action=='add-subscription') {
  if(length(s.subscriptions)>=12)die(errors.limit);
  item={id:'sub-'+substr(sha256(url),0,16),hwid:s.hwid,user_agent:s.user_agent,mode:'auto',manual:'',bootstrap:''};
  push(s.subscriptions,item);
 } else if(job.action!='edit-subscription'||!item)die(errors.missing);
 if(item.id==s.active_subscription&&(url!=item.url||(job.device=='yes')!=!!item.send_hwid))
  die(errors.activeChange);
 item.name=name;item.url=url;item.send_hwid=job.device=='yes';
 if (item.send_hwid && !item.hwid) {
  item.hwid=trim(readfile('/proc/sys/kernel/random/uuid')||'');
  if (!match(item.hwid,/^[a-f0-9-]{36}$/)) die(errors.hwid);
 }
 if (!s.active_subscription) {
  for(let key in fields)s[key]=item[key];
  s.active_subscription=item.id;
 }
 return s;
}
