import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rebuild } from '../core/engine.js';
import { canon } from '../core/hash.js';
import { describe } from '../core/text.js';
import { CASES, TOUR } from '../web/cases.js';
import { World } from '../web/world.js';
import { demoCsv } from './helpers.js';

const files = { yesterday: demoCsv('2027-02-01'), today: demoCsv('2027-02-02') };
const whole = (w) => { assert.ok(w.engine.verify().ok); assert.ok(canon(rebuild(w.storage.lines)) === canon(w.engine.state)); for (const e of w.engine.entries()) { const t = describe(e); assert.ok(t.length > 5 && !/undefined|null|NaN|\[object/.test(t), `${e.type}: ${t}`); } };

test('рассказ: каждый шаг проходит и говорит то, что случилось', () => {
  const w = new World(files);
  const said = TOUR.map((s) => { const r = s.run?.(w); return { r, text: typeof s.text === 'function' ? s.text(w, r) : s.text }; });
  assert.match(said[1].text, /24 строк.*новых договоров 6.*ошибками 2.*возраст/);
  assert.match(said[2].text, /ДМ-1017: уведомить: осталось 2 дня/);
  assert.match(said[5].text, /Статус: доставлен\./);
  assert.match(said[7].text, /погашен/);
  assert.equal(said[8].r.repeated, true); assert.equal(said[8].r.before, said[8].r.after);
  for (const { text } of said) assert.doesNotMatch(text, /undefined|NaN|null/);
  const p = w.engine.panel('head-d');
  assert.equal(p.segments[0].paid, 1); assert.equal(p.contacts[0].good, 1);
  whole(w);
});

const expect = {
  payment: /звонков: 0/, dispute: /спор открыт/, ban: /ДМ-1011 тоже/, stranger: /ДМ-1013: это чужой адрес/, twice: /В журнале было (\d+) \S+, стало \1\./,
  crash: /SMS у канала: 1\.[\s\S]*один раз: 20\u00a0000/, nodata: /нужно не меньше 3/, error: /доставлено 0, с ошибкой 1/,
};
for (const [id, c] of Object.entries(CASES)) {
  test(`трудный случай: ${c.name}`, () => {
    const once = () => { const w = new World(files); w.reset({ today: true }); return [w, c.run(w)]; };
    const [w, steps] = once();
    const text = steps.map((s) => `${s.title}. ${s.text}`).join('\n');
    assert.match(text, expect[id]);
    assert.doesNotMatch(text, /undefined|NaN|null|\[object/);
    assert.deepEqual(once()[1], steps, 'каждый запуск даёт то же самое');
    whole(w);
  });
}
