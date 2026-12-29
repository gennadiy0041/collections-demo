// Состояние целиком получается из журнала. Здесь единственное место, где оно меняется.

import { DAY, dateMs } from './time.js';

export const emptyState = () => ({
  seq: 0, lastHash: '0'.repeat(64), lastAt: null, lastSyncAt: null,
  cards: {}, people: {}, addresses: {}, tasks: {}, permits: {}, contacts: {}, payments: {}, keys: {},
  counts: { blocked: {}, denied: 0, complaints: 0, wrongAddress: 0 },
});

// Статусы контакта. final — больше не меняется, counted — занимает место в пределе контактов.
export const CONTACT = {
  started: { name: 'начат, ответа канала ещё нет', open: true, counted: true, rank: 0 },
  unknown: { name: 'неизвестно: канал не ответил', open: true, counted: true, rank: 0 },
  accepted: { name: 'принят каналом, ещё не доставлен', counted: true, rank: 1 },
  sent: { name: 'отправлен, ещё не доставлен', counted: true, rank: 2 },
  delivered: { name: 'доставлен', final: true, good: true, counted: true, rank: 3 },
  answered: { name: 'ответил', final: true, good: true, counted: true, rank: 3 },
  no_answer: { name: 'не ответил', final: true, counted: true, rank: 3 },
  busy: { name: 'занято', final: true, counted: true, rank: 3 },
  failed: { name: 'ошибка канала, не доставлен', final: true, bad: true, counted: false, rank: 3 },
  expired: { name: 'не доставлен: разрешённое время вышло', final: true, bad: true, counted: false, rank: 3 },
  not_sent: { name: 'не ушёл: сбой до отправки', final: true, bad: true, counted: false, rank: 3 },
  stranger: { name: 'попал к чужому человеку', final: true, bad: true, counted: true, rank: 4 },
  conflict: { name: 'статусы спорят, нужна проверка', final: true, bad: true, counted: true, rank: 4 },
};

const day = (s) => s.slice(0, 10);
// Контакт дошёл, но не до того человека: это не успех, и уведомлением он не считается.
const toStranger = (s, k) => {
  const c = s.cards[k.contractId];
  if (k.stage === 'notice' && c.episode === k.episode && c.noticeAt === day(k.statusAt)) c.noticeAt = null;
  k.status = 'stranger';
};

export const REDUCERS = {
  'import.done': (s, d, e) => { s.lastSyncAt = e.at; },
  'day.synced': (s, d, e) => { s.lastSyncAt = e.at; },
  'card.saved': (s, d, e) => {
    const old = s.cards[d.contractId];
    // Уведомление считается, только если его отправили в эту просрочку, а не в прошлую.
    const start = dateMs(d.fields.dataDate) - d.fields.daysOverdue * DAY;
    const notice = d.fields.noticeDate ?? old?.noticeAt ?? null;
    s.cards[d.contractId] = {
      ...d.fields, contractId: d.contractId, episode: d.episode, savedAt: e.at,
      noticeAt: notice && dateMs(notice) >= start ? notice : null,
      closedAt: null, closedWhy: null, lastPaymentAt: old?.lastPaymentAt ?? null, paidFullAt: old?.paidFullAt ?? null,
      stops: old?.stops ?? {}, segment: old?.segment ?? null, score: old?.score ?? null, recommendation: old?.recommendation ?? null,
    };
    s.people[d.fields.personId] ??= { bans: {} };
    for (const [id, ok] of [[d.fields.phoneId, d.phoneConfirmed], [d.fields.emailId, d.emailConfirmed]]) {
      if (!id) continue;
      // Подтверждение принадлежит паре «адрес и человек»: у одного телефона может быть два заёмщика.
      const a = (s.addresses[id] ??= { confirmed: {}, wrong: null });
      if (!a.wrong) a.confirmed[d.fields.personId] = ok;
    }
  },
  'card.closed': (s, d, e) => { const c = s.cards[d.contractId]; c.overdue = 0; c.closedAt = e.at; c.closedWhy = d.why; },
  'segment.set': (s, d) => { s.cards[d.contractId].segment = d.segment; },
  'score.made': (s, d) => { s.cards[d.contractId].score = d.score; },
  'recommendation.made': (s, d, e) => { s.cards[d.contractId].recommendation = { ...d.recommendation, madeAt: e.at }; },
  'task.created': (s, d, e) => {
    s.tasks[d.contractId] = { contractId: d.contractId, queue: d.queue, assignee: null, manual: false, status: 'open', createdAt: e.at, firstContactAt: null, closedAt: null, segmentAtStart: d.segment, paid: 0 };
  },
  'task.assigned': (s, d) => { const t = s.tasks[d.contractId]; t.queue = d.queue; t.assignee = d.to; t.manual = Boolean(d.manual); },
  'task.closed': (s, d, e) => { const t = s.tasks[d.contractId]; t.status = 'closed'; t.closedAt = e.at; t.closedWhy = d.why; },
  'stop.set': (s, d, e) => { s.cards[d.contractId].stops[d.kind] = { since: e.at, until: d.until ?? null, text: d.text }; },
  'complaint.received': (s) => { s.counts.complaints += 1; },
  'stop.lifted': (s, d) => { delete s.cards[d.contractId].stops[d.kind]; },
  'ban.set': (s, d, e) => { s.people[d.personId].bans[d.channel] = { since: e.at }; },
  'ban.lifted': (s, d) => { delete s.people[d.personId].bans[d.channel]; },
  'address.wrong': (s, d, e) => { const a = s.addresses[d.addressId]; if (!a.wrong) s.counts.wrongAddress += 1; a.wrong = { since: e.at }; a.confirmed = {};
    for (const k of Object.values(s.contacts)) if (k.addressId === d.addressId && CONTACT[k.status].good && s.cards[k.contractId].episode === k.episode) toStranger(s, k);
  },
  'address.confirmed': (s, d) => { const a = s.addresses[d.addressId]; a.confirmed[s.cards[d.contractId].personId] = true; a.wrong = null; },
  'payment.received': (s, d, e) => {
    s.payments[d.ref] = { contractId: d.contractId, amount: d.amount, paidAt: d.paidAt, effect: d.effect, counted: d.counted, cancelled: false };
    const c = s.cards[d.contractId];
    c.lastPaymentAt = d.paidAt > (c.lastPaymentAt ?? '') ? d.paidAt : c.lastPaymentAt;
    if (d.effect === 'full' || d.effect === 'part') {
      c.overdue = d.left;
      if (s.tasks[d.contractId]) s.tasks[d.contractId].paid += d.counted;
    }
    if (d.effect === 'full') { c.closedAt = e.at; c.closedWhy = 'погашен'; c.paidFullAt = d.paidAt; }
  },
  'payment.cancelled': (s, d) => {
    s.payments[d.ref].cancelled = true;
    if (!d.back) return;
    const c = s.cards[d.contractId]; c.overdue = d.left; c.closedAt = null; c.closedWhy = null; c.paidFullAt = null;
    const t = s.tasks[d.contractId]; if (t) { t.paid = Math.max(0, t.paid - d.back); t.status = 'open'; t.closedAt = null; delete t.closedWhy; }
  },
  'permit.given': (s, d, e) => { s.permits[d.permitId] = { contractId: d.contractId, channel: d.channel, template: d.template, by: e.by, at: e.at, until: d.until, used: false }; },
  'permit.denied': (s, d) => { s.counts.denied += 1; for (const f of d.failed) s.counts.blocked[f.id] = (s.counts.blocked[f.id] ?? 0) + 1; },
  'contact.blocked': (s, d) => { s.permits[d.permitId].used = true; for (const f of d.failed) s.counts.blocked[f.id] = (s.counts.blocked[f.id] ?? 0) + 1; },
  'contact.started': (s, d, e) => {
    s.permits[d.permitId].used = true;
    s.contacts[d.contactId] = { contactId: d.contactId, contractId: d.contractId, personId: d.personId, addressId: d.addressId, channel: d.channel, template: d.template, stage: d.stage, episode: d.episode, by: e.by, at: e.at, status: 'started', statusAt: e.at };
    const t = s.tasks[d.contractId]; if (t && !t.firstContactAt) t.firstContactAt = e.at;
  },
  'contact.status': (s, d, e) => {
    const k = s.contacts[d.contactId]; k.status = d.status; k.statusAt = e.at;
    const c = s.cards[k.contractId];
    if (CONTACT[d.status].good && s.addresses[k.addressId].wrong) { toStranger(s, k); return; }
    if (k.stage === 'notice' && CONTACT[d.status].good && c.episode === k.episode && !c.noticeAt) c.noticeAt = day(e.at);
    if (d.status === 'conflict' && k.stage === 'notice' && c.episode === k.episode) c.noticeAt = null;
  },
  'request.done': (s, d) => { s.keys[d.key] = { bodyHash: d.bodyHash, result: d.result }; },
  'event.same': () => {},
  'access.denied': () => {},
};

export function apply(state, entry) {
  const f = REDUCERS[entry.type];
  if (!f) throw new Error(`Неизвестная запись журнала: ${entry.type}`);
  f(state, entry.data, entry);
  state.seq = entry.seq;
  state.lastAt = entry.at;
  return state;
}
