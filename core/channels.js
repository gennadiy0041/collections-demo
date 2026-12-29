// Тестовые каналы связи: SMS, письма, звонки. Наружу ничего не уходит.
// Канал живёт отдельно от модуля, как настоящий поставщик: помнит, что принял, и не знает о наших сбоях.
import { isTestEmail, isTestPhone } from './csv.js';
import { HOUR, MINUTE, iso } from './time.js';

export const BEHAVIOURS = {
  ok: 'доставит',
  error: 'вернёт ошибку',
  delay: 'задержит на 2 часа',
  double: 'пришлёт статус дважды',
  lost: 'примет, но ответ потеряется',
  no_answer: 'на звонок не ответят',
  stranger: 'ответит чужой человек',
};

export class LostAnswer extends Error { constructor() { super('Канал не ответил'); this.name = 'LostAnswer'; } }

export class TestChannels {
  /** @param {{load?:()=>object, save?:(o:object)=>void}} disk где канал хранит свою память */
  constructor(disk = {}) {
    this.disk = disk;
    this.memory = disk.load?.() ?? { messages: {}, outbox: [] };
    this.behaviour = 'ok';
  }

  save() { this.disk.save?.(this.memory); }

  /** Отправка. Повтор с тем же ключом второго сообщения не создаёт. */
  send({ key, channel, to, text, validUntil }, now) {
    if (channel === 'email' ? !isTestEmail(to) : !isTestPhone(to)) return { accepted: false, error: 'адрес не тестовый, отправка запрещена' };
    const known = this.memory.messages[key];
    if (known) return { accepted: known.accepted, error: known.error ?? null };
    const mode = this.behaviour;
    const message = { key, channel, to, text, at: iso(now), accepted: mode !== 'error', arrived: false };
    if (mode === 'error') message.error = 'канал вернул ошибку 503 (тест)';
    this.memory.messages[key] = message;
    if (message.accepted) this.plan(message, mode, now, validUntil);
    this.save();
    if (mode === 'lost') throw new LostAnswer();
    return { accepted: message.accepted, error: message.error ?? null };
  }

  plan(message, mode, now, validUntil) {
    const push = (status, at, tag = status) => this.memory.outbox.push({ eventId: `канал:${message.key}:${tag}`, contactId: message.key, status, at, done: false });
    if (message.channel === 'call') {
      const status = mode === 'no_answer' ? 'no_answer' : 'answered';
      push(status, now + MINUTE);
      message.arrived = status === 'answered';
      if (mode === 'double') { push(status, now + MINUTE); push(status, now + 2 * MINUTE, `${status}-ещё`); }
      if (mode === 'stranger') this.memory.outbox.at(-1).stranger = true;
      return;
    }
    const wait = mode === 'delay' ? 2 * HOUR : MINUTE;
    push('sent', now + Math.min(wait, MINUTE));
    // Сообщение со сроком годности: после конца разрешённых часов канал его не доставляет.
    if (now + wait > validUntil) { push('expired', validUntil); return; }
    push('delivered', now + wait);
    message.arrived = true;
    if (mode === 'double') { push('delivered', now + wait); push('delivered', now + wait + MINUTE, 'delivered-ещё'); }
  }

  /** Вопрос каналу после сбоя: видел ли он это сообщение? */
  find(key) { const m = this.memory.messages[key]; return m ? { accepted: m.accepted, error: m.error ?? null } : null; }

  /** Статусы, которым пора прийти. Канал шлёт их, пока модуль не подтвердит приём. */
  due(now) { return this.memory.outbox.filter((e) => !e.done && e.at <= now); }
  ack(event) { event.done = true; this.save(); }
}
