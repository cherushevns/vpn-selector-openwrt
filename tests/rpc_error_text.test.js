'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'files/www/luci-static/resources/view/vpn-selector/error-text.js'), 'utf8');
const po = fs.readFileSync(path.join(root, 'packaging/openwrt/po/errors.ru.po'), 'utf8');
const { translate } = vm.runInNewContext('(function () {\n' + source + '\n}())', { baseclass: { extend: methods => methods } });
const dictionary = new Map(
 [...po.matchAll(/^msgctxt "vpn-selector-errors"\nmsgid (".+")\nmsgstr (".+")$/gm)]
  .map(match => [JSON.parse(match[1]), JSON.parse(match[2])])
);
const fallback = 'VPN Selector did not provide a recognized message.';
const english = (id, context) => {
 assert.equal(context, 'vpn-selector-errors');
 assert.ok(dictionary.has(id), 'Missing Russian translation: ' + id);
 return id;
};
const russian = (id, context) => dictionary.get(english(id, context));

assert.ok(dictionary.size > 60);
const worker = fs.readFileSync(path.join(root, 'files/usr/libexec/vpn-selector/worker'), 'utf8');
for (const [, message] of worker.matchAll(/update_fail '([^']+)'/g)) {
 assert.equal(translate(message, english), message);
 assert.equal(translate(message, russian), dictionary.get(message));
}
for (const [id, ru] of dictionary) {
 assert.equal(translate(id, english), id);
 assert.equal(translate(id, russian), ru);
 if (id !== fallback) {
  assert.equal(translate(ru, english), id, 'Legacy stored Russian message has an English fallback');
  assert.equal(translate(ru, russian), ru);
 }
}
for (const unknown of [null, 17, {}, new Error('api token fixture-secret'),
 'TypeError: /etc/vpn-selector/settings.json fixture-secret', '<script>fixture-secret</script>',
 'https://vpn.example.invalid/fixture-secret', '__proto__', 'constructor',
 'PBR is not configured or is disabled. fixture-secret']) {
 assert.equal(translate(unknown, english), fallback);
 assert.equal(translate(unknown, russian), dictionary.get(fallback));
}
assert.equal(translate('Invalid request.'), 'Invalid request.');
console.log('VPN Selector backend translations: ' + dictionary.size + ' catalog entries passed');
