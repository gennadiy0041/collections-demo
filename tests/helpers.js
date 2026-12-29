import { readFileSync } from 'node:fs';
import { TestChannels } from '../core/channels.js';
import { Engine } from '../core/engine.js';
import { MemoryStorage } from '../core/storage.js';
import { iso, ms } from '../core/time.js';
import model from '../model/model.js';

export { iso, model, ms };
export const HEADER = 'договор;заёмщик;псевдоним;телефон;почта;статус;дней_просрочки;сумма_просрочки;платежей_всего;платежей_в_срок;просрочек_за_год;каналы;удобный_канал;уведомлён;телефон_подтверждён;почта_подтверждена;данные_на';
export const MIN = 60000;
export const HOUR = 3600000;
export const DAY = 86400000;

/** Строка выгрузки с разумными значениями по умолчанию. */
export function row(over = {}) {
  const d = {
    id: 'Т-1', person: 'Ч-1', phone: '+7 000 000 02 01', email: 'one@test.example', status: 'активен', days: 20, sum: 30000,
    total: 20, onTime: 12, episodes: 4, channels: 'sms+письмо+звонок', preferred: '', notified: '2027-01-20', phoneOk: 'да', emailOk: 'да', date: '2027-02-02', ...over,
  };
  return [d.id, d.person, `Заёмщик ${d.id}`, d.phone, d.email, d.status, d.days, d.sum, d.total, d.onTime, d.episodes, d.channels, d.preferred, d.notified, d.phoneOk, d.emailOk, d.date].join(';');
}
export const csv = (...rows) => [HEADER, ...rows].join('\n');

export function stand(rows = [row()], { at = '2027-02-02T10:00:00+05:00', hooks = {} } = {}) {
  const clock = { t: ms(at), now() { return this.t; } };
  const storage = new MemoryStorage();
  const channels = new TestChannels();
  const make = (h = {}) => new Engine({ storage, channels, model, clock, hooks: h });
  const s = { clock, storage, channels, make, engine: make(hooks), n: 0 };
  s.key = (p = 'ключ') => `${p}-${(s.n += 1)}`;
  if (rows) s.engine.importCsv({ csv: csv(...rows), key: s.key('файл') });
  s.go = (delta) => { clock.t += delta; };
  s.boss = 'senior-g';
  s.send = (id = 'Т-1', extra = {}) => {
    const p = s.engine.permit({ contractId: id, key: s.key('допуск'), actor: s.boss, reason: 'проверка в тесте', ...extra });
    return p.status === 'blocked' ? p : s.engine.contact({ permitId: p.permitId, key: s.key('контакт'), actor: s.boss });
  };
  s.event = (type, extra = {}) => s.engine.event({ eventId: s.key('событие'), type, contractId: 'Т-1', ...extra });
  s.pay = (amount = 30000, extra = {}) => s.event('payment', { ref: s.key('ПЛ'), amount, paidAt: iso(clock.t), ...extra });
  return s;
}
export const why = (r) => r.reasons?.map((x) => x.id) ?? [];
export const demoCsv = (date) => readFileSync(new URL(`../data/prosrochka-${date}.csv`, import.meta.url), 'utf8');
