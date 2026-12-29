// Права проверяются здесь, в ядре. Страница и сервер только спрашивают.
import { PEOPLE } from '../settings/work.js';

export const ROLE_NAMES = { specialist: 'специалист', senior: 'старший', manager: 'руководитель', system: 'система' };
export const SYSTEM = { id: 'crm', name: 'CRM', role: 'system' };

const RIGHTS = {
  specialist: ['queue', 'card', 'recommend', 'permit', 'contact', 'note'],
  senior: ['queue', 'card', 'recommend', 'permit', 'contact', 'note', 'reassign', 'confirm', 'lift', 'journal'],
  manager: ['panel'],
  system: ['import', 'event', 'recommend', 'sync'],
};
const ACTION_NAMES = {
  queue: 'смотреть очередь', card: 'открывать карточку', recommend: 'запрашивать рекомендацию', permit: 'разрешать контакт',
  contact: 'отправлять', note: 'отмечать ответ должника', reassign: 'переназначать', confirm: 'подтверждать получателя',
  lift: 'снимать остановку', journal: 'читать журнал', panel: 'смотреть панель', import: 'загружать данные', event: 'присылать события', sync: 'обновлять день',
};

export function person(id) {
  if (id === SYSTEM.id) return SYSTEM;
  const p = PEOPLE.find((x) => x.id === id);
  if (!p) throw new Refusal('unknown_user', 'Такого сотрудника нет');
  return p;
}

/** Отказ с понятным текстом и кодом. */
export class Refusal extends Error {
  constructor(code, text, extra = {}) { super(text); this.name = 'Refusal'; this.code = code; this.extra = extra; }
}

/** Можно ли сотруднику действие. Специалист работает только со своими задачами. */
export function allowed(who, action, task = undefined) {
  if (!RIGHTS[who.role]?.includes(action)) return { ok: false, why: `${ROLE_NAMES[who.role] ?? 'неизвестная роль'} не может ${ACTION_NAMES[action] ?? action}` };
  if (who.role === 'specialist' && task !== undefined && task?.assignee !== who.id) return { ok: false, why: 'это не ваша задача' };
  return { ok: true };
}
