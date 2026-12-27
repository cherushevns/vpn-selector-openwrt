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
const errors = fs.readFileSync(path.join(resources, 'view', 'vpn-selector', 'error-text.js'), 'utf8');
const catalogs = Object.create(null);
for (const name of ['ui', 'errors']) {
 const raw = fs.readFileSync(path.join(__dirname, '../packaging/openwrt/po', name + '.ru.po'), 'utf8');
 for (const entry of raw.trim().split(/\n\s*\n/)) {
  const match = /msgctxt ("[^\n]+")\nmsgid ("[^\n]+")\nmsgstr ("[^\n]+")/.exec(entry);
  if (!match) continue;
  const [context, msgid, msgstr] = match.slice(1).map(JSON.parse);
  assert.equal(context, 'vpn-selector-' + name);
  assert.equal(catalogs[context + '\u0001' + msgid], undefined, 'Duplicate catalog key: ' + msgid);
  assert.deepEqual((msgid.match(/%[1-9][0-9]*\$s/g) || []).sort(), (msgstr.match(/%[1-9][0-9]*\$s/g) || []).sort(), 'Placeholders: ' + msgid);
  catalogs[context + '\u0001' + msgid] = msgstr;
 }
}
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

async function exercise(source, errors, catalogs, resources, mobile, dark, realBootstrap, locale) {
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
 const russian = locale === 'ru-RU';
 const expectedLocale = russian ? 'ru' : 'en';
 const languageText = (en, ru) => russian ? ru : en;
 const lookups = [];
 const fakeGettext = (msgid, context) => {
  lookups.push(context);
  if (!russian) return 'GENERAL CATALOG ' + msgid;
  const translated = catalogs[context + '\u0001' + msgid];
  check(translated, 'Missing contextual translation: ' + context + ': ' + msgid);
  return translated;
 };
 // Explicit LuCI language must win even if it is different from the browser.
 Object.defineProperty(navigator, 'language', { configurable: true, value: russian ? 'de-DE' : 'ru-RU' });
 const status = {
  vpn_enabled: true, vpn_available: true, vpn_message: '',
  busy: false, mode: 'auto', active: 'fi', probe_ok: true, profiles: 3, fetched_at: 1700000000,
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
 let failStatus = false, statusRpcError, failAction = false, deferred, release, interval, permission = true;
 const notifications = [], calls = [];
 const rpc = {
  declare(definition) {
   check(definition.object === 'luci.vpn-selector', 'RPC object');
   if (definition.method === 'status') return () => failStatus ?
    Promise.reject(new Error('private transport diagnostic')) :
    Promise.resolve(statusRpcError ? { error: statusRpcError } : structuredClone(status));
   check(definition.method === 'action' && definition.params.join(',') === 'action,id,url,name,device', 'RPC method and parameters');
   return (...args) => {
    calls.push(args);
    if (failAction) return Promise.resolve({ error: failAction });
    if (deferred) return new Promise((resolve) => { release = resolve; status.busy = true; });
    return Promise.resolve({ ok: true });
   };
  }
 };
 const ui = {
  showModal(title, parts) { return document.body.appendChild(E('div', { id: 'fixture-modal' }, [E('h4', {}, title), ...parts])); },
  hideModal() { document.querySelector('#fixture-modal').remove(); },
  addNotification(_target, child) {
   notifications.push(child.textContent);
   return document.body.appendChild(E('div', { class: 'fixture-notification' }, [child, E('button', {}, 'Schließen')]));
  }
 };
 const L = {
  resource: (asset) => resources + '/' + asset,
  url: (route) => '/cgi-bin/luci/' + route,
  hasViewPermission: () => permission
 };
 const baseclass = { extend: (methods) => methods };
 const view = new Function('E', 'view', 'rpc', 'poll', 'ui', 'L', '_', 'errorText', source)(
  E, { extend: (def) => def }, rpc,
  { add(fn, period) { interval = fn; check(period === 5, 'Polling cadence'); } }, ui, L, fakeGettext, new Function('baseclass', errors)(baseclass)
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

 check(find('.vpn-selector').lang === expectedLocale, 'App language comes from the LuCI document');
 check(text('.vs-header h2') === languageText('VPN Selector', 'VPN-селектор'), 'Localized heading');
 check(find('#vs-search').placeholder === languageText('Country, server, or protocol', 'Страна, сервер или протокол'), 'Translated input placeholder');
 check(find('.vs-nodes').getAttribute('aria-label') === languageText('Servers', 'Серверы'), 'Translated accessibility label');
 check(target('power').getAttribute('aria-label') === languageText('Turn VPN off', 'Выключить VPN'), 'Translated power accessibility label');
 check(text('.vs-selected-count') === languageText('Reachable: 1 of 3 · Subscription profiles: 3', 'Доступны 1 из 3 · Профилей в подписке: 3'), 'Localized parameterized counts');
 check(text('.vs-selected .vs-pills').includes(languageText('48 ms', '48 мс')), 'Localized latency');
 check(text('.vs-node .vs-checked time') === new Date(1000).toLocaleTimeString(expectedLocale) &&
      text('.vs-meta').includes(new Date(1700000000000).toLocaleString(expectedLocale)), 'Date and time use app language');
 check(text('.vs-header a') === languageText('PBR → Policies', 'PBR → Правила'), 'Formatted header retains the link as a DOM node');
 check(russian ? lookups.includes('vpn-selector-ui') : lookups.length === 0, 'Non-Russian pages completely bypass LuCI gettext');
 target('edit:a').focus();
 const scrollBefore = window.scrollY;
 status.subscriptions[0].host = 'new-a.invalid';
 await interval();
 check(document.activeElement === target('edit:a') && Math.abs(window.scrollY - scrollBefore) <= 1, 'Subscription polling keeps focus and scroll position');
 if (mobile) {
  await expectCall('power', 'vpn_disable');
  return;
 }

 check(text('.vs-power-title') === languageText('VPN is on', 'VPN включён') && !target('power').disabled, 'Enabled status/control');
 check(text('.vs-selected-name').includes('Финляндия'), 'Selected server');
 check(!find('.vs-node img'), 'Profile name is rendered as text');
 check(text('.vs-nodes').includes(languageText('No response', 'Нет ответа')) && text('.vs-nodes').includes(languageText('No recent check', 'Нет свежего замера')), 'Fresh-failed vs unchecked');

 deferred = true;
 target('power').focus();
 click('power');
 check(last().join(',') === 'vpn_disable,,,,', 'Disable RPC');
 check(target('power').disabled && text('.vs-power-title') === languageText('Turning VPN off…', 'Выключаем VPN…'), 'Pending state is not Off');
 click('power');
 check(calls.length === 1, 'No duplicate action while pending');
 release({ ok: true });
 await tick();
 check(target('power').disabled && text('.vs-power-title').includes(languageText('Turning VPN off', 'Выключаем')), 'Wait for queued worker');
 status.busy = false;
 status.vpn_enabled = false;
 status.job = { time: 2, ok: true, message: 'Changes applied.' };
 await interval();
 check(text('.vs-power-title') === languageText('VPN is off', 'VPN выключен') && text('.vs-hero-caption').includes('WAN'), 'Confirmed Off and WAN explanation');
 check(document.activeElement === target('power'), 'Preserves keyboard focus after toggle');
 check(notifications.includes(languageText('Changes applied.', 'Изменения применены')), 'Job messages use backend translation');
 check(find('.fixture-notification').lang === expectedLocale &&
      text('.fixture-notification button') === languageText('Dismiss', 'Закрыть'), 'The app notification and dismiss button use the app language');
 check(!target('probe:').disabled && text('.vs-selected').includes(languageText('HTTPS check passed', 'HTTPS работает')), 'Probe still available while Off');
 deferred = false;
 await expectCall('power', 'vpn_enable');
 status.vpn_enabled = true;
 await interval();
 check(text('.vs-power-title') === languageText('VPN is on', 'VPN включён'), 'Confirmed enable');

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
 check(text('#vs-server-count') === languageText('Found: 1 of 3', 'Найдено: 1 из 3'), 'Search count is translated and interpolated');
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
 check(text('.vs-nodes .vs-node:first-child').includes(languageText('Pinned', 'Закреплён')), 'Pinned server shown first');
 await expectCall('auto:', 'auto');
 await expectCall('probe:', 'probe');
 await expectCall('refresh:', 'refresh');
 await expectCall('switch-subscription:b', 'switch-subscription', 'b');

 click('edit:a');
 check(find('#fixture-modal').lang === expectedLocale && text('#fixture-modal h4') === languageText('Edit subscription', 'Изменить подписку') &&
      text('#fixture-modal .cbi-button-apply') === languageText('Save', 'Сохранить'), 'Modal and its controls use the app language');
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
 check(text('#fixture-modal p') === languageText(
  'Delete “Вторая” from the router? The active connection will stay in place.',
  'Удалить «Вторая» из роутера? Активное подключение сохранится.'), 'Localized destructive confirmation retains the user-provided name');
 find('#fixture-modal .cbi-button-negative').click();
 await tick();
 check(last().join(',') === 'delete-subscription,b,,,', 'Remove subscription');

 failAction = 'Invalid request.';
 click('power');
 await tick();
 check(notifications.includes(languageText('Invalid request.', 'Некорректный запрос')) &&
      !target('power').disabled, 'Action error translated and control restored');
 failAction = false;
 statusRpcError = 'Invalid request.';
 await interval();
 check(text('.vs-notice').includes(languageText('Could not retrieve VPN status: Invalid request.', 'Не удалось получить статус VPN: Некорректный запрос')), 'Status RPC error translated');
 statusRpcError = null;
 failStatus = true;
 await interval();
 check(target('power').disabled && text('.vs-notice').includes(languageText('last known', 'последние')), 'Stale status disabled actions');
 failStatus = false;
 status.vpn_enabled = null;
 status.vpn_available = false;
 status.vpn_message = 'Переключатель не настроен: требуется работающий PBR.';
 await interval();
 check(target('power').disabled && text('.vs-hero-caption').includes(languageText('not configured', 'не настроен')) && !target('probe:').disabled, 'Unconfigured PBR does not block server actions');
 status.update = { ok: false, message: 'Подписка недоступна. Предыдущие серверы сохранены' };
 await interval();
 check(text('.vs-notice').includes(languageText('The subscription is unavailable. The previous servers were kept.', 'Подписка недоступна. Предыдущие серверы сохранены')), 'Legacy refresh failure translated');
 status.update = { ok: true };
 status.refresh_message = 'unrecognized private diagnostic';
 await interval();
 check(text('.vs-notice').includes(languageText('VPN Selector did not provide a recognized message.', 'VPN Selector не сообщил подробности.')) &&
      !text('.vs-notice').includes('unrecognized private diagnostic'), 'Unknown refresh message suppressed');
 delete status.refresh_message;
 delete status.vpn_enabled;
 delete status.vpn_available;
 delete status.vpn_message;
 await interval();
 check(target('power').disabled && !text('.vs-power-title').includes(languageText('is off', 'выключен')), 'Older backend does not get a fake Off state');

 permission = false;
 document.querySelector('.vpn-selector').remove();
 status.vpn_enabled = true;
 status.vpn_available = true;
 find('#view').append(view.render(await view.load()));
 check(target('power').disabled && target('manual:de').disabled && target('edit:a').disabled, 'Read-only rights');
 check(text('.vs-power-title') === languageText('VPN is on', 'VPN включён'), 'Read-only rights preserve real status');

 permission = true;
 failStatus = true;
 document.querySelector('.vpn-selector').remove();
 find('#view').append(view.render(await view.load()));
 check(target('power').disabled && text('.vs-notice').includes(languageText('Could not retrieve VPN status.', 'Не удалось получить статус VPN.')) &&
      !text('.vs-notice').includes('private transport diagnostic'), 'Initial status failure hides transport diagnostics');
 failStatus = false;
 await interval();
 check(!target('power').disabled && text('.vs-power-title') === languageText('VPN is on', 'VPN включён'), 'Recovers from initial status failure');
 check(russian ? lookups.includes('vpn-selector-errors') : lookups.length === 0, 'Backend context used only for Russian');
}

test('VPN Selector LuCI route in browser: actions, Bootstrap layout, English/Russian/German fallback', { skip: !chrome && 'Set CHROMIUM_BIN to run the browser fixture' }, () => {
 assert.equal(view, 'vpn-selector/overview');
 const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vpn-selector-ui-'));
 try {
  if (bootstrapDir)
   for (const name of ['cascade.css', 'mobile.css']) fs.copyFileSync(path.join(bootstrapDir, name), path.join(tmp, name));
  const desktopTheme = bootstrapDir ? '<link rel="stylesheet" href="cascade.css">' : '<style>' + bootstrapCollision + '</style>';
  const mobileTheme = bootstrapDir ? '<link rel="stylesheet" media="only screen and (max-device-width: 854px)" href="mobile.css">' : '';
  for (const locale of ['en', 'ru-RU', 'de']) for (const dark of [false, true]) for (const mobile of [false, true]) {
   // Use an iframe for mobile: headless Chrome otherwise imposes a minimum window width.
   const args = [source, errors, catalogs, pathToFileURL(resources).href, mobile, dark, !!bootstrapDir, locale]
    .map((arg) => JSON.stringify(arg)).join(',').replace(/<\/script/gi, '<\\/script');
   const fixture = '<!doctype html><html lang="' + locale + '" data-darkmode="' + dark + '"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' + desktopTheme + mobileTheme +
    '<body data-page="admin-services-vpn-selector"><header><a class="brand">OpenWrt</a><ul class="nav"><li>Services</li></ul></header>' +
    '<div id="maincontent" class="container"><div id="view"></div></div><script>' +
    'addEventListener("DOMContentLoaded",()=>(' + exercise.toString() + ')(' + args + ')' +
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
    '--user-data-dir=' + path.join(tmp, locale + '-' + dark + '-' + mobile + '-profile'),
    '--virtual-time-budget=5000', '--dump-dom', pathToFileURL(entry).href
   ], { encoding: 'utf8', timeout: 35000, maxBuffer: 2 * 1024 * 1024 });
   assert.ifError(child.error);
   assert.equal(child.status, 0, child.stderr);
   const actual = child.stdout.match(/<body[^>]*>/)?.[0] || child.stderr;
   assert.ok(/data-test="PASS"/.test(actual),
    locale + ' ' + (dark ? 'dark' : 'light') + (mobile ? ' mobile: ' : ' desktop: ') + actual);
  }
 } finally {
  fs.rmSync(tmp, { recursive: true, force: true });
 }
});
