// Чтение выгрузки CSV. Ошибка в строке не останавливает остальные строки.
import { isDate } from './time.js';

/** Файл из Excel часто приходит в кодировке Windows-1251. Если это не UTF-8, читаем так. */
export function decodeText(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1251').decode(bytes); }
}

/** Разбор текста CSV с кавычками, разделитель «;» или «,». */
export function parseCsv(text) {
  const src = String(text).replace(/^\uFEFF/, '');
  const firstLine = src.slice(0, src.search(/\r?\n|$/));
  const sep = (firstLine.match(/;/g) || []).length >= (firstLine.match(/,/g) || []).length ? ';' : ',';
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  const endRow = () => {
    row.push(cell); cell = '';
    if (row.some((c) => c.trim() !== '')) rows.push({ line: rowLine, cells: row.map((c) => c.trim()) });
    row = [];
  };
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else { if (ch === '\n') line += 1; cell += ch; }
    } else if (ch === '"' && cell.trim() === '') { quoted = true; cell = ''; }
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n') { endRow(); line += 1; rowLine = line; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell !== '' || row.length) endRow();
  return { rows, unclosedQuote: quoted };
}

const num = { read: (s) => { const v = Number(s.replace(/[\s\u00a0]/g, '').replace(',', '.')); return s !== '' && Number.isFinite(v) ? v : NaN; } };

// Русское имя колонки, поле, вид. Других колонок модуль не читает.
export const COLUMNS = [
  ['договор', 'contractId', 'id', true],
  ['заёмщик', 'personId', 'id', true],
  ['псевдоним', 'alias', 'text', true],
  ['телефон', 'phone', 'phone', false],
  ['почта', 'email', 'email', false],
  ['статус', 'crmStatus', 'status', true],
  ['дней_просрочки', 'daysOverdue', 'int', true],
  ['сумма_просрочки', 'overdue', 'money', true],
  ['платежей_всего', 'paymentsTotal', 'int', false],
  ['платежей_в_срок', 'paymentsOnTime', 'int', false],
  ['просрочек_за_год', 'episodes', 'int', false],
  ['каналы', 'channels', 'channels', true],
  ['удобный_канал', 'preferred', 'channel', false],
  ['уведомлён', 'noticeDate', 'date', false],
  ['телефон_подтверждён', 'phoneConfirmed', 'yes', true],
  ['почта_подтверждена', 'emailConfirmed', 'yes', true],
  ['данные_на', 'dataDate', 'date', true],
];
const STATUSES = { активен: 'active', спор: 'dispute', закрыт: 'closed' };
const CHANNEL_NAMES = { sms: 'sms', письмо: 'email', звонок: 'call' };

/** Только тестовые адреса: код 000 в Казахстане не существует, зона .example отдана под примеры. */
export const isTestPhone = (s) => /^\+7000\d{7}$/.test(s);
export const isTestEmail = (s) => /^[a-zа-яё0-9._-]+@([a-z0-9-]+\.)*[a-z0-9-]+\.example$/i.test(s);

export function readOverdue(text) {
  const { rows, unclosedQuote } = parseCsv(text);
  const out = { good: [], bad: [], dropped: [] };
  if (unclosedQuote) return { ...out, fatal: 'В файле не закрыта кавычка. Ничего не загружено.' };
  if (!rows.length) return { ...out, fatal: 'Файл пустой.' };
  const header = rows[0].cells.map((c) => c.toLowerCase());
  const place = new Map();
  for (const [name, field] of COLUMNS) {
    const i = header.findIndex((h) => h === name || h === field.toLowerCase());
    if (i >= 0) place.set(field, i);
  }
  const missing = COLUMNS.filter(([, f, , need]) => need && !place.has(f)).map(([n]) => n);
  if (missing.length) return { ...out, fatal: `Нет колонок: ${missing.join(', ')}. Ничего не загружено.` };
  const used = new Set(place.values());
  out.dropped = header.filter((h, i) => h && !used.has(i));
  const seen = new Map();
  for (const { line, cells } of rows.slice(1)) {
    const row = {};
    const errors = [];
    if (cells.length !== header.length) errors.push(`колонок ${cells.length}, а в заголовке ${header.length}`);
    else for (const [name, field, kind, need] of COLUMNS) {
      const raw = place.has(field) ? cells[place.get(field)] : '';
      if (raw === '') {
        if (need && kind !== 'channels') errors.push(`пусто: ${name}`);
        row[field] = kind === 'channels' ? [] : null;
        continue;
      }
      const v = readCell(kind, raw);
      if (v === undefined) errors.push(`${name}: «${raw.slice(0, 40)}» не подходит`);
      else row[field] = v;
    }
    if (!errors.length) {
      if (row.paymentsTotal !== null && row.paymentsOnTime !== null && row.paymentsOnTime > row.paymentsTotal) errors.push('платежей в срок больше, чем всего');
      if (row.crmStatus === 'active' && !(row.overdue > 0)) errors.push('статус «активен», а суммы просрочки нет');
      if (row.crmStatus === 'active' && row.daysOverdue < 1) errors.push('статус «активен», а дней просрочки нет');
      if (row.preferred && !row.channels.includes(row.preferred)) errors.push('удобный канал не входит в разрешённые');
      if (row.noticeDate && row.noticeDate > row.dataDate) errors.push('дата уведомления позже даты данных');
      if (seen.has(row.contractId)) errors.push(`договор уже есть в строке ${seen.get(row.contractId)}`);
    }
    if (errors.length) out.bad.push({ line, contractId: row.contractId ?? null, errors });
    else { seen.set(row.contractId, line); out.good.push({ line, row }); }
  }
  return out;
}

function readCell(kind, raw) {
  const low = raw.toLowerCase();
  switch (kind) {
    case 'id': return /^[\p{L}\d][\p{L}\d_-]{0,39}$/u.test(raw) && !(raw in {}) ? raw : undefined;
    case 'text': return raw.length <= 80 ? raw : undefined;
    case 'phone': { const p = raw.replace(/[\s()-]/g, ''); return isTestPhone(p) ? p : undefined; }
    case 'email': return isTestEmail(raw) ? low : undefined;
    case 'status': return STATUSES[low];
    case 'int': { const v = num.read(raw); return Number.isInteger(v) && v >= 0 && v <= 100000 ? v : undefined; }
    case 'money': { const v = num.read(raw); return v >= 0 && v <= 1e9 ? Math.round(v) : undefined; }
    case 'channel': return CHANNEL_NAMES[low];
    case 'yes': return low === 'да' ? true : low === 'нет' ? false : undefined;
    case 'date': return isDate(raw) ? raw : undefined;
    case 'channels': {
      const parts = low.split(/[+/ ]+/).filter(Boolean).map((p) => CHANNEL_NAMES[p]);
      return parts.every(Boolean) ? [...new Set(parts)] : undefined;
    }
    default: return undefined;
  }
}
