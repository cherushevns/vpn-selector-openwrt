'use strict';
'require baseclass';

// RPC publishes fixed English msgids. Match only exact application messages,
// including legacy Russian values saved on the router by earlier releases.
// Never display unrecognized transport errors, logs, or configuration details.
var fallback = 'VPN Selector did not provide a recognized message.';
var known = Object.create(null);
[
 ["A legacy Xray instance was detected. Stop it and complete migration before refreshing the subscription.", "Обнаружен прежний Xray. Остановите его и выполните миграцию перед обновлением подписки"],
 ["Add the new URL as a separate subscription.", "Добавьте новую ссылку отдельной подпиской"],
 ["All VPN rules were disabled manually. Enable the rules you want to use in PBR.", "Все правила VPN отключены вручную в PBR. Включите нужные правила в PBR."],
 ["Another operation is in progress. Wait for it to finish.", "Операция уже выполняется. Дождитесь завершения."],
 ["Another request is being processed.", "Другой запрос уже обрабатывается"],
 ["Changes applied.", "Изменения применены"],
 ["Could not apply the PBR rules.", "Не удалось применить правила PBR."],
 ["Could not back up the PBR rules.", "Не удалось сохранить копию правил PBR."],
 ["Could not build the configuration. The pinned server may have been removed from the subscription.", "Не удалось собрать конфигурацию. Возможно, закреплённый сервер удалён из подписки"],
 ["Could not complete the operation. Check the VPN status.", "Не удалось выполнить операцию. Проверьте состояние VPN."],
 ["Could not create a device identifier.", "Не удалось создать идентификатор устройства"],
 ["Could not create the PBR recovery journal.", "Не удалось создать журнал изменения PBR."],
 ["Could not pause the PBR rules.", "Не удалось приостановить правила PBR."],
 ["Could not prepare Xray. The previous configuration was kept.", "Не удалось подготовить Xray. Предыдущая конфигурация сохранена"],
 ["Could not prepare the PBR change safely.", "Не удалось подготовить безопасное изменение PBR."],
 ["Could not prepare the PBR rules for applying.", "Не удалось подготовить публикацию правил PBR."],
 ["Could not prepare the subscription request.", "Не удалось подготовить запрос подписки"],
 ["Could not restore the PBR rules.", "Не удалось восстановить правила PBR."],
 ["Could not safely change the PBR rules.", "Не удалось безопасно изменить правила PBR."],
 ["Could not save the PBR rules.", "Не удалось сохранить правила PBR."],
 ["Could not save the settings.", "Ошибка сохранения настроек"],
 ["Could not save the update. The Xray configuration needs to be restored.", "Ошибка сохранения. Требуется восстановление конфигурации Xray"],
 ["Could not save the update. The previous configuration was restored.", "Ошибка сохранения. Восстановлена предыдущая конфигурация"],
 ["Could not verify PBR after switching. Check the PBR configuration and logs in LuCI.", "Состояние PBR не подтверждено после переключения. Проверьте конфигурацию и журнал PBR в LuCI."],
 ["Could not verify that PBR rules are active. Check the PBR service status.", "Не удалось подтвердить работу правил PBR. Проверьте состояние службы PBR."],
 ["Could not verify the VPN switch. Check PBR.", "Не удалось подтвердить переключение VPN. Проверьте PBR"],
 ["Enter a name of up to 80 characters.", "Укажите название до 80 символов"],
 ["Enter a valid HTTPS URL.", "Нужна корректная HTTPS-ссылка"],
 ["Invalid VPN switch parameters.", "Некорректные параметры переключателя VPN"],
 ["Invalid name.", "Некорректное название"],
 ["Invalid request.", "Некорректный запрос"],
 ["PBR did not apply the change. The previous rules were restored.", "PBR не применил изменение. Предыдущие правила восстановлены."],
 ["PBR has no routing rules for the selected VPN.", "В PBR нет правил маршрутизации для выбранного VPN."],
 ["PBR is not configured or is disabled.", "Служба PBR не настроена или отключена."],
 ["PBR settings changed. Apply or discard your PBR changes, then try again.", "Настройки PBR изменились. Примените или отмените правки PBR, затем повторите."],
 ["Paused rules were changed manually. Check your PBR settings.", "Приостановленные правила изменены вручную. Проверьте настройки PBR."],
 ["Start the VPN Selector Manager service to change VPN routing.", "Запустите службу VPN Selector Manager для переключения."],
 ["Subscription not found.", "Подписка не найдена"],
 ["Subscription updated.", "Подписка обновлена"],
 ["Switch to another subscription before changing these connection settings.", "Для изменения подключения сначала выберите другую подписку"],
 ["The VPN Selector Manager service is not running.", "Служба VPN Selector Manager не запущена"],
 ["The VPN interface is not configured in OpenWrt.", "Интерфейс VPN не настроен в OpenWrt."],
 ["The VPN interface name in the settings is invalid.", "Некорректное имя VPN-интерфейса в настройках."],
 ["The VPN switch is not configured. PBR must be running.", "Переключатель не настроен: требуется работающий PBR."],
 ["The active subscription was not found.", "Активная подписка не найдена"],
 ["The new PBR rules failed validation.", "Проверка новых правил PBR не пройдена."],
 ["The new servers failed the HTTPS check. The previous configuration was kept.", "Новые серверы не прошли проверку HTTPS. Предыдущая конфигурация сохранена"],
 ["The new servers were verified and applied.", "Новые серверы проверены и применены"],
 ["The operation failed. Check whether Xray is running.", "Операция не выполнена. Проверьте доступность Xray"],
 ["The saved subscription is invalid.", "Некорректная сохранённая подписка"],
 ["The server is not in the subscription.", "Сервер отсутствует в подписке"],
 ["The server list has not changed.", "Список серверов не изменился"],
 ["The subscription exceeds the limit of 512 unique servers. The previous list was kept.", "В подписке больше 512 уникальных серверов. Предыдущий список сохранён"],
 ["The subscription exceeds the limit of 256 profiles. The previous list was kept.", "В подписке больше 256 профилей. Предыдущий список сохранён"],
 ["The subscription exceeds 8 MiB. The previous list was kept.", "Размер подписки превышает 8 МиБ. Предыдущий список сохранён"],
 ["Expected Xray JSON with an outbounds array in each profile. The previous list was kept.", "Ожидался JSON в формате Xray с массивом outbounds в каждом профиле. Предыдущий список сохранён"],
 ["A server configuration is invalid or unsupported. The previous list was kept.", "В подписке есть неверная или неподдерживаемая конфигурация сервера. Предыдущий список сохранён"],
 ["Could not save the new server list. The previous list was kept.", "Не удалось сохранить новый список серверов. Предыдущий список сохранён"],
 ["Could not import the subscription. The previous list was kept.", "Не удалось импортировать подписку. Предыдущий список сохранён"],
 ["The subscription has no supported servers. The previous list was kept.", "Подписка не содержит поддерживаемых серверов. Предыдущий список сохранён"],
 ["The subscription is unavailable. The previous servers were kept.", "Подписка недоступна. Предыдущие серверы сохранены"],
 ["The subscription is up to date.", "Подписка актуальна"],
 ["There is not enough space to update safely.", "Недостаточно места для безопасного обновления"],
 ["This URL is already saved.", "Эта ссылка уже сохранена"],
 ["Unknown operation.", "Неизвестная операция"],
 ["Unsupported PBR rule. Check your PBR settings.", "Неподдерживаемое правило PBR. Проверьте настройки PBR."],
 ["VPN routing rules are active.", "Правила маршрутизации через VPN включены."],
 ["VPN routing rules are paused.", "Правила маршрутизации через VPN приостановлены."],
 ["VPN rules changed while paused. Check your PBR settings.", "Настройки правил VPN изменились во время паузы. Проверьте настройки PBR."],
 ["VPN rules enabled.", "Правила VPN включены."],
 ["VPN rules paused.", "Правила VPN приостановлены."],
 ["Xray did not start with the new configuration. The update was rolled back.", "Новая конфигурация не запустилась. Выполнен откат"],
 ["Xray did not start with the new configuration. Xray recovery is needed.", "Новая конфигурация не запустилась. Требуется восстановление Xray"],
 ["Xray rejected the new settings. The previous servers were kept.", "Xray не принял новые параметры. Предыдущие серверы сохранены"],
 ["You can save up to 12 subscriptions.", "Можно хранить до 12 подписок"],
 ["You cannot delete the active subscription.", "Нельзя удалить активную подписку"]
].forEach(function(pair) {
 known[pair[0]] = pair[0];
 known[pair[1]] = pair[0];
});
known[fallback] = fallback;

return baseclass.extend({
 translate: function(text, t) {
  var msgid = (typeof text === 'string' && known[text]) || fallback;
  return typeof t === 'function' ? t(msgid, 'vpn-selector-errors') : msgid;
 }
});
