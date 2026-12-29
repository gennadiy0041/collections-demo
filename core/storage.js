/** Справочник адресов: телефон или почта получают номер. По номеру адрес не угадать. */
export class AddressBook {
  constructor(list = [], onAdd = () => {}) { this.list = [...list]; this.index = new Map(this.list.map((v, i) => [v, i])); this.onAdd = onAdd; }
  link(value) {
    if (!this.index.has(value)) { this.onAdd(value); this.index.set(value, this.list.length); this.list.push(value); }
    return `адрес-${String(this.index.get(value) + 1).padStart(4, '0')}`;
  }
  get(id) { return this.list[Number(String(id).slice(6)) - 1] ?? null; }
}

// Хранилище в памяти. Две отдельные записи: журнал и снимок состояния. Между ними может случиться сбой.
export class MemoryStorage {
  constructor() { this.lines = []; this.snapshot = null; this.book = new AddressBook(); }
  append(line) { this.lines.push(line); }
  read() { return this.lines; }
  saveSnapshot(text) { this.snapshot = text; }
  loadSnapshot() { return this.snapshot; }
  linkAddress(value) { return this.book.link(value); }
  address(id) { return this.book.get(id); }
}
