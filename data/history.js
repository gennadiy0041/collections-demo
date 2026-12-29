// Выдуманная история просрочек для обучения. Настоящих людей и договоров здесь нет.
// Данные построены не по формуле модели: есть скрытые причины (потеря дохода, привычка платить),
// которых модель не видит, и осенью погашений становится меньше. Поэтому ошибка модели честная.
import { rng } from '../core/random.js';

export const TRAIN_TO = '2026-08-31';
export const TEST_FROM = '2026-09-15'; // пропуск в 14 дней, чтобы исход обучающих строк не заходил в проверку

export function makeHistory(count = 3600, seed = 20270202) {
  const R = rng(seed);
  const rows = [];
  const start = Date.parse('2026-01-05T00:00:00Z');
  for (let i = 0; i < count; i += 1) {
    const day = R.int(0, 360);
    const date = new Date(start + day * 86400000).toISOString().slice(0, 10);
    const habit = R.normal();
    const lostIncome = R.chance(0.18 + (day > 250 ? 0.07 : 0));
    const daysOverdue = Math.max(1, Math.min(180, Math.round(Math.exp(R.normal() * 1.05 + 2.6 - habit * 0.35 + (lostIncome ? 0.5 : 0)))));
    const months = R.int(1, 48);
    const paymentsTotal = Math.max(0, months - Math.ceil(daysOverdue / 30) - R.int(0, 1));
    const onTimeChance = 1 / (1 + Math.exp(-(1.3 + habit * 1.1)));
    let paymentsOnTime = 0;
    for (let p = 0; p < paymentsTotal; p += 1) if (R.chance(onTimeChance)) paymentsOnTime += 1;
    const missed = Math.max(0.3, daysOverdue / 30 + R.next() * 0.9);
    // У части договоров CRM не хранит число просрочек: такие строки модель должна честно пропускать.
    const noHistory = R.chance(0.03);
    const episodes = noHistory ? null : Math.min(12, Math.max(0, Math.round((1 - onTimeChance) * Math.min(12, months) + R.normal() * 0.8)));
    let z = 1.15 + habit * 0.75 - 0.62 * Math.log(daysOverdue) - (lostIncome ? 1.6 : 0) - 0.12 * (episodes ?? 2);
    if (daysOverdue <= 5) z += 0.7; // многие просто забыли
    if (missed > 3) z -= 0.6;
    if (date >= '2026-11-15') z -= 0.25; // конец года
    const repaid = R.chance(1 / (1 + Math.exp(-(z + 0.9))));
    rows.push({ date, daysOverdue, paymentsTotal, paymentsOnTime, episodes, repaid });
  }
  return rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}
