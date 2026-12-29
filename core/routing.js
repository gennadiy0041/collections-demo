// Кому отдать задачу: очередь, роль, нагрузка.
import { PEOPLE, QUEUES } from '../settings/work.js';

export function queueOf(card) {
  if (card.stops.dispute || card.stops.complaint || card.stops.terms || card.stops.wrong) return 'hard';
  return Object.keys(QUEUES).find((q) => QUEUES[q].segments.includes(card.segment.band)) ?? 'soft';
}
/** Сколько открытых задач у каждого: один проход по всем задачам. */
export function loads(state) {
  const n = {};
  for (const id in state.tasks) { const t = state.tasks[id]; if (t.status === 'open' && t.assignee) n[t.assignee] = (n[t.assignee] ?? 0) + 1; }
  return n;
}
export const fits = (p, queue) => QUEUES[queue].roles.includes(p.role) && p.queues.includes(queue);

/** Наименее загруженный подходящий сотрудник или null, если у всех полно. */
export function choose(state, queue) {
  const busy = loads(state);
  return PEOPLE.filter((p) => fits(p, queue))
    .map((p) => ({ id: p.id, load: busy[p.id] ?? 0, room: p.capacity - (busy[p.id] ?? 0), senior: p.role === 'senior' && queue !== 'hard' ? 1 : 0 }))
    .filter((p) => p.room > 0)
    .sort((a, b) => a.senior - b.senior || a.load - b.load || (a.id < b.id ? -1 : 1))[0]?.id ?? null;
}
