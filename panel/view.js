function getLiveElapsedMs(turn) {
  if (!turn || !turn.inProgress) return turn?.durationMs || 0;
  if (Number.isFinite(turn.startMs)) {
    return Math.max(0, Date.now() + state.clockSkewMs - turn.startMs);
  }
  return turn.durationMs || 0;
}

function inProgressLabel(turn) {
  const subs = turn?.activeSubagents || 0;
  const bgs = turn?.activeBgTasks || 0;
  if (subs > 0 && bgs > 0) return `子任务(${subs})/后台`;
  if (subs > 0) return `子任务(${subs})`;
  if (bgs > 0) return '后台任务';
  return '进行中';
}

function tickLiveTimers() {
  if (document.hidden || !state.lastSnap) return;
  const snap = state.lastSnap;
  const turns = snap.turns;
  const latest = Array.isArray(turns) && turns.length > 0 ? turns[turns.length - 1] : null;
  if (!latest || !latest.inProgress) {
    stopLiveTicker();
    return;
  }

  const ms = getLiveElapsedMs(latest);
  const durStr = formatDuration(ms);

  // 1. Update Turn-1 waiting badge if visible
  const emptyTimerEl = $('empty-timer');
  if (emptyTimerEl && !emptyTimerEl.classList.contains('hidden')) {
    emptyTimerEl.textContent = `已耗时 ${durStr}…`;
  }

  // 2. Update HUD pill if main content is visible
  if (!$('content').classList.contains('hidden') && snap.stats) {
    $('hud-stats-text').textContent =
      `${snap.stats.turns} 轮 ${snap.stats.steps} 步 · ${inProgressLabel(latest)} ${durStr}`;
  }

  // 3. Update in-progress cell in turns table if rendered
  const liveCell = document.querySelector(`[data-live-turn-dur="${latest.turnIndex}"]`);
  if (liveCell) {
    liveCell.textContent = `${durStr}…`;
  }
}

function syncLiveTicker(snap) {
  const turns = snap?.turns;
  const latest = Array.isArray(turns) && turns.length > 0 ? turns[turns.length - 1] : null;
  if (latest && latest.inProgress) {
    if (!state.liveTickTimer) {
      state.liveTickTimer = setInterval(tickLiveTimers, 500);
    }
  } else {
    stopLiveTicker();
  }
}

function stopLiveTicker() {
  if (state.liveTickTimer) {
    clearInterval(state.liveTickTimer);
    state.liveTickTimer = null;
  }
}

function setRing(el, radius, pct) {
  const circ = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, pct));
  const offset = circ * (1 - clamped / 100);
  el.setAttribute('stroke-dasharray', circ.toFixed(2));
  el.setAttribute('stroke-dashoffset', offset.toFixed(2));
  el.classList.remove('warn', 'danger');
  const sev = severityClass(clamped);
  if (sev) el.classList.add(sev);
}

function renderBreakdown(snap) {
  const brk = snap.breakdown;
  const rows = [
    {
      label: '系统、工具定义及其他',
      cls: 'seg-system',
      value: brk.systemTokens,
      detail: '以首步输入估算系统基线，包含未能单独统计的内容',
    },
    {
      label: '工具调用与输出',
      cls: 'seg-tools',
      value: brk.toolsTokens,
      detail: `调用参数 ${formatExact(brk.heuristic.toolCallArgsTokens)} · 返回结果 ${formatExact(brk.heuristic.toolResultTokens)}`,
    },
    {
      label: '对话消息',
      cls: 'seg-messages',
      value: brk.messageTokens,
      detail: `用户输入 ${formatExact(brk.heuristic.userMsgTokens)} · 模型回复 ${formatExact(brk.heuristic.assistantMsgTokens)}`,
    },
    {
      label: '思考推理',
      cls: 'seg-thinking',
      value: brk.thinkingTokens,
      detail: `按推理 Token 用量估算 ${formatExact(brk.heuristic.thinkingTokens)}`,
    },
  ];

  const total = rows.reduce((acc, r) => acc + Math.max(0, r.value), 0);

  $('breakdown-bar').innerHTML =
    total > 0
      ? rows
          .filter((r) => r.value > 0)
          .map((r) => {
            const share = (r.value / total) * 100;
            return `<div class="breakdown-seg ${r.cls}" style="width:${share.toFixed(2)}%" title="${escapeHtml(r.label)}: ${formatTokens(r.value)} (${share.toFixed(1)}%)"></div>`;
          })
          .join('')
      : '';

  $('breakdown-rows').innerHTML = rows
    .map((r) => {
      const share = total > 0 ? ((r.value / total) * 100).toFixed(1) : '0.0';
      return `
        <div class="kv-row" title="${escapeHtml(r.detail)}">
          <dt><span class="swatch ${r.cls}"></span>${escapeHtml(r.label)}</dt>
          <dd>${formatTokens(r.value)}<span class="kv-sub">${share}%</span></dd>
        </div>
      `;
    })
    .join('');
}

function renderHudPills(snap) {
  const { usage, stats, model, turns } = snap;
  const hitHtml =
    usage.cacheHitPercent !== null
      ? ` · 缓存 <span class="pill-accent">${escapeHtml(usage.cacheHitPercent)}%</span>`
      : '';
  $('hud-usage-text').innerHTML = `${escapeHtml(formatTokens(usage.totalTokens))}${hitHtml}`;
  const latestTurn = Array.isArray(turns) && turns.length > 0 ? turns[turns.length - 1] : null;
  let durPart = '';
  if (latestTurn) {
    if (latestTurn.inProgress) {
      durPart = ` · ${inProgressLabel(latestTurn)} ${formatDuration(getLiveElapsedMs(latestTurn))}`;
    } else if (latestTurn.durationMs > 0) {
      durPart = ` · 本轮 ${latestTurn.durationExact ? '' : '~'}${formatDuration(latestTurn.durationMs)}`;
    }
  }
  $('hud-stats-text').textContent = `${stats.turns} 轮 ${stats.steps} 步${durPart}`;
  $('hud-model-chip').textContent = model.displayName;
  $('hud-model-chip').title = `${model.id} · 窗口 ${formatTokens(model.contextWindow)}`;
}

function renderGitBranch({ branch, detached, branchFromLog, repos = [] }) {
  const pill = $('hud-git-pill');
  const text = $('hud-git-text');
  const multi = repos.length > 1;
  if (multi) {
    const counts = new Map();
    const labels = repos.map((repo) => {
      const n = (counts.get(repo.repoName) || 0) + 1;
      counts.set(repo.repoName, n);
      const name = n === 1 ? repo.repoName : repo.repoName + ' #' + n;
      return name + ':' + (repo.detached ? '@' : '') + repo.branch;
    });
    const title = labels.join('\n');
    if (pill.title === title && pill.classList.contains('multi')) return;
    pill.classList.remove('hidden');
    pill.classList.add('multi');
    pill.title = title;
    text.replaceChildren(...labels.map((label) => {
      const item = document.createElement('bdi');
      item.textContent = label;
      return item;
    }));
    return;
  }
  const label = detached ? '分离 HEAD' : branchFromLog ? '会话记录的 Git 分支' : '当前 Git 分支';
  const value = branch ? (detached ? '@' + branch : branch) : '';
  const title = value ? label + ' · ' + value : '';
  if (pill.title === title && text.textContent === value) return;
  pill.classList.remove('multi');
  pill.classList.toggle('hidden', !value);
  pill.title = title;
  text.textContent = value;
}

function renderOverview(snap) {
  const { occupancy: occ, model } = snap;
  const pctText = occ.contextWindow ? occ.percent.toFixed(1) + '%' : '—';

  // Header ring & meta
  $('header-pct').textContent = pctText;
  setRing($('header-ring-fill'), 6, occ.percent);
  setRing($('hero-ring-fill'), 8.5, occ.percent);

  $('model-pill').textContent = model.displayName;
  $('model-pill').title = `${model.id} · 默认窗口 ${formatTokens(model.detectedWindow)}`;
  $('source-pill').textContent = '本机 · ' + snap.conversationId.slice(0, 8);
  $('reset-conv-btn').classList.toggle(
    'hidden',
    !state.hostConvId || !state.selectedConvId || state.selectedConvId === state.hostConvId,
  );

  // Hero occupancy numbers
  $('occ-percent').textContent = pctText;
  $('occ-sub').textContent = occ.contextWindow
    ? '剩余 ' + formatTokens(occ.remainingTokens)
    : '窗口未知，可手动选择';
  $('occ-figures').textContent =
    formatTokens(occ.usedTokens) + ' / ' + (occ.contextWindow ? formatTokens(occ.contextWindow) : '—');
  $('occ-figures').title =
    formatExact(occ.usedTokens) + ' / ' + (occ.contextWindow ? formatExact(occ.contextWindow) : '—');
  // Window bar
  const fillEl = $('window-bar-fill');
  fillEl.style.width = `${Math.max(0.5, Math.min(100, occ.percent))}%`;
  fillEl.classList.remove('warn', 'danger');
  const sev = severityClass(occ.percent);
  if (sev) fillEl.classList.add(sev);

  const compEl = $('compaction-banner');
  compEl.classList.toggle('hidden', !occ.compactions.length);
  compEl.textContent =
    '已压缩 ' +
    occ.compactions.length +
    ' 次' +
    (occ.awaitingUsage ? ' · 等待更新，暂显示压缩前用量' : '');
  renderBreakdown(snap);
  renderHudPills(snap);
}

function renderUsage(snap) {
  const { usage, occupancy } = snap;
  const hitShort = usage.cacheHitPercent !== null ? ` · 命中 ${usage.cacheHitPercent}%` : '';
  $('usage-total').textContent = `${formatTokens(usage.totalTokens)}${hitShort}`;

  const hitText = usage.cacheHitPercent !== null ? `${usage.cacheHitPercent}%` : '—';
  const hitNum = usage.cacheHitPercent !== null ? Number(usage.cacheHitPercent) : 0;
  const badge = $('cache-hit-val');
  badge.textContent =
    occupancy.lastStepCacheHitPercent !== null && snap.stats.steps > 1
      ? `${hitText}（最近 ${occupancy.lastStepCacheHitPercent}%）`
      : hitText;
  badge.classList.toggle('low', hitNum < 20);

  $('cache-bar-read').style.width = `${Math.max(0, Math.min(100, hitNum))}%`;

  const rows = [
    { label: '未缓存输入', value: formatExact(usage.uncachedInputTokens) },
    { label: '缓存读取', value: formatExact(usage.cacheReadTokens) },
    { label: '累计输出', value: formatExact(usage.outputTokens) },
    { label: '其中推理输出', value: formatExact(usage.reasoningTokens) },
    { label: '累计总计', value: formatExact(usage.totalTokens) },
  ];
  $('usage-rows').innerHTML = rows
    .map((r) => `<div class="kv-row"><dt>${escapeHtml(r.label)}</dt><dd>${r.value}</dd></div>`)
    .join('');
}

function renderStats(snap) {
  const { stats } = snap;
  $('stats-counts').textContent = `${stats.turns} 轮 ${stats.steps} 步 · ${stats.toolCalls} 工具`;

  const rows = [
    { label: '工具调用', value: `${stats.toolCalls} 次` },
    { label: '各轮累计耗时', value: formatDuration(stats.elapsedMs) },
    { label: '非工具用时（估）', value: formatDuration(stats.llmMs) },
    { label: '工具阶段用时（估）', value: formatDuration(stats.toolMs) },
    { label: '均步输出', value: `${formatExact(stats.avgOutputTokens)} tok` },
  ];
  if (stats.subagentCalls > 0) {
    rows.push({ label: '子 Agent 调用', value: `${stats.subagentCalls} 次` });
  }

  $('stats-rows').innerHTML = rows
    .map(
      (r) =>
        `<div class="kv-row"><dt>${escapeHtml(r.label)}</dt><dd>${escapeHtml(r.value)}</dd></div>`,
    )
    .join('');

  if (stats.topTools && stats.topTools.length > 0) {
    $('tools-wrap').classList.remove('hidden');
    $('tools-chips').innerHTML = stats.topTools
      .map(
        (t) =>
          `<span class="chip">${escapeHtml(t.name)}<span class="chip-count">×${t.count}</span></span>`,
      )
      .join('');
  } else {
    $('tools-wrap').classList.add('hidden');
  }
}

function renderChart(snap) {
  const svg = $('growth-chart');
  const tooltip = $('chart-tooltip');
  const pts = (snap.timeline || []).filter((p) => p.promptTokens > 0);
  if (pts.length === 0) {
    $('chart-peak').textContent = '—';
    svg.innerHTML = '';
    return;
  }

  const maxVal = Math.max(...pts.map((p) => p.promptTokens), 1);
  $('chart-peak').textContent = `峰值 ${formatTokens(maxVal)}`;

  const W = 320;
  const H = 92;
  const padX = 8;
  const padTop = 10;
  const padBot = 8;
  const plotW = W - padX * 2;
  const plotH = H - padTop - padBot;

  const coords = pts.map((p, idx) => {
    const x = pts.length === 1 ? W / 2 : padX + (idx / (pts.length - 1)) * plotW;
    const y = padTop + plotH - (p.promptTokens / maxVal) * plotH;
    return { x, y, p, idx };
  });

  const lineD = coords
    .map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(' ');
  const areaD =
    coords.length > 1
      ? `${lineD} L${coords[coords.length - 1].x.toFixed(1)},${(H - padBot).toFixed(1)} L${coords[0].x.toFixed(1)},${(H - padBot).toFixed(1)} Z`
      : '';

  const midY = (padTop + plotH / 2).toFixed(1);
  const botY = (H - padBot).toFixed(1);

  const dots = coords
    .map((c) => {
      const cls = c.p.compacted ? 'chart-dot compacted' : 'chart-dot';
      const r = coords.length > 35 ? 2.2 : 3.1;
      return `<circle class="${cls}" cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${r}" data-idx="${c.idx}"/>`;
    })
    .join('');

  svg.innerHTML = `
    <line class="chart-grid" x1="${padX}" y1="${padTop}" x2="${W - padX}" y2="${padTop}"/>
    <line class="chart-grid" x1="${padX}" y1="${midY}" x2="${W - padX}" y2="${midY}"/>
    <line class="chart-grid" x1="${padX}" y1="${botY}" x2="${W - padX}" y2="${botY}"/>
    ${areaD ? `<path class="chart-area" d="${areaD}"/>` : ''}
    ${coords.length > 1 ? `<path class="chart-line" d="${lineD}"/>` : ''}
    ${dots}
  `;

  svg.onmousemove = (e) => {
    const target = e.target;
    if (!target || target.tagName !== 'circle') {
      tooltip.classList.add('hidden');
      return;
    }
    const idx = Number(target.dataset.idx);
    const item = pts[idx];
    if (!item) return;
    const hit = item.cacheHitPercent !== null ? `${item.cacheHitPercent}%` : '—';
    tooltip.textContent = `Step #${item.stepIndex} · Prompt ${formatTokens(item.promptTokens)} · 缓存 ${hit} · 输出 ${formatTokens(item.outputTokens)}`;
    tooltip.classList.remove('hidden');
  };
  svg.onmouseleave = () => tooltip.classList.add('hidden');
}

function renderConvSelect() {
  const sel = $('conv-select');
  const current = state.selectedConvId || state.hostConvId || '';
  const options =
    !current && state.conversations.length ? ['<option value="">请选择本机会话</option>'] : [];

  const hasCurrentInList = state.conversations.some((c) => c.id === current);
  if (current && !hasCurrentInList) {
    const label =
      current === state.hostConvId ? `当前会话 (${current.slice(0, 8)})` : current.slice(0, 8);
    options.push(`<option value="${escapeHtml(current)}">${escapeHtml(label)}</option>`);
  }

  for (const c of state.conversations) {
    const isHost = state.hostConvId && c.id === state.hostConvId;
    const prefix = isHost ? '● 当前 · ' : '';
    const label = `${prefix}${c.title || c.id.slice(0, 8)}`;
    options.push(`<option value="${escapeHtml(c.id)}">${escapeHtml(label)}</option>`);
  }

  if (options.length === 0) {
    options.push('<option value="">暂无本地对话</option>');
  }

  const html = options.join('');
  if (sel.innerHTML !== html) {
    sel.innerHTML = html;
  }
  if (current) sel.value = current;
}

function renderSnapshot(snap) {
  state.lastSnap = snap;
  if (Number.isFinite(snap?.serverNowMs)) {
    state.clockSkewMs = snap.serverNowMs - Date.now();
  }
  $('loading').classList.add('hidden');

  if (!snap.found || (snap.stats?.steps === 0 && snap.occupancy?.usedTokens === 0)) {
    $('content').classList.add('hidden');
    $('empty').classList.remove('hidden');
    $('model-meta').classList.add('hidden');
    $('header-pct').textContent = '—';
    setRing($('header-ring-fill'), 6, 0);

    const firstTurn =
      Array.isArray(snap.turns) && snap.turns.length > 0 ? snap.turns[snap.turns.length - 1] : null;
    const timerEl = $('empty-timer');
    if (snap.found && firstTurn && firstTurn.inProgress) {
      $('empty-title').textContent = `第 ${firstTurn.turnIndex} 轮响应中…`;
      timerEl.textContent = `已耗时 ${formatDuration(getLiveElapsedMs(firstTurn))}…`;
      timerEl.classList.remove('hidden');
      $('empty-desc').textContent = firstTurn.title
        ? `「${firstTurn.title}」——首步模型响应完成后将自动展示 Token 占用与构成明细。`
        : '首步模型响应完成后将自动展示 Token 占用与构成明细。';
    } else {
      timerEl.classList.add('hidden');
      $('empty-title').textContent = snap.found ? '等待模型响应…' : '暂无上下文数据';
      $('empty-desc').textContent =
        snap.reason || '当前对话还没有记录模型调用，产生回复后会自动刷新。';
    }
    syncLiveTicker(snap);
    return;
  }

  $('empty').classList.add('hidden');
  $('empty-timer').classList.add('hidden');
  $('content').classList.remove('hidden');
  $('model-meta').classList.remove('hidden');
  renderOverview(snap);
  renderUsage(snap);
  renderStats(snap);
  renderChart(snap);
  renderStepsTable(snap);
  syncLiveTicker(snap);
}

function accept(snap) {
  if (!snap) throw new Error('未收到面板数据');
  state.conversations = snap.conversations || [];
  if (snap.hostId) state.hostConvId = snap.hostId;
  else if (!state.selectedConvId && snap.conversationId) state.hostConvId = snap.conversationId;
  if (!snap.unchanged && state.lastSnap?.conversationId !== snap.conversationId) {
    state.expandedTurns.clear();
    state.showAllSteps = false;
  }
  if (!snap.found && !snap.unchanged) {
    state.controlsOpen = true;
    $('controls-drawer').classList.add('open');
    $('controls-toggle-btn').setAttribute('aria-expanded', 'true');
  }
  renderConvSelect();
  if (!snap.unchanged) {
    state.lastEtag = snap.etag || '';
    renderSnapshot(snap);
    trackGit(snap);
  }
  $('live-badge').classList.remove('stale');
  $('live-badge').title = '面板可见时，用量每 1.5 秒刷新，Git 分支每 5 秒刷新';
}

function disconnected(reason) {
  $('live-badge').classList.add('stale');
  $('live-badge').title = reason;
  if (!state.lastSnap?.found) renderSnapshot({ found: false, reason });
}
