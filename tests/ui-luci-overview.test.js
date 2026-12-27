'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');

const files = path.resolve(__dirname, '../files');
const resources = path.join(files, 'www/luci-static/resources');
const menu = JSON.parse(fs.readFileSync(path.join(files, 'usr/share/luci/menu.d/luci-app-vpn-selector.json')));
const view = menu['admin/services/vpn-selector'].action.path;
const source = fs.readFileSync(path.join(resources, 'view', view + '.js'), 'utf8');
const chrome = process.env.CHROMIUM_BIN || [
 '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
 '/usr/bin/chromium',
 '/usr/bin/google-chrome'
].find((candidate) => fs.existsSync(candidate));

// Point LUCI_BOOTSTRAP_DIR at unmodified cascade.css/mobile.css from
// https://github.com/openwrt/luci/tree/openwrt-25.12/themes/luci-theme-bootstrap/htdocs/luci-static/bootstrap
// to run the full theme. The offline fallback preserves the page chrome
// collision that prompted the regression check without bundling LuCI CSS.
const bootstrapDir = process.env.LUCI_BOOTSTRAP_DIR;
const bootstrapCollision = `
 :root { color-scheme: light; --background-color-high: #fff; --text-color-high: #404040; }
 :root[data-darkmode="true"] { color-scheme: dark; --background-color-high: #222; --text-color-high: #bfbfbf; }
 body { margin: 0; padding: 5px; background: var(--background-color-high); color: var(--text-color-high); font: 13px/18px sans-serif; }
 .container { width: 100%; max-width: 1180px; margin-inline: auto; }
 header { position: sticky; top: 0; z-index: 800; margin: -5px -5px 15px; background: linear-gradient(#333, #222); }
 header p { line-height: 40px; }
`;

async function exercise(source, resources, mobile, dark, realBootstrap) {
 // This fixture uses real browser DOM/CSS and in-memory stand-ins for LuCI's
 // module loader, rpcd, modal/notification helpers, and polling timer.
 function E(tag, attrs, content) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
   if (typeof value === 'function') node.addEventListener(key, value);
   else if (value != null) node.setAttribute(key, value === true ? '' : value);
  }
  if (content != null) node.append(...(Array.isArray(content) ? content : [content]));
  return node;
 }
 const status = {
  vpn_enabled: true, vpn_available: true, vpn_message: '',
  busy: false, mode: 'auto', active: 'fi', probe_ok: true, profiles: 3,
  nodes: [
   { id: 'fi', name: 'Финляндия <img src=placeholder>', aliases: ['Финляндия', 'Helsinki'], protocol: 'vless', transport: 'tcp', security: 'tls',
    alive: true, delay: 48, checked: 1 },
   { id: 'de', name: 'Германия', aliases: [], protocol: 'trojan', transport: 'ws', security: 'tls', alive: false, delay: null, checked: 1 },
   { id: 'jp', name: 'Япония', aliases: [], protocol: 'vless', transport: 'tcp', security: 'tls', alive: null, delay: null, checked: 0 }
  ],
  subscriptions: [
   { id: 'a', name: 'Первая', host: 'a.invalid', active: true, device: false },
   { id: 'b', name: 'Вторая', host: 'b.invalid', active: false, device: true }
  ],
  job: { time: 1, ok: true }, update: { ok: true }
 };
 let failStatus = false, failAction = false, deferred, release, interval, permission = true;
 const notifications = [], calls = [];
 const rpc = {
  declare(definition) {
   check(definition.object === 'luci.vpn-selector', 'RPC object');
   if (definition.method === 'status') return () => failStatus ?
    Promise.reject(new Error('offline test')) : Promise.resolve(structuredClone(status));
   check(definition.method === 'action' && definition.params.join(',') === 'action,id,url,name,device', 'RPC method and parameters');
   return (...args) => {
    calls.push(args);
    if (failAction) return Promise.resolve({ error: 'Ошибка из RPC' });
    if (deferred) return new Promise((resolve) => { release = resolve; status.busy = true; });
    return Promise.resolve({ ok: true });
   };
  }
 };
 const ui = {
  showModal(title, parts) { document.body.append(E('div', { id: 'fixture-modal' }, [E('h4', {}, title), ...parts])); },
  hideModal() { document.querySelector('#fixture-modal').remove(); },
  addNotification(_target, child) { notifications.push(child.textContent); }
 };
 const L = {
  resource: (asset) => resources + '/' + asset,
  url: (route) => '/cgi-bin/luci/' + route,
  hasViewPermission: () => permission
 };
 const view = new Function('E', 'view', 'rpc', 'poll', 'ui', 'L', source)(
  E, { extend: (def) => def }, rpc,
  { add(fn, period) { interval = fn; check(period === 5, 'Polling cadence'); } }, ui, L
 );
 const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
 const find = (selector) => document.querySelector(selector);
 const target = (key) => find('[data-vs-focus="' + key + '"]');
 const text = (selector) => find(selector).textContent;
 const click = (key) => target(key).click();
 const last = () => calls[calls.length - 1];
 const expectCall = async (key, action, id = '') => {
  click(key);
  await tick();
  check(last()[0] === action && last()[1] === id, 'Action ' + action);
 };
 function check(value, step) {
  if (!value) throw new Error(step);
 }
 find('#view').append(view.render(await view.load()));
 const css = find('.vpn-selector link[rel="stylesheet"]');
 if (!css.sheet) await new Promise((resolve, reject) => {
  css.addEventListener('load', resolve, { once: true });
  css.addEventListener('error', () => reject(new Error('Stylesheet failed to load')), { once: true });
 });
 const rect = (selector) => find(selector).getBoundingClientRect();
 const style = (selector) => getComputedStyle(find(selector));
 const subscriptions = '[aria-labelledby="vs-subscriptions-title"]';
 const header = '.vs-header', panel = '.vs-selected', servers = '.vs-server-panel';
 check(style('.vs-power').borderRadius === '50%', 'Packaged stylesheet loaded');
 check(style('.vs-top').gridTemplateColumns.split(' ').length === (mobile ? 1 : 2), 'Responsive layout');
 check(rect('.vs-power').width >= 44 && rect('.vs-power').width <= 76, 'Main tap target stays large without oversized spacing');
 check(!mobile || window.innerWidth === 390, '390 px mobile viewport');
 check(!mobile || !realBootstrap || matchMedia('(max-device-width: 854px)').matches, 'Native mobile theme applies');
 check(document.documentElement.scrollWidth <= window.innerWidth, 'No horizontal overflow');
 check(find('.vs-header a').getAttribute('href') === '/cgi-bin/luci/admin/services/pbr', 'PBR link');
 check(style('body > header').position === 'sticky', 'Fixture includes the global Bootstrap header rule');
 check(style(header).position === 'static' && style(header).backgroundImage === 'none', 'VPN title does not get the router navbar');
 check(style('.vpn-selector').backgroundColor === 'rgba(0, 0, 0, 0)', 'No second page background');
 check(style(panel).backgroundColor === style('body').backgroundColor, 'Panels follow the active LuCI surface');
 check(style(':root').colorScheme === (dark ? 'dark' : 'light'), 'Explicit LuCI color scheme');
 check(parseFloat(style(header + ' h2').fontSize) <= 24, 'LuCI title scale');
 check(rect(header).left - rect('#view').left >= 8 && rect(panel + ' h3').left - rect(panel).left >= 12, 'Page and card insets');
 check(rect('.vs-top').top - rect(header).bottom >= 8 && rect('.vs-top').top - rect(header).bottom <= 16, 'Compact header spacing');
 check(rect('.vs-hero').height <= 220, 'Compact connection card');
 check(rect('#vs-search').right <= rect(servers).right - 10, 'Search remains inside padded panel');
 check(rect(subscriptions).top >= rect('.vs-top').bottom + 8 && rect(servers).top >= rect(subscriptions).bottom + 8, 'Subscriptions appear directly before the server list');
 check(find(subscriptions).compareDocumentPosition(find(servers)) & Node.DOCUMENT_POSITION_FOLLOWING, 'Readable DOM order matches visual order');

 target('edit:a').focus();
 const scrollBefore = window.scrollY;
 status.subscriptions[0].host = 'new-a.invalid';
 await interval();
 check(document.activeElement === target('edit:a') && Math.abs(window.scrollY - scrollBefore) <= 1, 'Subscription polling keeps focus and scroll position');
 if (mobile) {
  await expectCall('power', 'vpn_disable');
  return;
 }

 check(text('.vs-power-title') === 'VPN включён' && !target('power').disabled, 'Enabled status/control');
 check(text('.vs-selected-name').includes('Финляндия'), 'Selected server');
 check(!find('.vs-node img'), 'Profile name is rendered as text');
 check(text('.vs-nodes').includes('Нет ответа') && text('.vs-nodes').includes('Нет свежего замера'), 'Fresh-failed vs unchecked');

 deferred = true;
 target('power').focus();
 click('power');
 check(last().join(',') === 'vpn_disable,,,,', 'Disable RPC');
 check(target('power').disabled && text('.vs-power-title') === 'Выключаем VPN…', 'Pending state is not Off');
 click('power');
 check(calls.length === 1, 'No duplicate action while pending');
 release({ ok: true });
 await tick();
 check(target('power').disabled && text('.vs-power-title').includes('Выключаем'), 'Wait for queued worker');
 status.busy = false;
 status.vpn_enabled = false;
 status.job = { time: 2, ok: true, message: 'Выполнено' };
 await interval();
 check(text('.vs-power-title') === 'VPN выключен' && text('.vs-hero-caption').includes('WAN'), 'Confirmed Off and WAN explanation');
 check(document.activeElement === target('power'), 'Preserves keyboard focus after toggle');
 check(!target('probe:').disabled && text('.vs-selected').includes('HTTPS работает'), 'Probe still available while Off');
 deferred = false;
 await expectCall('power', 'vpn_enable');
 status.vpn_enabled = true;
 await interval();
 check(text('.vs-power-title') === 'VPN включён', 'Confirmed enable');

 const summary = target('aliases:fi');
 summary.parentNode.open = true;
 summary.focus();
 status.nodes[0].delay = 51;
 await interval();
 check(target('aliases:fi').parentNode.open && document.activeElement === target('aliases:fi'), 'Poll preserves open details and focus');
 const search = find('#vs-search');
 search.value = 'trojan';
 search.dispatchEvent(new Event('input'));
 check(find('.vs-nodes').children.length === 1 && text('.vs-nodes').includes('Германия'), 'Server search');
 search.value = 'no matching server';
 search.dispatchEvent(new Event('input'));
 check(!find('.vs-empty').hidden, 'Empty search state');
 search.value = '';
 search.dispatchEvent(new Event('input'));
 check(find('.vs-nodes').children.length === 3 && target('aliases:fi').parentNode.open, 'Resetting search keeps aliases open');

 await expectCall('manual:de', 'manual', 'de');
 status.active = status.manual = 'de';
 status.mode = 'manual';
 await interval();
 check(text('.vs-nodes .vs-node:first-child').includes('Закреплён'), 'Pinned server shown first');
 await expectCall('auto:', 'auto');
 await expectCall('probe:', 'probe');
 await expectCall('refresh:', 'refresh');
 await expectCall('switch-subscription:b', 'switch-subscription', 'b');

 click('edit:a');
 check(find('#vs-sub-url').disabled && find('#vs-sub-url').type === 'password', 'Active subscription link is private and not editable');
 find('#vs-sub-name').value = 'Новое имя';
 find('#fixture-modal .cbi-button-apply').click();
 await tick();
 check(last().join(',') === 'edit-subscription,a,,Новое имя,no' && !find('#fixture-modal'), 'Rename active subscription');
 click('add-subscription');
 find('#vs-sub-name').value = 'Новая';
 find('#vs-sub-url').value = 'https://c.invalid/fake';
 find('#fixture-modal .cbi-button-apply').click();
 await tick();
 check(last().join(',') === 'add-subscription,,https://c.invalid/fake,Новая,no', 'Add subscription');
 click('remove:b');
 find('#fixture-modal .cbi-button-negative').click();
 await tick();
 check(last().join(',') === 'delete-subscription,b,,,', 'Remove subscription');

 failAction = true;
 click('power');
 await tick();
 check(notifications.includes('Ошибка из RPC') && !target('power').disabled, 'Action error reported, control restored');
 failAction = false;
 failStatus = true;
 await interval();
 check(target('power').disabled && text('.vs-notice').includes('последние'), 'Stale status disabled actions');
 failStatus = false;
 status.vpn_enabled = null;
 status.vpn_available = false;
 status.vpn_message = 'Переключатель не настроен: требуется работающий PBR.';
 await interval();
 check(target('power').disabled && text('.vs-hero-caption').includes('не настроен') && !target('probe:').disabled, 'Unconfigured PBR does not block server actions');
 delete status.vpn_enabled;
 delete status.vpn_available;
 delete status.vpn_message;
 await interval();
 check(target('power').disabled && !text('.vs-power-title').includes('выключен'), 'Older backend does not get a fake Off state');

 permission = false;
 document.querySelector('.vpn-selector').remove();
 status.vpn_enabled = true;
 status.vpn_available = true;
 find('#view').append(view.render(await view.load()));
 check(target('power').disabled && target('manual:de').disabled && target('edit:a').disabled, 'Read-only rights');
 check(text('.vs-power-title') === 'VPN включён', 'Read-only rights preserve real status');

 permission = true;
 failStatus = true;
 document.querySelector('.vpn-selector').remove();
 find('#view').append(view.render(await view.load()));
 check(target('power').disabled && text('.vs-notice').includes('offline test'), 'Initial status failure');
 failStatus = false;
 await interval();
 check(!target('power').disabled && text('.vs-power-title') === 'VPN включён', 'Recovers from initial status failure');
}

test('VPN Servers LuCI route in browser: actions, Bootstrap themes, desktop and mobile spacing', { skip: !chrome && 'Set CHROMIUM_BIN to run the browser fixture' }, () => {
 assert.equal(view, 'vpn-selector/overview');
 const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vpn-selector-ui-'));
 try {
  if (bootstrapDir)
   for (const name of ['cascade.css', 'mobile.css']) fs.copyFileSync(path.join(bootstrapDir, name), path.join(tmp, name));
  const desktopTheme = bootstrapDir ? '<link rel="stylesheet" href="cascade.css">' : '<style>' + bootstrapCollision + '</style>';
  const mobileTheme = bootstrapDir ? '<link rel="stylesheet" media="only screen and (max-device-width: 854px)" href="mobile.css">' : '';
  for (const dark of [false, true]) for (const mobile of [false, true]) {
   // Use an iframe for mobile: headless Chrome otherwise imposes a minimum window width.
   const descriptor = JSON.stringify(source).replace(/<\/script/gi, '<\\/script');
   const fixture = '<!doctype html><html data-darkmode="' + dark + '"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' + desktopTheme + mobileTheme +
    '<body data-page="admin-services-vpn-selector"><header><a class="brand">OpenWrt</a><ul class="nav"><li>Services</li></ul></header>' +
    '<div id="maincontent" class="container"><div id="view"></div></div><script>' +
    'addEventListener("DOMContentLoaded",()=>(' + exercise.toString() + ')(' + descriptor + ',' +
    JSON.stringify(pathToFileURL(resources).href) + ',' + mobile + ',' + dark + ',' + !!bootstrapDir + ')' +
    '.then(()=>report("PASS")).catch((e)=>report(e.stack)));' +
    'function report(result){if(top===self)document.body.dataset.test=result;else top.postMessage({result},"*")}</script>';
   const entry = path.join(tmp, 'admin-services-vpn-selector.html');
   if (mobile) {
    fs.writeFileSync(path.join(tmp, 'mobile.html'), fixture);
    fs.writeFileSync(entry, '<!doctype html><script>addEventListener("message",e=>{' +
     'if(e.source===document.querySelector("iframe").contentWindow)document.body.dataset.test=e.data.result;});' +
     '</script><iframe width="390" height="800" src="mobile.html"></iframe>');
   } else fs.writeFileSync(entry, fixture);
   const child = spawnSync(chrome, [
    '--headless', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run',
    '--no-default-browser-check', '--disable-features=OptimizationHints,MediaRouter',
    mobile ? '--screen-info={390x844}' : '--window-size=1280,920',
    '--user-data-dir=' + path.join(tmp, dark + '-' + mobile + '-profile'),
    '--virtual-time-budget=5000', '--dump-dom', pathToFileURL(entry).href
   ], { encoding: 'utf8', timeout: 35000, maxBuffer: 2 * 1024 * 1024 });
   assert.ifError(child.error);
   assert.equal(child.status, 0, child.stderr);
   assert.match(child.stdout, /<body[^>]*data-test="PASS"/,
    (dark ? 'Dark' : 'Light') + (mobile ? ' mobile: ' : ' desktop: ') + (child.stdout.match(/<body[^>]*>/)?.[0] || child.stderr));
  }
 } finally {
  fs.rmSync(tmp, { recursive: true, force: true });
 }
});
