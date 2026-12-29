// Мир демо: своё время, свои данные, своё хранилище в памяти страницы. Каждый запуск одинаков.
import { TestChannels } from '../core/channels.js';
import { Crash, Engine } from '../core/engine.js';
import { MemoryStorage } from '../core/storage.js';
import { iso, ms } from '../core/time.js';
import model from '../model/model.js';

export const YESTERDAY = '2027-02-01T09:00:00+05:00';
export const TODAY = '2027-02-02T10:00:00+05:00';
export const STORY = 'ДМ-1017';

export class World {
  /** @param {Record<string,string>} files тексты двух выгрузок */
  constructor(files) { this.files = files; this.reset(); }

  /** Чистое начало: вчерашняя выгрузка уже в работе. С today — и сегодняшняя тоже. */
  reset({ today = false } = {}) {
    this.t = ms(YESTERDAY);
    this.clock = { now: () => this.t };
    this.storage = new MemoryStorage();
    this.channels = new TestChannels();
    this.count = 0;
    this.start();
    this.engine.importCsv({ csv: this.files.yesterday, key: 'выгрузка-1-февраля' });
    this.t = ms(TODAY);
    if (today) this.importToday();
    return this;
  }

  start(hooks = {}) { this.engine = new Engine({ storage: this.storage, channels: this.channels, model, clock: this.clock, hooks }); }
  key(name) { this.count += 1; return `${name}-${this.count}`; }
  importToday() { return this.engine.importCsv({ csv: this.files.today, key: 'выгрузка-2-февраля' }); }
  assignee(id) { return this.engine.state.tasks[id]?.assignee ?? 'senior-g'; }
  journalSize() { return this.engine.state.seq; }
  delivered() { return Object.keys(this.channels.memory.messages).length; }

  /** Подвинуть время вперёд. CRM при этом на связи, каналы присылают свои статусы. */
  move(delta) {
    const before = iso(this.t).slice(0, 10);
    this.t += delta;
    this.engine.collect();
    if (iso(this.t).slice(0, 10) !== before) this.engine.syncDay({ key: this.key('новый-день') });
  }

  permit(contractId, extra = {}, actor = this.assignee(contractId)) { return this.engine.permit({ contractId, key: this.key('допуск'), actor, ...extra }); }
  contact(permitId, actor, key = this.key('контакт')) { return this.engine.contact({ permitId, actor, key }); }
  event(type, contractId, extra = {}, actor = undefined) { return this.engine.event({ eventId: this.key('событие'), type, contractId, ...extra, ...(actor ? { actor } : {}) }); }
  pay(contractId, amount = this.engine.state.cards[contractId].overdue, extra = {}) { return this.event('payment', contractId, { ref: this.key('ПЛ'), amount, paidAt: iso(this.t), ...extra }); }

  /** Работа, оборванная в заданном месте. После сбоя модуль запускается заново из хранилища. */
  crash(place, run) {
    this.engine.hooks = { [place]() { throw new Crash(place); } };
    try { run(); } catch (e) { if (!(e instanceof Crash)) throw e; }
    this.start();
    return this.engine.caughtUp;
  }
}
