import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FEATURES, auc, brier, build, calibration, fit, gaps, probability, score } from '../core/model.js';
import { rng } from '../core/random.js';
import { makeHistory, TEST_FROM, TRAIN_TO } from '../data/history.js';
import { trainDemo } from '../model/train.js';
import { model } from './helpers.js';

const good = { daysOverdue: 12, paymentsTotal: 20, paymentsOnTime: 15, episodes: 2 };

test('повторное обучение даёт ту же модель, что лежит в файле', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(trainDemo())), model);
});

test('проверка идёт на позднем периоде, между периодами 14 дней', () => {
  assert.ok((Date.parse(TEST_FROM) - Date.parse(TRAIN_TO)) / 86400000 > model.horizonDays);
  // Если переписать все поздние исходы, коэффициенты не меняются: обучение их не видит.
  const h = makeHistory();
  const spoiled = h.map((r) => (r.date > TRAIN_TO ? { ...r, repaid: !r.repaid } : r));
  const b = build({ history: spoiled, trainTo: TRAIN_TO, testFrom: TEST_FROM, horizonDays: 14 });
  assert.deepEqual(b.core, model.core);
  assert.equal(b.admitted, false, 'испорченная проверка должна закрыть модель');
});

test('обучение находит известные коэффициенты', () => {
  const R = rng(9);
  const rows = Array.from({ length: 6000 }, () => {
    const r = { daysOverdue: R.int(1, 100), paymentsTotal: 20, paymentsOnTime: R.int(0, 20), episodes: R.int(0, 8) };
    const z = 2 - 1.2 * Math.log(1 + r.daysOverdue) + 2.5 * (r.paymentsOnTime / 20) - 0.5 * Math.log(1 + r.episodes);
    return { ...r, repaid: R.next() < 1 / (1 + Math.exp(-z)) };
  });
  const c = fit(rows);
  const natural = c.weights.map((w, i) => w / c.sd[i]);
  [-1.2, 2.5, -0.5].forEach((v, i) => assert.ok(Math.abs(natural[i] - v) < 0.3, `${FEATURES[i].key}: ${natural[i]}`));
});

test('меры качества на примерах, посчитанных руками', () => {
  assert.equal(auc([0.1, 0.4, 0.35, 0.8], [0, 0, 1, 1]), 0.75);
  assert.equal(auc([0.5, 0.5], [0, 1]), 0.5);
  assert.ok(Math.abs(brier([0.2, 0.9], [0, 1]) - 0.025) < 1e-12);
  const c = calibration([0.1, 0.15, 0.9, 1], [0, 1, 1, 1]);
  assert.deepEqual([c[0].n, c[0].fact, c[4].n, c[4].fact, c[2].n, c[2].fact], [2, 0.5, 2, 1, 0, null]);
});

test('модель лучше простого правила, и весь разброс разницы выше нуля', () => {
  const q = model.quality;
  assert.ok(q.model.error < q.rule.error);
  assert.ok(q.gain.from > 0 && q.gain.from < q.gain.mean && q.gain.mean < q.gain.to);
  assert.equal(q.test.used + q.test.skipped, q.test.rows);
  assert.equal(q.model.bins.reduce((a, b) => a + b.n, 0), q.test.used);
});

test('нет данных или их мало: оценки нет, причина названа, версия есть', () => {
  const cases = [
    [{ paymentsTotal: null, paymentsOnTime: null }, /нет данных/], [{ episodes: null }, /просрочки за год/], [{ paymentsTotal: 2, paymentsOnTime: 2 }, /нужно не меньше 3/],
    [{ paymentsTotal: 0, paymentsOnTime: 0 }, /нужно не меньше 3/], [{ daysOverdue: 500 }, /не было при обучении/], [{ episodes: 40 }, /не было при обучении/], [{ daysOverdue: NaN }, /нет данных/],
  ];
  for (const [over, re] of cases) {
    const s = score(model, { ...good, ...over });
    assert.equal(s.ok, false);
    assert.equal(s.p, undefined);
    assert.match(s.why.join(' '), re);
    assert.equal(s.version, model.version);
  }
  assert.equal(score({ ...model, admitted: false }, good).ok, false);
});

test('вклады складываются в саму оценку', () => {
  const s = score(model, good);
  const z = model.core.bias + s.parts.reduce((a, p) => a + p.push, 0);
  assert.ok(Math.abs(1 / (1 + Math.exp(-z)) - s.p) < 0.002);
  assert.ok(Math.abs(probability(model.core, good) - s.p) < 0.001);
});

test('смысл признаков: дольше просрочка — ниже, чаще в срок — выше', () => {
  const p = (o) => score(model, { ...good, ...o }).p;
  assert.ok(p({ daysOverdue: 3 }) > p({ daysOverdue: 30 }));
  assert.ok(p({ paymentsOnTime: 20 }) > p({ paymentsOnTime: 5 }));
  assert.ok(p({ episodes: 0 }) > p({ episodes: 6 }));
});

test('посторонние поля на оценку не влияют', () => {
  const s = score(model, good);
  assert.deepEqual(score(model, { ...good, пол: 'ж', возраст: 70, alias: 'x', phone: '1', overdue: 1e9 }), s);
  assert.deepEqual(FEATURES.flatMap((f) => f.need).sort(), ['daysOverdue', 'episodes', 'paymentsOnTime', 'paymentsTotal']);
  assert.deepEqual(gaps(good), []);
});

test('мало строк для обучения: модель не допускается', () => {
  const h = makeHistory(300);
  assert.equal(build({ history: h, trainTo: TRAIN_TO, testFrom: TEST_FROM, horizonDays: 14 }).admitted, false);
});
