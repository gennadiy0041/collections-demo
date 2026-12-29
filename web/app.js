// Страница: показывает то, что говорит ядро, и передаёт ему команды.
import { BEHAVIOURS } from '../core/channels.js';
import { verifyJournal } from '../core/engine.js';
import { daysText, money } from '../core/rules.js';
import { decodeText } from '../core/csv.js';
import { fits } from '../core/routing.js';
import { nameOf } from '../core/text.js';
import { DAY, HOUR, iso, ms, weekdayText, dateText, clock, whenText } from '../core/time.js';
import model from '../model/model.js';
import { CHANNELS, HOLD_FROM, PEOPLE, QUEUES, TEMPLATES } from '../settings/work.js';
import { CASES, TOUR } from './cases.js';
import { h } from './dom.js';
import { forecastView, journalView, logList, panelView, rulesView } from './views.js';
import { World } from './world.js';

const $ = (id) => document.getElementById(id);
const VIEWS = { queue: 'Очередь', panel: 'Панель', forecast: 'Прогноз', rules: 'Правила', journal: 'Журнал' };
const ui = { view: 'queue', who: 'senior-g', card: null, open: false, tour: 0, tourData: null, case: null, steps: null, say: null, loaded: null, channel: null, look: null, journal: { group: 'all', find: '', chain: null } };
let world;

// ---- действия ----
function act(fn, card = ui.card) {
  try { const r = fn(); ui.say = r?.say ? { card, ...r.say } : null; } catch (e) {
    if (e.name !== 'Refusal') throw e;
    ui.say = { card, tone: 'stop', text: `${e.message}.`.replace('..', '.') };
  }
  draw();
}
const listOf = (r) => r.reasons.map((x) => x.text).join('; ');

function goTour(n) {
  if (TOUR[n - 1]?.restart || n >= TOUR.length) { world.reset(); n = 1; ui.loaded = null; }
  if (n === 1) { world.reset(); ui.card = null; ui.open = false; }
  const s = TOUR[n];
  history.replaceState(null, '', location.pathname + location.search);
  Object.assign(ui, { tour: n, case: null, steps: null, say: null, channel: null });
  const r = s.run?.(world);
  if (n === 1) ui.loaded = r;
  ui.tourText = typeof s.text === 'function' ? s.text(world, r) : s.text;
  ui.view = s.view; ui.who = s.as ?? 'senior-g'; ui.look = s.look ?? null;
  if (s.card) ui.card = s.card;
  ui.open = Boolean(s.card) && s.look !== 'queue';
  draw(); lookAt();
}

function goCase(id) {
  world.reset({ today: true });
  const c = CASES[id];
  Object.assign(ui, { loaded: null, case: id, tour: 0, say: null, channel: null, view: 'queue', who: 'senior-g', card: c.card, open: true, look: null });
  ui.steps = c.run(world);
  history.replaceState(null, '', `#case=${id}`);
  draw();
  $('tour').scrollIntoView({ block: 'start' });
  $('case-title')?.focus({ preventScroll: true });
}

function lookAt() {
  if (!ui.look) return;
  const el = document.querySelector(`[data-look="${ui.look}"]`);
  if (!el) return;
  el.classList.add('look');
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ block: matchMedia('(max-width: 999px)').matches ? 'start' : 'nearest', behavior: calm ? 'auto' : 'smooth' });
}

// ---- верх страницы ----
function drawTop() {
  const t = world.t;
  $('top').replaceChildren(
    h('div', { class: 'row' }, h('h1', {}, 'Просрочка. Демо модуля для CRM'), h('span', { class: 'tag wait' }, 'все данные выдуманы')),
    h('div', { class: 'row' },
      h('span', { class: 'clock' }, `${weekdayText(t)}, ${dateText(t)}, ${clock(t)}`),
      h('button', { class: 'btn', id: 'plus-hour', onclick: () => act(() => { world.move(HOUR); }) }, '+1 час'),
      h('button', { class: 'btn', id: 'plus-day', onclick: () => act(() => { world.move(DAY); }) }, '+1 день')),
    h('div', { class: 'row' },
      h('label', { class: 'row small' }, 'Вы:', h('select', { id: 'who', value: ui.who, onchange: (e) => { ui.who = e.target.value; ui.say = null; if (ui.who === 'head-d') ui.view = 'panel'; else if (ui.view === 'panel') ui.view = 'queue'; draw(); } }, PEOPLE.map((p) => h('option', { value: p.id }, p.name)))),
      h('button', { class: 'btn quiet', id: 'theme', onclick: flipTheme }, document.documentElement.dataset.theme === 'dark' ? 'Светлая' : 'Тёмная')));
}
function flipTheme() {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('theme', next); } catch { /* хранилище закрыто, не страшно */ }
  drawTop(); $('theme').focus();
}

function drawTour() {
  const s = TOUR[ui.tour];
  const on = ui.tour > 0 && ui.tour < TOUR.length - 1 && !ui.case;
  $('tour').classList.toggle('on', on);
  document.body.classList.toggle('touring', on);
  const cases = h('div', { class: 'cases', 'data-look': 'cases', role: 'group', 'aria-label': 'Трудные случаи' }, h('span', { class: 'small muted' }, 'Трудные случаи одним нажатием'),
    Object.entries(CASES).map(([id, c]) => h('button', { class: 'btn', id: `case-${id}`, 'aria-pressed': String(ui.case === id), onclick: () => goCase(id) }, c.name)));
  const lead = ui.case
    ? [h('div', { class: 'lead' }, h('h2', { id: 'case-title', tabindex: -1 }, CASES[ui.case].name), h('button', { class: 'btn', id: 'tour-start', onclick: () => goTour(1) }, 'Рассказ за две минуты')),
      h('ol', { class: 'steps' }, ui.steps.map((x) => h('li', { class: x.tone }, h('b', {}, h('span', { class: 'mark', 'aria-hidden': 'true' }, { stop: '✕', good: '✓', plain: '→' }[x.tone]), x.title), x.text)))]
    : [h('div', { class: `lead${ui.tour ? '' : ' first'}` },
      h('div', { 'aria-live': 'polite' }, on ? h('p', { class: 'count' }, `Шаг ${ui.tour} из ${TOUR.length - 2}`) : null, h('h2', {}, s.title), h('p', {}, ui.tour ? ui.tourText : s.text)),
      h('div', { class: 'go' }, h('button', { class: 'btn main', id: 'tour-next', onclick: () => goTour(ui.tour + 1) }, s.button),
        on ? h('button', { class: 'btn quiet small', id: 'tour-stop', onclick: () => { ui.tour = 0; ui.look = null; draw(); } }, 'Дальше сам') : null))];
  $('tour').replaceChildren(h('div', {}, ...lead, on ? null : cases));
}

function drawTabs() {
  $('tabs').replaceChildren(...Object.entries(VIEWS).map(([id, name]) => h('button', { id: `tab-${id}`, 'aria-current': ui.view === id ? 'page' : null, onclick: () => { ui.view = id; ui.open = false; ui.look = null; ui.say = null; draw(); } }, name)));
}

// ---- очередь ----
const GROUPS = { 1: 'Сначала уведомить', 2: 'Можно связаться сейчас', 3: 'Лучше подождать', 4: 'Контактов нет' };
function queueBox(list) {
  let group = 0;
  return h('section', { class: 'queue', 'data-look': 'queue', 'aria-label': 'Очередь' },
    h('header', {}, h('h2', {}, ui.who === 'senior-g' ? `Вся очередь: ${list.length}` : `Мои задачи: ${list.length}`), dataBox()),
    h('div', { class: 'list', id: 'list' }, list.length ? list.map((q) => {
      const head = q.group !== group ? h('h3', {}, `${GROUPS[q.group]}: ${list.filter((x) => x.group === q.group).length}`) : null;
      group = q.group;
      return [head, h('button', { class: 'item', id: `go-${q.contractId}`, 'aria-current': String(ui.card === q.contractId), onclick: () => { ui.card = q.contractId; ui.open = true; ui.say = null; ui.channel = null; if (ui.case) ui.case = null; draw(); if (matchMedia('(max-width: 999px)').matches) $('back').focus(); } },
        h('span', { class: 'who' }, q.alias.replace('Заёмщик ', '')), h('span', { class: 'sum num' }, money(q.overdue)),
        h('span', { class: 'sub' }, `${q.contractId}, ${daysText(q.days)}`, q.group === 1 || q.group === 3 ? [', ', h('span', { class: q.group === 1 ? 'urgent' : null }, q.why)] : ''),
        h('span', { class: 'sub r' }, q.score?.ok ? `прогноз ${Math.round(q.score.p * 100)} %` : 'нет прогноза'))];
    }) : h('p', { class: 'muted', style: 'padding:16px' }, 'Открытых задач нет.')));
}

function dataBox() {
  const has = Object.hasOwn(world.engine.state.keys, 'выгрузка-2-февраля');
  const r = ui.loaded;
  return h('div', {},
    !has ? h('button', { class: 'btn', id: 'load', onclick: () => act(() => { ui.loaded = world.importToday(); }) }, 'Загрузить выгрузку за 2 февраля') : null,
    r ? h('details', { class: 'small', id: 'load-more' }, h('summary', {}, r.fatal ? 'Файл не загружен' : `Загружено: новых ${r.added}, обновлено ${r.updated}, с ошибками ${r.bad.length}`),
      h('div', {}, r.fatal ? h('p', {}, r.fatal) : [r.bad.map((b) => h('p', {}, `Строка ${b.line}${b.contractId ? `, ${b.contractId}` : ''}: ${b.errors.join('; ')}`)), r.skipped.map((b) => h('p', {}, `${b.contractId}: пропущен, ${b.why}`)), r.missing.length ? h('p', {}, `Открытые договоры, которых нет в файле: ${r.missing.join(', ')}. Контакты по ним остановлены, пока CRM не пришлёт их снова.`) : null, r.dropped.length ? h('p', {}, `Отброшены колонки: ${r.dropped.join(', ')}`) : null])) : null,
    h('details', { class: 'small', id: 'own' }, h('summary', {}, 'Свой файл CSV'), h('div', {},
      h('p', {}, 'Файл остаётся в вашем браузере. Модуль примет только тестовые телефоны +7 000 и почту в зоне .example. В файле должны быть все открытые договоры: по тем, которых нет, контакты остановятся. ', h('a', { href: './data/prosrochka-2027-02-02.csv', download: '' }, 'Образец')),
      h('input', { type: 'file', id: 'file', accept: '.csv,text/csv', 'aria-label': 'Файл CSV', onchange: async (e) => {
        const f = e.target.files[0]; if (!f) return; const text = decodeText(await f.arrayBuffer());
        act(() => { try { ui.loaded = world.engine.importCsv({ csv: text, key: world.key('свой-файл') }); } catch (x) { if (x.name !== 'Refusal') throw x; ui.loaded = { fatal: x.message }; } });
        $('load-more')?.setAttribute('open', '');
      } }))));
}

function arrivedBox(r) {
  const fresh = world.engine.queue('senior-g').filter((q) => world.engine.state.tasks[q.contractId].createdAt === iso(world.t));
  return h('section', { class: 'panel next' }, h('h3', {}, 'Что пришло'),
    h('p', {}, `Новые договоры: ${r.added}. Каждый сразу получил сегмент, прогноз или отметку «мало данных» и исполнителя.`),
    h('table', {}, h('tbody', {}, fresh.map((q) => h('tr', {}, h('td', {}, h('b', {}, q.contractId), h('div', { class: 'small muted' }, q.alias)), h('td', {}, q.segment.name), h('td', {}, q.score?.ok ? `${Math.round(q.score.p * 100)} %` : 'мало данных'), h('td', {}, q.assignee ? nameOf(q.assignee) : 'никто'))))),
    h('h3', {}, `Отложено строк: ${r.bad.length}`), h('ul', { class: 'why' }, r.bad.map((b) => h('li', {}, `Строка ${b.line}${b.contractId ? `, ${b.contractId}` : ''}: ${b.errors.join('; ')}`))));
}

// ---- карточка ----
function cardBox(id) {
  let c;
  try { c = world.engine.card(id, ui.who); } catch (e) {
    if (e.name !== 'Refusal') throw e;
    // Сотрудник только что отметил спор, и задача ушла к старшему: сначала сказать, что отметка принята.
    const done = ui.say?.card === id ? h('p', { class: `say ${ui.say.tone}`, role: 'status' }, ui.say.text) : null;
    return h('div', { class: 'card' }, backButton(), done, h('p', { class: 'panel' }, done ? 'Эта карточка теперь у другого сотрудника, поэтому она закрылась.' : `${e.message}. Старший видит все карточки.`));
  }
  return h('div', { class: 'card' }, backButton(), headBox(c), h('div', { class: 'two flow' }, h('div', {}, nextBox(c), forecastBox(c)), h('div', {}, gatesBox(c), segmentBox(c))), c.closed ? null : eventsBox(c), bossBox(c),
    h('section', { class: 'panel' }, h('h3', {}, 'История'), logList(c.history.filter((e) => e.type !== 'request.done'), null, 60)));
}
const backButton = () => h('button', { class: 'btn back', id: 'back', onclick: () => { ui.open = false; draw(); $(`go-${ui.card}`)?.focus(); } }, 'К очереди');

function headBox(c) {
  const fact = (t, v) => h('div', {}, h('dt', {}, t), h('dd', {}, v));
  return h('section', { class: 'panel', 'data-look': 'head' },
    h('div', { class: 'row' }, h('h2', {}, c.alias), c.closed ? h('span', { class: 'tag good' }, c.closed.why) : null, c.bans.length ? h('span', { class: 'tag stop' }, 'запрет на связь') : null, c.stops.map((s) => h('span', { class: `tag ${s.until ? 'wait' : 'stop'}` }, s.name))),
    h('dl', { class: 'facts' }, fact('Договор', c.contractId), fact('Просрочено', money(c.overdue)), fact('Срок', daysText(c.days)), fact('Исполнитель', c.task?.assignee ? nameOf(c.task.assignee) : 'ждёт назначения'), fact('Очередь', c.task ? QUEUES[c.task.queue].name : 'нет'),
      ...c.addresses.map((a) => fact(a.kind === 'phone' ? 'Телефон' : 'Почта', `${a.text}${a.wrong ? ', чужой' : a.confirmed ? '' : ', не подтверждён'}`))));
}

function nextBox(c) {
  const r = c.recommendation;
  const ch = (x) => CHANNELS[x].name;
  const [tone, verdict] = r.action === 'contact' ? ['', `${ch(r.channel)} сейчас`] : r.action === 'wait' ? ['wait', r.at ? `Подождать до ${whenText(ms(r.at))}` : 'Подождать'] : c.closed ? ['', 'Больше ничего не нужно'] : ['stop', 'Не связываться'];
  const permits = Object.entries(world.engine.state.permits).filter(([, p]) => p.contractId === c.contractId && !p.used && p.by === ui.who && ms(p.until) >= world.t);
  const permit = permits.at(-1);
  const chosen = ui.channel && c.channels.includes(ui.channel) ? ui.channel : null;
  const template = r.template;
  const send = () => act(() => {
    const k = world.contact(permit[0], ui.who);
    if (k.status === 'blocked') return { say: { tone: 'stop', text: `Остановлено перед самой отправкой: ${listOf(k)}.` } };
    if (k.status === 'accepted') { world.move(60000); const v = world.engine.contactView(k.contactId); return { say: { tone: v.success ? 'good' : v.problem ? 'stop' : '', text: `${ch(v.channel)}: ${v.statusText}.` } }; }
    return { say: { tone: 'stop', text: `${ch(k.channel)}: ${k.statusText}.` } };
  });
  const ask = () => act(() => {
    const reason = $('why')?.value;
    const p = world.engine.permit({ contractId: c.contractId, key: world.key('допуск'), actor: ui.who, ...(chosen ? { channel: chosen } : {}), ...(reason ? { reason } : {}) });
    return p.status === 'blocked' ? { say: { tone: 'stop', text: `Нельзя: ${listOf(p)}.` } } : { say: { tone: 'good', text: `Разрешено до ${p.until.slice(11, 16)}. Перед отправкой всё проверится ещё раз.` } };
  });
  const last = c.contacts.at(-1);
  const waiting = last && ['unknown', 'started'].includes(last.status);
  const odd = !c.closed && (r.action === 'wait' || chosen);
  return h('section', { class: 'panel next', 'data-look': 'step', 'aria-label': 'Следующий шаг' },
    h('h3', { class: 'muted' }, 'Следующий шаг'),
    h('p', { class: `verdict ${tone}` }, verdict),
    h('ul', { class: 'why' }, r.reasons.map((t) => h('li', {}, t))),
    r.limits.length ? h('p', { class: 'small muted' }, `Учтено: ${r.limits.join('. ')}.`) : null,
    template ? h('details', { id: 'tpl' }, h('summary', {}, `Шаблон «${TEMPLATES[template].name}»`), h('div', {}, h('p', { class: 'quote' }, world.engine.textFor(c.contractId, template)))) : null,
    ui.say && ui.say.card === c.contractId ? h('p', { class: `say ${ui.say.tone}`, role: 'status' }, ui.say.text) : last ? h('p', { class: `say ${last.success ? 'good' : last.problem ? 'stop' : ''}` }, `Последний контакт, ${whenText(ms(last.at))}. ${ch(last.channel)}: ${last.statusText}.`) : null,
    c.closed ? null : h('div', { class: 'row' },
      permit ? h('button', { class: 'btn main', id: 'send', onclick: send }, permit[1].channel === 'call' ? 'Позвонить (тест)' : 'Отправить (тест)') : h('button', { class: `btn${r.action === 'contact' ? ' main' : ''}`, id: 'ask', onclick: ask }, 'Проверить и разрешить'),
      waiting ? h('button', { class: 'btn', id: 'recover', onclick: () => act(() => { world.engine.recover(); return { say: { tone: '', text: `Канал ответил: ${world.engine.contactView(last.contactId).statusText}.` } }; }) }, 'Спросить канал') : null),
    c.closed ? null : h('details', { id: 'other', open: Boolean(chosen) || ui.look === 'other' }, h('summary', {}, 'Другой канал и поведение тестового канала'), h('div', {},
      h('div', { class: 'row end' },
        h('label', { class: 'field' }, 'Канал', h('select', { id: 'channel', value: chosen ?? '', onchange: (e) => { ui.channel = e.target.value || null; draw(); } }, h('option', { value: '' }, 'как советует модуль'), c.channels.map((x) => h('option', { value: x }, ch(x))))),
        h('label', { class: 'field' }, 'Тестовый канал', h('select', { id: 'mode', value: world.channels.behaviour, onchange: (e) => { world.channels.behaviour = e.target.value; } }, Object.entries(BEHAVIOURS).map(([x, t]) => h('option', { value: x }, t))))))),
    odd && !permit ? h('label', { class: 'field' }, 'Причина, если решаете не по совету', h('input', { type: 'text', id: 'why', maxlength: 300 })) : null);
}

function gatesBox(c) {
  const bad = c.check.checks.filter((x) => !x.ok);
  return h('section', { class: 'panel', 'aria-label': 'Проверка перед контактом' },
    h('h3', {}, `Проверка перед контактом: ${CHANNELS[c.checkChannel].name}`),
    h('p', { class: 'small muted' }, bad.length ? `Нельзя. Не прошли пункты: ${bad.length} из ${c.check.checks.length}.` : `Можно. Прошли все пункты: ${c.check.checks.length}.`),
    h('ul', { class: 'gates' }, [...bad, ...c.check.checks.filter((x) => x.ok)].map((x) => h('li', { class: x.ok ? null : 'no' }, h('span', { class: 'm' }, h('span', { 'aria-hidden': 'true' }, x.ok ? '✓' : '✕'), h('span', { class: 'vis' }, x.ok ? 'да' : 'нет')), h('span', {}, h('span', { class: 'n' }, x.name), h('span', { class: 't' }, `: ${x.text}`))))));
}

function forecastBox(c) {
  const s = c.score;
  if (c.closed) return h('section', { class: 'panel' }, h('h3', {}, 'Прогноз'), h('p', { class: 'muted' }, s?.ok ? `Договор закрыт, прогноз больше не нужен. Последняя оценка была ${Math.round(s.p * 100)} % за ${s.horizonDays} дней, модель ${s.version}.` : 'Договор закрыт, прогноз больше не нужен.'));
  if (!s) return h('section', { class: 'panel' }, h('h3', {}, 'Прогноз'), h('p', { class: 'muted' }, 'Договор закрыт, прогноз не нужен.'));
  if (!s.ok) return h('section', { class: 'panel', 'data-look': 'forecast' }, h('h3', {}, 'Прогноз'), h('p', { class: 'next' }, h('span', { class: 'verdict wait' }, 'Надёжная оценка недоступна')), h('ul', { class: 'why', style: 'margin-top:8px' }, s.why.map((t) => h('li', {}, `${t[0].toUpperCase()}${t.slice(1)}.`))), h('p', { class: 'small muted', style: 'margin-top:8px' }, `Число наугад модуль не ставит. Совет считается по правилам. Модель ${s.version}.`));
  const p = Math.round(s.p * 100);
  const bin = model.quality.model.bins.find((b) => s.p >= b.from && (s.p < b.to || b.to === 1));
  const most = Math.max(...s.parts.map((x) => Math.abs(x.push)), 0.8);
  const value = (x) => (x.key === 'onTime' ? `${Math.round(x.value * 100)} %` : x.value);
  return h('section', { class: 'panel', 'data-look': 'forecast', 'aria-label': 'Прогноз' },
    h('h3', {}, `Вероятность, что погасит за ${s.horizonDays} дней`),
    h('p', { class: 'odds' }, `${p} %`),
    h('div', { class: 'scale', role: 'img', 'aria-label': `Оценка ${p} из 100. С ${HOLD_FROM * 100} модуль советует подождать.` }, h('i', { style: `width:${p}%` }), h('b', { style: `left:${HOLD_FROM * 100}%` }), h('span', { style: `left:${HOLD_FROM * 100}%` }, `с ${HOLD_FROM * 100} % ждём`)),
    h('div', { class: 'push' }, s.parts.flatMap((x) => [h('span', {}, `${x.name}: ${value(x)}`, h('span', { class: 'muted' }, x.push > 0.05 ? ', поднимает' : x.push < -0.05 ? ', опускает' : ', почти не влияет')), h('span', { class: `bar ${x.push >= 0 ? 'up' : 'down'}`, 'aria-hidden': 'true' }, h('i', { style: `width:${(Math.abs(x.push) / most) * 50}%` }))])),
    h('p', { class: 'small muted', style: 'margin-top:10px' }, `На проверке с оценкой ${bin.from * 100}–${bin.to * 100} % погасили ${Math.round(bin.fact * 100)} из 100 (выдуманные данные). Модель ${s.version}.`));
}

function segmentBox(c) {
  if (!c.segment) return h('section', { class: 'panel' }, h('h3', {}, 'Сегмент'), h('p', { class: 'muted' }, 'Договор закрыт в CRM.'));
  return h('section', { class: 'panel', 'aria-label': 'Сегмент' }, h('h3', {}, `Сегмент: ${c.segment.name.toLowerCase()}`),
    h('table', { style: 'margin-top:8px' }, h('tbody', {}, c.segment.params.map((p) => h('tr', {}, h('td', {}, p.name, h('div', { class: 'small muted' }, p.rule)), h('td', { class: 'n' }, h('b', {}, p.value)))),
      h('tr', {}, h('td', {}, 'Уведомлён о просрочке', h('div', { class: 'small muted' }, 'по закону не позже 10 дней')), h('td', { class: 'n' }, h('b', {}, c.noticeAt ? dateText(ms(`${c.noticeAt}T12:00:00+05:00`)) : 'ещё нет'))))),
    h('p', { class: 'small muted' }, `Данные из CRM на ${dateText(ms(`${c.dataDate}T12:00:00+05:00`))}.`));
}

function eventsBox(c) {
  const note = (type, extra, text) => h('button', { class: 'btn', id: `ev-${type}`, onclick: () => act(() => { const before = world.engine.state.tasks[c.contractId].assignee; world.event(type, c.contractId, extra, ui.who); const after = world.engine.state.tasks[c.contractId].assignee; return { say: { tone: 'stop', text: `Отмечено. Контакты остановлены.${before !== after ? ` Задачу ведёт ${nameOf(after)}.` : ''}` } }; }) }, text);
  const crm = (id, amount, text) => h('button', { class: 'btn', id, onclick: () => act(() => { world.pay(c.contractId, amount); return { say: { tone: 'good', text: `CRM сообщила об оплате: ${money(amount)}.` } }; }) }, text);
  return h('section', { class: 'panel' },
    h('h3', {}, 'Что сказал человек'),
    h('div', { class: 'row', style: 'margin:8px 0 14px' }, note('dispute.opened', {}, 'Спорит с долгом'), note('ban.set', { channel: 'all' }, 'Просит не связываться'), note('recipient.wrong', { channel: c.checkChannel }, 'Это чужой адрес'), note('terms.requested', {}, 'Просит изменить условия'), note('complaint', {}, 'Жалуется'), note('promise', { until: iso(world.t + 5 * DAY) }, 'Заплатит через 5 дней')),
    h('h3', {}, 'Что прислала CRM'),
    h('div', { class: 'row', style: 'margin-top:8px' }, crm('pay-all', c.overdue, `Оплата ${money(c.overdue)}`), c.overdue > 5000 ? crm('pay-part', 5000, `Оплата ${money(5000)}`) : null));
}

function bossBox(c) {
  if (!c.rights.reassign) return c.closed ? null : h('p', { class: 'small muted' }, 'Сменить исполнителя, снять остановку и подтвердить получателя может старший.');
  if (c.closed || !c.task) return null;
  const people = PEOPLE.filter((p) => fits(p, c.task.queue) && p.id !== c.task.assignee);
  const reason = () => $('boss-why').value;
  const unsure = c.addresses.filter((a) => !a.confirmed);
  return h('section', { class: 'panel' }, h('h3', {}, 'Решения старшего'),
    h('div', { class: 'row end', style: 'margin-top:8px' },
      h('label', { class: 'field', style: 'flex:1 1 240px' }, 'Причина, попадёт в журнал', h('input', { type: 'text', id: 'boss-why', maxlength: 300 })),
      people.length ? [h('label', { class: 'field' }, 'Новый исполнитель', h('select', { id: 'boss-to' }, people.map((p) => h('option', { value: p.id }, p.name)))),
        h('button', { class: 'btn', id: 'boss-move', onclick: () => act(() => { const r = world.engine.reassign({ contractId: c.contractId, to: $('boss-to').value, reason: reason(), key: world.key('передача'), actor: ui.who }); return { say: { tone: 'good', text: `Был ${nameOf(r.from)}, стал ${nameOf(r.to)}.` } }; }) }, 'Переназначить')] : h('p', { class: 'small muted' }, 'Эту очередь ведёт только старший.'),
      c.stops.map((s) => h('button', { class: 'btn', id: `lift-${s.kind}`, onclick: () => act(() => { world.engine.lift({ contractId: c.contractId, kind: s.kind, reason: reason(), key: world.key('снять'), actor: ui.who }); return { say: { tone: 'good', text: 'Остановка снята. Контакт всё равно пройдёт проверку.' } }; }) }, `Снять: ${s.name}`)),
      unsure.map((a) => h('button', { class: 'btn', id: `confirm-${a.kind}`, onclick: () => act(() => { world.engine.confirm({ contractId: c.contractId, channel: a.kind === 'phone' ? 'sms' : 'email', reason: reason(), key: world.key('получатель'), actor: ui.who }); return { say: { tone: 'good', text: 'Получатель подтверждён.' } }; }) }, a.kind === 'phone' ? 'Подтвердить телефон' : 'Подтвердить почту'))));
}

// ---- разделы и роли ----
const asked = (who, text) => h('div', { class: 'panel row' }, h('p', {}, text), h('button', { class: 'btn main', id: 'as', onclick: () => { ui.who = who; draw(); } }, `Смотреть как ${nameOf(who)}`));

function drawMain() {
  const can = (fn) => { try { return fn(); } catch (e) { if (e.name !== 'Refusal') throw e; return null; } };
  const role = PEOPLE.find((p) => p.id === ui.who).role;
  const view = {
    queue: () => (role === 'manager' ? asked('senior-g', 'Руководитель видит общие числа, а карточки людей не открывает.')
      : h('div', { class: `desk${ui.open && ui.card ? ' open' : ''}` }, queueBox(world.engine.queue(ui.who)), ui.card ? cardBox(ui.card) : h('div', { class: 'card' }, ui.loaded && !ui.loaded.fatal ? arrivedBox(ui.loaded) : h('p', { class: 'panel muted' }, 'Выберите договор в очереди.')))),
    panel: () => (role === 'manager' ? panelView(can(() => world.engine.panel(ui.who))) : asked('head-d', 'Панель видит руководитель.')),
    forecast: () => forecastView(model),
    rules: rulesView,
    journal: () => (role !== 'senior' ? asked('senior-g', 'Журнал целиком видит старший: там записи по людям и сотрудникам. Специалист видит историю своих карточек, руководитель — общие числа.') : journalView(world.engine.journal(ui.who), { ...ui.journal, chain: ui.journal.chain }, {
      set: (o) => { Object.assign(ui.journal, o); draw(); },
      check: () => { const v = world.engine.verify(); ui.journal.chain = v.ok ? { tone: 'good', text: `Цепочка цела, записей ${v.seq}. Последний отпечаток (его стоит хранить отдельно от журнала):`, hash: v.last } : { tone: 'stop', text: v.why }; draw(); },
      forge: () => {
        const lines = [...world.storage.lines]; const i = Math.floor(lines.length / 2); const batch = JSON.parse(lines[i]);
        const e = batch[0]; e.by = e.by === 'crm' ? 'spec-a' : 'crm'; lines[i] = JSON.stringify(batch);
        const v = verifyJournal(lines);
        ui.journal.chain = { tone: 'stop', text: `В копии журнала у записи ${e.seq} подменили автора. Проверка: ${v.why}. Настоящий журнал не тронут.` }; draw();
      },
    }, (e) => e.data.contractId ?? world.engine.state.contacts[e.data.contactId]?.contractId ?? '')),
  }[ui.view];
  $('main').replaceChildren(view());
}

function draw() {
  const active = document.activeElement?.id;
  const scroll = $('list')?.scrollTop ?? 0;
  const open = [...document.querySelectorAll('main details[open][id]')].map((d) => d.id);
  const typed = Object.fromEntries(['why', 'boss-why'].map((id) => [id, $(id)?.value ?? '']));
  const sameCard = document.body.dataset.card === String(ui.card);
  drawTop(); drawTour(); drawTabs(); drawMain();
  if ($('list')) $('list').scrollTop = scroll;
  if (sameCard) { open.forEach((id) => $(id)?.setAttribute('open', '')); for (const [id, v] of Object.entries(typed)) if ($(id) && ui.say?.tone === 'stop') $(id).value = v; }
  document.body.dataset.card = String(ui.card);
  if (active && $(active)) $(active).focus({ preventScroll: true });
}

async function boot() {
  let theme = null;
  try { theme = localStorage.getItem('theme'); } catch { /* хранилище закрыто */ }
  document.documentElement.dataset.theme = theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const read = async (d) => { const r = await fetch(new URL(`../data/prosrochka-${d}.csv`, import.meta.url)); if (!r.ok) throw new Error(`нет файла за ${d}`); return r.text(); };
  world = new World({ yesterday: await read('2027-02-01'), today: await read('2027-02-02') });
  const id = /^#case=([a-z]+)$/.exec(location.hash)?.[1];
  if (id && Object.hasOwn(CASES, id)) goCase(id);
  else { ui.card = world.engine.queue('senior-g')[0].contractId; draw(); }
  addEventListener('hashchange', () => { const next = /^#case=([a-z]+)$/.exec(location.hash)?.[1]; if (next && Object.hasOwn(CASES, next)) goCase(next); });
}
boot().catch((e) => { console.error(e); $('main').replaceChildren(h('p', { class: 'boot' }, `Демо не загрузилось: ${e.message}. Обновите страницу.`)); });
