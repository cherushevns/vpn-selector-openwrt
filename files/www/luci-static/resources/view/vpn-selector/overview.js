'use strict';
'require view';
'require rpc';
'require poll';
'require ui';
'require view.vpn-selector.error-text as errorText';

// The server resolves LuCI's configured language (including Auto) and sets <html lang>.
var language = /^ru(?:[-_]|$)/i.test(document.documentElement.lang) ? 'ru' : 'en';

function t(msgid, context) {
 return language === 'ru' && typeof _ === 'function' ? _(msgid, context || 'vpn-selector-ui') : msgid;
}

// Positional placeholders let translations reorder values and keep embedded nodes as DOM.
function parts(msgid) {
 var args = arguments;
 return t(msgid).split(/(%[1-9][0-9]*\$s)/).map(function(part) {
  var match = /^%([1-9][0-9]*)\$s$/.exec(part);
  return match && +match[1] < args.length ? args[+match[1]] : part;
 });
}

function format() {
 return parts.apply(null, arguments).join('');
}

function notify(body, type) {
 var banner = ui.addNotification(null, E('p', {}, body), type);
 if (!banner) return;
 banner.lang = language;
 // LuCI creates its own button from the page-wide catalog; keep it in our locale.
 var dismiss = banner.querySelector('button');
 if (dismiss) dismiss.textContent = t('Dismiss');
}

var getStatus = rpc.declare({ object: 'luci.vpn-selector', method: 'status', expect: {} });
var runAction = rpc.declare({ object: 'luci.vpn-selector', method: 'action', params: ['action', 'id', 'url', 'name', 'device'], expect: {} });

var actions = {
 vpn_enable: t('Turning VPN on…'),
 vpn_disable: t('Turning VPN off…'),
 auto: t('Selecting a server…'),
 manual: t('Switching servers…'),
 probe: t('Checking the selected server…'),
 refresh: t('Refreshing the subscription…'),
 'switch-subscription': t('Checking the new subscription…'),
 'add-subscription': t('Adding the subscription…'),
 'edit-subscription': t('Saving the subscription…'),
 'delete-subscription': t('Deleting the subscription…')
};

function date(ts) {
 return ts ? new Date(ts * 1000).toLocaleString(language) : t('Not yet');
}

function pill(label, tone) {
 return E('span', { 'class': 'vs-pill vs-pill--' + (tone || 'neutral') }, label);
}

function protocol(node) {
 return [node.protocol, node.transport, node.security].filter(Boolean).map(function(part) {
  return String(part).toUpperCase();
 }).join(' / ') || '—';
}

function aliases(node) {
 return Array.isArray(node.aliases) ? node.aliases : [];
}

function nodeHealth(node) {
 if (node.alive === true) return [node.delay == null ? t('Reachable') : format('%1$s ms', node.delay), 'good'];
 if (node.alive === false) return [t('No response'), 'bad'];
 return [t('No recent check'), 'neutral'];
}

return view.extend({
 handleSave: null,
 handleSaveApply: null,
 handleReset: null,

 load: function() {
  return getStatus().catch(function() { return { error: true }; });
 },

 render: function(initial) {
  var readOnly = this.readonly || (typeof L.hasViewPermission === 'function' && !L.hasViewPermission());
  var data = initial && (initial.error || Array.isArray(initial.nodes)) ? initial :
   { error: true };
  var stale = !!data.error, statusError = data.error, query = '', focusReturn = null;
  var sending = false, activeAction = '', request = 0, lastJob = data.job && data.job.time || 0;
  var aliasState = Object.create(null);
  var root = E('div', { 'class': 'vpn-selector', 'lang': language });
  var hero = E('section', { 'class': 'vs-hero', 'aria-labelledby': 'vs-power-title' });
  var powerTitle = E('h3', { 'id': 'vs-power-title', 'class': 'vs-power-title', 'aria-live': 'polite' });
  var power = E('button', {
   'class': 'vs-power', 'type': 'button', 'aria-describedby': 'vs-power-description',
   'data-vs-focus': 'power',
   'click': function() { submit(data.vpn_enabled ? 'vpn_disable' : 'vpn_enable'); }
  }, E('span', { 'class': 'vs-power-icon', 'aria-hidden': 'true' }));
  var powerLabel = E('p', { 'class': 'vs-power-label' });
  var powerDescription = E('p', { 'class': 'vs-hero-caption', 'id': 'vs-power-description' });
  hero.append(power, E('div', { 'class': 'vs-power-copy' }, [powerTitle, powerLabel, powerDescription]));
  var selected = E('section', { 'class': 'vs-panel vs-selected', 'aria-labelledby': 'vs-selected-title' });
  var notice = E('div', { 'class': 'vs-notice', 'role': 'status', 'aria-atomic': 'true' });
  var subscriptions = E('div', { 'class': 'vs-subscriptions' });
  var count = E('p', { 'class': 'vs-muted vs-count', 'aria-live': 'polite' });
  var rows = E('ul', { 'class': 'vs-nodes', 'aria-label': t('Servers') });
  var empty = E('p', { 'class': 'vs-muted vs-empty', 'role': 'status' });
  var meta = E('dl', { 'class': 'vs-meta' });
  var search = E('input', {
   'id': 'vs-search', 'type': 'search', 'placeholder': t('Country, server, or protocol'),
   'autocomplete': 'off', 'aria-describedby': 'vs-server-count',
   'input': function(ev) { query = ev.target.value.trim().toLocaleLowerCase(); paintRows(); }
  });
  count.id = 'vs-server-count';

  function blocked() {
   return readOnly || stale || data.error || sending || data.busy;
  }

  function button(label, key, handler, style) {
   return E('button', {
    'type': 'button', 'class': 'cbi-button vs-btn' +
     (style === 'primary' ? ' cbi-button-action' : style === 'danger' ? ' cbi-button-negative' : ''),
    'disabled': blocked() ? true : null, 'data-vs-focus': key,
    'click': handler
   }, label);
  }

  function actionButton(label, action, id, style) {
   return button(label, action + ':' + (id || ''), function() { submit(action, id); }, style);
  }

  function fetchStatus() {
   var current = ++request, responseError;
   return getStatus().then(function(status) {
    if (current !== request) return;
    if (!status || status.error || !Array.isArray(status.nodes)) {
     responseError = status && status.error;
     throw new Error();
    }
    function visibleStatus(key, value) { return key === 'updated' ? undefined : value; }
    var changed = stale || JSON.stringify(data, visibleStatus) !== JSON.stringify(status, visibleStatus);
    data = status;
    stale = false;
    statusError = null;
    if (data.job && data.job.time > lastJob) {
     if ((lastJob || activeAction) && data.job.message)
      notify(errorText.translate(data.job.message, t), data.job.ok ? 'info' : 'error');
     lastJob = data.job.time;
    }
    if (!data.busy && !sending) activeAction = '';
    if (changed) paint();
   }).catch(function() {
    if (current !== request || (stale && statusError === responseError)) return;
    stale = true;
    statusError = responseError;
    if (!Array.isArray(data.nodes)) data = { error: true };
    paint();
   });
  }

  function submit(action, id, url, name, device) {
   if (blocked()) return Promise.resolve(false);
   if ((action === 'vpn_enable' || action === 'vpn_disable') &&
       (typeof data.vpn_enabled !== 'boolean' || data.vpn_available === false ||
        (action === 'vpn_enable') === data.vpn_enabled)) return Promise.resolve(false);
   if (root.contains(document.activeElement))
    focusReturn = document.activeElement.getAttribute('data-vs-focus');
   sending = true;
   activeAction = action;
   ++request; // An earlier poll cannot replace the status of this action.
   paint();
   return runAction(action, id || '', url || '', name || '', device || '').then(function(result) {
    if (!result || result.ok !== true || result.error) {
     notify(result && result.error ? errorText.translate(result.error, t) :
      t('The router did not accept the request.'), 'error');
     return false;
    }
    return fetchStatus().then(function() { return true; });
   }).catch(function() {
    notify(t('Could not send the request to the router.'), 'error');
    return false;
   }).finally(function() {
    sending = false;
    if (!data.busy) activeAction = '';
    paint();
   });
  }

  function editSubscription(item) {
   var name = E('input', { 'id': 'vs-sub-name', 'type': 'text', 'value': item ? item.name : '',
    'maxlength': 80, 'style': 'width:100%' });
   var url = E('input', { 'id': 'vs-sub-url', 'type': 'password', 'autocomplete': 'new-password',
    'placeholder': item ? t('Leave blank to keep the current link') : 'https://…',
    'disabled': item && item.active ? true : null, 'style': 'width:100%' });
   var device = E('input', { 'type': 'checkbox', 'checked': item && item.device ? true : null,
    'disabled': item && item.active ? true : null });
   var modal = ui.showModal(item ? t('Edit subscription') : t('Add subscription'), [
    E('p', {}, [E('label', { 'for': 'vs-sub-name' }, t('Subscription name')), name]),
    E('p', {}, [E('label', { 'for': 'vs-sub-url' }, t('Subscription HTTPS link')), url]),
    E('label', {}, [device, ' ', t('Send the router ID to the provider (required for KavkazVPN)')]),
    E('p', {}, t('This may use a device slot with your provider. The link is stored only on the router. Saving does not switch your VPN connection.')),
    item && item.active ? E('p', {}, t('You can rename the active subscription. To change its link, switch to another subscription first.')) : '',
    E('div', { 'class': 'right' }, [
     E('button', { 'type': 'button', 'class': 'cbi-button', 'click': ui.hideModal }, t('Cancel')), ' ',
     E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-apply', 'click': function(ev) {
      var save = ev.currentTarget;
      save.disabled = true;
      submit(item ? 'edit-subscription' : 'add-subscription', item ? item.id : '',
       url.value.trim(), name.value.trim(), device.checked ? 'yes' : 'no')
       .then(function(ok) { if (ok) ui.hideModal(); else save.disabled = false; });
     } }, t('Save'))
    ])
   ]);
   modal.lang = language;
  }

  function removeSubscription(item) {
   var modal = ui.showModal(t('Delete subscription?'), [
    E('p', {}, format('Delete “%1$s” from the router? The active connection will stay in place.', item.name)),
    E('div', { 'class': 'right' }, [
     E('button', { 'type': 'button', 'class': 'cbi-button', 'click': ui.hideModal }, t('Cancel')), ' ',
     E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-negative', 'click': function(ev) {
      var remove = ev.currentTarget;
      remove.disabled = true;
      submit('delete-subscription', item.id)
       .then(function(ok) { if (ok) ui.hideModal(); else remove.disabled = false; });
     } }, t('Delete'))
    ])
   ]);
   modal.lang = language;
  }

  function paintHero() {
   var enabled = data.vpn_enabled, known = typeof enabled === 'boolean' && !stale;
   var available = known && data.vpn_available !== false;
   var powerPending = (activeAction === 'vpn_enable' || activeAction === 'vpn_disable') && (sending || data.busy);
   var state = powerPending ? actions[activeAction] : stale ? t('Status unknown') :
    !available ? t('VPN switch unavailable') : enabled ? t('VPN is on') : t('VPN is off');
   var label = !available ? t('VPN controls unavailable') : enabled ? t('Turn VPN off') : t('Turn VPN on');
   var description = stale ? t('Could not confirm the VPN status.') :
    !available ? (data.vpn_message ? errorText.translate(data.vpn_message, t) : t('The router has not reported the VPN switch status yet.')) :
    enabled ? t('Only traffic matched by VPN rules in PBR is routed through the VPN.') :
     t('VPN rules are paused. New connections normally use the default WAN route unless another rule applies. Server checks and selection are still available.');

   hero.className = 'vs-panel vs-hero vs-hero--' + (powerPending ? 'pending' : available && enabled ? 'on' : 'off');
   if (powerTitle.textContent !== state) powerTitle.textContent = state;
   power.disabled = !!blocked() || !available;
   power.setAttribute('aria-label', label);
   powerLabel.textContent = powerPending ? t('Waiting for the router to confirm') : readOnly ? t('Read-only') : label;
   powerDescription.textContent = description;
  }

  function paintSelected() {
   var nodes = data.nodes || [], active = nodes.find(function(node) { return node.id === data.active; });
   var manual = data.mode === 'manual';
   var healthy = nodes.filter(function(node) { return node.alive === true; }).length;
   var probe = stale ? [t('Check status unknown'), 'neutral'] :
    activeAction === 'probe' && (sending || data.busy) ? [t('Checking HTTPS…'), 'wait'] :
    data.probe_ok === true ? [t('HTTPS check passed'), 'good'] :
    data.probe_ok === false ? [t('HTTPS check failed'), 'bad'] : [t('Waiting for an HTTPS check'), 'neutral'];
   selected.replaceChildren(
    E('div', { 'class': 'vs-panel-head' }, [
     E('h3', { 'id': 'vs-selected-title' }, t('Selected server')),
     pill(manual ? t('Manual selection') : t('Auto-select'), manual ? 'neutral' : 'accent')
    ]),
    E('p', { 'class': 'vs-selected-name' }, active ? active.name : t('No server selected yet')),
    E('p', { 'class': 'vs-protocol' }, active ? protocol(active) : t('Servers appear after the subscription loads.')),
    E('div', { 'class': 'vs-pills' }, [
     pill(probe[0], probe[1]),
     active && active.alive === true && active.delay != null ? pill(format('%1$s ms', active.delay), 'neutral') : ''
    ]),
    E('p', { 'class': 'vs-muted vs-selected-count' },
     format('Reachable: %1$s of %2$s · Subscription profiles: %3$s', healthy, nodes.length, data.profiles || 0)),
    manual ? E('p', { 'class': 'vs-muted' }, t('This server is pinned. Turn on automatic selection to let the router choose again.')) : '',
    E('div', { 'class': 'vs-actions' }, [
     actionButton(t('Select automatically'), 'auto', '', 'primary'),
     actionButton(t('Check selected server'), 'probe'),
     actionButton(t('Refresh subscription'), 'refresh')
    ])
   );
  }

  function paintRows() {
   rows.querySelectorAll('.vs-aliases summary').forEach(function(summary) {
    var key = summary.getAttribute('data-vs-focus').slice('aliases:'.length);
    aliasState[key] = summary.parentNode.open;
   });
   var nodes = data.nodes || [];
   var filtered = nodes.filter(function(node) {
    return [node.name, aliases(node).join(' '), node.protocol, node.transport, node.security]
     .join(' ').toLocaleLowerCase().includes(query);
   });
   filtered.sort(function(a, b) {
    if (a.id === data.active && b.id !== data.active) return -1;
    if (b.id === data.active && a.id !== data.active) return 1;
    var aDelay = a.alive === true && a.delay != null ? a.delay : Infinity;
    var bDelay = b.alive === true && b.delay != null ? b.delay : Infinity;
    return aDelay - bDelay || String(a.name).localeCompare(String(b.name));
   });
   var text = query ? format('Found: %1$s of %2$s', filtered.length, nodes.length) : format('Total: %1$s', nodes.length);
   if (count.textContent !== text) count.textContent = text;
   var cards = filtered.map(function(node) {
    var active = node.id === data.active;
    var pinned = data.mode === 'manual' && node.id === data.manual;
    var names = aliases(node), health = nodeHealth(node);
    var choose = button(pinned ? t('Pinned') : t('Select'), 'manual:' + node.id,
     function() { submit('manual', node.id); }, active ? 'primary' : '');
    choose.setAttribute('aria-label', format(pinned ? 'Pinned: %1$s' : 'Select: %1$s', node.name));
    return E('li', { 'class': 'vs-node' + (active ? ' vs-node--active' : '') }, [
     E('div', { 'class': 'vs-node-name' }, [
      E('div', { 'class': 'vs-node-title' }, [E('strong', {}, node.name), active ? pill(t('Selected'), 'accent') : '']),
      E('p', { 'class': 'vs-protocol' }, protocol(node)),
      names.length > 1 ? E('details', {
       'class': 'vs-aliases', 'open': aliasState[node.id] ? true : null,
       'toggle': function(ev) { aliasState[node.id] = ev.currentTarget.open; }
      }, [
       E('summary', { 'data-vs-focus': 'aliases:' + node.id }, format('Profiles sharing this server: %1$s', names.length)),
       E('p', {}, names.join('; '))
      ]) : ''
     ]),
     E('div', { 'class': 'vs-node-health' }, [
      pill(health[0], health[1]),
      E('p', { 'class': 'vs-muted vs-checked' }, node.checked ?
       parts(node.alive == null ? 'Last checked: %1$s' : 'Checked: %1$s',
        E('time', { 'datetime': new Date(node.checked * 1000).toISOString() },
         new Date(node.checked * 1000).toLocaleTimeString(language))) : t('Not checked yet'))
     ]),
     choose
    ]);
   });
   rows.replaceChildren.apply(rows, cards);
   empty.hidden = !!cards.length;
   var emptyText = data.error ? t('The server list is unavailable.') : query ?
    t('No matches. Try another name or protocol.') : t('No servers yet. Check your subscription.');
   if (empty.textContent !== emptyText) empty.textContent = emptyText;
  }

  function paintSubscriptions() {
   var sources = data.subscriptions || [];
   var cards = sources.map(function(item) {
    return E('li', { 'class': 'vs-subscription' }, [
     E('div', { 'class': 'vs-subscription-name' }, [
      E('div', { 'class': 'vs-node-title' }, [
       E('strong', {}, item.name), item.active ? pill(t('Active'), 'accent') : ''
      ]),
      E('p', { 'class': 'vs-muted' }, item.host || '—')
     ]),
     E('div', { 'class': 'vs-actions' }, [
      item.active ? '' : actionButton(t('Use subscription'), 'switch-subscription', item.id, 'primary'),
      button(t('Edit'), 'edit:' + item.id, function() { editSubscription(item); }),
      item.active ? '' : button(t('Delete'), 'remove:' + item.id, function() { removeSubscription(item); }, 'danger')
     ])
    ]);
   });
   subscriptions.replaceChildren(
    cards.length ? E('ul', { 'class': 'vs-source-list' }, cards) : E('p', { 'class': 'vs-muted' }, t('No subscriptions added yet.')),
    button(t('Add subscription'), 'add-subscription', function() { editSubscription(null); }, 'primary'),
    E('p', { 'class': 'vs-muted vs-subscription-note' }, t('Only one subscription can be active. A new subscription is downloaded and checked before switching. If the check fails, the current connection stays in place. Switching subscriptions does not change PBR or DNS rules.'))
   );
  }

  function paint() {
   // Status polling must not steal keyboard focus from actions or close opened aliases.
   var focused = document.activeElement;
   var focusKey = root.contains(focused) ? focused.getAttribute('data-vs-focus') : null;
   paintHero();
   paintSelected();
   paintRows();
   paintSubscriptions();
   var lines = [];
   if (stale) {
    if (typeof statusError === 'string' && statusError)
     lines.push(format('Could not retrieve VPN status: %1$s', errorText.translate(statusError, t)));
    else if (!Array.isArray(data.nodes))
     lines.push(t('Could not retrieve VPN status.'));
    if (Array.isArray(data.nodes)) lines.push(t('Lost contact with the router. Showing the last known status.'));
   }
   if (sending || data.busy) lines.push(actions[activeAction] || t('An operation is in progress. This page will update automatically.'));
   var refreshMessage = data.update && data.update.ok === false && data.update.message;
   if (refreshMessage || data.refresh_message)
    lines.push(errorText.translate(refreshMessage || data.refresh_message, t));
   if (data.health === 'no_healthy' && data.mode !== 'manual')
    lines.push(t('No server passed a recent check. Keeping the last selected server.'));
   var noticeText = lines.join(' ');
   if (notice.textContent !== noticeText) notice.textContent = noticeText;
   notice.hidden = !lines.length;
   meta.replaceChildren(
    E('dt', {}, t('Source')), E('dd', {}, data.subscription_host || t('Not set')),
    E('dt', {}, t('Subscription last refreshed')), E('dd', {}, date(data.fetched_at)),
    E('dt', {}, t('Selected server last checked')), E('dd', {}, date(data.last_probe)),
    E('dt', {}, t('Last server switch')), E('dd', {}, date(data.last_switch))
   );
   if (!blocked() && focusReturn) {
    if (!focusKey && document.activeElement === document.body) focusKey = focusReturn;
    focusReturn = null;
   }
   if (focusKey) Array.prototype.some.call(root.querySelectorAll('[data-vs-focus]'), function(el) {
    if (el.getAttribute('data-vs-focus') !== focusKey || el.disabled) return false;
    el.focus({ preventScroll: true });
    return true;
   });
  }

  root.appendChild(E('link', { 'rel': 'stylesheet', 'href': L.resource('view/vpn-selector/overview.css') }));
  // LuCI Bootstrap styles every <header> as the sticky router navigation.
  root.appendChild(E('div', { 'class': 'vs-header' }, [
   E('h2', {}, t('VPN Selector')),
   E('p', { 'class': 'vs-muted' }, parts('Select a server for traffic matched by rules in %1$s.',
    E('a', { 'href': L.url('admin/services/pbr') }, t('PBR → Policies'))))
  ]));
  root.appendChild(E('div', { 'class': 'vs-top' }, [hero, selected]));
  root.appendChild(notice);
  root.appendChild(E('section', { 'class': 'vs-panel', 'aria-labelledby': 'vs-subscriptions-title' }, [
   E('h3', { 'id': 'vs-subscriptions-title' }, t('Subscriptions')), subscriptions
  ]));
  root.appendChild(E('section', { 'class': 'vs-panel vs-server-panel', 'aria-labelledby': 'vs-servers-title' }, [
   E('div', { 'class': 'vs-panel-head vs-server-head' }, [
    E('div', {}, [E('h3', { 'id': 'vs-servers-title' }, t('Servers')), count]),
    E('div', { 'class': 'vs-search' }, [E('label', { 'for': 'vs-search' }, t('Search servers')), search])
   ]), rows, empty
  ]));
  root.appendChild(E('details', { 'class': 'vs-panel vs-help' }, [
   E('summary', {}, t('How automatic selection works')),
   E('p', {}, t('The full list is checked about every 3 minutes, and the selected server about every 30 seconds. After two failed checks, the router tries to switch to a reachable backup. Switching to a faster server requires two readings, an improvement of at least 20% and 30 ms, and a 3-minute wait after the last switch.')),
   E('p', {}, t('HTTPS latency measures how long a request through the VPN takes. It is not ICMP ping or download speed. Country names come from your subscription. A server switch applies to new connections; existing connections may keep using the previous server.')),
   E('p', {}, t('The active subscription refreshes about every 30 minutes. If a refresh fails, the previous servers stay in place and the router retries in 15 minutes.')),
   meta
  ]));
  paint();
  poll.add(function() { return sending ? Promise.resolve() : fetchStatus(); }, 5);
  return root;
 }
});
