import { createReadStream, statSync, constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import * as zlib from 'node:zlib';
import { Meter, count } from './meter.mjs';
import { sessions, sessionFiles, uuid, invalidateSessions } from './sessions.mjs';

const readers = new Map();
// Git polling should not reopen a transcript, even after its parser is evicted.
// Only display names and a revision number reach the panel, never full paths.
const workspaces = new Map();
let workspaceRevision = 0;

function workspacePaths({ cwd, workspaceRoots }, id) {
  const paths = new Set();
  for (const path of [cwd, ...workspaceRoots]) {
    if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0')) continue;
    const dir = resolve(path);
    // Codex also grants each thread a generated output directory.
    if (path !== cwd && basename(dir) === id && /\/visualizations\/\d{4}\/\d{2}\/\d{2}$/.test(dirname(dir))) continue;
    paths.add(dir);
  }
  return [...paths];
}

async function readGitLine(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await file.stat();
    if (!st.isFile() || !st.size || st.size > 8192) return '';
    const buf = Buffer.alloc(st.size);
    const { bytesRead } = await file.read(buf);
    return buf.toString('utf8', 0, bytesRead).replace(/\r?\n$/, '');
  } finally {
    await file.close();
  }
}

// Read only the nearest checkout's HEAD. A linked worktree or submodule
// has a .git file pointing at its own git directory, possibly via a relative path.
async function currentBranch(cwd, visited) {
  try {
    let dir = await realpath(cwd);
    while (true) {
      // Overlapping roots and symlinks need only one walk and one HEAD read.
      if (visited.has(dir)) return null;
      visited.add(dir);
      const marker = join(dir, '.git');
      const st = await lstat(marker).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (st) {
        let gitDir = marker;
        if (st.isFile()) {
          const pointer = /^gitdir: (.+)$/.exec(await readGitLine(marker));
          if (!pointer) return null;
          gitDir = resolve(dir, pointer[1]);
        } else if (!st.isDirectory()) return null;
        const head = await readGitLine(join(gitDir, 'HEAD'));
        const branch = /^ref: refs\/heads\/(\S+)$/.exec(head)?.[1];
        if (branch) return { repoName: basename(dir), branch, detached: false };
        // Detached HEAD contains a full SHA-1 or SHA-256 object ID.
        if (/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(head)) {
          return { repoName: basename(dir), branch: head.slice(0, 7), detached: true };
        }
        return null;
      }
      const parent = dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  } catch {
    // A moved or inaccessible checkout must not break usage reporting.
    return null;
  }
}

export async function readGitBranch(conversationId) {
  if (typeof conversationId !== 'string' || !uuid.test(conversationId)) return null;
  const id = conversationId.toLowerCase();
  const workspace = workspaces.get(id);
  if (!workspace?.paths.length) return null;
  const visited = new Set();
  const repos = [];
  for (const path of workspace.paths) {
    const repo = await currentBranch(path, visited);
    if (repo) repos.push(repo);
  }
  // Preserve the single-branch fields for existing clients.
  return { conversationId: id, workspaceId: workspace.revision, repos,
    branch: repos[0]?.branch || '', detached: !!repos[0]?.detached };
}

// Keep only the unfinished line and aggregates. Count the history cut in
// decompressed bytes, including newlines and skipped large records.
const MAX_LINE = 4 * 1024 * 1024;
const pendingReads = new Map();

// A compaction can embed megabytes of replacement history. Read only its
// top-level event header, never a matching string inside a message or tool result.
function largeEvent(data, start) {
  const prefix = data.toString('utf8', start, start + 512);
  const header = /^\s*\{\s*(?:"(?:timestamp|ordinal)"\s*:\s*(?:"[^"]*"|\d+)\s*,\s*)*"type"\s*:\s*"compacted"\s*,/;
  if (header.test(prefix)) return { type: 'compacted', payload: {} };
}

async function ingestPart(parts, i, r, id, limit = Infinity) {
  const { file, st } = parts[i];
  if (!st.size || limit === 0) return;
  const compressed = file.endsWith('.zst');
  if (compressed && !zlib.createZstdDecompress) throw new Error('zstd unsupported');
  const input = createReadStream(file, {
    flags: constants.O_RDONLY | constants.O_NOFOLLOW,
    start: compressed ? 0 : r.offset,
    end: compressed ? st.size - 1 : Math.min(st.size, limit) - 1,
    highWaterMark: 256 * 1024,
  });
  const transforms = compressed ? [zlib.createZstdDecompress({ chunkSize: 256 * 1024 })] : [];
  await pipeline(input, ...transforms, async (chunks) => {
    for await (const chunk of chunks) {
      if (r.offset >= limit) continue; // Drain the compressed stream without parsing the discarded tail.
      const n = Math.min(chunk.length, limit - r.offset);
      const data = Buffer.concat([r.rest, chunk.subarray(0, n)]);
      let start = 0, end;
      while ((end = data.indexOf(10, start)) >= 0) {
        let event = r.skippedEvent;
        if (!r.skip && end - start > MAX_LINE) {
          event = largeEvent(data, start);
        } else if (!r.skip) {
          try {
            event = JSON.parse(data.toString('utf8', start, end));
          } catch {}
        }
        if (r.offset === r.rest.length && start === 0 && event?.type === 'session_meta') {
          const meta = event.payload;
          if (meta?.id && meta.id !== id) throw new Error('thread mismatch');
          const base = meta?.history_base;
          // A continuation replaces the previous tail. Never import another thread.
          if (i > 0 && base?.thread_id === id && Number.isSafeInteger(base.end_byte_offset)
              && base.end_byte_offset > 0) {
            await ingestPart(parts, i - 1, { meter: r.meter, offset: 0, rest: Buffer.alloc(0) },
              id, base.end_byte_offset);
          }
        }
        if (event?.payload) r.meter.ingest(event, id);
        r.skip = false;
        r.skippedEvent = undefined;
        start = end + 1;
      }
      if (!r.skip && data.length - start > MAX_LINE) {
        r.skippedEvent = largeEvent(data, start);
        r.skip = true;
      }
      r.rest = r.skip ? Buffer.alloc(0) : Buffer.from(data.subarray(start));
      r.offset += n;
    }
  });
}

async function update(id, files, windowOverride, etag, conversations) {
  const parts = files.map(file => ({ file, st: statSync(file) }));
  const { file, st } = parts.at(-1);
  const signature = parts.map(({ st }) => [st.ino, st.size, st.mtimeMs].join(':'));
  const key = [id, ...signature, count(windowOverride)].join(':');
  // A second panel may have recreated an evicted workspace with a new revision.
  let workspace = workspaces.get(id);
  if (workspace && etag === key + ':' + workspace.revision) return { unchanged: true, conversations };
  const baseKey = signature.slice(0, -1).join(':');
  let r = readers.get(id);
  readers.delete(id);
  if (!r || r.baseKey !== baseKey || r.file !== file || r.ino !== st.ino ||
      st.size < r.size || (st.size === r.size && st.mtimeMs !== r.time) ||
      (file.endsWith('.zst') && st.size !== r.size)) {
    r = { file, baseKey, ino: st.ino, offset: 0, meter: new Meter(), rest: Buffer.alloc(0) };
  }
  if (st.size !== r.size) await ingestPart(parts, parts.length - 1, r, id);
  r.size = st.size;
  r.time = st.mtimeMs;
  readers.set(id, r);
  if (readers.size > 4) readers.delete(readers.keys().next().value);
  const paths = workspacePaths(r.meter, id);
  if (!workspace || workspace.paths.length !== paths.length || paths.some((path, i) => path !== workspace.paths[i])) {
    workspace = { paths, revision: ++workspaceRevision };
  }
  workspaces.delete(id);
  workspaces.set(id, workspace);
  if (workspaces.size > 64) workspaces.delete(workspaces.keys().next().value);
  const snapshot = r.meter.snapshot(id, windowOverride);
  if (paths.length) {
    snapshot.workspaceId = workspace.revision;
    delete snapshot.branch;
  } else if (snapshot.branch) snapshot.branchFromLog = true;
  return { ...snapshot, etag: key + ':' + workspace.revision, conversations };
}

export async function readMeter({ conversationId, windowOverride = 0, etag, includeGit = true } = {}) {
  const requested = conversationId || process.env.CODEX_THREAD_ID;
  const conversations = sessions();
  const empty = (reason) => ({ found: false, reason, conversations });
  if (!requested) return empty('宿主未提供当前会话 ID，请在上方选择本机会话。');
  if (typeof requested !== 'string' || !uuid.test(requested)) return empty('需要有效的 Codex 会话 UUID。');
  const id = requested.toLowerCase();
  const files = sessionFiles(id);
  if (!files.length) return empty('本机没有找到该会话日志。新会话可能需要等待几秒。');
  // Serialize reads of the same mutable parser, while other threads remain responsive.
  const current = (pendingReads.get(id) || Promise.resolve()).catch(() => {}).then(
    () => update(id, files, windowOverride, etag, conversations));
  pendingReads.set(id, current);
  try {
    const snap = await current;
    // Include Git in the initial card for hosts that only support snapshots.
    if (includeGit && snap.workspaceId) Object.assign(snap, await readGitBranch(id));
    return snap;
  } catch (error) {
    if (error.message === 'zstd unsupported') return empty('读取压缩会话需要支持 Zstd 的 Node.js 版本。');
    if (error.message === 'thread mismatch') return empty('日志中的会话 ID 与所选会话不一致。');
    if (error.code === 'ENOENT') invalidateSessions();
    return empty('无法读取本机会话日志，请检查日志格式、CODEX_HOME 和文件权限。');
  } finally {
    if (pendingReads.get(id) === current) pendingReads.delete(id);
  }
}
