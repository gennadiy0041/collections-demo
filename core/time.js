// Время демо. Ядро никогда не читает настоящие часы: момент всегда приходит снаружи.
import { RULES } from '../settings/limits.js';

const OFFSET = RULES.timezone.offsetMinutes * 60000;
export const MINUTE = 60000;
export const HOUR = 3600000;
export const DAY = 86400000;

const pad = (n) => String(n).padStart(2, '0');

/** Строка вида 2027-02-02T10:00:00+05:00 */
export function iso(ms) {
  const d = new Date(ms + OFFSET);
  const o = RULES.timezone.offsetMinutes;
  const sign = o < 0 ? '-' : '+';
  const a = Math.abs(o);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

export function ms(text) {
  const v = Date.parse(text);
  if (!Number.isFinite(v)) throw new Error(`Непонятное время: ${text}`);
  return v;
}

/** Местная дата должника, 2027-02-02 */
export const localDate = (t) => iso(t).slice(0, 10);
/** Начало местного дня */
export const dayStart = (t) => Math.floor((t + OFFSET) / DAY) * DAY - OFFSET;
export const dateMs = (date) => Date.parse(`${date}T00:00:00Z`) - OFFSET;
/** Сколько календарных дней между двумя датами вида 2027-02-02 */
export const daysBetween = (from, to) => Math.round((dateMs(to) - dateMs(from)) / DAY);
export const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

const weekday = (t) => new Date(t + OFFSET).getUTCDay();
const isWeekend = (t) => weekday(t) === 0 || weekday(t) === 6;
const H = RULES.holidays;
const isHoliday = (t) => H.fixed.includes(localDate(t).slice(5));
const isExtraOff = (t) => H.daysOff.includes(localDate(t).slice(5)) || H.extraDates.includes(localDate(t));

const offCache = new Map();
/** Причина, почему день нерабочий, или null. */
export function dayOff(t) {
  const start = dayStart(t);
  if (offCache.has(start)) return offCache.get(start);
  let why = null;
  if (isHoliday(start)) why = 'праздник';
  else if (isWeekend(start)) why = 'выходной';
  else if (isExtraOff(start)) why = 'выходной по Трудовому кодексу';
  else if (carried(start)) why = 'выходной, перенесённый с праздника';
  offCache.set(start, why);
  return why;
}

// Праздник, совпавший с выходным, переносит отдых на следующий рабочий день.
function carried(start) {
  let owed = 0;
  // Две недели назад хватает: праздники не идут подряд дольше.
  for (let d = start - 14 * DAY; d < start; d += DAY) {
    if (isHoliday(d) && isWeekend(d)) owed += 1;
    else if (!isWeekend(d) && !isHoliday(d) && !isExtraOff(d) && owed > 0) owed -= 1;
  }
  return owed > 0;
}

const hm = (s) => { const [h, m] = s.split(':').map(Number); return h * HOUR + m * MINUTE; };
export const windowOf = (t) => {
  const s = dayStart(t);
  return { from: s + hm(RULES.workHours.from), to: s + hm(RULES.workHours.to) };
};

/** Можно ли связываться в этот момент: { ok, why } */
export function timeAllowed(t) {
  const off = dayOff(t);
  if (off && !RULES.weekend.allowed) return { ok: false, why: `сегодня ${off}` };
  const w = windowOf(t);
  if (t < w.from) return { ok: false, why: `ещё рано: ${clock(t)}, можно с ${RULES.workHours.from}` };
  if (t >= w.to) return { ok: false, why: `уже поздно: ${clock(t)}, можно до ${RULES.workHours.to}` };
  return { ok: true, why: `${clock(t)}, будний день` };
}

export const clock = (t) => iso(t).slice(11, 16);
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const WD = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
export const dateText = (t) => { const s = localDate(t); return `${Number(s.slice(8))} ${MONTHS[Number(s.slice(5, 7)) - 1]}`; };
export const weekdayText = (t) => WD[weekday(t)];
export const whenText = (t) => `${dateText(t)}, ${clock(t)}`;
