// Public module and CLI entry point for the local analyzer.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readMeter } from './reader.mjs';

export { readMeter };
export { Meter } from './meter.mjs';
export { sessions } from './sessions.mjs';

export function summary(s) {
  if (!s.found) return s.reason;
  const { occupancy: o, usage: u, stats: t } = s;
  if (!t.steps) return '等待模型用量记录。';
  const pct = o.contextWindow ? o.percent.toFixed(1) + '%' : '窗口未知';
  const turn = s.turns.at(-1);
  return [
    s.model.displayName +
      ' · 最近占用 ' +
      o.usedTokens +
      ' / ' +
      (o.contextWindow || '未知') +
      ' (' +
      pct +
      ')',
    '累计 ' +
      u.totalTokens +
      ' tokens · 缓存命中 ' +
      (u.cacheHitPercent == null ? '—' : u.cacheHitPercent + '%'),
    t.turns +
      ' 轮 · ' +
      t.steps +
      ' 步 · ' +
      t.toolCalls +
      ' 次工具调用 · ' +
      o.compactions.length +
      ' 次压缩',
    turn
      ? '最近一轮 ' +
        (turn.durationMs / 1000).toFixed(1) +
        ' 秒' +
        (turn.inProgress ? '（进行中）' : '') +
        ' · ' +
        turn.steps +
        ' 步 · 输出 ' +
        turn.outputTokens +
        ' tokens'
      : '',
    o.awaitingUsage ? '压缩后尚无新用量，显示压缩前记录。' : '',
  ]
    .filter(Boolean)
    .join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const snapshot = await readMeter({ conversationId: process.argv[2] });
  console.log(summary(snapshot));
  if (!snapshot.found) process.exitCode = 1;
}
