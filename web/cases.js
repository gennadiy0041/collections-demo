// Рассказ за две минуты и трудные случаи. Все числа берутся из ядра, а не написаны заранее.
import { nameOf } from '../core/text.js';
import { money, plural } from '../core/rules.js';
import { iso } from '../core/time.js';
import { STORY } from './world.js';

const MIN = 60000;
const reasons = (r) => (r.reasons ?? []).map((x) => x.text).join('; ');
const step = (tone, title, text) => ({ tone, title, text });
const recs = (n) => `${n} ${plural(n, 'запись', 'записи', 'записей')}`;

export const CASES = {
  payment: {
    name: 'Оплата пришла перед звонком', card: 'ДМ-1004',
    run(w) {
      const id = this.card; const who = w.assignee(id);
      const p = w.permit(id);
      const out = [step('good', 'Звонок разрешён', `Все проверки пройдены. ${nameOf(who)} готовится звонить.`)];
      w.t += 4 * MIN;
      w.pay(id);
      out.push(step('plain', 'Через 4 минуты пришла оплата', 'CRM сообщила: просрочка погашена полностью.'));
      const r = w.contact(p.permitId, who);
      out.push(step('stop', 'Звонок остановлен', `Перед самым звонком модуль проверил всё ещё раз: ${reasons(r)}.`));
      out.push(step('good', `Канал получил звонков: ${w.delivered()}`, 'Человек, который уже заплатил, звонка не услышал. Задача закрыта.'));
      return out;
    },
  },
  dispute: {
    name: 'Спор', card: 'ДМ-1003',
    run(w) {
      const id = this.card; const who = w.assignee(id);
      const p = w.permit(id);
      const out = [step('good', 'SMS разрешено', 'Проверки пройдены.')];
      w.t += 2 * MIN;
      w.event('dispute.opened', id);
      out.push(step('plain', 'Человек не согласен с долгом', `Модуль остановил контакты и передал задачу: был ${nameOf(who)}, стал ${nameOf(w.assignee(id))}.`));
      const boss = w.assignee(id);
      const old = (() => { try { return w.contact(p.permitId, who); } catch (e) { return { reasons: [{ text: e.message }] }; } })();
      out.push(step('stop', 'Старое разрешение не сработало', `${nameOf(who)} нажимает «Отправить». Ответ: ${reasons(old)}.`));
      const again = w.permit(id, {}, boss);
      out.push(step('stop', 'Новое разрешение тоже не дали', `Причина: ${reasons(again)}. Снять остановку может только старший, с основанием.`));
      return out;
    },
  },
  ban: {
    name: 'Запрет на связь', card: 'ДМ-1003',
    run(w) {
      const id = this.card; const other = 'ДМ-1011'; const who = w.assignee(id);
      w.event('ban.set', id, { channel: 'all' }, who);
      const a = w.permit(id); const b = w.permit(other, { channel: 'sms', reason: 'проверка второго договора' });
      return [
        step('plain', 'Человек просит больше не связываться', `${nameOf(who)} отмечает запрет в договоре ${id}.`),
        step('stop', `Договор ${id} закрыт для контактов`, `Причина: ${reasons(a)}.`),
        step('stop', `Договор ${other} тоже`, `Это тот же человек. Причина: ${reasons(b)}.`),
      ];
    },
  },
  stranger: {
    name: 'Номер чужой', card: 'ДМ-1005',
    run(w) {
      const id = this.card; const other = 'ДМ-1013'; const who = w.assignee(id);
      w.channels.behaviour = 'stranger';
      const p = w.permit(id, { channel: 'call', reason: 'SMS не читает, звоним' }, who);
      w.contact(p.permitId, who);
      w.move(MIN);
      w.channels.behaviour = 'ok';
      const a = w.permit(id); const b = w.permit(other);
      return [
        step('plain', 'Трубку взял чужой человек', 'По шаблону сначала выясняют, кто ответил, и только потом говорят о долге. Чужому о нём не сказали.'),
        step('stop', 'Договор остановлен, номер закрыт', `Договор ${id}: ${reasons(a)}.`),
        step('stop', 'Закрыт и второй договор с этим номером', `Договор ${other}: ${reasons(b)}.`),
        step('plain', 'Ошибка попала на панель', `Ошибочных контактов: ${w.engine.panel('head-d').wrongAddress}.`),
      ];
    },
  },
  twice: {
    name: 'Событие пришло дважды', card: 'ДМ-1007',
    run(w) {
      const id = this.card; const sum = () => money(w.engine.state.cards[id].overdue);
      const was = sum();
      const pay = { eventId: 'оплата-77', type: 'payment', contractId: id, ref: 'ПЛ-77', amount: 20000, paidAt: iso(w.t) };
      w.engine.event(pay);
      const out = [step('good', 'Пришла часть суммы: 20\u00a0000\u00a0₸', `Просрочка была ${was}, стала ${sum()}.`)];
      const size = w.journalSize();
      w.engine.event(pay);
      out.push(step('plain', 'То же событие ещё раз', `Просрочка ${sum()}. В журнале было ${recs(size)}, стало ${w.journalSize()}.`));
      w.engine.event({ ...pay, eventId: 'оплата-77-копия' });
      out.push(step('plain', 'Та же оплата под другим номером события', `Номер оплаты уже знаком. Просрочка ${sum()}, в журнале появилась отметка о повторе.`));
      return out;
    },
  },
  crash: {
    name: 'Сбой посреди записи', card: 'ДМ-1021',
    run(w) {
      const id = this.card; const who = w.assignee(id);
      const p = w.permit(id);
      const key = 'контакт-со-сбоем';
      w.crash('afterSend', () => w.contact(p.permitId, who, key));
      const out = [step('stop', 'Канал принял SMS, и модуль упал', 'Записать ответ канала он не успел.')];
      const k = Object.values(w.engine.state.contacts).find((x) => x.contractId === id);
      out.push(step('plain', 'Перезапуск', `Модуль увидел контакт без ответа и спросил канал. Статус: ${w.engine.contactView(k.contactId).statusText}.`));
      const again = w.contact(p.permitId, who, key);
      out.push(step('good', 'Тот же запрос повторили', `Ответ прежний, повтор замечен: ${again.repeated ? 'да' : 'нет'}. SMS у канала: ${w.delivered()}.`));
      const debt = 'ДМ-1007'; const pay = { eventId: 'оплата-88', type: 'payment', contractId: debt, ref: 'ПЛ-88', amount: 20000, paidAt: iso(w.t) };
      const before = w.engine.state.cards[debt].overdue;
      const caught = w.crash('afterJournal', () => w.engine.event(pay));
      w.engine.event(pay);
      out.push(step('good', 'Второй сбой: оплата в журнале есть, а карточка старая', `После запуска карточка догнала журнал на ${recs(caught)}. CRM прислала оплату ещё раз. Списано один раз: ${money(before - w.engine.state.cards[debt].overdue)}.`));
      w.move(MIN);
      return out;
    },
  },
  nodata: {
    name: 'Мало данных', card: 'ДМ-1016',
    run(w) {
      const c = w.engine.state.cards[this.card];
      const p = w.permit(this.card);
      return [
        step('stop', 'Надёжная оценка недоступна', `Причина: ${c.score.why.join('; ')}. Модуль не подставляет число наугад.`),
        step('plain', 'Работа не стоит', `Сегмент и совет считаются по правилам, без прогноза. Сегмент: ${c.segment.name}.`),
        step(p.permitId ? 'good' : 'stop', 'Проверка перед контактом та же', p.permitId ? 'Все пункты пройдены, контакт разрешён.' : reasons(p)),
      ];
    },
  },
  error: {
    name: 'Канал вернул ошибку', card: 'ДМ-1015',
    run(w) {
      const id = this.card; const who = w.assignee(id);
      w.channels.behaviour = 'error';
      const r = w.contact(w.permit(id).permitId, who);
      w.channels.behaviour = 'ok';
      const sms = w.engine.panel('head-d').contacts[0];
      return [
        step('stop', 'SMS не ушло', `Статус: ${r.statusText}.`),
        step('plain', 'Успехом это не считается', `На панели: доставлено ${sms.good}, с ошибкой ${sms.bad}. Сам модуль SMS не повторяет, решает сотрудник.`),
      ];
    },
  },
};

/** Рассказ: у каждого шага есть действие и место на странице, куда смотреть. */
export const TOUR = [
  {
    title: 'С кем связаться сегодня, а кого не трогать',
    text: 'Модуль раскладывает просрочку по очереди, советует следующий шаг и проверяет его прямо перед отправкой. Если человек заплатил, спорит или попросил не писать, контакта не будет.',
    button: 'Показать за две минуты', view: 'queue',
  },
  {
    title: 'Пришли новые данные из CRM',
    run(w) { return w.importToday(); },
    text: (w, r) => `В файле ${r.rows} ${plural(r.rows, 'строка', 'строки', 'строк')}: новых договоров ${r.added}, обновлено ${r.updated}. Строк с ошибками ${r.bad.length}: они отложены, остальные работают. Колонку «${r.dropped[0]}» модуль отбросил, такие признаки ему не нужны.`,
    button: 'Дальше: очередь', view: 'queue', look: 'queue',
  },
  {
    title: 'Очередь встала по порядку',
    text: (w) => { const q = w.engine.queue('senior-g')[0]; return `Первым стоит ${q.contractId}: ${q.why}. Потом идут те, с кем уже можно связаться, затем те, кому лучше подождать. Прогноз никого не ставит вперёд.`; },
    button: 'Дальше: карточка', view: 'queue', look: 'queue', card: STORY,
  },
  {
    title: 'Прогноз с объяснением',
    text: (w) => { const s = w.engine.state.cards[STORY].score; return `Погашение за ${s.horizonDays} дней: ${Math.round(s.p * 100)} %. Видно, что подняло оценку и что опустило. Высокая оценка может только отложить контакт, низкая ничего не усиливает.`; },
    button: 'Дальше: следующий шаг', view: 'queue', look: 'forecast', card: STORY,
  },
  {
    title: 'Совет и проверка перед контактом',
    text: 'Модуль советует канал и шаблон и пишет почему. Совет ещё не разрешение: контакт проходит двенадцать проверок и ещё раз их же за миг до отправки.',
    button: 'Отправить тестовое SMS', view: 'queue', look: 'step', card: STORY,
  },
  {
    title: 'SMS доставлено',
    run(w) { const who = w.assignee(STORY); const p = w.permit(STORY); const k = w.contact(p.permitId, who); w.move(MIN); return w.engine.contactView(k.contactId); },
    text: (w, k) => `Статус: ${k.statusText}. Канал тестовый, наружу ничего не ушло. Сначала статус был «принят каналом»: это ещё не доставка, и модуль их не путает.`,
    button: 'Человек платит', view: 'queue', look: 'step', card: STORY,
  },
  {
    title: 'Пришла оплата',
    run(w) { w.move(2 * 60 * MIN); w.lastPay = { eventId: 'оплата-рассказ', type: 'payment', contractId: STORY, ref: 'ПЛ-2027-01', amount: w.engine.state.cards[STORY].overdue, paidAt: iso(w.t) }; return w.engine.event(w.lastPay); },
    text: 'Прошло два часа, CRM сообщила о полном погашении. Задача закрылась сама.',
    button: 'Попробовать написать ещё раз', view: 'queue', look: 'step', card: STORY,
  },
  {
    title: 'Контакт остановлен',
    run(w) { return w.permit(STORY); },
    text: (w, r) => `Модуль ответил: ${reasons(r)}.`,
    button: 'Прислать ту же оплату ещё раз', view: 'queue', look: 'step', card: STORY,
  },
  {
    title: 'Повтор ничего не изменил',
    run(w) { const before = w.journalSize(); const r = w.engine.event(w.lastPay); return { before, after: w.journalSize(), repeated: r.repeated }; },
    text: (w, r) => `То же событие пришло второй раз. В журнале было ${recs(r.before)}, стало ${r.after}. Двойного списания и второй задачи нет.`,
    button: 'Посмотреть панель', view: 'queue', look: 'step', card: STORY,
  },
  {
    title: 'Панель руководителя',
    text: 'Погашение и доставка уже в общих числах. Имён сотрудников и сравнения людей здесь нет.',
    button: 'К трудным случаям', view: 'panel', look: 'panel', as: 'head-d',
  },
  {
    title: 'Теперь трудные случаи',
    text: 'Нажмите любой. Каждый начинается с чистых данных и показывает, что модуль сделал на самом деле.',
    button: 'Начать рассказ сначала', view: 'queue', look: 'cases', as: 'senior-g', restart: true,
  },
];
