// Хранилище на диске: журнал дописывается строка за строкой, снимок состояния лежит рядом.
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, truncateSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { AddressBook } from '../core/storage.js';

function appendSafe(file, line) {
  const fd = openSync(file, 'a');
  try { writeSync(fd, `${line}\n`); fsyncSync(fd); } finally { closeSync(fd); }
}
function writeSafe(file, text) {
  const tmp = `${file}.new`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}
const readLines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);

export class FileStorage {
  constructor(dir) {
    mkdirSync(dir, { recursive: true });
    this.journal = join(dir, 'journal.jsonl');
    this.state = join(dir, 'state.json');
    const book = join(dir, 'addresses.jsonl');
    this.cutTail();
    this.lines = readLines(this.journal);
    this.book = new AddressBook(readLines(book).map((l) => JSON.parse(l)), (v) => appendSafe(book, JSON.stringify(v)));
  }

  /** Сбой посреди строки оставляет хвост без перевода строки. Такая запись не считается. */
  cutTail() {
    if (!existsSync(this.journal)) return;
    const raw = readFileSync(this.journal);
    const end = raw.lastIndexOf(10) + 1;
    if (end < raw.length) truncateSync(this.journal, end);
  }

  append(line) { appendSafe(this.journal, line); this.lines.push(line); }
  read() { return this.lines; }
  saveSnapshot(text) { writeSafe(this.state, text); }
  loadSnapshot() { return existsSync(this.state) ? readFileSync(this.state, 'utf8') : null; }
  linkAddress(v) { return this.book.link(v); }
  address(id) { return this.book.get(id); }
}

/** Память тестового канала: отдельный файл, как отдельная система. */
export const channelDisk = (dir) => {
  const file = join(dir, 'channel.json');
  return { load: () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null), save: (o) => writeSafe(file, JSON.stringify(o)) };
};
