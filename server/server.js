// Небольшой сервер: тот же модуль за REST API и та же страница. Описание запросов: docs/api.md.
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BEHAVIOURS, TestChannels } from '../core/channels.js';
import { decodeText } from '../core/csv.js';
import { Engine } from '../core/engine.js';
import { SYSTEM, person } from '../core/roles.js';
import { iso, ms } from '../core/time.js';
import model from '../model/model.js';
import { LIMITS, SOURCES, STATUS_TEXT } from '../settings/limits.js';
import { FileStorage, channelDisk } from './files.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LIMIT = 2_000_000;
const CODES = { forbidden: 403, unknown_user: 401, not_found: 404, key_reused: 409, conflict: 409, closed: 409, same_person: 409, clock_back: 409, dead: 503 };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.csv': 'text/csv', '.svg': 'image/svg+xml', '.json': 'application/json' };
// Наружу отдаются только эти места. Папка с журналом сюда не входит.
const OPEN = ['index.html', 'web', 'core', 'settings', 'model', 'data'];

export function createApp({ dir, start = '2027-02-02T10:00:00+05:00', hooks = {} }) {
  const storage = new FileStorage(dir);
  const channels = new TestChannels(channelDisk(dir));
  const clock = { t: ms(start), now() { return this.t; } };
  const last = storage.read().at(-1);
  if (last) clock.t = Math.max(clock.t, ms(JSON.parse(last).at(-1).at));
  const engine = new Engine({ storage, channels, model, clock, hooks });

  const routes = [
    ['POST', '/api/imports', (r) => engine.importCsv({ csv: r.type === 'text/csv' ? r.text : r.body.csv, key: r.key, actor: r.actor })],
    ['GET', '/api/queue', (r) => engine.queue(r.actor)],
    ['GET', '/api/contracts/:id', (r) => engine.card(r.id, r.actor)],
    ['POST', '/api/contracts/:id/recommendation', (r) => engine.recommend({ contractId: r.id, actor: r.actor })],
    ['POST', '/api/contracts/:id/permits', (r) => engine.permit({ ...pick(r.body, 'channel', 'template', 'reason'), contractId: r.id, key: r.key, actor: r.actor })],
    ['POST', '/api/contacts', (r) => engine.contact({ permitId: r.body.permitId, key: r.key, actor: r.actor })],
    ['GET', '/api/contacts/:id', (r) => { const v = engine.contactView(r.id); engine.must(r.actor, 'card', v.contractId); return v; }],
    ['POST', '/api/events', (r) => engine.event({ ...pick(r.body, 'eventId', 'type', 'contractId', 'ref', 'amount', 'paidAt', 'until', 'channel', 'contactId', 'status'), ...(r.actor.id === SYSTEM.id ? {} : { actor: r.actor }) })],
    ['POST', '/api/contracts/:id/assignment', (r) => engine.reassign({ ...pick(r.body, 'to', 'reason'), contractId: r.id, key: r.key, actor: r.actor })],
    ['POST', '/api/contracts/:id/lift', (r) => engine.lift({ ...pick(r.body, 'kind', 'reason'), contractId: r.id, key: r.key, actor: r.actor })],
    ['POST', '/api/contracts/:id/confirmation', (r) => engine.confirm({ ...pick(r.body, 'channel', 'reason'), contractId: r.id, key: r.key, actor: r.actor })],
    ['GET', '/api/panel', (r) => engine.panel(r.actor)],
    ['GET', '/api/journal', (r) => engine.journal(r.actor)],
    ['GET', '/api/journal/check', (r) => { engine.must(r.actor, 'journal'); return engine.verify(); }],
    ['GET', '/api/model', () => model],
    ['GET', '/api/limits', () => ({ limits: LIMITS, sources: SOURCES, statuses: STATUS_TEXT })],
    ['GET', '/api/demo', () => ({ now: iso(clock.t), channel: channels.behaviour })],
    ['POST', '/api/demo', (r) => {
      if (r.body.channel !== undefined) { if (!Object.hasOwn(BEHAVIOURS, r.body.channel)) throw fail(400, 'Такого поведения канала нет'); channels.behaviour = r.body.channel; }
      if (r.body.now !== undefined) { const t = ms(r.body.now); if (t < clock.t) throw fail(409, 'Часы демо идут только вперёд'); clock.t = t; engine.collect(); }
      if (r.body.sync !== undefined) engine.syncDay({ key: String(r.body.sync) });
      return { now: iso(clock.t), channel: channels.behaviour };
    }],
  ];

  async function api(req, url) {
    const path = decodeURIComponent(url.pathname);
    const parts = path.split('/');
    let known = false;
    for (const [method, pattern, run] of routes) {
      const want = pattern.split('/');
      if (want.length !== parts.length || !want.every((w, i) => w.startsWith(':') || w === parts[i])) continue;
      known = true;
      if (method !== req.method) continue;
      const id = want.includes(':id') ? parts[want.indexOf(':id')] : undefined;
      const r = { id, key: headerText(req.headers['idempotency-key']), actor: person(headerText(req.headers['x-user']) ?? ''), body: {}, type: (req.headers['content-type'] ?? '').split(';')[0].trim() };
      if (method === 'POST') {
        r.text = await readBody(req, r.type === 'text/csv' ? decodeText : (b) => b.toString('utf8'));
        if (r.type !== 'text/csv') {
          try { r.body = r.text ? JSON.parse(r.text) : {}; } catch { throw fail(400, 'Тело запроса не читается как JSON'); }
          if (r.body === null || typeof r.body !== 'object' || Array.isArray(r.body)) throw fail(400, 'Нужен объект JSON');
        }
      }
      const result = run(r);
      // Остановленный контакт — это отказ, а не успех.
      return [result?.status === 'blocked' ? 422 : 200, result];
    }
    throw fail(known ? 405 : 404, known ? 'Этот адрес принимает другой вид запроса' : 'Такого адреса нет');
  }

  const server = createServer(async (req, res) => {
    const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(body); };
    try {
      const url = new URL(req.url, 'http://local');
      if (url.pathname.startsWith('/api/')) { const [code, body] = await api(req, url); send(code, JSON.stringify(body)); return; }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw fail(405, 'Только чтение');
      const file = pageFile(decodeURIComponent(url.pathname));
      if (!file) throw fail(404, 'Такой страницы нет');
      send(200, readFileSync(file), TYPES[extname(file)] ?? 'application/octet-stream');
    } catch (e) {
      const known = e.name === 'Refusal' || e.http;
      const code = e.http ?? (e.name === 'Refusal' ? CODES[e.code] ?? 400 : /Непонятное время|URI malformed/.test(e.message) ? 400 : 500);
      if (code === 500) console.error(e);
      send(code, JSON.stringify({ error: e.code && known ? e.code : code === 500 ? 'internal' : 'bad_request', text: code === 500 ? 'Внутренняя ошибка. Запрос не выполнен.' : known ? e.message : 'Запрос составлен неверно' }));
    }
  });
  return { server, engine, storage, channels, clock, routes: routes.map(([m, p]) => `${m} ${p}`) };
}

const pick = (o, ...keys) => Object.fromEntries(keys.filter((k) => Object.hasOwn(o, k)).map((k) => [k, o[k]]));
const fail = (http, text) => Object.assign(new Error(text), { http });
// Заголовки приходят в латинице; русские ключи можно передать в кодировке URL.
const headerText = (v) => { if (v === undefined) return undefined; try { return decodeURIComponent(v); } catch { return v; } };

function readBody(req, decode) {
  return new Promise((done, bad) => {
    const parts = []; let size = 0;
    req.on('data', (p) => { size += p.length; if (size > LIMIT) { bad(fail(413, 'Слишком большой запрос')); req.resume(); } else parts.push(p); });
    req.on('end', () => done(decode(Buffer.concat(parts))));
    req.on('error', bad);
  });
}

function pageFile(path) {
  const clean = normalize(path === '/' ? 'index.html' : path.slice(1));
  if (!OPEN.includes(clean.split(sep)[0]) || clean.includes('..')) return null;
  const file = join(ROOT, clean);
  return existsSync(file) && statSync(file).isFile() ? file : null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 8080);
  const host = process.env.HOST ?? '127.0.0.1';
  const dir = process.env.DATA_DIR ?? join(ROOT, 'var');
  // Для проверки: CRASH_AT=afterJournal обрывает процесс между двумя записями.
  const at = process.env.CRASH_AT;
  const hooks = at ? { [at]: () => process.kill(process.pid, 'SIGKILL') } : {};
  const stop = (text) => { console.error(text); process.exit(1); };
  let app;
  try { app = createApp({ dir, hooks }); } catch (e) { if (e.code !== 'journal_broken') throw e; stop(`${e.message}\nПапка с журналом: DATA_DIR или var. Сохраните её и разберитесь, кто и что менял.`); }
  app.server.on('error', (e) => stop(e.code === 'EADDRINUSE' ? `Порт ${port} уже занят другой программой. Задайте другой: переменная PORT, например 8090.` : e.message));
  app.server.listen(port, host, () => console.log(`Страница: http://${host}:${app.server.address().port}/  Журнал: ${app.storage.lines.length} строк, цепочка цела${app.engine.repaired ? '. Файл карточек не совпал с журналом, карточки собраны заново' : ''}`));
}
