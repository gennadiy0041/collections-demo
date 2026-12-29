// Сегмент, проверка перед контактом и рекомендация. Чистые функции: состояние и время на входе, ответ на выходе.
import { RULES, RULES_VERSION } from '../settings/limits.js';
import { CHANNELS, GOOD_HISTORY_SHARE, HOLD_FROM, MIN_HISTORY, SEGMENTS, STAGE_CHANNELS, TEMPLATES } from '../settings/work.js';
import { CONTACT } from './state.js';
import { DAY, HOUR, dayOff, daysBetween, dayStart, iso, localDate, ms, timeAllowed, whenText, dateText, windowOf } from './time.js';

export const plural = (n, one, few, many) => {
  const a = Math.abs(n) % 100; const b = a % 10;
  return a > 10 && a < 20 ? many : b === 1 ? one : b > 1 && b < 5 ? few : many;
};
export const daysText = (n) => `${n} ${plural(n, 'день', 'дня', 'дней')}`;
export const money = (n) => `${String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, '\u00a0')}\u00a0₸`;

/** Сколько дней просрочки сегодня: данные из CRM плюс прошедшие дни. */
export const daysNow = (card, now) => card.daysOverdue + Math.max(0, daysBetween(card.dataDate, localDate(now)));

// ---- сегмент ----
export function segmentOf(card, now) {
  const days = daysNow(card, now);
  const band = SEGMENTS.find((s) => days >= s.from && days <= s.to) ?? SEGMENTS[0];
  const known = Number.isFinite(card.paymentsTotal) && Number.isFinite(card.paymentsOnTime) && card.paymentsTotal >= MIN_HISTORY;
  const share = known ? card.paymentsOnTime / card.paymentsTotal : null;
  const history = !known ? 'мало истории' : share >= GOOD_HISTORY_SHARE ? 'платил в срок' : 'платил с задержками';
  const mark = !known ? '0' : share >= GOOD_HISTORY_SHARE ? '1' : '2';
  return {
    code: `${band.code}${mark}`, band: band.code, name: `${band.name}, ${history}`,
    params: [
      { name: 'Дней просрочки', value: daysText(days), rule: band.to === Infinity ? `больше ${band.from - 1}` : `от ${band.from} до ${band.to}` },
      { name: 'Статус в CRM', value: card.crmStatus === 'dispute' ? 'спор' : card.crmStatus === 'closed' ? 'закрыт' : 'активен', rule: 'спор ведёт старший' },
      { name: 'Платежей в срок', value: known ? `${card.paymentsOnTime} из ${card.paymentsTotal}` : Number.isFinite(card.paymentsTotal) ? `всего платежей: ${card.paymentsTotal}` : 'нет данных', rule: `«в срок» от ${GOOD_HISTORY_SHARE * 100} %, нужно не меньше ${MIN_HISTORY} платежей` },
    ],
  };
}

export function stageOf(card, now) {
  if (!card.noticeAt) return 'notice';
  const days = daysNow(card, now);
  return days <= 30 ? 'remind' : 'options';
}

// ---- счёт контактов: по человеку и по адресу сразу ----
function contactsOf(state, card, now) {
  const ids = new Set([card.phoneId, card.emailId].filter(Boolean));
  return Object.values(state.contacts).filter((k) => (k.personId === card.personId || ids.has(k.addressId)) && ms(k.at) <= now);
}

/** Пределы на момент t. Возвращает причину отказа или null. */
function limitProblem(list, channel, t) {
  const counted = list.filter((k) => CONTACT[k.status].counted);
  const today = localDate(t);
  const sameDay = counted.filter((k) => k.at.slice(0, 10) === today);
  if (channel === 'call' && sameDay.filter((k) => k.channel === 'call').length >= RULES.callsPerDay.max) return `сегодня уже ${RULES.callsPerDay.max} звонка`;
  if (channel !== 'call' && sameDay.filter((k) => k.channel !== 'call').length >= RULES.messagesPerDay.max) return 'сегодня сообщение уже было';
  if (sameDay.length >= RULES.contactsPerDay.max) return 'сегодня контакт уже был';
  const week = counted.filter((k) => t - ms(k.at) < RULES.contactsPerWeek.days * DAY);
  if (week.length >= RULES.contactsPerWeek.max) return `за 7 дней уже ${week.length} ${plural(week.length, 'контакт', 'контакта', 'контактов')}`;
  const last = counted.reduce((a, k) => (k.at > a ? k.at : a), '');
  if (last && daysBetween(last.slice(0, 10), today) < RULES.minGapDays.days) return `прошлый контакт был ${dateText(ms(last))}, пауза ${daysText(RULES.minGapDays.days)}`;
  const errors = list.filter((k) => CONTACT[k.status].bad && !CONTACT[k.status].counted && k.at.slice(0, 10) === today && k.channel === channel);
  if (errors.length >= 2) return 'канал сегодня дважды вернул ошибку';
  return null;
}

const STOP_NAMES = { dispute: 'спор', terms: 'просьба изменить условия', complaint: 'жалоба', wrong: 'ошибочный контакт', amount: 'неясная сумма', partial: 'частичная оплата', missing: 'нет в выгрузке', promise: 'обещание заплатить' };
export const stopName = (k) => STOP_NAMES[k] ?? k;
export const activeStops = (card, t) => Object.entries(card.stops).filter(([, s]) => !s.until || ms(s.until) > t).map(([kind, s]) => ({ kind, ...s }));

export const CHECKS = {
  debt: 'Просрочка не погашена', dispute: 'Нет спора', ban: 'Нет запрета на связь', stops: 'Нет другой остановки', fresh: 'Данные свежие',
  channel: 'Канал разрешён', template: 'Шаблон согласован', address: 'Адрес не чужой', recipient: 'Получатель подтверждён',
  time: 'Время разрешено', limits: 'Число контактов в пределах', previous: 'Прошлый контакт завершён', permit: 'Разрешение действует',
};

/**
 * Проверка перед контактом. Одна и та же функция работает и при рекомендации, и при допуске, и за миг до отправки.
 * Возвращает все пункты, а не только первый отказ.
 */
export function check(state, contractId, { channel, template }, now) {
  const card = state.cards[contractId];
  const out = [];
  const add = (id, ok, text) => out.push({ id, name: CHECKS[id], ok: Boolean(ok), text });
  const known = Object.hasOwn(CHANNELS, channel ?? '');
  const tpl = Object.hasOwn(TEMPLATES, template ?? '') ? TEMPLATES[template] : null;
  const person = state.people[card.personId];
  const stops = activeStops(card, now);

  add('debt', !card.closedAt && card.overdue > 0, card.closedAt ? `договор закрыт: ${card.closedWhy}, ${whenText(ms(card.closedAt))}` : `просрочено ${money(card.overdue)}`);
  const dispute = stops.find((s) => s.kind === 'dispute');
  add('dispute', !dispute, dispute ? `спор открыт ${whenText(ms(dispute.since))}` : 'споров нет');
  const ban = person.bans.all ?? (known ? person.bans[channel] : undefined);
  add('ban', !ban, ban ? `${person.bans.all ? 'человек запретил связь' : `человек запретил канал «${CHANNELS[channel].name}»`}, ${whenText(ms(ban.since))}` : 'запретов нет');
  const other = stops.filter((s) => s.kind !== 'dispute');
  add('stops', !other.length, other.length ? other.map((s) => s.text).join('; ') : 'других остановок нет');
  const age = state.lastSyncAt ? now - ms(state.lastSyncAt) : Infinity;
  add('fresh', age <= RULES.dataAge.hours * HOUR, Number.isFinite(age) ? `CRM отвечала ${whenText(ms(state.lastSyncAt))}` : 'CRM ещё не отвечала');
  add('channel', known && card.channels.includes(channel), !known ? 'такого канала нет' : card.channels.includes(channel) ? `${CHANNELS[channel].name}: согласие есть` : `${CHANNELS[channel].name}: согласия нет`);
  const stage = stageOf(card, now);
  const tplOk = tpl && tpl.channel === channel && tpl.stage === stage;
  add('template', tplOk, !tpl ? 'такого шаблона нет' : tpl.channel !== channel ? 'шаблон от другого канала' : tpl.stage !== stage ? 'шаблон не для этого этапа' : tpl.name);
  const addressId = known ? card[CHANNELS[channel].address === 'phone' ? 'phoneId' : 'emailId'] : null;
  const address = addressId ? state.addresses[addressId] : null;
  add('address', address && !address.wrong, !address ? 'адреса нет' : address.wrong ? `это чужой адрес, отмечено ${whenText(ms(address.wrong.since))}` : 'жалоб на адрес нет');
  const confirmed = address?.confirmed[card.personId];
  add('recipient', confirmed, confirmed ? 'подтверждён' : 'не подтверждён, о долге писать нельзя');
  const time = timeAllowed(now);
  add('time', time.ok, time.why);
  const list = contactsOf(state, card, now);
  const problem = known ? limitProblem(list, channel, now) : 'канал неизвестен';
  add('limits', !problem, problem ?? `за 7 дней: ${list.filter((k) => CONTACT[k.status].counted && now - ms(k.at) < 7 * DAY).length} из ${RULES.contactsPerWeek.max}`);
  const open = list.find((k) => CONTACT[k.status].open);
  add('previous', !open, open ? `контакт от ${whenText(ms(open.at))}: ${CONTACT[open.status].name}` : 'незавершённых нет');
  return { ok: out.every((c) => c.ok), checks: out, addressId, stage, rules: RULES_VERSION };
}

/** Ближайший момент, когда время и пределы пустят контакт по каналу. */
export function nextMoment(state, card, channel, now) {
  const list = contactsOf(state, card, now);
  const waits = activeStops(card, now).filter((s) => s.until).map((s) => ms(s.until));
  let t = Math.max(now, ...waits);
  for (let i = 0; i < 45; i += 1) {
    const w = windowOf(t);
    if (t < w.from) t = w.from;
    if (t < w.to && !dayOff(t) && !limitProblem(list, channel, t)) return t;
    t = dayStart(t) + DAY; // начало следующего дня, окно откроется в первой проверке
  }
  return null;
}

/**
 * Следующий допустимый шаг. Прогноз здесь может только убрать контакт: отложить его, если человек, скорее всего, заплатит сам.
 */
export function recommend(state, contractId, now) {
  const card = state.cards[contractId];
  const stage = stageOf(card, now);
  const days = daysNow(card, now);
  const reasons = [];
  const limits = [];
  const answer = (action, extra = {}) => ({ action, channel: null, template: null, at: null, stage, reasons, limits, held: false, rules: RULES_VERSION, ...extra });

  if (card.closedAt || !(card.overdue > 0)) { reasons.push(`Договор закрыт: ${card.closedWhy ?? 'просрочки нет'}.`); return answer('none'); }
  const person = state.people[card.personId];
  const hard = activeStops(card, now).filter((s) => !s.until);
  if (person.bans.all) { reasons.push('Человек запретил связь.'); limits.push('Запрет на связь'); return answer('none'); }
  if (hard.length) { for (const s of hard) { reasons.push(`${s.text[0].toUpperCase()}${s.text.slice(1)}.`); limits.push(`Остановка: ${stopName(s.kind)}`); } reasons.push('Решает старший.'); return answer('none'); }

  const age = state.lastSyncAt ? now - ms(state.lastSyncAt) : Infinity;
  if (age > RULES.dataAge.hours * HOUR) { reasons.push('CRM давно молчит. Оплата могла уже прийти.'); limits.push('Свежесть данных'); return answer('none'); }
  const open = contactsOf(state, card, now).find((k) => CONTACT[k.status].open);
  if (open) { reasons.push('По прошлому контакту канал ещё не ответил. Повтор может создать дубль.'); limits.push('Прошлый контакт'); return answer('none'); }

  // Каналы по порядку этапа, но выбор заёмщика стоит первым.
  const order = [...new Set([card.preferred, ...STAGE_CHANNELS[stage]].filter(Boolean))];
  const options = [];
  for (const channel of order) {
    const template = `${stage}-${channel}`;
    const addressId = card[CHANNELS[channel].address === 'phone' ? 'phoneId' : 'emailId'];
    const address = addressId ? state.addresses[addressId] : null;
    const no = !card.channels.includes(channel) ? 'согласия нет'
      : person.bans[channel] ? 'человек запретил этот канал'
        : !address ? 'адреса нет'
          : address.wrong ? 'адрес чужой'
            : !address.confirmed[card.personId] ? 'получатель не подтверждён' : null;
    if (no) { limits.push(`${CHANNELS[channel].name}: ${no}`); continue; }
    const at = nextMoment(state, card, channel, now);
    if (at === null) { limits.push(`${CHANNELS[channel].name}: пределы не пускают`); continue; }
    options.push({ channel, template, at });
  }
  if (!options.length) { reasons.push('Нет ни одного канала, по которому можно связаться.'); return answer('none'); }
  // Берём первый канал по порядку, а не самый быстрый: спешка не повод менять канал.
  const best = options[0];

  if (stage === 'notice') {
    const left = RULES.noticeDays.days - days;
    reasons.push(left >= 0 ? `Человека ещё не уведомили о просрочке. Срок по закону: 10 дней, осталось ${daysText(left)}.` : `Человека не уведомили о просрочке, 10 дней уже прошли. Скажите старшему.`);
  } else if (stage === 'remind') reasons.push(`Уведомление было. Просрочка ${daysText(days)}: хватит спокойного напоминания.`);
  else reasons.push(`Просрочка ${daysText(days)}. Полезнее предложить изменить условия, чем напоминать.`);

  const waits = activeStops(card, now).filter((s) => s.until);
  for (const s of waits) { reasons.push(`${s.text[0].toUpperCase()}${s.text.slice(1)}.`); limits.push(`Пауза: ${stopName(s.kind)}`); }

  if (stage !== 'notice' && card.score?.ok && card.score.p >= HOLD_FROM) {
    reasons.push(`Прогноз ${Math.round(card.score.p * 100)} %: скорее всего, заплатит сам. Лучше не беспокоить. Завтра пересчитаем.`);
    return answer('wait', { held: true });
  }
  if (best.at > now) {
    const nowProblem = limitProblem(contactsOf(state, card, now), best.channel, now);
    const time = timeAllowed(now);
    if (!time.ok) limits.push(`Время: ${time.why}`);
    if (nowProblem) limits.push(`Пределы: ${nowProblem}`);
    reasons.push(`Сейчас нельзя. Ближайшее время: ${whenText(best.at)}.`);
    return answer('wait', { channel: best.channel, template: best.template, at: iso(best.at) });
  }
  limits.push(`Часы: ${RULES.workHours.from}–${RULES.workHours.to}, будни`, `Не больше ${RULES.contactsPerDay.max} контакта в день и ${RULES.contactsPerWeek.max} за 7 дней`);
  reasons.push(`${CHANNELS[best.channel].name}: ${best.channel === card.preferred ? 'этот канал человек выбрал сам' : 'первый разрешённый канал для этого этапа'}.`);
  return answer('contact', { channel: best.channel, template: best.template, at: iso(now) });
}

/** Место в очереди. Высокий прогноз может только отодвинуть договор в «подождать», вперёд прогноз никого не ставит. */
export function place(state, contractId, now) {
  const card = state.cards[contractId];
  const days = daysNow(card, now);
  const rec = recommend(state, contractId, now);
  if (rec.action === 'none') return { group: 4, days, why: 'контактов нет', rec };
  if (rec.stage === 'notice' && days >= RULES.noticeDays.urgentFrom) return { group: 1, days, why: days <= RULES.noticeDays.days ? `уведомить: осталось ${daysText(RULES.noticeDays.days - days)}` : 'срок уведомления прошёл', rec };
  if (rec.action === 'contact') return { group: 2, days, why: 'можно связаться сейчас', rec };
  return { group: 3, days, why: rec.held ? 'лучше подождать' : `ждёт до ${whenText(ms(rec.at))}`, rec };
}
