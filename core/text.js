// Записи журнала простыми словами.
import { CHANNELS, PEOPLE, QUEUES, TEMPLATES } from '../settings/work.js';
import { SYSTEM } from './roles.js';
import { CHECKS, money, plural, stopName } from './rules.js';
import { CONTACT } from './state.js';
import { ms, whenText } from './time.js';

export const nameOf = (id) => (id === SYSTEM.id ? 'CRM' : PEOPLE.find((p) => p.id === id)?.name ?? 'никто');
// Кто сделал запись по сути: расчёт делает модуль, доставку сообщает канал, остальное люди и CRM.
export const authorOf = (e) => (['segment.set', 'score.made', 'recommendation.made', 'task.created'].includes(e.type) || (e.type === 'task.assigned' && e.by === SYSTEM.id) ? 'Модуль' : e.type === 'contact.status' ? 'Канал' : nameOf(e.by));
const ch = (id) => CHANNELS[id]?.name ?? (id === 'all' ? 'все каналы' : 'канал');
const failed = (d) => d.failed.map((f) => (CHECKS[f.id] ? `не прошёл пункт «${CHECKS[f.id]}», ${f.text}` : f.text)).join('; ');
const rows = (n) => `${n} ${plural(n, 'строка', 'строки', 'строк')}`;

const SAY = {
  'import.done': (d) => `Загружена выгрузка: ${rows(d.rows)}${d.bad.length ? `, с ошибками ${d.bad.length}` : ''}${d.dropped.length ? `, лишние колонки отброшены: ${d.dropped.join(', ')}` : ''}`,
  'day.synced': () => 'CRM на связи, карточки пересчитаны',
  'card.saved': (d) => `Данные из CRM: ${d.fields.daysOverdue} дн. просрочки, ${money(d.fields.overdue)}`,
  'card.closed': (d) => `Договор закрыт: ${d.why}`,
  'segment.set': (d) => `Сегмент: ${d.segment.name}`,
  'score.made': (d) => (d.score.ok ? `Прогноз: ${Math.round(d.score.p * 100)} % за ${d.score.horizonDays} дней, модель ${d.score.version}` : `Надёжная оценка недоступна: ${d.score.why.join('; ')}. Модель ${d.score.version}`),
  'recommendation.made': (d) => { const r = d.recommendation; return r.action === 'contact' ? `Совет: ${ch(r.channel)}, «${TEMPLATES[r.template].name}»` : r.action === 'wait' ? `Совет: подождать${r.at ? ` до ${whenText(ms(r.at))}` : ''}` : `Совет: не связываться. ${r.reasons[0] ?? ''}`; },
  'task.created': (d) => `Создана задача, очередь «${QUEUES[d.queue].name}»`,
  'task.assigned': (d) => (d.from && d.from !== d.to ? `Исполнитель: был ${nameOf(d.from)}, стал ${nameOf(d.to)}. Причина: ${d.reason}` : `Исполнитель: ${d.to ? nameOf(d.to) : 'пока никто'}. ${d.reason[0].toUpperCase()}${d.reason.slice(1)}`),
  'task.closed': (d) => `Задача закрыта: ${d.why}`,
  'stop.set': (d) => `Контакты остановлены: ${d.text}`,
  'stop.lifted': (d) => `Снята остановка «${stopName(d.kind)}»: ${d.reason}`,
  'complaint.received': () => 'Поступила жалоба',
  'ban.set': (d) => `Запрет на связь: ${ch(d.channel)}`,
  'ban.lifted': (d) => `Запрет снят: ${ch(d.channel)}`,
  'address.wrong': (d) => `Адрес чужой (${d.channel === 'email' ? 'почта' : 'телефон'}): закрыт для всех договоров, прошлый контакт успехом не считается`,
  'address.confirmed': (d) => `Получатель подтверждён: ${d.reason}`,
  'payment.received': (d) => `Оплата ${money(d.amount)}: ${{ full: 'просрочка погашена', part: `осталось ${money(d.left ?? 0)}`, extra: 'договор уже закрыт, долг не меняется', unclear: 'старше выгрузки, сумму надо сверить' }[d.effect]}`,
  'payment.cancelled': (d) => `Оплата отменена, просрочка снова ${money(d.left)}`,
  'event.same': (d) => `Повтор: ${d.text}`,
  'permit.given': (d) => `Проверка пройдена, контакт разрешён: ${ch(d.channel)}${d.differs ? `. Не по совету модуля, причина: ${d.reason}` : ''}`,
  'permit.denied': (d) => `Контакт не разрешён: ${failed(d)}`,
  'contact.started': (d) => `Вторая проверка пройдена, контакт начат: ${ch(d.channel)}`,
  'contact.blocked': (d) => `Контакт остановлен перед отправкой: ${failed(d)}`,
  'contact.status': (d) => `Статус контакта: ${CONTACT[d.status].name}${d.note ? ` (${d.note})` : ''}`,
  'access.denied': (d) => `Отказ в доступе: ${d.why}`,
  'request.done': (d) => `Служебная отметка: запрос ${d.key} выполнен`,
};
export const describe = (entry) => SAY[entry.type]?.(entry.data) ?? entry.type;
// Для выделения в списке: остановки и ошибки, а не цвет ради цвета.
export const toneOf = (e) => (['permit.denied', 'contact.blocked', 'stop.set', 'ban.set', 'address.wrong', 'access.denied'].includes(e.type) || (e.type === 'contact.status' && CONTACT[e.data.status].bad) ? 'stop'
  : ['payment.received', 'permit.given'].includes(e.type) || (e.type === 'contact.status' && CONTACT[e.data.status].good) ? 'good' : 'plain');
export const GROUPS = {
  all: ['Всё важное', null],
  contact: ['Проверки и контакты', ['permit.given', 'permit.denied', 'contact.started', 'contact.blocked', 'contact.status']],
  score: ['Сегменты, прогнозы, советы', ['segment.set', 'score.made', 'recommendation.made']],
  task: ['Задачи', ['task.created', 'task.assigned', 'task.closed']],
  event: ['События и остановки', ['payment.received', 'payment.cancelled', 'event.same', 'stop.set', 'stop.lifted', 'complaint.received', 'ban.set', 'ban.lifted', 'address.wrong', 'address.confirmed', 'access.denied']],
  data: ['Загрузки', ['import.done', 'day.synced', 'card.saved', 'card.closed']],
};
