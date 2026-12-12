export function formatTokens(n) {
  const v = Number(n) || 0;
  if (v < 1_000) return String(Math.round(v));
  if (v < 1_000_000) {
    const k = v / 1_000;
    return `${k >= 100 ? Math.round(k) : Math.round(k * 10) / 10}K`;
  }
  const m = v / 1_000_000;
  return `${m >= 100 ? Math.round(m) : Math.round(m * 10) / 10}M`;
}

export function formatExact(n) {
  return Math.round(Number(n) || 0).toLocaleString('en-US');
}

export function formatDuration(ms) {
  if (!ms || ms <= 0) return '—';
  if (ms < 1000) return `${Math.round(ms)}毫秒`;
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}秒`;
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}秒`;
  const mins = Math.floor(totalSec / 60);
  const rem = totalSec % 60;
  if (mins < 60) return `${mins}分${rem}秒`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}小时${mins % 60}分${rem}秒`;
}

export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function severityClass(pct) {
  if (pct >= 85) return 'danger';
  if (pct >= 65) return 'warn';
  return '';
}
