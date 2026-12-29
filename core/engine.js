// Ядро: принимает команды и события, проверяет права, пишет журнал, меняет состояние.
// Порядок записи: 1) журнал, 2) снимок состояния. Журнал главный: после сбоя состояние достраивается по нему.
import { RULES } from '../settings/limits.js';
import { LENDER, LENDER_LINK, LENDER_PHONE, LENDER_PLACE, CHANNELS, PEOPLE, QUEUES, TEMPLATES } from '../settings/work.js';
import { LostAnswer } from './channels.js';
import { readOverdue } from './csv.js';
import { canon, digest, sha256 } from './hash.js';
import { score } from './model.js';
import { Refusal, SYSTEM, allowed, person } from './roles.js';
import { choose, fits, queueOf } from './routing.js';
import { activeStops, check, daysNow, money, place, recommend, segmentOf, stopName } from './rules.js';
import { CONTACT, apply, emptyState } from './state.js';
import { DAY, MINUTE, dateMs, dateText, dayStart, daysBetween, iso, localDate, ms, windowOf } from './time.js';

const ZERO = '0'.repeat(64);
const goodKey = (key) => typeof key === 'string' && /^[\p{L}\d:._-]{4,120}$/u.test(key);

/** Сбой для показа: обрывает работу между двумя записями. */
export class Crash extends Error { constructor(where) { super(`Сбой: ${where}`); this.name = 'Crash'; } }

export function verifyJournal(lines) {
  let prev = ZERO;
  let seq = 0;
  for (const line of lines) {
    let batch;
    try { batch = typeof line === 'string' ? JSON.parse(line) : line; } catch { return { ok: false, seq: seq + 1, why: 'строка журнала не читается' }; }
    for (const e of batch) {
      const { hash, ...rest } = e;
      if (e.seq !== seq + 1) return { ok: false, seq: seq + 1, why: `после записи ${seq} идёт запись ${e.seq}` };
      if (e.prev !== prev) return { ok: false, seq: e.seq, why: `запись ${e.seq} не продолжает предыдущую` };
      if (digest(rest) !== hash) return { ok: false, seq: e.seq, why: `запись ${e.seq} изменена после создания` };
      prev = hash; seq = e.seq;
    }
  }
  return { ok: true, seq, last: prev };
}

export function rebuild(lines) {
  const s = emptyState();
  for (const line of lines) for (const e of JSON.parse(line)) { apply(s, e); s.lastHash = e.hash; }
  return s;
}

/** Испорченный файл карточек не беда: они соберутся из журнала. */
function readState(text) {
  try { const s = JSON.parse(text); return s && Number.isInteger(s.seq) ? { ...emptyState(), ...s } : emptyState(); } catch { return emptyState(); }
}

export class Engine {
  /** @param {{storage:object, channels:object, model:object, clock:{now:()=>number}, hooks?:object}} parts */
  constructor({ storage, channels, model, clock, hooks = {} }) {
    Object.assign(this, { storage, channels, model, clock, hooks });
    this.tx = null;
    this.start();
    this.recover();
  }

  // ---- запись ----
  /** Запуск: с нарушенным журналом модуль не работает, а карточки сверяются с журналом. */
  start() {
    const lines = this.storage.read();
    const chain = verifyJournal(lines);
    if (!chain.ok) throw new Refusal('journal_broken', `Журнал нарушен: ${chain.why}. Модуль не запущен, контактов не будет.`);
    this.load();
    // Журнал пишется раньше карточек. Если карточки ушли вперёд, у журнала отрезан конец.
    if (this.state.seq > chain.seq) throw new Refusal('journal_broken', `Журнал нарушен: в нём ${chain.seq} записей, а карточки знают ${this.state.seq}. Модуль не запущен, контактов не будет.`);
    const truth = rebuild(lines);
    this.repaired = canon(truth) !== canon(this.state);
    if (this.repaired) { this.state = truth; this.storage.saveSnapshot(JSON.stringify(truth)); }
  }

  load() {
    const lines = this.storage.read();
    this.state = readState(this.storage.loadSnapshot());
    let caught = 0;
    for (const line of lines) {
      const batch = JSON.parse(line);
      if (batch.at(-1).seq <= this.state.seq) continue;
      for (const e of batch) { apply(this.state, e); this.state.lastHash = e.hash; caught += 1; }
    }
    if (caught) this.storage.saveSnapshot(JSON.stringify(this.state));
    this.caughtUp = caught;
  }

  now() {
    if (this.dead) throw new Refusal('dead', 'Модуль остановлен сбоем. Нужен перезапуск.');
    const t = this.clock.now();
    if (this.state.lastAt && t < ms(this.state.lastAt)) throw new Refusal('clock_back', 'Часы пошли назад. Запись остановлена.');
    return t;
  }

  add(type, data, who = this.tx.who) {
    const clean = JSON.parse(JSON.stringify(data));
    const entry = { seq: this.state.seq + 1, at: iso(this.tx.now), by: who.id, role: who.role, type, data: clean, prev: this.state.lastHash };
    entry.hash = digest(entry);
    apply(this.state, entry);
    this.state.lastHash = entry.hash;
    this.tx.entries.push(entry);
    return entry;
  }

  /** Все записи одной команды ложатся в журнал одной строкой: либо все, либо ни одной. */
  transaction(who, body) {
    if (this.tx) return body();
    this.tx = { who, now: this.now(), entries: [] };
    try {
      const result = body();
      if (this.tx.entries.length) {
        this.hooks.beforeJournal?.();
        this.storage.append(JSON.stringify(this.tx.entries));
        this.hooks.afterJournal?.();
        this.storage.saveSnapshot(JSON.stringify(this.state));
      }
      return result;
    } catch (error) {
      const wrote = this.tx.entries.length > 0;
      this.tx = null;
      if (error instanceof Crash) this.dead = true; // как упавший процесс: память больше не нужна, нужен новый запуск
      else if (wrote) this.load();
      throw error;
    } finally { this.tx = null; }
  }

  /** Повтор с тем же ключом возвращает прежний ответ и ничего не пишет. */
  once(key, body, run) {
    if (!goodKey(key)) throw new Refusal('no_key', 'Нужен ключ запроса: от 4 до 120 букв, цифр и знаков : . _ -');
    const bodyHash = digest(body);
    const old = Object.hasOwn(this.state.keys, key) ? this.state.keys[key] : null;
    if (old) {
      if (old.bodyHash !== bodyHash) throw new Refusal('key_reused', 'Этот ключ уже был у другого запроса. Ничего не изменилось.');
      return { ...old.result, repeated: true };
    }
    const result = run();
    this.add('request.done', { key, bodyHash, result });
    return { ...result, repeated: false };
  }

  must(actor, action, contractId = undefined) {
    const who = typeof actor === 'string' ? person(actor) : actor;
    if (contractId !== undefined && !Object.hasOwn(this.state.cards, contractId)) throw new Refusal('not_found', 'Такого договора нет');
    const right = allowed(who, action, contractId === undefined ? undefined : this.state.tasks[contractId] ?? null);
    if (!right.ok) {
      this.transaction(who, () => this.add('access.denied', { action, contractId: contractId ?? null, why: right.why }, who));
      throw new Refusal('forbidden', `Нельзя: ${right.why}`);
    }
    return who;
  }

  // ---- загрузка данных ----
  importCsv({ csv, key, actor = SYSTEM }) {
    this.recover();
    const who = this.must(actor, 'import');
    const fileHash = sha256(String(csv));
    return this.transaction(who, () => this.once(key, { fileHash }, () => {
      const read = readOverdue(csv);
      if (read.fatal) throw new Refusal('bad_file', read.fatal);
      const now = this.tx.now;
      const today = localDate(now);
      const touched = [];
      const skipped = [];
      let added = 0; let updated = 0; let closed = 0;
      this.add('import.done', { fileHash, rows: read.good.length + read.bad.length, bad: read.bad, dropped: read.dropped });
      for (const { row } of read.good) {
        const old = this.state.cards[row.contractId];
        const why = this.staleRow(old, row, today);
        if (why) {
          skipped.push({ contractId: row.contractId, why });
          if (old && row.personId !== old.personId && row.dataDate <= today && !old.closedAt && !old.stops.missing) this.add('stop.set', { contractId: row.contractId, kind: 'missing', text: why });
          touched.push(...(old && row.personId !== old.personId ? [row.contractId] : []));
          continue;
        }
        this.saveRow(old, row);
        if (row.crmStatus === 'closed' || !(row.overdue > 0)) {
          this.add('card.closed', { contractId: row.contractId, why: 'закрыт в CRM' });
          this.closeTask(row.contractId, 'закрыт в CRM');
          closed += 1;
        } else if (row.crmStatus === 'dispute' && !this.state.cards[row.contractId].stops.dispute) {
          this.add('stop.set', { contractId: row.contractId, kind: 'dispute', text: 'спор отмечен в CRM' });
        }
        if (old) updated += 1; else added += 1;
        touched.push(row.contractId);
      }
      const missing = this.stopMissing(read, today);
      for (const id of [...touched, ...missing]) this.refresh(id);
      this.routeWaiting();
      return { rows: read.good.length + read.bad.length, added, updated, closed, missing, bad: read.bad, skipped, dropped: read.dropped };
    }));
  }

  /**
   * Выгрузка считается полной. Если открытого договора в новой выгрузке нет или его строка с ошибкой,
   * человек мог уже заплатить. Контакты стоят, пока CRM не пришлёт договор снова или старший не разберётся.
   */
  stopMissing(read, today) {
    const date = read.good.reduce((a, { row }) => (row.dataDate <= today && row.dataDate > a ? row.dataDate : a), '');
    const here = new Set(read.good.map(({ row }) => row.contractId));
    const broken = new Set(read.bad.map((b) => b.contractId));
    const lost = Object.values(this.state.cards).filter((c) => !c.closedAt && c.dataDate < date && !here.has(c.contractId));
    for (const c of lost) {
      if (c.stops.missing) continue;
      this.add('stop.set', { contractId: c.contractId, kind: 'missing', text: broken.has(c.contractId) ? `в выгрузке за ${dateText(dateMs(date))} строка этого договора с ошибкой` : `в выгрузке за ${dateText(dateMs(date))} этого договора нет, сверьте с CRM` });
    }
    return lost.map((c) => c.contractId);
  }

  staleRow(old, row, today) {
    if (row.dataDate > today) return 'дата данных ещё не наступила';
    if (!old) return null;
    if (row.dataDate < old.dataDate) return 'выгрузка старее карточки';
    // Иначе запреты и подтверждения прежнего заёмщика молча пропали бы.
    if (row.personId !== old.personId) return `договор записан на другого заёмщика (был ${old.personId}, стал ${row.personId}), нужна сверка`;
    if (row.crmStatus !== 'closed' && old.lastPaymentAt && row.dataDate <= old.lastPaymentAt.slice(0, 10)) return 'после этих данных была оплата, нужна выгрузка новее';
    if (row.dataDate === old.dataDate && old.rowHash === digest(this.linked(row))) return 'без изменений';
    if (row.crmStatus !== 'closed' && old.closedAt && row.dataDate <= old.closedAt.slice(0, 10)) return 'договор уже закрыт, нужна выгрузка новее';
    return null;
  }

  saveRow(old, row) {
    // Телефоны и почта живут отдельно от журнала. В журнал попадает только номер записи справочника.
    const { contractId, phone, email, phoneConfirmed, emailConfirmed, ...rest } = this.linked(row);
    const reopened = old?.closedAt && row.crmStatus !== 'closed';
    this.add('card.saved', {
      contractId, episode: (old?.episode ?? 0) + (old && !reopened ? 0 : 1), phoneConfirmed, emailConfirmed,
      fields: { ...rest, phoneId: phone, emailId: email, rowHash: digest(this.linked(row)) },
    });
    const card = this.state.cards[contractId];
    for (const kind of ['amount', 'missing']) if (card.stops[kind]) this.add('stop.lifted', { contractId, kind, reason: 'пришла новая выгрузка' });
    // CRM показывает старую просрочку, хотя полная оплата уже была. Верить нельзя ни тому, ни другому.
    if (card.paidFullAt && row.crmStatus !== 'closed' && row.daysOverdue > daysBetween(card.paidFullAt.slice(0, 10), row.dataDate)) {
      this.add('stop.set', { contractId, kind: 'amount', text: 'CRM показывает долг после полной оплаты, сумму надо сверить' });
    }
  }

  linked(row) { const id = (v) => (v ? this.storage.linkAddress(v) : null); return { ...row, phone: id(row.phone), email: id(row.email) }; }

  /** Сегмент, прогноз, задача и рекомендация после любого изменения карточки. */
  refresh(contractId) {
    const card = this.state.cards[contractId];
    const now = this.tx.now;
    if (!card.closedAt) {
      const segment = segmentOf(card, now);
      if (canon(segment) !== canon(card.segment)) this.add('segment.set', { contractId, segment });
      const s = score(this.model, { ...card, daysOverdue: daysNow(card, now) });
      if (canon(s) !== canon(card.score)) this.add('score.made', { contractId, score: s });
      this.route(contractId);
    }
    this.note(contractId);
  }

  /** Записать рекомендацию, если она изменилась по сути. */
  note(contractId) {
    const rec = recommend(this.state, contractId, this.tx.now);
    const old = this.state.cards[contractId].recommendation;
    const core = (r) => r && canon({ a: r.action, c: r.channel, t: r.template, r: r.reasons, l: r.limits, d: r.action === 'wait' ? r.at : null });
    if (core(rec) !== core(old)) this.add('recommendation.made', { contractId, recommendation: { ...rec, id: `р-${this.state.seq + 1}` } });
    return this.state.cards[contractId].recommendation;
  }

  // ---- задачи ----
  route(contractId) {
    const queue = queueOf(this.state.cards[contractId]);
    let task = this.state.tasks[contractId];
    if (!task || task.status === 'closed') {
      this.add('task.created', { contractId, queue, segment: this.state.cards[contractId].segment.band });
      task = this.state.tasks[contractId];
    }
    const current = task.assignee ? PEOPLE.find((p) => p.id === task.assignee) : null;
    if (current && task.queue === queue) return;
    if (current && fits(current, queue)) { this.add('task.assigned', { contractId, queue, from: current.id, to: current.id, reason: `очередь «${QUEUES[queue].name}», исполнитель прежний` }); return; }
    const to = choose(this.state, queue);
    if (to === task.assignee && task.queue === queue) return;
    this.add('task.assigned', { contractId, queue, from: task.assignee, to, reason: to ? `очередь «${QUEUES[queue].name}», меньше всего задач` : 'все заняты, задача ждёт' });
  }

  routeWaiting() {
    for (const t of Object.values(this.state.tasks)) if (t.status === 'open' && !t.assignee && choose(this.state, t.queue)) this.route(t.contractId);
  }

  closeTask(contractId, why) {
    const t = this.state.tasks[contractId];
    if (t && t.status === 'open') this.add('task.closed', { contractId, why });
  }

  reassign({ contractId, to, reason, key, actor }) {
    this.recover();
    const who = this.must(actor, 'reassign', contractId);
    return this.transaction(who, () => this.once(key, { do: 'reassign', by: who.id, contractId, to, reason }, () => {
      const task = this.state.tasks[contractId];
      if (!task || task.status !== 'open') throw new Refusal('closed', 'Задача закрыта, переназначать нечего');
      if (typeof reason !== 'string' || reason.trim().length < 5) throw new Refusal('no_reason', 'Напишите причину: хотя бы 5 знаков');
      const next = PEOPLE.find((p) => p.id === to);
      if (!next) throw new Refusal('unknown_user', 'Такого сотрудника нет');
      if (!fits(next, task.queue)) throw new Refusal('wrong_role', `${next.name} не работает с очередью «${QUEUES[task.queue].name}»`);
      if (next.id === task.assignee) throw new Refusal('same_person', 'Задача уже у этого сотрудника');
      const from = task.assignee;
      this.add('task.assigned', { contractId, queue: task.queue, from, to: next.id, reason: reason.trim().slice(0, 300), manual: true });
      return { contractId, from, to: next.id };
    }));
  }

  // ---- рекомендация, допуск, контакт ----
  recommend({ contractId, actor }) {
    this.recover();
    const who = this.must(actor, 'recommend', contractId);
    return this.transaction(who, () => this.note(contractId));
  }

  permit({ contractId, channel, template, reason, key, actor }) {
    this.recover();
    const who = this.must(actor, 'permit', contractId);
    return this.transaction(who, () => this.once(key, { do: 'permit', by: who.id, contractId, channel, template, reason }, () => {
      const rec = this.note(contractId);
      const plan = { channel: channel ?? rec.channel, template };
      if (!plan.channel) plan.channel = this.state.cards[contractId].channels[0] ?? 'sms';
      if (!plan.template) plan.template = `${rec.stage}-${plan.channel}`;
      const result = check(this.state, contractId, plan, this.tx.now);
      const failed = result.checks.filter((c) => !c.ok);
      if (failed.length) {
        this.add('permit.denied', { contractId, ...plan, failed, rules: result.rules });
        return { status: 'blocked', reasons: failed.map((f) => ({ id: f.id, name: f.name, text: f.text })) };
      }
      const differs = rec.action !== 'contact' || rec.channel !== plan.channel || rec.template !== plan.template;
      if (differs && (typeof reason !== 'string' || reason.trim().length < 5)) throw new Refusal('no_reason', 'Это не то, что советует модуль. Напишите причину: хотя бы 5 знаков');
      const permitId = `д-${digest({ key, contractId }).slice(0, 10)}`;
      this.add('permit.given', { permitId, contractId, ...plan, until: iso(this.tx.now + RULES.permitMinutes.minutes * MINUTE), recommendationId: rec.id, differs, reason: differs ? reason.trim().slice(0, 300) : null, checks: result.checks.map((c) => c.id), rules: result.rules });
      return { status: 'permitted', permitId, until: this.state.permits[permitId].until };
    }));
  }

  /**
   * Контакт. Вторая проверка идёт здесь же, прямо перед отправкой.
   * Запись 1: «начат». Потом канал. Запись 2: что ответил канал.
   */
  contact({ permitId, key, actor }) {
    this.recover();
    const permit = Object.hasOwn(this.state.permits, permitId ?? '') ? this.state.permits[permitId] : null;
    if (!permit) throw new Refusal('no_permit', 'Такого разрешения нет. Сначала нужна проверка.');
    const who = this.must(actor, 'contact', permit.contractId);
    const first = this.transaction(who, () => this.once(key, { do: 'contact', by: who.id, permitId }, () => {
      const { contractId, channel, template } = permit;
      const card = this.state.cards[contractId];
      const now = this.tx.now;
      const result = check(this.state, contractId, { channel, template }, now);
      const checks = [...result.checks];
      const why = permit.used ? 'уже использовано' : permit.by !== who.id ? 'выдано другому сотруднику' : now > ms(permit.until) ? 'срок вышел' : null;
      checks.push({ id: 'permit', name: 'Разрешение действует', ok: !why, text: why ?? `до ${permit.until.slice(11, 16)}` });
      const failed = checks.filter((c) => !c.ok);
      if (failed.length) {
        this.add('contact.blocked', { permitId, contractId, channel, failed, rules: result.rules });
        this.note(contractId);
        return { status: 'blocked', contractId, reasons: failed.map((f) => ({ id: f.id, name: f.name, text: f.text })) };
      }
      const contactId = `к-${digest({ key, permitId }).slice(0, 12)}`;
      this.add('contact.started', { contactId, permitId, contractId, personId: card.personId, addressId: result.addressId, channel, template, stage: result.stage, episode: card.episode, checks: checks.map((c) => c.id), rules: result.rules });
      return { status: 'started', contactId, contractId };
    }));
    if (first.status === 'blocked') return first;
    if (!first.repeated) { this.hooks.beforeSend?.(); this.deliver(first.contactId, who); }
    return { ...this.contactView(first.contactId), repeated: first.repeated };
  }

  textFor(contractId, template) {
    const words = { 'кредитор': LENDER, 'город': LENDER_PLACE, 'телефон': LENDER_PHONE, 'ссылка': LENDER_LINK, 'договор': contractId, 'сумма': money(this.state.cards[contractId].overdue), 'дата': dateText(this.now()) };
    return TEMPLATES[template].text.replace(/\{([^}]+)\}/g, (_, w) => words[w] ?? '');
  }

  deliver(contactId, who) {
    const k = this.state.contacts[contactId];
    const now = this.now();
    let next;
    try {
      const answer = this.channels.send({ key: contactId, channel: k.channel, to: this.storage.address(k.addressId), text: this.textFor(k.contractId, k.template), validUntil: windowOf(now).to }, now);
      next = answer.accepted ? { status: 'accepted' } : { status: 'failed', note: answer.error };
    } catch (error) {
      if (!(error instanceof LostAnswer)) throw error;
      next = { status: 'unknown', note: error.message };
    }
    this.hooks.afterSend?.();
    this.transaction(who, () => { this.add('contact.status', { contactId, ...next }); this.note(k.contractId); });
  }

  /** После сбоя: спросить канал о каждом контакте без ответа. Само ядро ничего повторно не отправляет. */
  recover() {
    if (this.tx) return [];
    const open = Object.values(this.state.contacts).filter((k) => CONTACT[k.status].open);
    if (!open.length) return [];
    return this.transaction(SYSTEM, () => open.map((k) => {
      const seen = this.channels.find(k.contactId);
      const next = !seen ? { status: 'not_sent', note: 'канал этого сообщения не видел' } : seen.accepted ? { status: 'accepted', note: 'канал подтвердил, что принял' } : { status: 'failed', note: seen.error };
      this.add('contact.status', { contactId: k.contactId, ...next, afterFailure: true });
      this.note(k.contractId);
      return { contactId: k.contactId, ...next };
    }));
  }

  contactView(contactId) {
    if (!Object.hasOwn(this.state.contacts, contactId)) throw new Refusal('not_found', 'Такого контакта нет');
    const k = this.state.contacts[contactId];
    const c = CONTACT[k.status];
    return { contactId, contractId: k.contractId, channel: k.channel, template: k.template, at: k.at, status: k.status, statusText: c.name, success: Boolean(c.good), problem: Boolean(c.bad) };
  }

  // ---- события ----
  event(input) {
    this.recover();
    const who = this.must(input.actor ?? SYSTEM, input.actor ? 'note' : 'event', input.actor ? input.contractId ?? null : undefined);
    const { actor, eventId, ...body } = input;
    return this.transaction(who, () => this.once(goodKey(eventId) ? `событие:${eventId}` : undefined, { ...body, by: who.id }, () => {
      const h = Object.hasOwn(EVENTS, body.type ?? '') ? EVENTS[body.type] : null;
      if (!h) throw new Refusal('bad_event', 'Такого события модуль не знает');
      if (actor && !NOTES.includes(body.type)) throw new Refusal('forbidden', 'Нельзя: такое событие приходит только из CRM или от канала');
      if (body.type !== 'message.status' && !Object.hasOwn(this.state.cards, body.contractId ?? '')) throw new Refusal('not_found', 'Такого договора нет');
      const before = this.state.seq;
      const contractId = body.contractId ?? this.state.contacts[body.contactId]?.contractId;
      const result = h(this, body, contractId) ?? {};
      if (contractId && this.state.seq > before) this.refresh(contractId);
      if (contractId) this.routeWaiting();
      return { changed: this.state.seq > before, contractId: contractId ?? null, ...result };
    }));
  }

  /** Снять остановку или подтвердить адрес может только старший. */
  lift({ contractId, kind, reason, key, actor }) {
    this.recover();
    const who = this.must(actor, 'lift', contractId);
    return this.transaction(who, () => this.once(key, { do: 'lift', by: who.id, contractId, kind, reason }, () => {
      if (typeof reason !== 'string' || reason.trim().length < 5) throw new Refusal('no_reason', 'Напишите основание: хотя бы 5 знаков');
      if (!Object.hasOwn(this.state.cards[contractId].stops, kind ?? '')) throw new Refusal('not_found', 'Такой остановки нет');
      this.add('stop.lifted', { contractId, kind, reason: reason.trim().slice(0, 300) });
      this.refresh(contractId);
      return { contractId, lifted: kind };
    }));
  }

  confirm({ contractId, channel, reason, key, actor }) {
    this.recover();
    const who = this.must(actor, 'confirm', contractId);
    return this.transaction(who, () => this.once(key, { do: 'confirm', by: who.id, contractId, channel, reason }, () => {
      if (typeof reason !== 'string' || reason.trim().length < 5) throw new Refusal('no_reason', 'Напишите основание: хотя бы 5 знаков');
      const card = this.state.cards[contractId];
      const addressId = Object.hasOwn(CHANNELS, channel ?? '') ? card[CHANNELS[channel].address === 'phone' ? 'phoneId' : 'emailId'] : null;
      if (!addressId) throw new Refusal('not_found', 'Такого адреса в карточке нет');
      this.add('address.confirmed', { contractId, addressId, reason: reason.trim().slice(0, 300) });
      this.refreshAll((c) => c.phoneId === addressId || c.emailId === addressId);
      return { contractId, confirmed: channel };
    }));
  }

  refreshAll(filter = () => true) { for (const c of Object.values(this.state.cards)) if (!c.closedAt && filter(c)) this.refresh(c.contractId); }

  /** CRM на связи: пересчёт сегментов, прогнозов и рекомендаций на сегодня. */
  syncDay({ key, actor = SYSTEM }) {
    this.recover();
    const who = this.must(actor, 'sync');
    return this.transaction(who, () => this.once(key, { do: 'sync' }, () => { this.add('day.synced', { date: localDate(this.tx.now) }); this.refreshAll(); this.routeWaiting(); return {}; }));
  }

  /** Забрать у каналов пришедшие статусы. */
  collect() {
    const got = [];
    for (const e of this.channels.due(this.now())) {
      got.push(this.event({ eventId: e.eventId, type: 'message.status', contactId: e.contactId, status: e.status, stranger: Boolean(e.stranger) }));
      this.channels.ack(e);
    }
    return got;
  }

  // ---- чтение ----
  queue(actor) {
    const who = this.must(actor, 'queue');
    const now = this.now();
    return Object.values(this.state.tasks)
      .filter((t) => t.status === 'open' && (who.role !== 'specialist' || t.assignee === who.id))
      .map((t) => { const c = this.state.cards[t.contractId]; return { contractId: t.contractId, alias: c.alias, queue: t.queue, assignee: t.assignee, overdue: c.overdue, segment: c.segment, score: c.score, ...place(this.state, t.contractId, now) }; })
      .sort((a, b) => a.group - b.group || b.days - a.days || (a.contractId < b.contractId ? -1 : 1));
  }

  card(contractId, actor) {
    const who = this.must(actor, 'card', contractId);
    const now = this.now();
    const c = this.state.cards[contractId];
    const mask = (id) => { const v = id && this.storage.address(id); return !v ? null : v.includes('@') ? `${v.slice(0, 2)}•••${v.slice(v.indexOf('@'))}` : `+7 000 ••• •• ${v.slice(-2)}`; };
    const rec = recommend(this.state, contractId, now);
    const channel = rec.channel ?? c.preferred ?? c.channels[0] ?? 'sms';
    return {
      contractId, alias: c.alias, overdue: c.overdue, days: daysNow(c, now), dataDate: c.dataDate, closed: c.closedAt ? { at: c.closedAt, why: c.closedWhy } : null,
      channels: c.channels, preferred: c.preferred ?? null, noticeAt: c.noticeAt, segment: c.segment, score: c.score,
      addresses: ['phone', 'email'].map((kind) => { const id = c[`${kind}Id`]; const a = id && this.state.addresses[id]; return a ? { kind, text: mask(id), confirmed: Boolean(a.confirmed[c.personId]), wrong: Boolean(a.wrong) } : null; }).filter(Boolean),
      stops: activeStops(c, now).map((s) => ({ kind: s.kind, name: stopName(s.kind), text: s.text, since: s.since, until: s.until })),
      bans: Object.keys(this.state.people[c.personId].bans), task: this.state.tasks[contractId] ?? null, recommendation: rec,
      check: check(this.state, contractId, { channel, template: rec.template ?? `${rec.stage}-${channel}` }, now), checkChannel: channel,
      contacts: Object.values(this.state.contacts).filter((k) => k.contractId === contractId).map((k) => this.contactView(k.contactId)),
      history: this.entries().filter((e) => this.about(e, contractId)),
      rights: Object.fromEntries(['permit', 'contact', 'note', 'reassign', 'confirm', 'lift'].map((a) => [a, allowed(who, a, this.state.tasks[contractId] ?? null).ok])),
    };
  }

  entries() { return this.storage.read().flatMap((l) => JSON.parse(l)); }
  about(e, contractId) { return e.data.contractId === contractId || this.state.contacts[e.data.contactId]?.contractId === contractId; }
  journal(actor) { this.must(actor, 'journal'); return this.entries(); }
  verify() { return verifyJournal(this.storage.read()); }

  /** Панель: только общие числа, без имён сотрудников. */
  panel(actor) {
    this.must(actor, 'panel');
    const now = this.now();
    const s = this.state;
    const tasks = Object.values(s.tasks);
    const contacts = Object.values(s.contacts);
    const open = tasks.filter((t) => t.status === 'open');
    const groups = { 1: 0, 2: 0, 3: 0, 4: 0 };
    for (const t of open) groups[place(s, t.contractId, now).group] += 1;
    const median = (list) => { if (!list.length) return null; const a = [...list].sort((x, y) => x - y); const m = a.length >> 1; return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) * 5) / 10; };
    const results = (list) => ({ total: list.length, good: list.filter((k) => CONTACT[k.status].good).length, bad: list.filter((k) => CONTACT[k.status].bad).length, noAnswer: list.filter((k) => ['no_answer', 'busy'].includes(k.status)).length, waiting: list.filter((k) => !CONTACT[k.status].final).length });
    const hours = (from, to) => Math.round(((ms(to) - ms(from)) / 3600000) * 10) / 10;
    return {
      at: iso(now),
      queue: { open: open.length, closed: tasks.length - open.length, unassigned: open.filter((t) => !t.assignee).length, urgent: groups[1], ready: groups[2], waiting: groups[3], stopped: groups[4] },
      byQueue: Object.entries(QUEUES).map(([id, q]) => ({ name: q.name, open: open.filter((t) => t.queue === id).length })),
      time: { toFirstContact: median(tasks.filter((t) => t.firstContactAt).map((t) => hours(t.createdAt, t.firstContactAt))), toClose: median(tasks.filter((t) => t.closedAt).map((t) => hours(t.createdAt, t.closedAt))) },
      contacts: Object.entries(CHANNELS).map(([id, c]) => {
        return { name: c.name, ...results(contacts.filter((k) => k.channel === id)) };
      }),
      segments: ['A', 'B', 'C', 'D'].map((band) => {
        const list = tasks.filter((t) => t.segmentAtStart === band);
        const paid = list.filter((t) => t.closedWhy === 'погашен');
        return { band, tasks: list.length, contacts: results(contacts.filter((k) => s.tasks[k.contractId]?.segmentAtStart === band)), paid: paid.length, sum: list.reduce((a, t) => a + t.paid, 0) };
      }),
      complaints: s.counts.complaints, wrongAddress: s.counts.wrongAddress, blocked: s.counts.blocked,
      noForecast: open.filter((t) => !s.cards[t.contractId].score?.ok).length,
    };
  }
}

// ---- что делает каждое событие ----
const stopEvent = (kind, text, extra = () => ({})) => (en, b, id) => {
  if (en.state.cards[id].stops[kind]) return { note: 'уже стоит' };
  en.add('stop.set', { contractId: id, kind, text, ...extra(en, b) });
  return {};
};

const EVENTS = {
  payment(en, b, id) {
    const { ref, amount, paidAt } = b;
    if (typeof ref !== 'string' || !ref) throw new Refusal('bad_event', 'У оплаты нет номера');
    if (!Number.isInteger(amount) || amount <= 0) throw new Refusal('bad_event', 'Сумма оплаты должна быть целым числом больше нуля');
    const t = ms(paidAt ?? iso(en.tx.now));
    if (t > en.tx.now) throw new Refusal('bad_event', 'Оплата из будущего');
    const known = Object.hasOwn(en.state.payments, ref) ? en.state.payments[ref] : null;
    if (known) {
      if (known.contractId !== id || known.amount !== amount) throw new Refusal('conflict', 'Оплата с таким номером уже есть, но данные другие. Нужна проверка.');
      en.add('event.same', { contractId: id, ref, text: 'эта оплата уже учтена' });
      return { note: 'эта оплата уже учтена' };
    }
    const card = en.state.cards[id];
    const base = { contractId: id, ref, amount, paidAt: iso(t) };
    if (card.closedAt) { en.add('payment.received', { ...base, effect: 'extra', counted: 0 }); return { effect: 'extra' }; }
    if (t < ms(card.savedAt)) {
      // Оплата старше выгрузки: непонятно, вошла ли она в сумму. Молчим, пока не придут новые данные.
      en.add('payment.received', { ...base, effect: 'unclear', counted: 0 });
      if (!card.stops.amount) en.add('stop.set', { contractId: id, kind: 'amount', text: 'оплата старше выгрузки, сумму надо сверить' });
      return { effect: 'unclear' };
    }
    const left = Math.max(0, card.overdue - amount);
    en.add('payment.received', { ...base, effect: left ? 'part' : 'full', left, counted: Math.min(amount, card.overdue) });
    if (left) en.add('stop.set', { contractId: id, kind: 'partial', until: iso(dayStart(en.tx.now) + RULES.partialPause.days * DAY), text: `пришла часть суммы, осталось ${money(left)}, пауза ${RULES.partialPause.days} дня` });
    else en.closeTask(id, 'погашен');
    return { effect: left ? 'part' : 'full', left };
  },
  'payment.cancelled'(en, b, id) {
    const p = Object.hasOwn(en.state.payments, b.ref ?? '') ? en.state.payments[b.ref] : null;
    if (!p || p.contractId !== id) throw new Refusal('not_found', 'Такой оплаты нет');
    if (p.cancelled) return { note: 'уже отменена' };
    const back = p.counted;
    en.add('payment.cancelled', { contractId: id, ref: b.ref, back, left: en.state.cards[id].overdue + back });
    if (back && !en.state.cards[id].stops.amount) en.add('stop.set', { contractId: id, kind: 'amount', text: 'оплату отменили, сумму надо сверить' });
    return {};
  },
  'dispute.opened': stopEvent('dispute', 'человек спорит с долгом'),
  'dispute.closed'(en, b, id) { if (!en.state.cards[id].stops.dispute) return { note: 'спора нет' }; en.add('stop.lifted', { contractId: id, kind: 'dispute', reason: 'спор закрыт в CRM' }); return {}; },
  'terms.requested': stopEvent('terms', 'человек попросил изменить условия, кредитор ещё не ответил'),
  'terms.answered'(en, b, id) { if (!en.state.cards[id].stops.terms) return { note: 'просьбы нет' }; en.add('stop.lifted', { contractId: id, kind: 'terms', reason: 'кредитор ответил' }); return {}; },
  complaint(en, b, id) {
    en.add('complaint.received', { contractId: id });
    // Жалуется человек, а не договор: стоят все его открытые договоры.
    const same = (c) => c.personId === en.state.cards[id].personId && c.contractId !== id;
    for (const c of Object.values(en.state.cards)) {
      if (c.stops.complaint || !(c.contractId === id || (same(c) && !c.closedAt))) continue;
      en.add('stop.set', { contractId: c.contractId, kind: 'complaint', text: 'человек пожаловался, жалобу разбирает старший' });
    }
    en.refreshAll(same);
    return {};
  },
  promise(en, b, id) {
    const t = ms(b.until);
    if (t <= en.tx.now || t > en.tx.now + 31 * DAY) throw new Refusal('bad_event', 'Дата обещания: от завтра до 31 дня вперёд');
    en.add('stop.set', { contractId: id, kind: 'promise', until: iso(dayStart(t) + DAY), text: `обещал заплатить до ${b.until.slice(0, 10)}` });
    return {};
  },
  'ban.set'(en, b, id) {
    const channel = b.channel ?? 'all';
    if (channel !== 'all' && !Object.hasOwn(CHANNELS, channel)) throw new Refusal('bad_event', 'Такого канала нет');
    const personId = en.state.cards[id].personId;
    if (en.state.people[personId].bans[channel]) return { note: 'запрет уже стоит' };
    en.add('ban.set', { contractId: id, personId, channel });
    en.refreshAll((c) => c.personId === personId && c.contractId !== id);
    return {};
  },
  'ban.lifted'(en, b, id) {
    const channel = b.channel ?? 'all';
    const personId = en.state.cards[id].personId;
    if (!en.state.people[personId].bans[channel]) return { note: 'запрета нет' };
    en.add('ban.lifted', { contractId: id, personId, channel });
    en.refreshAll((c) => c.personId === personId && c.contractId !== id);
    return {};
  },
  'recipient.wrong'(en, b, id) {
    const card = en.state.cards[id];
    const addressId = Object.hasOwn(CHANNELS, b.channel ?? '') ? card[CHANNELS[b.channel].address === 'phone' ? 'phoneId' : 'emailId'] : null;
    if (!addressId) throw new Refusal('bad_event', 'Непонятно, какой адрес чужой');
    const closed = Boolean(en.state.addresses[addressId].wrong);
    if (closed && card.stops.wrong) return { note: 'адрес уже отмечен' };
    if (!closed) en.add('address.wrong', { contractId: id, addressId, channel: b.channel });
    // Ошибочный контакт останавливает весь договор, а не один адрес. Снимает старший.
    if (!card.stops.wrong) en.add('stop.set', { contractId: id, kind: 'wrong', text: 'был ошибочный контакт, адреса проверяет старший' });
    en.refreshAll((c) => (c.phoneId === addressId || c.emailId === addressId) && c.contractId !== id);
    return {};
  },
  'message.status'(en, b) {
    if (!Object.hasOwn(en.state.contacts, b.contactId ?? '')) throw new Refusal('not_found', 'Такого контакта нет');
    const allowedStatus = ['accepted', 'sent', 'delivered', 'failed', 'expired', 'answered', 'no_answer', 'busy'];
    if (!allowedStatus.includes(b.status)) throw new Refusal('bad_event', 'Такого статуса нет');
    const k = en.state.contacts[b.contactId];
    const was = CONTACT[k.status];
    const next = CONTACT[b.status];
    const call = ['answered', 'no_answer', 'busy'];
    if ((k.channel === 'call') ? ['sent', 'delivered', 'expired'].includes(b.status) : call.includes(b.status)) throw new Refusal('bad_event', 'Статус не от этого канала');
    if (k.status === b.status || ['conflict', 'stranger'].includes(k.status)) return { note: 'статус уже такой' };
    if (was.final && (next.final || k.status === 'not_sent')) {
      // Канал сказал две разные вещи. Успехом это не считаем.
      en.add('contact.status', { contactId: b.contactId, status: 'conflict', note: `было «${was.name}», пришло «${next.name}»` });
      return { note: 'статусы спорят' };
    }
    if (next.rank <= was.rank && !was.open) return { note: 'статус устарел' };
    // Ответил чужой: в журнал сразу идёт ошибка, а не «ответил».
    en.add('contact.status', { contactId: b.contactId, status: b.stranger ? 'stranger' : b.status });
    if (b.stranger) EVENTS['recipient.wrong'](en, { channel: k.channel }, k.contractId);
    return {};
  },
};
export const EVENT_TYPES = Object.keys(EVENTS);
// Что может отметить сотрудник со слов человека. Оплату и снятие запретов сообщает только CRM.
export const NOTES = ['dispute.opened', 'ban.set', 'recipient.wrong', 'complaint', 'terms.requested', 'promise'];
