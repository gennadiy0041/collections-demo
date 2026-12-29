// Разделы, которые только показывают: панель, прогноз, правила, журнал.
import { FEATURES, MONITOR_GAP, NOT_USED } from '../core/model.js';
import { CHECKS, money } from '../core/rules.js';
import { GROUPS, authorOf, describe, toneOf } from '../core/text.js';
import { ms, whenText } from '../core/time.js';
import { LIMITS, SOURCES, STATUS_TEXT } from '../settings/limits.js';
import { HOLD_FROM, SEGMENTS } from '../settings/work.js';
import { h } from './dom.js';

const pct = (v, d = 0) => `${(v * 100).toFixed(d).replace('.', ',')}\u00a0%`;
const num = (v, d = 3) => v.toFixed(d).replace('.', ',');
const month = (m) => ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'][Number(m.slice(5)) - 1];
const day = (d) => d.split('-').reverse().join('.');
const table = (head, rows, cls = '') => h('table', { class: cls || null }, h('thead', {}, h('tr', {}, head.map((t) => h('th', { scope: 'col', class: t.n ? 'n' : null }, t.t ?? t)))),
  h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c, i) => h('td', { class: head[i].n ? 'n' : null, 'data-l': head[i].t ?? head[i] }, c))))));
const N = (t) => ({ t, n: true });

export function panelView(p) {
  const tile = (v, t) => h('div', {}, h('b', {}, v), t);
  const hours = (v) => (v === null ? 'нет данных' : v < 1 ? 'меньше часа' : `${String(v).replace('.', ',')} ч`);
  const blocks = Object.entries(p.blocked).sort((a, b) => b[1] - a[1]);
  const term = (band) => { const b = SEGMENTS.find((x) => x.code === band); return b.to === Infinity ? 'больше 90 дней' : `${b.from}–${b.to} дней`; };
  const columns = [N('Всего'), N('Успешно'), N('Ошибка'), N('Нет ответа'), N('Ждём')];
  const counts = (c) => [c.total, c.good, c.bad, c.noAnswer, c.waiting];
  const most = Math.max(1, ...blocks.map((b) => b[1]));
  return h('div', { class: 'sheet', id: 'panel' },
    h('h2', {}, `Панель на ${whenText(ms(p.at))}`),
    h('p', { class: 'muted' }, 'Только общие числа. Имён сотрудников и сравнения людей здесь нет.'),
    h('div', { class: 'tiles', 'data-look': 'panel' }, tile(p.queue.open, 'задач открыто'), tile(p.queue.urgent, 'пора уведомить'), tile(p.queue.ready, 'можно связаться'), tile(p.queue.waiting, 'лучше подождать'), tile(p.queue.stopped, 'контактов нет'), tile(p.queue.closed, 'закрыто')),
    h('div', { class: 'two' },
      h('section', { class: 'panel' }, h('h3', {}, 'Погашения по сроку просрочки'),
        table(['Просрочка в начале', N('Задач'), N('Погашено'), N('Получено')], p.segments.map((s) => [term(s.band), s.tasks, s.paid, money(s.sum)]))),
      h('section', { class: 'panel' }, h('h3', {}, 'Результаты контактов'),
        table(['Канал', ...columns], p.contacts.map((c) => [c.name, ...counts(c)])),
        table(['Просрочка', ...columns], p.segments.map((s) => [term(s.band), ...counts(s.contacts)])),
        h('p', { class: 'small muted' }, '«Успешно» значит доставлено или ответил. Принятое каналом, но не доставленное, стоит в «Ждём».'))),
    h('div', { class: 'two' },
      h('section', { class: 'panel' }, h('h3', {}, 'Время и очереди'),
        table(['Что', N('Сейчас')], [['До первого контакта, медиана', hours(p.time.toFirstContact)], ['До закрытия задачи, медиана', hours(p.time.toClose)], ...p.byQueue.map((q) => [`Очередь «${q.name}»`, q.open]), ['Без исполнителя', p.queue.unassigned], ['Без надёжного прогноза', p.noForecast], ['Жалобы', p.complaints], ['Ошибочные контакты', p.wrongAddress]])),
      h('section', { class: 'panel' }, h('h3', {}, 'Почему контакты останавливались'),
        blocks.length ? h('div', { class: 'hbar' }, blocks.flatMap(([id, n]) => [h('span', {}, CHECKS[id]), h('i', { style: `width:${(n / most) * 100}%` }), h('b', { class: 'num' }, n)])) : h('p', { class: 'muted' }, 'Остановок ещё не было.'),
        blocks.length ? h('p', { class: 'small muted' }, 'Число раз, когда этот пункт не прошёл. Одна попытка может не пройти по нескольким пунктам.') : null)));
}

function calibrationChart(bins) {
  const W = Math.max(300, Math.min(620, document.documentElement.clientWidth - 54)); const left = 62; const right = 44; const row = 46; const top = 6;
  const H = top + bins.length * row + 26;
  const x = (v) => left + v * (W - left - right);
  const bar = (v, y, color) => { const w = Math.max(4, x(v) - left); return h('rect', { x: left, y, width: w, height: 14, rx: 4, fill: `var(${color})` }); };
  return h('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Прогноз и факт по группам оценок. Те же числа в таблице ниже.' },
    [0, 0.25, 0.5, 0.75, 1].map((v) => [h('line', { class: v ? 'grid' : 'base', x1: x(v), x2: x(v), y1: top, y2: H - 24 }), h('text', { x: x(v), y: H - 6, 'text-anchor': 'middle' }, `${v * 100}`)]),
    bins.map((b, i) => { const y = top + i * row + 6; return h('g', { class: 'bin', tabindex: 0 },
      h('title', {}, `Оценка ${b.from * 100}–${b.to * 100} %: договоров ${b.n}, прогноз ${pct(b.forecast)}, погасили ${pct(b.fact)}`),
      h('rect', { class: 'hit', x: 0, y: y - 5, width: W, height: row - 4 }),
      h('text', { x: left - 10, y: y + 20, 'text-anchor': 'end' }, `${b.from * 100}–${b.to * 100}`),
      bar(b.forecast, y, '--s1'), bar(b.fact, y + 16, '--s2'),
      h('text', { class: 'v', x: x(b.fact) + 6, y: y + 27 }, pct(b.fact))); }));
}

export function forecastView(model) {
  const q = model.quality;
  const drift = q.model.meanForecast - q.test.share;
  const alarms = q.months.filter((m) => m.alarm);
  return h('div', { class: 'sheet' },
    h('h2', {}, `Прогноз: погасит ли просрочку за ${model.horizonDays} дней`),
    h('p', {}, 'Это логистическая регрессия: сумма трёх признаков с весами. Каждая оценка раскладывается на части, они видны в карточке. Обучение и проверка идут на выдуманной истории, поэтому цифры ниже показывают, что цепочка работает, а не то, что она угадает ваших заёмщиков.'),
    h('div', { class: 'two' },
      h('section', { class: 'panel' }, h('h3', {}, 'Как проверяли'),
        table(['', 'Обучение', 'Проверка'], [['Период', `${day(q.train.from)} – ${day(q.train.to)}`, `${day(q.test.from)} – ${day(q.test.to)}`], ['Договоров', `${q.train.used} из ${q.train.rows}`, `${q.test.used} из ${q.test.rows}`], ['Погасили', pct(q.train.share), pct(q.test.share)]]),
        h('p', { class: 'small muted' }, `Проверочный период модель при обучении не видела. Между периодами 14 дней, чтобы исходы не смешались. Остальные договоры пропущены: в них мало данных.`)),
      h('section', { class: 'panel' }, h('h3', {}, 'Модель против простого правила'),
        table(['На проверочном периоде', N('Модель'), N('Правило')], [['Из двух договоров верно выбирает тот, который погасят', pct(q.model.auc), pct(q.rule.auc)], ['Средний квадрат ошибки, меньше лучше', num(q.model.error), num(q.rule.error)]]),
        h('p', { class: 'small muted' }, `Правило: доля погасивших при близком сроке просрочки, ${q.rule.shares.length} групп. Разница ошибок ${num(q.gain.mean)}, разброс от ${num(q.gain.from)} до ${num(q.gain.to)}. Если бы разброс задевал ноль, модель не допустили бы к работе.`))),
    h('section', { class: 'panel' }, h('h3', {}, 'Сбываются ли оценки'),
      h('p', {}, drift > 0.03 ? `Не полностью. В среднем модель обещала ${pct(q.model.meanForecast)}, а погасили ${pct(q.test.share)}: на позднем периоде она завышает. Поэтому совет «подождать» включается только с ${pct(HOLD_FROM)}, где оценки сбылись. Этот порог и набор признаков выбраны уже по этим месяцам, поэтому на настоящих данных нужна новая проверка.` : `В среднем модель обещала ${pct(q.model.meanForecast)}, погасили ${pct(q.test.share)}.`),
      h('p', { class: 'legend' }, h('span', {}, h('i', { style: 'background:var(--s1)' }), 'прогноз'), h('span', {}, h('i', { style: 'background:var(--s2)' }), 'погасили на деле')),
      h('p', { class: 'small muted' }, 'Слева группа по оценке, шкала в процентах'),
      calibrationChart(q.model.bins),
      h('details', {}, h('summary', {}, 'Те же числа таблицей'), h('div', {}, table(['Оценка', N('Договоров'), N('Прогноз'), N('Погасили')], q.model.bins.map((b) => [`${b.from * 100}–${b.to * 100} %`, b.n, pct(b.forecast), pct(b.fact)]))))),
    h('div', { class: 'two' },
      h('section', { class: 'panel' }, h('h3', {}, 'Наблюдение по месяцам'),
        table(['Месяц', N('Договоров'), N('Прогноз'), N('Погасили'), 'Вывод'], q.months.map((m) => [`${month(m.month)} ${m.month.slice(0, 4)}`, m.n, pct(m.forecast), pct(m.fact), m.alarm ? h('span', { class: 'tag stop' }, 'пора переучить') : 'в пределах'])),
        h('p', { class: 'small muted' }, `Метка появляется, если средний прогноз ушёл от факта больше чем на ${MONITOR_GAP * 100} пунктов.${alarms.length ? ' В этой истории она сработала, и это нормально: данные нарочно меняются к концу года.' : ''}`)),
      h('section', { class: 'panel' }, h('h3', {}, 'Что модель видит'),
        table(['Признак', N('Вес')], FEATURES.map((f, i) => [f.name, num(model.core.weights[i], 2).replace('-', '−')])),
        h('p', { class: 'small muted', style: 'margin:8px 0' }, `Плюс поднимает оценку, минус опускает. Версия: ${model.version}. Она записана рядом с каждой оценкой.`),
        h('h3', {}, 'Чего модель не видит'), h('ul', { class: 'cloud' }, NOT_USED.map((t) => h('li', {}, t))))));
}

export function rulesView() {
  const tone = { confirmed: 'good', ask: 'wait', demo: 'plain' };
  return h('div', { class: 'sheet' },
    h('h2', {}, 'Ограничения на контакты'),
    h('p', {}, 'Тексты читали на официальном сайте adilet.zan.kz 29 декабря 2026 года. Где правила для МФО, банков и коллекторских агентств расходятся, демо берёт самое строгое.'),
    h('p', { class: 'say' }, 'Эта таблица не делает работу законной сама по себе. До пилота её должен проверить юрист заказчика.'),
    h('section', { class: 'panel' }, table(['Что ограничено', 'Как в демо', 'Что написано и где', 'Откуда значение'], LIMITS.map((l) => [
      h('b', {}, l.name), l.effectiveText,
      h('div', {}, l.values.map((v) => h('p', { class: 'small' }, `${v.who}: ${v.value}. `, SOURCES[v.source].url ? h('a', { href: SOURCES[v.source].url, target: '_blank', rel: 'noopener' }, v.article) : `ТЗ, ${v.article}`)), l.note ? h('p', { class: 'small muted' }, l.note) : null),
      h('span', { class: `tag ${tone[l.status]}` }, STATUS_TEXT[l.status])]), 'cards')),
    h('section', { class: 'panel' }, h('h3', {}, 'Прочитанные тексты'), h('ul', { class: 'why' }, Object.values(SOURCES).filter((s) => s.url).map((s) => h('li', {}, h('a', { href: s.url, target: '_blank', rel: 'noopener' }, s.title))))));
}

export function journalView(entries, ui, on, contractOf) {
  const [, types] = GROUPS[ui.group];
  const list = entries.filter((e) => e.type !== 'request.done' && (types ? types.includes(e.type) : !['card.saved', 'segment.set'].includes(e.type)) && (!ui.find || contractOf(e).toLowerCase().includes(ui.find.toLowerCase())));
  return h('div', { class: 'sheet' },
    h('h2', {}, 'Журнал'),
    h('p', {}, 'Сюда попадает каждая оценка, проверка, разрешение, остановка и смена исполнителя. Карточки собираются из журнала. Каждая запись хранит отпечаток предыдущей, поэтому правка задним числом видна.'),
    h('div', { class: 'row end' },
      h('label', { class: 'field' }, 'Показать', h('select', { id: 'j-group', onchange: (e) => on.set({ group: e.target.value }), value: ui.group }, Object.entries(GROUPS).map(([id, [t]]) => h('option', { value: id }, t)))),
      h('label', { class: 'field' }, 'Номер договора', h('input', { id: 'j-find', type: 'text', value: ui.find, placeholder: 'ДМ-1017', onchange: (e) => on.set({ find: e.target.value.trim() }) })),
      h('button', { class: 'btn', id: 'j-check', onclick: on.check }, 'Проверить цепочку'),
      h('button', { class: 'btn', id: 'j-forge', onclick: on.forge }, 'Подделать запись в копии')),
    ui.chain ? h('div', { class: `say ${ui.chain.tone}`, role: 'status' }, h('p', {}, ui.chain.text), ui.chain.hash ? h('p', { class: 'hash' }, ui.chain.hash) : null) : null,
    h('section', { class: 'panel' }, h('p', { class: 'small muted' }, `Записей по фильтру: ${list.length}, всего в журнале: ${entries.length}. Новые сверху${list.length > 200 ? ', показаны последние 200' : ''}.`), logList(list, contractOf)));
}

export function logList(entries, contractOf = null, limit = 200) {
  return h('ol', { class: 'log' }, entries.slice(-limit).reverse().map((e) => h('li', {}, h('span', { class: 'muted num' }, `${e.at.slice(8, 10)}.${e.at.slice(5, 7)}, ${e.at.slice(11, 16)}`), h('span', { class: 'muted' }, authorOf(e)),
    h('span', { class: toneOf(e) }, contractOf?.(e) ? `${contractOf(e)}. ` : '', describe(e)),
    contractOf ? h('details', { class: 'small' }, h('summary', {}, `Запись ${e.seq} целиком`), h('pre', {}, JSON.stringify(e, null, 1))) : null)));
}
