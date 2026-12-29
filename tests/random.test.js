// Случайные цепочки событий. Правила здесь написаны заново и отдельно от ядра:
// тест следит за событиями сам и смотрит только на то, что реально ушло в канал.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BEHAVIOURS } from '../core/channels.js';
import { Crash, rebuild } from '../core/engine.js';
import { canon } from '../core/hash.js';
import { rng } from '../core/random.js';
import { DAY, HOUR, MIN, csv, iso, row, stand } from './helpers.js';

const CARDS = [
  { id: 'Т-1', person: 'Ч-1', phone: '+7 000 000 02 01', email: 'one@test.example', days: 5, notified: '' },
  { id: 'Т-2', person: 'Ч-1', phone: '+7 000 000 02 01', email: 'one@test.example', days: 25 },
  { id: 'Т-3', person: 'Ч-2', phone: '+7 000 000 02 02', email: 'two@test.example', days: 50, channels: 'звонок+письмо' },
  { id: 'Т-4', person: 'Ч-3', phone: '+7 000 000 02 02', email: 'three@test.example', days: 15, channels: 'sms+звонок' }, // тот же телефон, что у Ч-2
  { id: 'Т-5', person: 'Ч-4', phone: '+7 000 000 02 04', email: '', days: 95, phoneOk: 'нет' },
];
const HOLIDAYS = ['2027-03-08', '2027-03-15', '2027-03-22', '2027-03-23', '2027-03-24'];
const local = (t) => new Date(t + 5 * HOUR);
const workTime = (t) => { const d = local(t); const wd = d.getUTCDay(); const h = d.getUTCHours(); return wd >= 1 && wd <= 5 && !HOLIDAYS.includes(d.toISOString().slice(0, 10)) && h >= 8 && h < 21; };

function play(seed, steps) {
  const R = rng(seed);
  const s = stand(CARDS.map(row));
  // Своя запись о мире, без ядра.
  const world = Object.fromEntries(CARDS.map((c) => [c.id, { ...c, left: 30000, stops: new Set(), promise: 0, pause: 0, paid: 0 }]));
  const bans = {}; const wrong = new Set(); const pays = new Map();
  const sentTimes = {}; // человек -> [{t, day, id}]
  const permits = []; const events = []; const asks = [];
  const seen = new Set();
  const stats = { sent: 0, blocked: 0, crashes: 0, repeats: 0 };

  const run = (fn) => {
    // Иногда всё падает посреди записи. Тогда новый запуск и тот же запрос ещё раз.
    if (R.chance(0.12)) s.engine.hooks = { [R.pick(['beforeJournal', 'afterJournal', 'beforeSend', 'afterSend'])]() { throw new Crash('случайный'); } };
    try { return fn(); } catch (e) {
      if (e.name === 'Refusal') return { refused: e.code };
      if (e.name !== 'Crash') throw e;
      stats.crashes += 1;
      s.engine = s.make();
      try { return fn(); } catch (e2) { if (e2.name === 'Refusal') return { refused: e2.code }; throw e2; }
    } finally { s.engine.hooks = {}; }
  };

  const watch = () => {
    for (const m of Object.values(s.channels.memory.messages)) {
      if (seen.has(m.key)) continue;
      seen.add(m.key);
      const k = s.engine.state.contacts[m.key];
      const w = world[k.contractId];
      const t = s.clock.t;
      const tag = `зерно ${seed}, ${k.contractId}, ${iso(t)}`;
      assert.ok(workTime(t), `${tag}: вне разрешённого времени`);
      assert.ok(w.left > 0, `${tag}: после погашения`);
      assert.equal(w.stops.size, 0, `${tag}: при остановке ${[...w.stops]}`);
      assert.ok(t >= w.promise && t >= w.pause, `${tag}: во время паузы`);
      assert.ok(!bans[w.person]?.has('all') && !bans[w.person]?.has(k.channel), `${tag}: при запрете`);
      const to = k.channel === 'email' ? w.email : w.phone;
      assert.equal(m.to, to.replace(/\s/g, ''));
      assert.ok(!wrong.has(to), `${tag}: на чужой адрес`);
      assert.notEqual(w.phoneOk === 'нет' && k.channel !== 'email', true, `${tag}: получатель не подтверждён`);
      assert.ok((w.channels ?? 'sms+письмо+звонок').includes({ sms: 'sms', email: 'письмо', call: 'звонок' }[k.channel]), `${tag}: канал`);
      if (!m.accepted) continue; // канал отказал сразу, человек ничего не получил
      stats.sent += 1;
      for (const who of [w.person, to]) {
        const list = (sentTimes[who] ??= []);
        const day = iso(t).slice(0, 10);
        assert.ok(!list.some((x) => x.day === day), `${tag}: второй контакт за день`);
        assert.ok(list.filter((x) => t - x.t < 7 * DAY).length < 3, `${tag}: четвёртый за 7 дней`);
        list.push({ t, day });
      }
    }
  };

  for (let i = 0; i < steps; i += 1) {
    const id = R.pick(CARDS).id;
    const w = world[id];
    const roll = R.next();
    if (roll < 0.3) {
      const extra = R.chance(0.4) ? { channel: R.pick(['sms', 'email', 'call']) } : {};
      const ask = { contractId: id, ...extra, reason: 'случайная проверка', key: `допуск-${i}`, actor: s.boss };
      const r = run(() => s.engine.permit(ask));
      if (r.permitId) permits.push(r.permitId);
      if (r.status === 'blocked') stats.blocked += 1;
      if (r.permitId && R.chance(0.7)) { const a = { permitId: r.permitId, key: `контакт-${i}`, actor: s.boss }; asks.push(a); run(() => s.engine.contact(a)); }
    } else if (roll < 0.36 && permits.length) {
      const a = { permitId: R.pick(permits), key: `поздний-${i}`, actor: s.boss }; asks.push(a);
      const r = run(() => s.engine.contact(a)); if (r.status === 'blocked') stats.blocked += 1;
    } else if (roll < 0.42 && asks.length) {
      const n = Object.keys(s.channels.memory.messages).length;
      run(() => s.engine.contact(R.pick(asks))); stats.repeats += 1;
      if (n !== Object.keys(s.channels.memory.messages).length) watch();
    } else if (roll < 0.48 && events.length) {
      // то же событие ещё раз: состояние не меняется
      s.engine.recover(); // вопрос каналу о прошлом контакте — отдельное дело
      const before = canon({ ...s.engine.state, keys: 0, seq: 0, lastHash: 0, lastAt: 0 });
      const e = R.pick(events);
      const r = s.engine.event(e);
      assert.equal(r.repeated, true, `зерно ${seed}: повтор ${e.type}`);
      assert.ok(canon({ ...s.engine.state, keys: 0, seq: 0, lastHash: 0, lastAt: 0 }) === before, `зерно ${seed}: повтор ${e.type} изменил состояние`);
      stats.repeats += 1;
    } else if (roll < 0.62) {
      const type = R.pick(['payment', 'payment', 'dispute.opened', 'dispute.closed', 'ban.set', 'ban.lifted', 'terms.requested', 'terms.answered', 'promise', 'recipient.wrong', 'complaint', 'payment.cancelled']);
      const e = { eventId: `событие-${i}`, type, contractId: id };
      if (type === 'payment') Object.assign(e, { ref: R.chance(0.15) && pays.size ? R.pick([...pays.keys()]) : `ПЛ-${i}`, amount: R.pick([5000, 10000, 30000]), paidAt: iso(s.clock.t) });
      if (type === 'payment.cancelled') e.ref = pays.size ? R.pick([...pays.keys()]) : 'нет';
      if (type === 'promise') e.until = iso(s.clock.t + R.int(1, 6) * DAY);
      if (type === 'recipient.wrong') e.channel = R.pick(['sms', 'email']);
      if (type.startsWith('ban')) e.channel = R.pick(['all', 'sms', 'call']);
      const r = run(() => s.engine.event(e));
      if (r.refused) continue;
      events.push(e);
      const next = Math.floor((s.clock.t + 5 * HOUR) / DAY) * DAY - 5 * HOUR;
      if (type === 'payment' && !pays.has(e.ref)) {
        const took = Math.min(w.left, e.amount); pays.set(e.ref, { id, took, off: false }); w.left -= took;
        if (w.left > 0) w.pause = next + 3 * DAY;
      }
      if (type === 'payment.cancelled') { const p = pays.get(e.ref); if (!p.off) { p.off = true; if (p.took) { w.left += p.took; w.stops.add('amount'); } } }
      if (type === 'dispute.opened') w.stops.add('dispute');
      if (type === 'dispute.closed') w.stops.delete('dispute');
      if (type === 'terms.requested') w.stops.add('terms');
      if (type === 'terms.answered') w.stops.delete('terms');
      if (type === 'complaint') for (const o of Object.values(world)) if (o === w || (o.person === w.person && o.left > 0)) o.stops.add('complaint');
      if (type === 'promise') w.promise = Math.floor((Date.parse(e.until) + 5 * HOUR) / DAY) * DAY - 5 * HOUR + DAY;
      if (type === 'ban.set') (bans[w.person] ??= new Set()).add(e.channel);
      if (type === 'ban.lifted') bans[w.person]?.delete(e.channel);
      if (type === 'recipient.wrong') { w.stops.add('wrong'); wrong.add(e.channel === 'email' ? w.email : w.phone); }
    } else if (roll < 0.66 && w.stops.size) {
      const kind = R.pick([...w.stops]);
      const r = run(() => s.engine.lift({ contractId: id, kind, reason: 'сверили данные', key: `снять-${i}`, actor: s.boss }));
      if (!r.refused) w.stops.delete(kind);
    } else if (roll < 0.7) s.channels.behaviour = R.pick(Object.keys(BEHAVIOURS).filter((b) => b !== 'stranger'));
    else if (roll < 0.8) { s.go(R.int(1, 40) * MIN); s.engine.collect(); }
    else if (roll < 0.93) { s.go(R.int(1, 14) * HOUR); s.engine.collect(); }
    else { s.go(DAY); s.engine.collect(); }
    if (R.chance(0.2)) run(() => s.engine.syncDay({ key: `день-${i}` }));
    watch();
  }

  // Журнал цел и складывается ровно в текущее состояние.
  assert.ok(s.engine.verify().ok);
  assert.ok(canon(rebuild(s.storage.lines)) === canon(s.engine.state), `зерно ${seed}: журнал не сходится с состоянием`);
  for (const c of CARDS) {
    assert.equal(s.engine.state.cards[c.id].overdue, world[c.id].left, `зерно ${seed}: сумма по ${c.id}`);
    assert.equal(Boolean(s.engine.state.cards[c.id].closedAt), world[c.id].left === 0);
  }
  const good = Object.values(s.engine.state.contacts).filter((k) => ['delivered', 'answered'].includes(k.status));
  for (const k of good) assert.ok(s.channels.memory.messages[k.contactId]?.arrived, 'успех только там, где сообщение дошло');
  return stats;
}

test('40 случайных цепочек по 220 шагов: лишних контактов и дублей нет, журнал сходится', () => {
  const total = { sent: 0, blocked: 0, crashes: 0, repeats: 0 };
  for (let seed = 1; seed <= 40; seed += 1) { const r = play(seed, 220); for (const k of Object.keys(total)) total[k] += r[k]; }
  // Тест не должен проходить потому, что ничего не происходило.
  assert.ok(total.sent > 100, JSON.stringify(total));
  assert.ok(total.blocked > 1000, JSON.stringify(total));
  assert.ok(total.crashes > 200, JSON.stringify(total));
  assert.ok(total.repeats > 500, JSON.stringify(total));
  console.log(`# цепочек 40, отправлено ${total.sent}, остановлено ${total.blocked}, сбоев ${total.crashes}, повторов ${total.repeats}`);
});
