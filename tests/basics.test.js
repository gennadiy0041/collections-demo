import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { decodeText, isTestEmail, isTestPhone, parseCsv, readOverdue } from '../core/csv.js';
import { canon, sha256 } from '../core/hash.js';
import { rng } from '../core/random.js';
import { dateMs, dayOff, daysBetween, iso, ms, timeAllowed } from '../core/time.js';
import { LIMITS, SOURCES, STATUS_TEXT } from '../settings/limits.js';
import { TEMPLATES } from '../settings/work.js';
import { csv, row } from './helpers.js';

test('свой SHA-256 совпадает с системным на строках разной длины', () => {
  const R = rng(5);
  for (let i = 0; i < 300; i += 1) {
    const s = Array.from({ length: R.int(0, 200) }, () => R.pick(['a', 'Ж', '7', '₸', ' ', '😀'])).join('');
    assert.equal(sha256(s), createHash('sha256').update(s).digest('hex'));
  }
});

test('порядок ключей не меняет отпечаток', () => {
  assert.equal(canon({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } }), canon({ a: { c: [3, { y: 2, z: 1 }], d: 2 }, b: 1 }));
});

test('нерабочие дни: праздники, переносы, 15 марта вместо 30 августа', () => {
  const off = ['2027-01-01', '2027-01-04', '2027-01-07', '2027-02-06', '2027-02-07', '2027-03-08', '2027-03-15', '2027-03-23', '2027-03-24', '2027-05-10', '2027-07-06', '2027-10-25', '2027-12-16'];
  const work = ['2027-01-05', '2027-01-06', '2027-01-08', '2027-02-02', '2027-03-09', '2027-03-25', '2027-05-11', '2027-08-30', '2027-12-17'];
  for (const d of off) assert.ok(dayOff(dateMs(d)), `${d} должен быть нерабочим`);
  for (const d of work) assert.equal(dayOff(dateMs(d)), null, `${d} должен быть рабочим`);
});

test('границы часов: 8:00 можно, 7:59:59 нельзя, 20:59 можно, 21:00 нельзя', () => {
  const at = (t) => timeAllowed(ms(`2027-02-02T${t}+05:00`)).ok;
  assert.deepEqual(['07:59:59', '08:00:00', '20:59:59', '21:00:00', '00:00:00'].map(at), [false, true, true, false, false]);
  // то же время в другой записи пояса
  assert.equal(timeAllowed(ms('2027-02-02T03:00:00Z')).ok, true);
  assert.equal(timeAllowed(ms('2027-02-02T02:59:00Z')).ok, false);
});

test('время туда и обратно, дни через границу месяца', () => {
  assert.equal(iso(ms('2027-02-01T20:30:00Z')), '2027-02-02T01:30:00+05:00');
  assert.equal(daysBetween('2027-01-31', '2027-03-01'), 29);
  assert.throws(() => ms('вчера'));
});

test('CSV: кавычки, запятая, BOM, Windows-переносы, пустые строки', () => {
  const p = parseCsv('\uFEFFа;б\r\n"1;2";"он сказал ""да"""\r\n\r\n3;4');
  assert.deepEqual(p.rows.map((r) => r.cells), [['а', 'б'], ['1;2', 'он сказал "да"'], ['3', '4']]);
  assert.equal(p.rows[2].line, 4);
  assert.deepEqual(parseCsv('a,b\n1,2').rows[1].cells, ['1', '2']);
});

test('плохая строка не мешает хорошим, причины названы', () => {
  const bad = [
    [{ days: -3 }, /дней_просрочки/], [{ days: 'много' }, /дней_просрочки/], [{ days: 0 }, /дней просрочки нет/], [{ sum: 0 }, /суммы просрочки нет/],
    [{ onTime: 21 }, /в срок больше/], [{ date: '2027-02-30' }, /данные_на/], [{ phone: '+7 100 000 00 01' }, /телефон/],
    [{ email: 'a@mail.kz' }, /почта/], [{ channels: 'голубь' }, /каналы/], [{ status: 'неизвестно' }, /статус/], [{ phoneOk: '' }, /пусто/],
    [{ channels: 'письмо', preferred: 'sms' }, /удобный канал/], [{ notified: '2027-02-03' }, /уведомления/], [{ id: '<script>' }, /договор/],
  ];
  for (const [over, re] of bad) {
    const r = readOverdue(csv(row(), row({ id: 'Т-2', ...over })));
    assert.equal(r.good.length, 1, JSON.stringify(over));
    assert.match(r.bad[0].errors.join(' '), re);
    assert.equal(r.bad[0].line, 3);
  }
  assert.match(readOverdue(csv(row(), row())).bad[0].errors[0], /уже есть в строке 2/);
});

test('файл целиком негоден: пустой, без колонки, с незакрытой кавычкой', () => {
  assert.match(readOverdue('').fatal, /пустой/);
  assert.match(readOverdue('договор;телефон\n1;2').fatal, /Нет колонок/);
  assert.match(readOverdue(`${csv(row())}\n"не закрыто`).fatal, /кавычка/);
});

test('лишние колонки отбрасываются, запрещённые признаки не доходят до карточки', () => {
  const text = csv(row()).split('\n').map((l, i) => `${l};${i ? '45;любой;любая' : 'возраст;пол;национальность'}`).join('\n');
  const r = readOverdue(text);
  assert.deepEqual(r.dropped, ['возраст', 'пол', 'национальность']);
  assert.ok(!JSON.stringify(r.good).match(/45|любой|любая/));
});

test('тестовые адреса и только они', () => {
  assert.ok(isTestPhone('+70000000101'));
  for (const p of ['+71000000101', '81000000101', '+700000001', '+7000000010112']) assert.ok(!isTestPhone(p), p);
  assert.ok(isTestEmail('a@test.example'));
  for (const m of ['a@example.com', 'a@test.example.kz', 'a b@test.example', 'a@example']) assert.ok(!isTestEmail(m), m);
});

test('у каждого ограничения есть статус, а у прочитанного в законе — статья, ссылка на adilet и дата', () => {
  for (const l of LIMITS) {
    assert.ok(STATUS_TEXT[l.status], l.id);
    if (l.status === 'confirmed') assert.ok(l.values.length, l.id);
    for (const v of l.values) {
      assert.ok(v.article, l.id);
      const s = SOURCES[v.source];
      assert.match(s.readOn, /^2026-12-\d\d$/);
      if (v.source !== 'task') assert.match(s.url, /^https:\/\/adilet\.zan\.kz\/rus\/docs\//);
    }
  }
});

test('шаблоны: кредитор назван, угроз нет, сумма только в письме-уведомлении и в разговоре с заёмщиком', () => {
  for (const [id, t] of Object.entries(TEMPLATES)) {
    assert.equal(id, `${t.stage}-${t.channel}`);
    assert.equal(/\{сумма\}/.test(t.text), id === 'notice-email', id);
    assert.doesNotMatch(t.text, /₸|(^|[^а-яё])суд|арест|пристав|срочно|немедленно|последн/i, id);
    if (t.channel !== 'call') assert.match(t.text, /\{кредитор\}/, id);
    if (t.channel === 'call') assert.match(t.text, /Назвать кредитора и город, своё имя и должность\. Убедиться, что говорите с заёмщиком\. Только ему .*сколько просрочено.*из чего сложился долг.*что будет, если не платить/, id);
  }
});

test('файл из Excel в Windows-1251 читается так же, как в UTF-8; служебные слова именем не бывают', () => {
  const text = csv(row());
  const win = Uint8Array.from([...text].map((c) => { const n = c.codePointAt(0); return n < 128 ? n : c === 'ё' ? 0xb8 : c === 'Ё' ? 0xa8 : n - 0x410 + 0xc0; }));
  assert.equal(decodeText(win), text);
  assert.equal(decodeText(new TextEncoder().encode(text)), text);
  for (const name of ['constructor', 'toString', 'valueOf']) assert.equal(readOverdue(csv(row({ person: name }), row({ id: name }))).good.length, 0, name);
});
