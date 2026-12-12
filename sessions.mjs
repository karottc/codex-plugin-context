import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// stdio hosts may sanitize CODEX_HOME. The installed cache lives under that home.
const cacheHome = here.split('/plugins/cache/')[0];
const home = process.env.CODEX_HOME || (cacheHome !== here ? cacheHome : join(homedir(), '.codex'));
const root = join(home, 'sessions');
export const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const roll = /^rollout-(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d)-([a-f0-9-]{36})(?:_([a-f0-9-]{36}))?\.jsonl(?:\.zst)?$/i;
let index = new Map(),
  indexedAt = 0;

function refreshIndex() {
  if (Date.now() - indexedAt > 15000) {
    const next = new Map();
    function visit(path, depth) {
      let entries;
      try {
        entries = readdirSync(path, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (depth < 3 && e.isDirectory() && /^\d{2,4}$/.test(e.name))
          visit(join(path, e.name), depth + 1);
        const match = e.isFile() && roll.exec(e.name);
        if (!match || !uuid.test(match[2])) continue;
        if (match[3] && !uuid.test(match[3])) continue;
        const [, stamp, thread] = match;
        const id = thread.toLowerCase();
        const title =
          stamp
            .slice(5, 16)
            .replace('T', ' ')
            .replace(/-(\d\d)$/, ':$1') +
          ' · ' +
          id.slice(0, 8);
        const record = next.get(id) || { id, files: new Map() };
        const name = e.name.replace(/\.zst$/, '');
        // Compression can briefly leave both representations on disk.
        if (!record.files.has(name) || !e.name.endsWith('.zst'))
          record.files.set(name, join(path, e.name));
        if (!record.stamp || stamp > record.stamp) Object.assign(record, { title, stamp });
        next.set(id, record);
      }
    }
    visit(root, 0);
    index = next;
    indexedAt = Date.now();
  }
}

export function sessions() {
  refreshIndex();
  return [...index.values()]
    .sort((a, b) => b.stamp.localeCompare(a.stamp))
    .slice(0, 60)
    .map(({ id, title }) => ({ id, title }));
}

export function sessionFiles(id) {
  refreshIndex();
  const record = index.get(id);
  if (!record) return [];
  return [...record.files.keys()].sort().map(name => record.files.get(name));
}

export function invalidateSessions() {
  indexedAt = 0;
}
