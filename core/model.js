// Прогноз: логистическая регрессия, написанная руками. Каждая оценка раскладывается на вклады признаков.
import { digest } from './hash.js';
import { rng } from './random.js';

const log1p = (x) => Math.log(1 + x);

// Разрешённые признаки. Ничего, кроме этого списка, в модель попасть не может.
// sign — чего ждём по смыслу: -1 снижает вероятность, +1 повышает. Если после обучения знак другой, модель не допускается.
export const FEATURES = [
  { key: 'days', sign: -1, name: 'Дней просрочки', need: ['daysOverdue'], raw: (r) => r.daysOverdue, scale: log1p },
  { key: 'onTime', sign: 1, name: 'Доля платежей в срок', need: ['paymentsTotal', 'paymentsOnTime'], raw: (r) => (r.paymentsTotal > 0 ? r.paymentsOnTime / r.paymentsTotal : NaN), scale: (x) => x },
  { key: 'episodes', sign: -1, name: 'Просрочек за год', need: ['episodes'], raw: (r) => r.episodes, scale: log1p },
];
// Пробовали и убрали: сумму просрочки к платежу, дни с последнего платежа, срок договора.
// Первые два почти повторяют дни просрочки и давали объяснения с неверным знаком, третий ничего не менял.

// Чего в модели нет и не будет. Список показан на странице.
export const NOT_USED = [
  'пол', 'возраст', 'национальность и язык', 'здоровье и инвалидность', 'семья и дети', 'адрес и район',
  'место работы', 'имя, телефон и почта', 'жалобы и споры', 'число прошлых контактов', 'сумма долга',
];

// Если за месяц средний прогноз ушёл от факта дальше, модель пора переучить.
export const MONITOR_GAP = 0.1;

export const NEED = { minPayments: 3, minRows: 500, minEach: 100 };
const FIELD_NAMES = {
  daysOverdue: 'дни просрочки', paymentsTotal: 'число платежей', paymentsOnTime: 'платежи в срок', episodes: 'просрочки за год',
};

const sigmoid = (z) => 1 / (1 + Math.exp(-z));

/** Чего не хватает для оценки: список причин словами. Пустой список — данных достаточно. */
export function gaps(row, ranges = null) {
  const why = [];
  const miss = new Set();
  for (const f of FEATURES) for (const k of f.need) if (row[k] === null || row[k] === undefined || !Number.isFinite(row[k])) miss.add(FIELD_NAMES[k]);
  if (miss.size) why.push(`нет данных: ${[...miss].join(', ')}`);
  if (Number.isFinite(row.paymentsTotal) && row.paymentsTotal < NEED.minPayments) why.push(`платежей в истории ${row.paymentsTotal}, нужно не меньше ${NEED.minPayments}`);
  if (!why.length) {
    for (const f of FEATURES) {
      const v = f.raw(row);
      if (!Number.isFinite(v)) why.push(`не посчитать: ${f.name.toLowerCase()}`);
      else if (ranges && (v < ranges[f.key][0] || v > ranges[f.key][1])) why.push(`${f.name.toLowerCase()}: таких значений не было при обучении`);
    }
  }
  return why;
}

const vector = (row) => FEATURES.map((f) => f.scale(f.raw(row)));

/** Обучение: метод Ньютона с небольшим штрафом за большие коэффициенты. */
export function fit(rows, { penalty = 1, steps = 25 } = {}) {
  const used = rows.filter((r) => gaps(r).length === 0);
  const X = used.map(vector);
  const y = used.map((r) => (r.repaid ? 1 : 0));
  const k = FEATURES.length;
  const mean = Array(k).fill(0);
  const sd = Array(k).fill(0);
  for (const x of X) x.forEach((v, j) => { mean[j] += v / X.length; });
  for (const x of X) x.forEach((v, j) => { sd[j] += (v - mean[j]) ** 2 / X.length; });
  for (let j = 0; j < k; j += 1) sd[j] = Math.sqrt(sd[j]) || 1;
  const Z = X.map((x) => [1, ...x.map((v, j) => (v - mean[j]) / sd[j])]);
  let w = Array(k + 1).fill(0);
  for (let s = 0; s < steps; s += 1) {
    const g = Array(k + 1).fill(0);
    const h = Array.from({ length: k + 1 }, () => Array(k + 1).fill(0));
    Z.forEach((z, i) => {
      const p = sigmoid(z.reduce((a, v, j) => a + v * w[j], 0));
      const q = p * (1 - p);
      for (let a = 0; a <= k; a += 1) {
        g[a] += (y[i] - p) * z[a];
        for (let b = 0; b <= k; b += 1) h[a][b] += q * z[a] * z[b];
      }
    });
    for (let a = 1; a <= k; a += 1) { g[a] -= penalty * w[a]; h[a][a] += penalty; }
    const step = solve(h, g);
    w = w.map((v, j) => v + step[j]);
    if (Math.max(...step.map(Math.abs)) < 1e-10) break;
  }
  const round = (v) => Math.round(v * 1e6) / 1e6;
  const ranges = {};
  FEATURES.forEach((f) => { const v = used.map((r) => f.raw(r)); ranges[f.key] = [round(v.reduce((a, b) => Math.min(a, b))), round(v.reduce((a, b) => Math.max(a, b)))]; });
  return { bias: round(w[0]), weights: w.slice(1).map(round), mean: mean.map(round), sd: sd.map(round), ranges, rows: used.length, skipped: rows.length - used.length, repaid: y.reduce((a, b) => a + b, 0) };
}

function solve(A, b) {
  const n = b.length;
  const m = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c += 1) {
    let p = c;
    for (let r = c + 1; r < n; r += 1) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    [m[c], m[p]] = [m[p], m[c]];
    for (let r = 0; r < n; r += 1) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let j = c; j <= n; j += 1) m[r][j] -= f * m[c][j];
    }
  }
  return m.map((r, i) => r[n] / r[i]);
}

export function probability(core, row) {
  const x = vector(row);
  return sigmoid(core.bias + x.reduce((a, v, j) => a + (core.weights[j] * (v - core.mean[j])) / core.sd[j], 0));
}

/**
 * Оценка одного договора. Всегда несёт версию модели.
 * Либо { ok: true, p, parts }, либо { ok: false, why }.
 */
export function score(model, row) {
  const base = { version: model.version, horizonDays: model.horizonDays };
  if (!model.admitted) return { ...base, ok: false, why: ['модель не прошла проверку качества'] };
  const why = gaps(row, model.core.ranges);
  if (why.length) return { ...base, ok: false, why };
  const x = vector(row);
  const parts = FEATURES.map((f, j) => ({
    key: f.key, name: f.name, value: Math.round(f.raw(row) * 100) / 100,
    push: Math.round(((model.core.weights[j] * (x[j] - model.core.mean[j])) / model.core.sd[j]) * 1000) / 1000,
  }));
  return { ...base, ok: true, p: Math.round(probability(model.core, row) * 1000) / 1000, parts };
}

// ---- проверка качества ----

export function auc(ps, ys) {
  const order = ps.map((p, i) => [p, ys[i]]).sort((a, b) => a[0] - b[0]);
  let rank = 0; let pos = 0; let i = 0;
  while (i < order.length) {
    let j = i;
    while (j < order.length && order[j][0] === order[i][0]) j += 1;
    for (let t = i; t < j; t += 1) if (order[t][1]) { rank += (i + j + 1) / 2; pos += 1; }
    i = j;
  }
  const neg = order.length - pos;
  return pos && neg ? (rank - (pos * (pos + 1)) / 2) / (pos * neg) : NaN;
}
export const brier = (ps, ys) => ps.reduce((a, p, i) => a + (p - ys[i]) ** 2, 0) / ps.length;

export function calibration(ps, ys, edges = [0, 0.2, 0.4, 0.6, 0.8, 1]) {
  return edges.slice(1).map((to, i) => {
    const from = edges[i];
    const idx = ps.map((p, j) => j).filter((j) => ps[j] >= from && (ps[j] < to || (to === 1 && ps[j] <= 1)));
    const n = idx.length;
    return { from, to, n, forecast: n ? idx.reduce((a, j) => a + ps[j], 0) / n : null, fact: n ? idx.reduce((a, j) => a + ys[j], 0) / n : null };
  });
}

/**
 * Простое правило для сравнения: доля погашений при близком сроке просрочки на обучении.
 * Групп одиннадцать: с четырьмя крупными правило слабее, и модель выглядела бы лучше, чем она есть.
 */
export function plainRule(train) {
  const edges = [2, 4, 7, 10, 15, 20, 30, 45, 60, 90, Infinity];
  const cell = edges.map((to) => ({ to, n: 0, k: 0 }));
  for (const r of train) { const c = cell.find((e) => r.daysOverdue <= e.to); c.n += 1; c.k += r.repaid ? 1 : 0; }
  const shares = cell.map((c) => (c.n ? c.k / c.n : 0));
  return { shares, of: (r) => shares[edges.findIndex((to) => r.daysOverdue <= to)] };
}

/** Обучение на раннем периоде, проверка на позднем, решение о допуске. */
export function build({ history, trainTo, testFrom, horizonDays, seed = 1 }) {
  const train = history.filter((r) => r.date <= trainTo);
  const test = history.filter((r) => r.date >= testFrom);
  const core = fit(train);
  const rule = plainRule(train.filter((r) => gaps(r).length === 0));
  const usable = test.filter((r) => gaps(r, core.ranges).length === 0);
  const ys = usable.map((r) => (r.repaid ? 1 : 0));
  const ps = usable.map((r) => probability(core, r));
  const qs = usable.map((r) => rule.of(r));
  // Разброс разницы ошибок: 1000 повторных выборок.
  const R = rng(seed);
  const diffs = [];
  for (let b = 0; b < 1000; b += 1) {
    let d = 0;
    for (let i = 0; i < ys.length; i += 1) { const j = R.int(0, ys.length - 1); d += (qs[j] - ys[j]) ** 2 - (ps[j] - ys[j]) ** 2; }
    diffs.push(d / ys.length);
  }
  diffs.sort((a, b) => a - b);
  const r4 = (v) => (v === null ? null : Math.round(v * 10000) / 10000);
  const share = ys.reduce((a, b) => a + b, 0) / ys.length;
  const months = [...new Set(usable.map((r) => r.date.slice(0, 7)))].sort().map((m) => {
    const idx = usable.map((r, i) => i).filter((i) => usable[i].date.startsWith(m));
    const pick = (a) => idx.map((i) => a[i]);
    return { month: m, n: idx.length, forecast: r4(pick(ps).reduce((a, b) => a + b, 0) / idx.length), fact: r4(pick(ys).reduce((a, b) => a + b, 0) / idx.length), error: r4(brier(pick(ps), pick(ys))) };
  }).map((m) => ({ ...m, alarm: Math.abs(m.forecast - m.fact) > MONITOR_GAP }));
  const quality = {
    train: { from: train.reduce((a, r) => (r.date < a ? r.date : a), '9'), to: trainTo, rows: train.length, used: core.rows, skipped: core.skipped, share: r4(core.repaid / core.rows) },
    test: { from: testFrom, to: test.reduce((a, r) => (r.date > a ? r.date : a), '0'), rows: test.length, used: usable.length, skipped: test.length - usable.length, share: r4(share) },
    model: { auc: r4(auc(ps, ys)), error: r4(brier(ps, ys)), meanForecast: r4(ps.reduce((a, b) => a + b, 0) / ps.length), bins: calibration(ps, ys).map((b) => ({ ...b, forecast: r4(b.forecast), fact: r4(b.fact) })) },
    rule: { auc: r4(auc(qs, ys)), error: r4(brier(qs, ys)), shares: rule.shares.map(r4) },
    gain: { mean: r4(brier(qs, ys) - brier(ps, ys)), from: r4(diffs[24]), to: r4(diffs[974]) },
    months,
  };
  const enough = core.rows >= NEED.minRows && core.repaid >= NEED.minEach && core.rows - core.repaid >= NEED.minEach;
  const signs = FEATURES.every((f, j) => Math.sign(core.weights[j]) === f.sign);
  const admitted = enough && signs && quality.gain.from > 0;
  return { version: `погашение-${horizonDays}д-${digest({ core, trainTo }).slice(0, 8)}`, horizonDays, admitted, core, quality };
}
