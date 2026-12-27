'use strict';
'require view';
'require rpc';
'require poll';
'require ui';

var getStatus = rpc.declare({ object: 'luci.vpn-selector', method: 'status', expect: {} });
var runAction = rpc.declare({ object: 'luci.vpn-selector', method: 'action', params: ['action', 'id', 'url', 'name', 'device'], expect: {} });

var actions = {
 vpn_enable: 'Включаем VPN…',
 vpn_disable: 'Выключаем VPN…',
 auto: 'Подбираем сервер…',
 manual: 'Переключаем сервер…',
 probe: 'Проверяем выбранный сервер…',
 refresh: 'Обновляем подписку…',
 'switch-subscription': 'Проверяем новую подписку…',
 'add-subscription': 'Добавляем подписку…',
 'edit-subscription': 'Сохраняем подписку…',
 'delete-subscription': 'Удаляем подписку…'
};

function date(ts) {
 return ts ? new Date(ts * 1000).toLocaleString() : 'ещё не выполнялось';
}

function message(error) {
 return error && error.message ? error.message : String(error || 'Не удалось получить данные');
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
 if (node.alive === true) return [node.delay == null ? 'Доступен' : node.delay + ' мс', 'good'];
 if (node.alive === false) return ['Нет ответа', 'bad'];
 return ['Нет свежего замера', 'neutral'];
}

return view.extend({
 handleSave: null,
 handleSaveApply: null,
 handleReset: null,

 load: function() {
  return getStatus().catch(function(error) { return { error: message(error) }; });
 },

 render: function(initial) {
  var readOnly = this.readonly || (typeof L.hasViewPermission === 'function' && !L.hasViewPermission());
  var data = initial && (initial.error || Array.isArray(initial.nodes)) ? initial :
   { error: 'Роутер не вернул статус VPN' };
  var stale = !!data.error, query = '', focusReturn = null;
  var sending = false, activeAction = '', request = 0, lastJob = data.job && data.job.time || 0;
  var aliasState = Object.create(null);
  var root = E('div', { 'class': 'vpn-selector' });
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
  var rows = E('ul', { 'class': 'vs-nodes', 'aria-label': 'Серверы' });
  var empty = E('p', { 'class': 'vs-muted vs-empty', 'role': 'status' });
  var meta = E('dl', { 'class': 'vs-meta' });
  var search = E('input', {
   'id': 'vs-search', 'type': 'search', 'placeholder': 'Страна, сервер или протокол',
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
   var current = ++request;
   return getStatus().then(function(status) {
    if (current !== request) return;
    if (!status || status.error || !Array.isArray(status.nodes))
     throw new Error(status && status.error || 'Роутер не вернул статус VPN');
    function visibleStatus(key, value) { return key === 'updated' ? undefined : value; }
    var changed = stale || JSON.stringify(data, visibleStatus) !== JSON.stringify(status, visibleStatus);
    data = status;
    stale = false;
    if (data.job && data.job.time > lastJob) {
     if ((lastJob || activeAction) && data.job.message)
      ui.addNotification(null, E('p', {}, data.job.message), data.job.ok ? 'info' : 'error');
     lastJob = data.job.time;
    }
    if (!data.busy && !sending) activeAction = '';
    if (changed) paint();
   }).catch(function(error) {
    if (current !== request || stale) return;
    stale = true;
    if (!Array.isArray(data.nodes)) data = { error: message(error) };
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
    if (!result || result.ok !== true || result.error)
     throw new Error(result && result.error || 'Роутер не принял запрос');
    return fetchStatus().then(function() { return true; });
   }).catch(function(error) {
    ui.addNotification(null, E('p', {}, message(error)), 'error');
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
    'placeholder': item ? 'Пусто — сохранить прежнюю' : 'https://…',
    'disabled': item && item.active ? true : null, 'style': 'width:100%' });
   var device = E('input', { 'type': 'checkbox', 'checked': item && item.device ? true : null,
    'disabled': item && item.active ? true : null });
   ui.showModal(item ? 'Изменить подписку' : 'Добавить подписку', [
    E('p', {}, [E('label', { 'for': 'vs-sub-name' }, 'Название подписки'), name]),
    E('p', {}, [E('label', { 'for': 'vs-sub-url' }, 'HTTPS-ссылка подписки'), url]),
    E('label', {}, [device, ' Передавать провайдеру идентификатор роутера (нужно для KavkazVPN)']),
    E('p', {}, 'Это может занять слот устройства у провайдера. Ссылка хранится только на роутере. Сохранение не переключает VPN.'),
    item && item.active ? E('p', {}, 'У активной подписки можно менять название. Для изменения ссылки сначала подключите другую подписку.') : '',
    E('div', { 'class': 'right' }, [
     E('button', { 'type': 'button', 'class': 'cbi-button', 'click': ui.hideModal }, 'Отмена'), ' ',
     E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-apply', 'click': function(ev) {
      var save = ev.currentTarget;
      save.disabled = true;
      submit(item ? 'edit-subscription' : 'add-subscription', item ? item.id : '',
       url.value.trim(), name.value.trim(), device.checked ? 'yes' : 'no')
       .then(function(ok) { if (ok) ui.hideModal(); else save.disabled = false; });
     } }, 'Сохранить')
    ])
   ]);
  }

  function removeSubscription(item) {
   ui.showModal('Удалить подписку?', [
    E('p', {}, 'Удалить «' + item.name + '» из роутера? Активное подключение сохранится.'),
    E('div', { 'class': 'right' }, [
     E('button', { 'type': 'button', 'class': 'cbi-button', 'click': ui.hideModal }, 'Отмена'), ' ',
     E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-negative', 'click': function(ev) {
      var remove = ev.currentTarget;
      remove.disabled = true;
      submit('delete-subscription', item.id)
       .then(function(ok) { if (ok) ui.hideModal(); else remove.disabled = false; });
     } }, 'Удалить')
    ])
   ]);
  }

  function paintHero() {
   var enabled = data.vpn_enabled, known = typeof enabled === 'boolean' && !stale;
   var available = known && data.vpn_available !== false;
   var powerPending = (activeAction === 'vpn_enable' || activeAction === 'vpn_disable') && (sending || data.busy);
   var state = powerPending ? actions[activeAction] : stale ? 'Статус неизвестен' :
    !available ? 'Переключатель недоступен' : enabled ? 'VPN включён' : 'VPN выключен';
   var label = !available ? 'Управление недоступно' : enabled ? 'Выключить VPN' : 'Включить VPN';
   var description = stale ? 'Не удалось подтвердить состояние VPN.' :
    !available ? data.vpn_message || 'Роутер пока не сообщил состояние переключателя.' :
    enabled ? 'Через VPN идут только соединения, для которых настроены правила PBR.' :
     'Правила VPN на паузе. Новые соединения идут по обычному маршруту (как правило, через WAN). Проверки и выбор сервера остаются доступны.';

   hero.className = 'vs-panel vs-hero vs-hero--' + (powerPending ? 'pending' : available && enabled ? 'on' : 'off');
   if (powerTitle.textContent !== state) powerTitle.textContent = state;
   power.disabled = !!blocked() || !available;
   power.setAttribute('aria-label', label);
   powerLabel.textContent = powerPending ? 'Ждём подтверждения роутера' : readOnly ? 'Только просмотр' : label;
   powerDescription.textContent = description;
  }

  function paintSelected() {
   var nodes = data.nodes || [], active = nodes.find(function(node) { return node.id === data.active; });
   var manual = data.mode === 'manual';
   var healthy = nodes.filter(function(node) { return node.alive === true; }).length;
   var probe = stale ? ['Статус проверки неизвестен', 'neutral'] :
    activeAction === 'probe' && (sending || data.busy) ? ['Проверяем HTTPS…', 'wait'] :
    data.probe_ok === true ? ['HTTPS работает', 'good'] :
    data.probe_ok === false ? ['HTTPS не отвечает', 'bad'] : ['Ожидает проверки HTTPS', 'neutral'];
   selected.replaceChildren(
    E('div', { 'class': 'vs-panel-head' }, [
     E('h3', { 'id': 'vs-selected-title' }, 'Выбранный сервер'),
     pill(manual ? 'Ручной выбор' : 'Автовыбор', manual ? 'neutral' : 'accent')
    ]),
    E('p', { 'class': 'vs-selected-name' }, active ? active.name : 'Сервер ещё не выбран'),
    E('p', { 'class': 'vs-protocol' }, active ? protocol(active) : 'Серверы появятся после загрузки подписки.'),
    E('div', { 'class': 'vs-pills' }, [
     pill(probe[0], probe[1]),
     active && active.alive === true && active.delay != null ? pill(active.delay + ' мс', 'neutral') : ''
    ]),
    E('p', { 'class': 'vs-muted vs-selected-count' },
     'Доступны ' + healthy + ' из ' + nodes.length + ' · Профилей в подписке: ' + (data.profiles || 0)),
    manual ? E('p', { 'class': 'vs-muted' }, 'Сервер закреплён. Чтобы снова подбирать сервер автоматически, включите автовыбор.') : '',
    E('div', { 'class': 'vs-actions' }, [
     actionButton('Автоматический выбор', 'auto', '', 'primary'),
     actionButton('Проверить выбранный', 'probe'),
     actionButton('Обновить подписку', 'refresh')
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
   var text = query ? 'Найдено: ' + filtered.length + ' из ' + nodes.length : 'Всего: ' + nodes.length;
   if (count.textContent !== text) count.textContent = text;
   var cards = filtered.map(function(node) {
    var active = node.id === data.active;
    var pinned = data.mode === 'manual' && node.id === data.manual;
    var names = aliases(node), health = nodeHealth(node);
    var choose = button(pinned ? 'Закреплён' : 'Выбрать', 'manual:' + node.id,
     function() { submit('manual', node.id); }, active ? 'primary' : '');
    choose.setAttribute('aria-label', (pinned ? 'Закреплён: ' : 'Выбрать: ') + node.name);
    return E('li', { 'class': 'vs-node' + (active ? ' vs-node--active' : '') }, [
     E('div', { 'class': 'vs-node-name' }, [
      E('div', { 'class': 'vs-node-title' }, [E('strong', {}, node.name), active ? pill('Выбран', 'accent') : '']),
      E('p', { 'class': 'vs-protocol' }, protocol(node)),
      names.length > 1 ? E('details', {
       'class': 'vs-aliases', 'open': aliasState[node.id] ? true : null,
       'toggle': function(ev) { aliasState[node.id] = ev.currentTarget.open; }
      }, [
       E('summary', { 'data-vs-focus': 'aliases:' + node.id }, 'В ' + names.length + ' профилях'),
       E('p', {}, names.join('; '))
      ]) : ''
     ]),
     E('div', { 'class': 'vs-node-health' }, [
      pill(health[0], health[1]),
      E('p', { 'class': 'vs-muted vs-checked' }, node.checked ?
       [node.alive == null ? 'Последняя проверка: ' : 'Проверено: ',
        E('time', { 'datetime': new Date(node.checked * 1000).toISOString() },
         new Date(node.checked * 1000).toLocaleTimeString())] : 'Ещё не проверяли')
     ]),
     choose
    ]);
   });
   rows.replaceChildren.apply(rows, cards);
   empty.hidden = !!cards.length;
   var emptyText = data.error ? 'Список пока недоступен.' : query ?
    'Ничего не найдено. Попробуйте другое название или протокол.' : 'Серверов пока нет. Проверьте подписку.';
   if (empty.textContent !== emptyText) empty.textContent = emptyText;
  }

  function paintSubscriptions() {
   var sources = data.subscriptions || [];
   var cards = sources.map(function(item) {
    return E('li', { 'class': 'vs-subscription' }, [
     E('div', { 'class': 'vs-subscription-name' }, [
      E('div', { 'class': 'vs-node-title' }, [
       E('strong', {}, item.name), item.active ? pill('Активна', 'accent') : ''
      ]),
      E('p', { 'class': 'vs-muted' }, item.host || '—')
     ]),
     E('div', { 'class': 'vs-actions' }, [
      item.active ? '' : actionButton('Подключить', 'switch-subscription', item.id, 'primary'),
      button('Изменить', 'edit:' + item.id, function() { editSubscription(item); }),
      item.active ? '' : button('Удалить', 'remove:' + item.id, function() { removeSubscription(item); }, 'danger')
     ])
    ]);
   });
   subscriptions.replaceChildren(
    cards.length ? E('ul', { 'class': 'vs-source-list' }, cards) : E('p', { 'class': 'vs-muted' }, 'Нет добавленных подписок.'),
    button('Добавить подписку', 'add-subscription', function() { editSubscription(null); }, 'primary'),
    E('p', { 'class': 'vs-muted vs-subscription-note' }, 'Активна одна подписка. Перед переключением новая подписка загружается и проверяется. При ошибке сохраняется прежнее подключение. Правила PBR и DNS не меняются.')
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
   if (stale) lines.push(data.error ? 'Не удалось получить статус: ' + data.error :
    'Связь с роутером потеряна. Показаны последние полученные данные.');
   if (sending || data.busy) lines.push(actions[activeAction] || 'Выполняется операция. Страница обновится автоматически.');
   if (data.update && data.update.ok === false && data.update.message) lines.push(data.update.message);
   if (data.health === 'no_healthy' && data.mode !== 'manual')
    lines.push('Свежих успешных замеров нет. Сохраняется последний выбранный сервер.');
   var noticeText = lines.join(' ');
   if (notice.textContent !== noticeText) notice.textContent = noticeText;
   notice.hidden = !lines.length;
   meta.replaceChildren(
    E('dt', {}, 'Источник'), E('dd', {}, data.subscription_host || 'не задан'),
    E('dt', {}, 'Обновление подписки'), E('dd', {}, date(data.fetched_at)),
    E('dt', {}, 'Проверка выбранного сервера'), E('dd', {}, date(data.last_probe)),
    E('dt', {}, 'Последнее переключение'), E('dd', {}, date(data.last_switch))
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
   E('h2', {}, 'VPN-селектор'),
   E('p', { 'class': 'vs-muted' }, ['Выбор сервера для трафика по правилам ',
    E('a', { 'href': L.url('admin/services/pbr') }, 'PBR → Policies'), '.'])
  ]));
  root.appendChild(E('div', { 'class': 'vs-top' }, [hero, selected]));
  root.appendChild(notice);
  root.appendChild(E('section', { 'class': 'vs-panel', 'aria-labelledby': 'vs-subscriptions-title' }, [
   E('h3', { 'id': 'vs-subscriptions-title' }, 'Подписки'), subscriptions
  ]));
  root.appendChild(E('section', { 'class': 'vs-panel vs-server-panel', 'aria-labelledby': 'vs-servers-title' }, [
   E('div', { 'class': 'vs-panel-head vs-server-head' }, [
    E('div', {}, [E('h3', { 'id': 'vs-servers-title' }, 'Серверы'), count]),
    E('div', { 'class': 'vs-search' }, [E('label', { 'for': 'vs-search' }, 'Поиск серверов'), search])
   ]), rows, empty
  ]));
  root.appendChild(E('details', { 'class': 'vs-panel vs-help' }, [
   E('summary', {}, 'Как работает автовыбор'),
   E('p', {}, 'Весь список проверяется примерно раз в 3 минуты, выбранный сервер — раз в 30 секунд. При двух неудачных проверках выбирается доступный запасной. Переход на более быстрый вариант требует двух замеров, выигрыша не менее 20% и 30 мс и паузы 3 минуты после прошлой смены.'),
   E('p', {}, 'Пинг HTTPS — время запроса через VPN, а не ICMP-пинг и не скорость скачивания. Страна указана по названию из подписки. Автопереключение применяется к новым соединениям; уже открытые соединения остаются на прежнем сервере.'),
   E('p', {}, 'Активная подписка обновляется примерно каждые 30 минут. При ошибке прежние серверы сохраняются, а повторная попытка выполняется через 15 минут.'),
   meta
  ]));
  paint();
  poll.add(function() { return sending ? Promise.resolve() : fetchStatus(); }, 5);
  return root;
 }
});
