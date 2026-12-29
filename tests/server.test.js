import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/server.js';
import { demoCsv } from './helpers.js';

const dirs = [];
const folder = () => { const d = mkdtempSync(join(tmpdir(), 'collections-')); dirs.push(d); return d; };
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const caller = (base) => async (method, path, { user = 'senior-g', key, body, csv, headers = {} } = {}) => {
  const h = { 'x-user': encodeURIComponent(user), ...headers };
  if (key) h['idempotency-key'] = encodeURIComponent(key);
  if (csv !== undefined) h['content-type'] = 'text/csv';
  const res = await fetch(base + path, { method, headers: h, body: csv ?? (body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)) });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* не JSON */ }
  return { code: res.status, body: json, text };
};
async function up(dir = folder(), extra = {}) {
  const app = createApp({ dir, ...extra });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const call = caller(`http://127.0.0.1:${app.server.address().port}`);
  return { app, call, dir, stop: () => new Promise((r) => { app.server.close(r); app.server.closeAllConnections(); }) };
}
const id = encodeURIComponent('ДМ-1017');

test('полный путь через API и повторы с тем же ключом', async () => {
  const { app, call, stop } = await up();
  const load = await call('POST', '/api/imports', { user: 'crm', key: 'файл-1', csv: demoCsv('2027-02-02') });
  assert.equal(load.code, 200); assert.equal(load.body.added, 22); assert.equal(load.body.bad.length, 2);
  assert.equal((await call('POST', '/api/imports', { user: 'crm', key: 'файл-1', csv: demoCsv('2027-02-02') })).body.repeated, true);
  assert.equal((await call('GET', '/api/queue')).body[0].contractId, 'ДМ-1017');
  const card = await call('GET', `/api/contracts/${id}`);
  assert.equal(card.body.recommendation.action, 'contact');
  const permit = await call('POST', `/api/contracts/${id}/permits`, { key: 'допуск-1', body: {} });
  assert.equal(permit.body.status, 'permitted');
  const ask = { key: 'контакт-1', body: { permitId: permit.body.permitId } };
  const one = await call('POST', '/api/contacts', ask);
  const two = await call('POST', '/api/contacts', ask);
  assert.deepEqual([one.body.repeated, two.body.repeated, one.body.contactId === two.body.contactId], [false, true, true]);
  assert.equal(Object.keys(app.channels.memory.messages).length, 1);
  await call('POST', '/api/demo', { body: { now: '2027-02-02T10:05:00+05:00' } });
  assert.equal((await call('GET', `/api/contacts/${encodeURIComponent(one.body.contactId)}`)).body.status, 'delivered');
  const pay = { user: 'crm', body: { eventId: 'оплата-1', type: 'payment', contractId: 'ДМ-1017', ref: 'ПЛ-1', amount: 33400 } };
  assert.equal((await call('POST', '/api/events', pay)).body.effect, 'full');
  const size = app.storage.lines.length;
  assert.equal((await call('POST', '/api/events', pay)).body.repeated, true);
  assert.equal(app.storage.lines.length, size);
  const no = await call('POST', `/api/contracts/${id}/permits`, { key: 'допуск-2', body: {} });
  assert.equal(no.code, 422); assert.equal(no.body.status, 'blocked');
  const panel = await call('GET', '/api/panel', { user: 'head-d' });
  assert.equal(panel.body.segments[0].paid, 1);
  assert.doesNotMatch(panel.text, /Специалист|spec-|senior/);
  assert.equal((await call('GET', '/api/journal/check')).body.ok, true);
  await stop();
});

test('отказы: без ключа, чужой, нет прав, другой запрос с тем же ключом, плохое тело, чужие файлы', async () => {
  const { call, stop } = await up();
  await call('POST', '/api/imports', { user: 'crm', key: 'файл-1', csv: demoCsv('2027-02-02') });
  const codes = async (...a) => (await call(...a)).code;
  assert.equal(await codes('POST', `/api/contracts/${id}/permits`, { body: {} }), 400);
  assert.equal(await codes('GET', '/api/queue', { user: 'никто' }), 401);
  assert.equal(await codes('GET', '/api/panel', { user: 'spec-a' }), 403);
  assert.equal(await codes('GET', '/api/contracts/x'), 404);
  assert.equal(await codes('GET', '/api/%E0%A4%A'), 400);
  assert.equal(await codes('GET', '/api/нет'), 404);
  assert.equal(await codes('GET', '/api/imports'), 405);
  assert.equal(await codes('POST', '/api/events', { user: 'crm', body: '{' }), 400);
  assert.equal(await codes('POST', '/api/events', { user: 'crm', body: '[]' }), 400);
  assert.equal(await codes('POST', '/api/imports', { user: 'crm', key: 'файл-1', csv: 'другое' }), 409);
  assert.equal(await codes('POST', '/api/imports', { user: 'crm', key: 'файл-2', csv: 'x'.repeat(2_100_000) }), 413);
  assert.equal(await codes('POST', '/api/demo', { body: { now: '2020-01-01T00:00:00Z' } }), 409);
  // Нельзя выдать себя за сотрудника через тело события.
  assert.equal(await codes('POST', '/api/events', { user: 'spec-a', body: { eventId: 'хитрость', type: 'payment', contractId: 'ДМ-1017', ref: 'x', amount: 1, actor: 'crm' } }), 403);
  for (const p of ['/var/journal.jsonl', '/server/server.js', '/.git/config', '/web/../package.json', '/web/..%5c..%5cpackage.json', '/core/..%2f..%2fserver/server.js']) assert.notEqual(await codes('GET', p), 200, p);
  await stop();
});

test('перезапуск сохраняет всё, оборванная последняя строка не считается', async () => {
  const a = await up();
  await a.call('POST', '/api/imports', { user: 'crm', key: 'файл-1', csv: demoCsv('2027-02-02') });
  const seq = a.app.engine.state.seq;
  await a.stop();
  appendFileSync(join(a.dir, 'journal.jsonl'), '[{"seq":99999,"type":"payme');
  const b = await up(a.dir);
  assert.equal(b.app.engine.state.seq, seq);
  assert.ok(b.app.engine.verify().ok);
  assert.ok((await b.call('GET', '/api/queue')).body.length > 15);
  await b.stop();
});

/** Настоящий отдельный процесс, который убивает себя между записями. */
function launch(dir, crashAt = '') {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server/server.js', import.meta.url))], { env: { ...process.env, PORT: '0', DATA_DIR: dir, CRASH_AT: crashAt }, stdio: ['ignore', 'pipe', 'inherit'] });
  const gone = new Promise((r) => { child.once('exit', r); });
  return new Promise((ok) => child.stdout.once('data', (d) => ok({ call: caller(/http:\/\/[^/]+/.exec(String(d))[0]), child, gone })));
}
test('процесс убит между записью в журнал и отправкой: после запуска тот же запрос не создаёт дубль', async () => {
  for (const [place, messages, status] of [['beforeSend', 0, 'not_sent'], ['afterSend', 1, 'accepted']]) {
    const dir = folder();
    const first = await launch(dir, place);
    await first.call('POST', '/api/imports', { user: 'crm', key: 'файл-1', csv: demoCsv('2027-02-02') });
    const p = await first.call('POST', `/api/contracts/${id}/permits`, { key: 'допуск-1', body: {} });
    const ask = { key: 'контакт-1', body: { permitId: p.body.permitId } };
    await assert.rejects(first.call('POST', '/api/contacts', ask));
    await first.gone;
    const second = await launch(dir);
    const again = await second.call('POST', '/api/contacts', ask);
    assert.deepEqual([again.body.status, again.body.repeated], [status, true]);
    assert.equal((await second.call('GET', '/api/journal/check')).body.ok, true);
    second.child.kill(); await second.gone;
    let memory = { messages: {} }; try { memory = JSON.parse(readFileSync(join(dir, 'channel.json'), 'utf8')); } catch { /* канал ничего не видел */ }
    assert.equal(Object.keys(memory.messages).length, messages);
  }
});

test('описание API совпадает с сервером', async () => {
  const { app, stop } = await up();
  const doc = readFileSync(new URL('../docs/api.md', import.meta.url), 'utf8');
  const listed = [...doc.matchAll(/^### (GET|POST) (\/api\S*)/gm)].map((m) => `${m[1]} ${m[2]}`).sort();
  assert.deepEqual(listed, [...app.routes].sort());
  await stop();
});

test('журнал изменён на диске: сервер не стартует и говорит почему', async () => {
  const a = await up();
  await a.call('POST', '/api/imports', { user: 'crm', key: 'файл-1', csv: demoCsv('2027-02-02') });
  await a.stop();
  const file = join(a.dir, 'journal.jsonl');
  writeFileSync(file, readFileSync(file, 'utf8').replace('33400', '33500'));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server/server.js', import.meta.url))], { env: { ...process.env, PORT: '0', DATA_DIR: a.dir }, stdio: ['ignore', 'ignore', 'pipe'] });
  let said = ''; child.stderr.on('data', (d) => { said += d; });
  assert.equal(await new Promise((r) => { child.once('close', r); }), 1);
  assert.match(said, /Журнал нарушен: запись \d+ изменена после создания\. Модуль не запущен/);
});

test('порт занят: сервер говорит, что делать', async () => {
  const a = await up();
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server/server.js', import.meta.url))], { env: { ...process.env, PORT: String(a.app.server.address().port), DATA_DIR: folder() }, stdio: ['ignore', 'ignore', 'pipe'] });
  let said = ''; child.stderr.on('data', (d) => { said += d; });
  assert.equal(await new Promise((r) => { child.once('close', r); }), 1);
  assert.match(said, /уже занят.*PORT/);
  await a.stop();
});
