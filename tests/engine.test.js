import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NOTES } from '../core/engine.js';
import { canon } from '../core/hash.js';
import { rebuild, verifyJournal } from '../core/engine.js';
import { check, recommend } from '../core/rules.js';
import { RULES } from '../settings/limits.js';
import { DAY, HOUR, MIN, csv, demoCsv, iso, model, row, stand, why } from './helpers.js';

const refuses = (fn, code) => assert.throws(fn, (e) => { assert.equal(e.name, 'Refusal', e.stack); assert.equal(e.code, code, e.message); return true; });

test('полный путь: новые данные, сегмент, прогноз, назначение, сообщение, статус, панель', () => {
  const s = stand([row({ days: 8, notified: '' })]);
  const c = s.engine.state.cards['Т-1'];
  assert.equal(c.segment.code, 'A2');
  assert.equal(c.score.version, model.version);
  assert.ok(s.engine.state.tasks['Т-1'].assignee);
  assert.equal(c.recommendation.action, 'contact');
  assert.equal(c.recommendation.template, 'notice-sms');
  assert.equal(c.noticeAt, null);
  const k = s.send();
  assert.equal(k.status, 'accepted');
  assert.equal(k.success, false, 'принят каналом — ещё не доставлен');
  s.go(MIN); s.engine.collect();
  assert.equal(s.engine.contactView(k.contactId).status, 'delivered');
  assert.equal(s.engine.state.cards['Т-1'].noticeAt, '2027-02-02');
  const p = s.engine.panel('head-d');
  assert.deepEqual(p.contacts[0], { name: 'SMS', total: 1, good: 1, bad: 0, noAnswer: 0, waiting: 0 });
  assert.ok(s.engine.verify().ok);
});

test('сегмент: границы дней и истории', () => {
  const code = (o) => stand([row(o)]).engine.state.cards['Т-1'].segment.code;
  assert.deepEqual([1, 10, 11, 30, 31, 90, 91].map((days) => code({ days, notified: '' })), ['A2', 'A2', 'B2', 'B2', 'C2', 'C2', 'D2']);
  assert.equal(code({ total: 10, onTime: 8 }), 'B1');
  assert.equal(code({ total: 10, onTime: 7 }), 'B2');
  assert.equal(code({ total: 2, onTime: 2 }), 'B0');
  assert.equal(code({ total: '', onTime: '' }), 'B0');
});

test('новый день сдвигает просрочку и сегмент', () => {
  const s = stand([row({ days: 30 })]);
  s.go(DAY); s.engine.syncDay({ key: s.key() });
  assert.equal(s.engine.state.cards['Т-1'].segment.band, 'C');
});

// ---- вторая проверка: всё, что может случиться между допуском и отправкой ----
const between = {
  'полная оплата': [(s) => s.pay(30000), 'debt'],
  'частичная оплата': [(s) => s.pay(1000), 'stops'],
  'спор': [(s) => s.event('dispute.opened'), 'dispute'],
  'запрет на связь': [(s) => s.event('ban.set'), 'ban'],
  'запрет одного канала': [(s) => s.event('ban.set', { channel: 'sms' }), 'ban'],
  'просьба изменить условия': [(s) => s.event('terms.requested'), 'stops'],
  'жалоба': [(s) => s.event('complaint'), 'stops'],
  'обещание заплатить': [(s) => s.event('promise', { until: iso(s.clock.t + 5 * DAY) }), 'stops'],
  'чужой номер': [(s) => s.event('recipient.wrong', { channel: 'sms' }), 'address'],
  'разрешение просрочено': [(s) => s.go(16 * MIN), 'permit'],
  'старая оплата после выгрузки': [(s) => s.pay(30000, { paidAt: iso(s.clock.t - DAY) }), 'stops'],
};
for (const [name, [act, id]] of Object.entries(between)) {
  test(`между допуском и отправкой: ${name} — контакт остановлен`, () => {
    const s = stand();
    const p = s.engine.permit({ contractId: 'Т-1', key: 'допуск', actor: s.boss });
    assert.equal(p.status, 'permitted');
    act(s);
    const r = s.engine.contact({ permitId: p.permitId, key: 'контакт', actor: s.boss });
    assert.equal(r.status, 'blocked');
    assert.ok(why(r).includes(id), why(r).join());
    assert.ok(r.reasons.every((x) => x.text.length > 3));
    assert.equal(Object.keys(s.channels.memory.messages).length, 0, 'в канал ничего не ушло');
    assert.ok(s.engine.entries().some((e) => e.type === 'contact.blocked'));
  });
}

test('вечером: допуск в 20:50, отправка в 21:00 уже закрыта', () => {
  const s = stand([row()], { at: '2027-02-02T20:50:00+05:00' });
  const p = s.engine.permit({ contractId: 'Т-1', key: 'допуск', actor: s.boss });
  s.go(10 * MIN);
  assert.deepEqual(why(s.engine.contact({ permitId: p.permitId, key: 'контакт', actor: s.boss })), ['time']);
});

test('запреты на входе: канал, получатель, адрес, выходной, старые данные, чужой шаблон', () => {
  assert.ok(why(stand([row({ channels: 'письмо' })]).send('Т-1', { channel: 'sms' })).includes('channel'));
  assert.ok(why(stand([row({ phoneOk: 'нет', channels: 'sms' })]).send()).includes('recipient'));
  assert.ok(why(stand([row({ phone: '', phoneOk: 'нет', channels: 'sms' })]).send()).includes('address'));
  assert.ok(why(stand([row({ date: '2027-02-06' })], { at: '2027-02-06T12:00:00+05:00' }).send()).includes('time'));
  const old = stand(); old.go(48 * HOUR);
  assert.ok(why(old.send()).includes('fresh'));
  assert.ok(why(stand().send('Т-1', { channel: 'sms', template: 'options-sms' })).includes('template'));
  assert.ok(why(stand().send('Т-1', { channel: 'email', template: 'remind-sms' })).includes('template'));
  assert.ok(why(stand().send('Т-1', { channel: 'constructor' })).includes('channel'));
});

test('пределы: один контакт в день, пауза 2 дня, не больше 3 за 7 дней, счёт по человеку', () => {
  const s = stand([row({ days: 12 }), row({ id: 'Т-2', days: 13 })]);
  const good = [];
  for (let d = 0; d < 9; d += 1) {
    if (d) { s.go(DAY); s.engine.syncDay({ key: s.key() }); }
    for (const id of ['Т-1', 'Т-2']) { const r = s.send(id); if (r.contactId) good.push(d); }
    s.go(5 * MIN); s.engine.collect(); s.go(-5 * MIN + 6 * MIN);
  }
  // 2 февраля вторник. Среда — пауза. Чт 4. Пт — пауза. Сб, вс — выходные. Пн 8. Вт — пауза. Ср 10.
  assert.deepEqual(good, [0, 2, 6, 8]);
});

test('не ответил на звонок — тоже контакт, ошибка канала — нет, две ошибки за день закрывают канал', () => {
  const s = stand();
  s.channels.behaviour = 'no_answer';
  s.send('Т-1', { channel: 'call' }); s.go(MIN); s.engine.collect();
  assert.ok(why(s.send()).includes('limits'));
  const e = stand();
  e.channels.behaviour = 'error';
  const first = e.send();
  assert.equal(first.status, 'failed'); assert.equal(first.success, false); assert.equal(first.problem, true);
  assert.equal(e.send().status, 'failed');
  assert.ok(why(e.send()).includes('limits'));
  e.channels.behaviour = 'ok';
  assert.equal(e.send('Т-1', { channel: 'email' }).status, 'accepted');
});

test('каналы: задержка, срок годности, двойной статус, потерянный ответ, чужой человек', () => {
  const late = stand(); late.channels.behaviour = 'delay';
  const a = late.send(); late.go(HOUR); late.engine.collect();
  assert.equal(late.engine.contactView(a.contactId).success, false);
  late.go(HOUR); late.engine.collect();
  assert.equal(late.engine.contactView(a.contactId).status, 'delivered');

  const evening = stand([row()], { at: '2027-02-02T20:00:00+05:00' }); evening.channels.behaviour = 'delay';
  const b = evening.send(); evening.go(3 * HOUR); evening.engine.collect();
  assert.equal(evening.engine.contactView(b.contactId).status, 'expired', 'после 21:00 сообщение не доставляют');
  assert.equal(evening.channels.memory.messages[b.contactId].arrived, false);

  const twice = stand(); twice.channels.behaviour = 'double';
  const c = twice.send(); twice.go(5 * MIN);
  const answers = twice.engine.collect();
  assert.equal(answers.length, 4);
  assert.equal(twice.engine.entries().filter((e) => e.type === 'contact.status' && e.data.status === 'delivered').length, 1);
  assert.equal(twice.engine.contactView(c.contactId).status, 'delivered');

  const lost = stand(); lost.channels.behaviour = 'lost';
  const d = lost.send();
  assert.equal(d.status, 'unknown'); assert.equal(d.success, false);
  lost.engine.recover();
  assert.equal(lost.engine.contactView(d.contactId).status, 'accepted');
  assert.equal(Object.keys(lost.channels.memory.messages).length, 1);

  const alien = stand([row(), row({ id: 'Т-2', person: 'Ч-2' })]); alien.channels.behaviour = 'stranger';
  alien.send('Т-1', { channel: 'call' }); alien.go(MIN); alien.engine.collect();
  assert.ok(why(alien.send('Т-2', { channel: 'sms' })).includes('address'), 'тот же номер закрыт и у другого человека');
  assert.equal(alien.engine.panel('head-d').wrongAddress, 1);
  assert.deepEqual(alien.engine.panel('head-d').contacts.find((c) => c.name === 'Звонок'), { name: 'Звонок', total: 1, good: 0, bad: 1, noAnswer: 0, waiting: 0 }, 'ответ чужого человека не успех');
});

test('ошибочный контакт останавливает весь договор, снимает старший', () => {
  const s = stand();
  s.event('recipient.wrong', { channel: 'sms' });
  const c = s.engine.card('Т-1', s.boss);
  assert.equal(c.recommendation.action, 'none');
  assert.deepEqual([c.task.queue, c.task.assignee], ['hard', 'senior-g']);
  assert.ok(why(s.send('Т-1', { channel: 'email' })).includes('stops'), 'и по другому каналу тоже нельзя');
  s.engine.lift({ contractId: 'Т-1', kind: 'wrong', reason: 'почта проверена по договору', key: s.key(), actor: s.boss });
  assert.equal(s.send('Т-1', { channel: 'email' }).status, 'accepted');
  s.go(3 * DAY); s.engine.syncDay({ key: s.key(), actor: { id: 'crm', role: 'system' } });
  assert.ok(why(s.send('Т-1', { channel: 'sms' })).includes('address'), 'сам адрес остаётся закрытым');
});

test('уведомление, которое ушло чужому, уведомлением не считается', () => {
  const fresh = () => stand([row({ days: 5, notified: '' })]);
  const s = fresh();
  const k = s.send(); s.go(MIN); s.engine.collect();
  assert.equal(s.engine.state.cards['Т-1'].noticeAt, '2027-02-02');
  s.engine.event({ eventId: 'чужой', type: 'recipient.wrong', contractId: 'Т-1', channel: 'sms' });
  assert.equal(s.engine.state.cards['Т-1'].noticeAt, null);
  assert.deepEqual([s.engine.contactView(k.contactId).status, s.engine.contactView(k.contactId).success], ['stranger', false]);
  s.engine.event({ eventId: 'ещё-раз', type: 'message.status', contactId: k.contactId, status: 'delivered' });
  assert.equal(s.engine.contactView(k.contactId).status, 'stranger', 'поздний статус не возвращает успех');
  // адрес отметили чужим, пока сообщение было в пути
  const w = fresh(); const m = w.send();
  w.engine.event({ eventId: 'чужой', type: 'recipient.wrong', contractId: 'Т-1', channel: 'sms' });
  w.go(MIN); w.engine.collect();
  assert.equal(w.engine.contactView(m.contactId).status, 'stranger');
  assert.equal(w.engine.state.cards['Т-1'].noticeAt, null);
  // дату из CRM это не стирает: её поставил не наш контакт
  const c = stand(); c.send(); c.go(MIN); c.engine.collect();
  c.engine.event({ eventId: 'чужой', type: 'recipient.wrong', contractId: 'Т-1', channel: 'sms' });
  assert.equal(c.engine.state.cards['Т-1'].noticeAt, '2027-01-20');
});

test('спорящие статусы не показываются успехом', () => {
  const s = stand();
  const k = s.send(); s.go(MIN); s.engine.collect();
  s.engine.event({ eventId: 'поздняя-ошибка', type: 'message.status', contactId: k.contactId, status: 'failed' });
  const v = s.engine.contactView(k.contactId);
  assert.deepEqual([v.status, v.success, v.problem], ['conflict', false, true]);
  // статусы пришли не по порядку: «отправлен» после «доставлен» ничего не портит
  const o = stand(); const m = o.send();
  o.engine.event({ eventId: 'ст-1', type: 'message.status', contactId: m.contactId, status: 'delivered' });
  o.engine.event({ eventId: 'ст-2', type: 'message.status', contactId: m.contactId, status: 'sent' });
  assert.equal(o.engine.contactView(m.contactId).status, 'delivered');
});

// ---- оплаты ----
test('оплата: дважды то же событие, тот же номер в другом событии, часть, лишняя, отмена', () => {
  const s = stand();
  const pay = { eventId: 'оплата-1', type: 'payment', contractId: 'Т-1', ref: 'ПЛ-1', amount: 10000, paidAt: iso(s.clock.t) };
  s.engine.event(pay);
  const before = canon(s.engine.state); const lines = s.storage.lines.length;
  assert.equal(s.engine.event(pay).repeated, true);
  assert.equal(canon(s.engine.state), before);
  assert.equal(s.storage.lines.length, lines, 'повтор не пишет в журнал');
  s.engine.event({ ...pay, eventId: 'оплата-1-ещё' });
  assert.equal(s.engine.state.cards['Т-1'].overdue, 20000);
  assert.equal(s.engine.state.tasks['Т-1'].paid, 10000);
  refuses(() => s.engine.event({ ...pay, amount: 1 }), 'key_reused');
  refuses(() => s.engine.event({ ...pay, eventId: 'оплата-1-иная', amount: 1 }), 'conflict');
  s.pay(50000);
  assert.equal(s.engine.state.cards['Т-1'].overdue, 0);
  assert.equal(s.engine.state.tasks['Т-1'].status, 'closed');
  s.pay(5);
  assert.equal(s.engine.state.cards['Т-1'].overdue, 0);
  s.event('payment.cancelled', { ref: 'ПЛ-1' });
  assert.equal(s.engine.state.cards['Т-1'].overdue, 10000);
  assert.equal(s.engine.state.tasks['Т-1'].status, 'open');
  assert.ok(why(s.send()).includes('stops'), 'после отмены оплаты сначала сверка');
  for (const amount of [0, -5, 1.5, '100', null]) refuses(() => s.pay(amount), 'bad_event');
  refuses(() => s.pay(5, { paidAt: iso(s.clock.t + DAY) }), 'bad_event');
});

test('старая выгрузка не возвращает оплаченный долг', () => {
  const s = stand(); s.pay();
  assert.match(s.engine.importCsv({ csv: csv(row()), key: s.key() }).skipped[0].why, /была оплата/);
  assert.match(s.engine.importCsv({ csv: csv(row({ date: '2027-02-01' })), key: s.key() }).skipped[0].why, /старее/);
  assert.equal(s.engine.state.cards['Т-1'].overdue, 0);
  // Новая выгрузка всё ещё показывает старую просрочку: карточка открыта, но контакты стоят.
  s.go(DAY);
  s.engine.importCsv({ csv: csv(row({ days: 21, date: '2027-02-03' })), key: s.key() });
  assert.ok(why(s.send()).includes('stops'));
  // А настоящая новая просрочка начинается с чистого листа.
  s.go(40 * DAY);
  s.engine.importCsv({ csv: csv(row({ days: 4, date: iso(s.clock.t).slice(0, 10), notified: '' })), key: s.key() });
  const c = s.engine.state.cards['Т-1'];
  assert.deepEqual([c.episode, c.noticeAt, Object.keys(c.stops).length, c.recommendation.stage], [2, null, 0, 'notice']);
});

test('загрузка: тот же файл дважды, те же строки в другом файле, спор и закрытие из CRM', () => {
  const s = stand([row(), row({ id: 'Т-2', person: 'Ч-2', phone: '+7 000 000 02 02', email: '', status: 'спор' })]);
  assert.ok(why(s.send('Т-2')).includes('dispute'));
  const before = canon(s.engine.state.cards);
  const again = s.engine.importCsv({ csv: csv(row()), key: 'другой-файл' });
  assert.equal(again.skipped[0].why, 'без изменений');
  assert.equal(canon(s.engine.state.cards), before);
  assert.equal(s.engine.importCsv({ csv: csv(row()), key: 'другой-файл' }).repeated, true);
  refuses(() => s.engine.importCsv({ csv: csv(row({ days: 3 })), key: 'другой-файл' }), 'key_reused');
  s.go(DAY);
  s.engine.importCsv({ csv: csv(row({ status: 'закрыт', sum: 0, days: 0, date: '2027-02-03' }), row({ id: 'Т-2', person: 'Ч-2', phone: '+7 000 000 02 02', email: '', date: '2027-02-03' })), key: s.key() });
  assert.equal(s.engine.state.tasks['Т-1'].status, 'closed');
  assert.ok(s.engine.state.cards['Т-2'].stops.dispute, 'выгрузка не снимает спор');
});

// ---- сбои ----
test('сбой между журналом и карточкой: перезапуск догоняет, повтор ничего не удваивает', async () => {
  const { Crash } = await import('../core/engine.js');
  const s = stand();
  s.engine.hooks = { afterJournal() { throw new Crash('после записи в журнал'); } };
  const pay = { eventId: 'оплата-1', type: 'payment', contractId: 'Т-1', ref: 'ПЛ-1', amount: 30000, paidAt: iso(s.clock.t) };
  assert.throws(() => s.engine.event(pay), /Сбой/);
  assert.equal(JSON.parse(s.storage.snapshot).cards['Т-1'].overdue, 30000, 'снимок ещё старый');
  refuses(() => s.engine.event(pay), 'dead');
  const next = s.make();
  assert.ok(next.caughtUp > 0);
  assert.equal(next.state.cards['Т-1'].overdue, 0);
  assert.equal(next.event(pay).repeated, true);
  assert.equal(next.entries().filter((e) => e.type === 'payment.received').length, 1);
  assert.ok(next.verify().ok);
});

test('сбой до записи в журнал: следа нет, повтор проходит с начала', async () => {
  const { Crash } = await import('../core/engine.js');
  const s = stand();
  s.engine.hooks = { beforeJournal() { throw new Crash('до журнала'); } };
  const pay = { eventId: 'оплата-1', type: 'payment', contractId: 'Т-1', ref: 'ПЛ-1', amount: 30000, paidAt: iso(s.clock.t) };
  assert.throws(() => s.engine.event(pay), /Сбой/);
  const next = s.make();
  assert.equal(next.state.cards['Т-1'].overdue, 30000);
  assert.equal(next.event(pay).repeated, false);
  assert.equal(next.state.cards['Т-1'].overdue, 0);
});

for (const [place, status, sent] of [['beforeSend', 'not_sent', 0], ['afterSend', 'accepted', 1]]) {
  test(`сбой ${place === 'beforeSend' ? 'до отправки' : 'после отправки, до записи ответа'}: дубля нет`, async () => {
    const { Crash } = await import('../core/engine.js');
    const s = stand();
    const p = s.engine.permit({ contractId: 'Т-1', key: 'допуск', actor: s.boss });
    s.engine.hooks = { [place]() { throw new Crash(place); } };
    const ask = { permitId: p.permitId, key: 'контакт', actor: s.boss };
    assert.throws(() => s.engine.contact(ask), /Сбой/);
    s.engine = s.make();
    const again = s.engine.contact(ask);
    assert.equal(again.repeated, true);
    assert.equal(again.status, status);
    assert.equal(Object.keys(s.channels.memory.messages).length, sent);
    s.go(MIN); s.engine.collect();
    assert.equal(s.engine.contactView(again.contactId).success, sent === 1);
    if (sent) assert.ok(why(s.send()).includes('limits'), 'второй контакт в тот же день закрыт');
  });
}

test('ошибка внутри команды откатывает всё', () => {
  const s = stand();
  const before = canon(s.engine.state);
  refuses(() => s.engine.reassign({ contractId: 'Т-1', to: 'никто', reason: 'просто так', key: 'к-1234', actor: s.boss }), 'unknown_user');
  assert.equal(canon(s.engine.state), before);
  s.storage.append = () => { throw new Error('диск полон'); };
  assert.throws(() => s.pay(), /диск полон/);
  assert.equal(canon(s.engine.state), before, 'не записали в журнал — не изменили и карточку');
});

// ---- права ----
test('права: специалист, старший, руководитель', () => {
  const s = stand([row(), row({ id: 'Т-2', person: 'Ч-2', phone: '+7 000 000 02 02', email: 'two@test.example', days: 95 })]);
  const mine = s.engine.state.tasks['Т-1'].assignee;
  const other = ['spec-a', 'spec-b'].find((x) => x !== mine);
  assert.equal(s.engine.state.tasks['Т-2'].assignee, 'senior-g', 'очень долгая просрочка у старшего');
  assert.ok(s.engine.card('Т-1', mine));
  for (const fn of [
    () => s.engine.card('Т-1', other), () => s.engine.permit({ contractId: 'Т-1', key: 'к-1111', actor: other }), () => s.engine.card('Т-1', 'head-d'),
    () => s.engine.panel(mine), () => s.engine.panel('senior-g'), () => s.engine.queue('head-d'), () => s.engine.journal(mine), () => s.engine.journal('head-d'),
    () => s.engine.reassign({ contractId: 'Т-1', to: other, reason: 'хочу так', key: 'к-2222', actor: mine }),
    () => s.engine.lift({ contractId: 'Т-1', kind: 'dispute', reason: 'хочу так', key: 'к-3333', actor: mine }),
    () => s.engine.importCsv({ csv: '', key: 'к-4444', actor: 'senior-g' }),
    () => s.engine.event({ eventId: 'с-1111', type: 'payment', contractId: 'Т-1', ref: 'x', amount: 1, actor: mine }),
    () => s.engine.event({ eventId: 'с-2222', type: 'dispute.closed', contractId: 'Т-1', actor: 'senior-g' }),
  ]) refuses(fn, 'forbidden');
  refuses(() => s.engine.queue('чужой'), 'unknown_user');
  assert.ok(s.engine.entries().filter((e) => e.type === 'access.denied').length >= 9, 'отказы видны в журнале');
  assert.ok(NOTES.every((n) => !n.startsWith('payment')));
  // чужое разрешение не подходит
  const p = s.engine.permit({ contractId: 'Т-1', key: 'к-5555', actor: mine });
  assert.deepEqual(why(s.engine.contact({ permitId: p.permitId, key: 'к-6666', actor: 'senior-g' })), ['permit']);
});

test('разрешение одноразовое', () => {
  const s = stand();
  const p = s.engine.permit({ contractId: 'Т-1', key: 'допуск', actor: s.boss });
  assert.equal(s.engine.contact({ permitId: p.permitId, key: 'раз-1', actor: s.boss }).status, 'accepted');
  assert.equal(s.engine.contact({ permitId: p.permitId, key: 'раз-1', actor: s.boss }).repeated, true);
  assert.ok(why(s.engine.contact({ permitId: p.permitId, key: 'раз-2', actor: s.boss })).includes('permit'));
  assert.equal(Object.keys(s.channels.memory.messages).length, 1);
  refuses(() => s.engine.contact({ permitId: 'нет', key: 'раз-3', actor: s.boss }), 'no_permit');
});

test('переназначение: старый, новый, автор, время, причина; спор уходит старшему', () => {
  const s = stand();
  const from = s.engine.state.tasks['Т-1'].assignee;
  const to = from === 'spec-a' ? 'spec-b' : 'spec-a';
  s.go(HOUR);
  refuses(() => s.engine.reassign({ contractId: 'Т-1', to, reason: ' ', key: 'к-1111', actor: s.boss }), 'no_reason');
  refuses(() => s.engine.reassign({ contractId: 'Т-1', to: 'spec-v', reason: 'не та очередь', key: 'к-2222', actor: s.boss }), 'wrong_role');
  s.engine.reassign({ contractId: 'Т-1', to, reason: 'коллега в отпуске', key: 'к-3333', actor: s.boss });
  const e = s.engine.entries().filter((x) => x.type === 'task.assigned').at(-1);
  assert.deepEqual([e.data.from, e.data.to, e.by, e.at, e.data.reason, e.data.manual], [from, to, 'senior-g', '2027-02-02T11:00:00+05:00', 'коллега в отпуске', true]);
  s.event('dispute.opened');
  assert.equal(s.engine.state.tasks['Т-1'].assignee, 'senior-g');
  assert.equal(s.engine.state.tasks['Т-1'].queue, 'hard');
});

test('назначение: нагрузка ровная, при нехватке мест задача ждёт и потом находит человека', () => {
  const many = Array.from({ length: 40 }, (_, i) => row({ id: `Т-${i + 1}`, person: `Ч-${i + 1}`, phone: `+7 000 000 03 ${String(i).padStart(2, '0')}`, email: `m${i}@test.example` }));
  const s = stand(many);
  const load = (p) => Object.values(s.engine.state.tasks).filter((t) => t.status === 'open' && t.assignee === p).length;
  assert.deepEqual(['spec-a', 'spec-b', 'senior-g', null].map(load), [9, 9, 12, 10]);
  assert.equal(s.engine.panel('head-d').queue.unassigned, 10);
  s.pay();
  assert.equal(load(null), 9);
});

// ---- прогноз и давление ----
test('прогноз может только убрать контакт: при любой оценке контактов не больше, чем без неё', () => {
  for (const days of [3, 9, 15, 45, 120]) for (const notified of ['', '2027-01-30']) for (const channels of ['sms', 'письмо+звонок', 'sms+письмо+звонок']) {
    const s = stand([row({ days, notified, channels })]);
    const st = s.engine.state; const now = s.clock.t;
    st.cards['Т-1'].score = { ok: false, why: ['нет'], version: 'x' };
    const plain = recommend(st, 'Т-1', now);
    const gate = canon(check(st, 'Т-1', { channel: 'sms', template: 'remind-sms' }, now));
    for (let p = 0; p <= 1.0001; p += 0.05) {
      st.cards['Т-1'].score = { ok: true, p, version: 'x', parts: [] };
      const r = recommend(st, 'Т-1', now);
      if (r.held) assert.equal(r.action, 'wait');
      else assert.deepEqual([r.action, r.channel, r.template, r.at], [plain.action, plain.channel, plain.template, plain.at]);
      if (plain.stage === 'notice') assert.equal(r.held, false, 'уведомление прогноз не отменяет');
      assert.equal(canon(check(st, 'Т-1', { channel: 'sms', template: 'remind-sms' }, now)), gate, 'на проверку прогноз не влияет');
    }
  }
});

test('порядок очереди не зависит от прогноза', () => {
  const s = stand(null);
  s.engine.importCsv({ csv: demoCsv('2027-02-02'), key: 'файл-1' });
  const order = () => s.engine.queue('senior-g').filter((q) => !q.rec.held).map((q) => q.contractId);
  for (const c of Object.values(s.engine.state.cards)) c.score = { ok: true, p: 0.1, parts: [] };
  const low = order();
  for (const c of Object.values(s.engine.state.cards)) c.score = { ok: true, p: 0.79, parts: [] };
  assert.deepEqual(order(), low);
});

test('отступить от совета можно только с причиной', () => {
  const s = stand();
  refuses(() => s.engine.permit({ contractId: 'Т-1', channel: 'call', key: 'к-1111', actor: s.boss }), 'no_reason');
  assert.equal(s.engine.permit({ contractId: 'Т-1', channel: 'call', reason: 'просил позвонить', key: 'к-2222', actor: s.boss }).status, 'permitted');
});

// ---- журнал ----
test('журнал замечает правку, вырезание и перестановку записей', () => {
  const s = stand(); s.pay(1000); s.event('complaint');
  const lines = s.storage.lines;
  assert.ok(verifyJournal(lines).ok);
  const edit = [...lines]; edit[1] = edit[1].replace('"amount":1000', '"amount":9000');
  assert.match(verifyJournal(edit).why, /изменена/);
  assert.equal(verifyJournal([lines[0], lines[2]]).ok, false);
  assert.equal(verifyJournal([lines[1], lines[0], lines[2]]).ok, false);
  const forged = JSON.parse(lines[1]); forged[0].by = 'spec-a';
  assert.equal(verifyJournal([lines[0], JSON.stringify(forged), lines[2]]).ok, false);
});

test('в журнале нет телефонов и почты, в карточке они скрыты', () => {
  const s = stand(); s.send(); s.go(MIN); s.engine.collect();
  const text = s.storage.lines.join('');
  assert.doesNotMatch(text, /\+?7\s?000|test\.example/);
  const card = JSON.stringify(s.engine.card('Т-1', s.boss));
  assert.doesNotMatch(card, /\+70000000201|one@test/);
});

test('состояние целиком получается из журнала', () => {
  const s = stand(null);
  for (const d of ['2027-02-01', '2027-02-02']) s.engine.importCsv({ csv: demoCsv(d), key: `файл-${d}` });
  assert.equal(canon(rebuild(s.storage.lines)), canon(s.engine.state));
});

test('часы назад: запись остановлена', () => {
  const s = stand(); s.go(-HOUR);
  refuses(() => s.pay(), 'clock_back');
});

test('странные имена событий и ключей не ломают ядро', () => {
  const s = stand();
  for (const type of ['constructor', '__proto__', 'toString', '', undefined, 5]) refuses(() => s.event(type), 'bad_event');
  for (const contractId of ['constructor', '__proto__', null, undefined, 7]) assert.throws(() => s.event('complaint', { contractId }), { name: 'Refusal' });
  for (const key of ['', 'аб', 'a b c d', null, undefined, 'x'.repeat(200)]) refuses(() => s.engine.event({ eventId: key, type: 'complaint', contractId: 'Т-1' }), 'no_key');
  refuses(() => s.event('recipient.wrong', { channel: '__proto__' }), 'bad_event');
  refuses(() => s.event('ban.set', { channel: 'toString' }), 'bad_event');
});

test('один телефон у двух заёмщиков: подтверждение одного не годится для другого', () => {
  for (const flip of [false, true]) {
    const rows = [row({ phoneOk: 'нет', channels: 'sms' }), row({ id: 'Т-2', person: 'Ч-2', channels: 'sms' })];
    const s = stand(flip ? rows.reverse() : rows);
    assert.deepEqual(why(s.send('Т-1', { channel: 'sms' })), ['recipient']);
    assert.equal(s.send('Т-2').status, 'accepted');
    s.engine.confirm({ contractId: 'Т-1', channel: 'sms', reason: 'сверили по договору', key: s.key(), actor: s.boss });
    assert.ok(s.engine.card('Т-1', s.boss).check.checks.find((c) => c.id === 'recipient').ok);
  }
});

test('договора нет в новой выгрузке или его строка с ошибкой: контакты стоят, следующая выгрузка их возвращает', () => {
  const two = (over) => row({ id: 'Т-2', person: 'Ч-2', phone: '+7 000 000 02 02', email: 'two@test.example', ...over });
  const s = stand([row(), two()]);
  const load = (...rows) => s.engine.importCsv({ csv: csv(...rows), key: s.key('файл') });
  const p = s.engine.permit({ contractId: 'Т-2', key: s.key(), actor: s.boss, reason: 'проверка в тесте' });
  s.go(DAY);
  assert.deepEqual(load(row({ date: '2027-02-03', days: 21 })).missing, ['Т-2']);
  assert.deepEqual(why(s.engine.contact({ permitId: p.permitId, key: s.key(), actor: s.boss })), ['stops', 'permit']);
  assert.match(s.engine.card('Т-2', s.boss).recommendation.reasons[0], /В выгрузке за 3 февраля этого договора нет/);
  assert.equal(s.send('Т-1').status, 'accepted', 'остальные работают');
  s.go(DAY);
  assert.deepEqual(load(row({ date: '2027-02-04', days: 22 }), two({ date: '2027-02-04', days: 22 })).missing, []);
  assert.equal(s.send('Т-2').status, 'accepted');
  s.go(4 * DAY);
  assert.deepEqual(load(row({ date: '2027-02-08', days: 26 }), two({ date: '2027-02-08', sum: -5 })).missing, ['Т-2']);
  assert.match(s.engine.card('Т-2', s.boss).recommendation.reasons[0], /строка этого договора с ошибкой/);
  // Файл за ту же дату — это дополнение, а не полная выгрузка.
  assert.deepEqual(load(row({ id: 'Т-3', person: 'Ч-3', phone: '+7 000 000 02 03', email: 'three@test.example', date: '2027-02-08' })).missing, ['Т-2']);
  assert.equal(s.engine.state.cards['Т-1'].stops.missing, undefined);
});

test('смена заёмщика в договоре не снимает запрет: контакты стоят до сверки', () => {
  const s = stand();
  s.event('ban.set', { channel: 'all' });
  s.go(DAY);
  const r = s.engine.importCsv({ csv: csv(row({ person: 'Ч-9', date: '2027-02-03', days: 21 })), key: s.key('файл') });
  assert.match(r.skipped[0].why, /другого заёмщика/);
  assert.deepEqual(why(s.send()), ['ban', 'stops']);
  assert.equal(s.engine.state.cards['Т-1'].personId, 'Ч-1');
});

test('пауза после частичной оплаты держится три дня, даже если пришла новая выгрузка', () => {
  const s = stand();
  s.pay(1000);
  for (const [date, days] of [['2027-02-03', 21], ['2027-02-04', 22]]) {
    s.go(DAY);
    s.engine.importCsv({ csv: csv(row({ date, days, sum: 29000 })), key: s.key('файл') });
    assert.deepEqual(why(s.send()), ['stops'], date);
  }
  s.go(DAY); s.engine.syncDay({ key: s.key('день') });
  assert.equal(s.send().status, 'accepted');
});

test('подмена на диске: карточки сверяются с журналом, с нарушенным журналом модуль не запускается', () => {
  const s = stand();
  s.event('dispute.opened');
  const good = s.storage.snapshot;
  const forged = JSON.parse(good); forged.cards['Т-1'].stops = {};
  for (const bad of [JSON.stringify(forged), 'мусор', null]) {
    s.storage.snapshot = bad;
    s.engine = s.make();
    assert.equal(s.engine.repaired, bad?.startsWith('{') ?? false);
    assert.deepEqual(why(s.send()), ['dispute']);
  }
  const lines = [...s.storage.lines];
  s.storage.lines[1] = lines[1].replace('спорит', 'согласен');
  assert.notEqual(s.storage.lines[1], lines[1]);
  refuses(() => s.make(), 'journal_broken');
  s.storage.lines = lines.slice(0, -1); // отрезан конец, а карточки его помнят
  refuses(() => s.make(), 'journal_broken');
  s.storage.lines = ['[{"seq":1', ...lines.slice(1)];
  refuses(() => s.make(), 'journal_broken');
});

test('ответил чужой: в журнале нет записи «ответил», на панели контакты видны и по сроку просрочки', () => {
  const s = stand();
  s.channels.behaviour = 'stranger';
  s.send('Т-1', { channel: 'call' });
  s.go(2 * MIN); s.engine.collect();
  assert.deepEqual(s.engine.entries().filter((e) => e.type === 'contact.status').map((e) => e.data.status), ['accepted', 'stranger']);
  const b = s.engine.panel('head-d').segments.find((x) => x.band === 'B');
  assert.deepEqual(b.contacts, { total: 1, good: 0, bad: 1, noAnswer: 0, waiting: 0 });
});

test('каждый предел держит сам, даже если паузу между контактами убрать', () => {
  const gap = RULES.minGapDays.days;
  RULES.minGapDays.days = 0;
  try {
    const s = stand();
    const text = (r) => r.reasons?.map((x) => x.text).join() ?? r.status;
    for (let day = 0; day < 3; day += 1) { // вторник, среда, четверг
      assert.equal(s.send().status, 'accepted');
      s.go(HOUR); s.engine.collect();
      assert.equal(text(s.send('Т-1', { channel: 'call' })), 'сегодня контакт уже был');
      s.go(DAY - HOUR); s.engine.syncDay({ key: s.key('день') });
    }
    assert.equal(text(s.send()), 'за 7 дней уже 3 контакта', 'четвёртый в пятницу');
    s.go(3 * DAY); s.engine.syncDay({ key: s.key('день') });
    assert.equal(text(s.send()), 'за 7 дней уже 3 контакта', 'и в понедельник');
    s.go(DAY); s.engine.syncDay({ key: s.key('день') });
    assert.equal(s.send().status, 'accepted', 'через 7 дней после первого можно');
  } finally { RULES.minGapDays.days = gap; }
});

test('жалоба останавливает все договоры человека, спор — только свой', () => {
  const two = [row(), row({ id: 'Т-2', days: 30 }), row({ id: 'Т-3', person: 'Ч-3', phone: '+7 000 000 02 03', email: 'three@test.example' })];
  const a = stand(two);
  a.event('complaint');
  assert.deepEqual([why(a.send('Т-1')), why(a.send('Т-2')), a.send('Т-3').status], [['stops'], ['stops'], 'accepted']);
  assert.equal(a.engine.panel('head-d').complaints, 1);
  const b = stand(two);
  b.event('dispute.opened');
  assert.deepEqual([why(b.send('Т-1')), b.send('Т-2').status], [['dispute'], 'accepted']);
});
