const DEFAULT_STEPS_SHOWN = 8;

function renderStepsTable(snap) {
  const isTurns = state.detailTab === 'turns';
  $('detail-turns-btn').classList.toggle('active', isTurns);
  $('detail-turns-btn').setAttribute('aria-pressed', String(isTurns));
  $('detail-steps-btn').classList.toggle('active', !isTurns);
  $('detail-steps-btn').setAttribute('aria-pressed', String(!isTurns));

  const toggleBtn = $('toggle-steps-btn');

  if (isTurns) {
    const list = [...(snap.turns || [])].reverse();
    if (list.length > DEFAULT_STEPS_SHOWN) {
      toggleBtn.classList.remove('hidden');
      toggleBtn.textContent = state.showAllSteps
        ? `收起（最近 ${DEFAULT_STEPS_SHOWN} 轮）`
        : `展开全部 ${list.length} 轮`;
    } else {
      toggleBtn.classList.add('hidden');
    }

    $('steps-thead').innerHTML = `
      <tr>
        <th class="col-main">轮次</th>
        <th class="num col-dur">耗时</th>
        <th class="num col-steps">步/工</th>
        <th class="num col-prompt">Prompt</th>
        <th class="num col-out">输出</th>
      </tr>
    `;

    const visible = state.showAllSteps ? list : list.slice(0, DEFAULT_STEPS_SHOWN);
    $('steps-tbody').innerHTML = visible
      .map((t) => {
        const isOpen = state.expandedTurns.has(t.turnIndex);
        let durText;
        let durCls = '';
        let durTip = '';
        if (t.inProgress) {
          durText = `${formatDuration(getLiveElapsedMs(t))}…`;
          durCls = 'dur-live';
          durTip = '本轮正在进行中';
        } else if (t.durationExact) {
          durText = formatDuration(t.durationMs);
          durTip = '实测端到端耗时（含最终回复生成）';
        } else if (t.durationMs > 0) {
          durText = `~${formatDuration(t.durationMs)}`;
          durCls = 'dur-est';
          durTip = '历史轮次估算耗时（不含最终文字流式输出时间）';
        } else {
          durText = '—';
          durCls = 'dur-est';
          durTip = '历史单步轮次（插件启用前未记录结束时间）';
        }
        const st = t.toolCalls > 0 ? `${t.steps}/${t.toolCalls}` : `${t.steps}`;
        const liveAttr = t.inProgress ? ` data-live-turn-dur="${t.turnIndex}"` : '';
        const rowHtml = `
          <tr class="turn-row${isOpen ? ' expanded' : ''}" data-turn-idx="${t.turnIndex}" title="点击展开本轮详情">
            <td>
              <span class="turn-caret">▸</span>第 ${t.turnIndex} 轮
              <span class="step-tools" title="${escapeHtml(t.title)}">${escapeHtml(t.title)}</span>
            </td>
            <td class="num ${durCls}"${liveAttr} title="${escapeHtml(durTip)}">${escapeHtml(durText)}</td>
            <td class="num">${escapeHtml(st)}</td>
            <td class="num">${formatTokens(t.promptTokens)}</td>
            <td class="num">${formatTokens(t.outputTokens)}</td>
          </tr>
        `;
        if (!isOpen) return rowHtml;

        const deltaStr =
          t.deltaPrompt === 0 ? '—' : `${t.deltaPrompt > 0 ? '+' : ''}${formatTokens(t.deltaPrompt)}`;
        const hitStr =
          t.cacheHitPercent !== null && t.cacheHitPercent !== undefined
            ? `${t.cacheHitPercent}%`
            : '—';
        const toolsHtml =
          Array.isArray(t.toolList) && t.toolList.length > 0
            ? `<div class="chips">${t.toolList.map((tl) => `<span class="chip">${escapeHtml(tl.name)}<span class="chip-count">×${tl.count}</span></span>`).join('')}</div>`
            : '';
        const replyHtml = t.replyPreview
          ? `<div><div class="td-label">回答摘要</div><div class="td-text muted">${escapeHtml(t.replyPreview)}</div></div>`
          : '';

        return (
          rowHtml +
          `
          <tr class="turn-detail-row">
            <td colspan="5">
              <div class="turn-detail-box">
                <div>
                  <div class="td-head">
                    <span class="td-label">提问内容</span>
                    <button type="button" class="td-copy-btn" data-copy-key="${escapeHtml(t.searchKey || t.title)}" title="复制关键词后在左侧对话按 Cmd+F 搜索即可定位">复制搜索词</button>
                  </div>
                  <div class="td-text">${escapeHtml(t.userPreview || t.title)}</div>
                </div>
                ${replyHtml}
                ${toolsHtml}
                <div class="td-metrics">
                  <div class="td-metric"><span>未缓存输入</span><span>${formatTokens(t.uncachedInputTokens || 0)}</span></div>
                  <div class="td-metric"><span>缓存读取</span><span>${formatTokens(t.cacheReadTokens || 0)}</span></div>
                  <div class="td-metric"><span>缓存命中</span><span>${escapeHtml(hitStr)}</span></div>
                  <div class="td-metric"><span>Prompt 增量</span><span>${escapeHtml(deltaStr)}</span></div>
                </div>
              </div>
            </td>
          </tr>
        `
        );
      })
      .join('');
    return;
  }

  const timeline = [...(snap.timeline || [])].reverse();
  if (timeline.length > DEFAULT_STEPS_SHOWN) {
    toggleBtn.classList.remove('hidden');
    toggleBtn.textContent = state.showAllSteps
      ? `收起（最近 ${DEFAULT_STEPS_SHOWN} 步）`
      : `展开全部 ${timeline.length} 步`;
  } else {
    toggleBtn.classList.add('hidden');
  }

  $('steps-thead').innerHTML = `
    <tr>
      <th class="col-main">#</th>
      <th class="num col-prompt">Prompt</th>
      <th class="num col-dur">+增量</th>
      <th class="num col-steps">缓存</th>
      <th class="num col-out">输出</th>
    </tr>
  `;

  const visible = state.showAllSteps ? timeline : timeline.slice(0, DEFAULT_STEPS_SHOWN);
  $('steps-tbody').innerHTML = visible
    .map((s) => {
      const delta = s.deltaPrompt;
      const deltaStr = delta === 0 ? '—' : `${delta > 0 ? '+' : ''}${formatTokens(delta)}`;
      const deltaCls = delta < 0 ? 'delta-neg' : 'delta-pos';
      const hitStr = s.cacheHitPercent !== null ? `${s.cacheHitPercent}%` : '—';
      const hitCls = s.cacheHitPercent !== null && Number(s.cacheHitPercent) >= 50 ? 'cache-good' : '';
      const toolsLabel = s.tools && s.tools.length > 0 ? s.tools.join(', ') : '';
      return `
        <tr>
          <td>
            #${s.stepIndex}${s.compacted ? ' ⚡' : ''}
            ${toolsLabel ? `<span class="step-tools" title="${escapeHtml(toolsLabel)}">${escapeHtml(toolsLabel)}</span>` : ''}
          </td>
          <td class="num">${formatTokens(s.promptTokens)}</td>
          <td class="num ${deltaCls}">${deltaStr}</td>
          <td class="num ${hitCls}">${hitStr}</td>
          <td class="num">${formatTokens(s.outputTokens)}</td>
        </tr>
      `;
    })
    .join('');
}

async function copyText(text) {
  if (!text) return false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below.
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function bindTurnControls() {
  $('steps-tbody').addEventListener('click', async (e) => {
    const copyBtn = e.target.closest?.('.td-copy-btn');
    if (copyBtn) {
      e.stopPropagation();
      const key = copyBtn.dataset.copyKey || '';
      const ok = await copyText(key);
      if (ok) {
        copyBtn.textContent = '已复制 · Cmd+F';
        copyBtn.classList.add('copied');
        setTimeout(() => {
          copyBtn.textContent = '复制搜索词';
          copyBtn.classList.remove('copied');
        }, 1600);
      }
      return;
    }

    const row = e.target.closest?.('tr.turn-row');
    if (!row) return;
    const idx = Number(row.dataset.turnIdx);
    if (!Number.isFinite(idx)) return;
    if (state.expandedTurns.has(idx)) {
      state.expandedTurns.delete(idx);
    } else {
      state.expandedTurns.add(idx);
    }
    if (state.lastSnap) renderStepsTable(state.lastSnap);
  });

  $('detail-turns-btn').addEventListener('click', () => {
    state.detailTab = 'turns';
    state.showAllSteps = false;
    if (state.lastSnap) renderStepsTable(state.lastSnap);
  });

  $('detail-steps-btn').addEventListener('click', () => {
    state.detailTab = 'steps';
    state.showAllSteps = false;
    if (state.lastSnap) renderStepsTable(state.lastSnap);
  });

  $('toggle-steps-btn').addEventListener('click', () => {
    state.showAllSteps = !state.showAllSteps;
    if (state.lastSnap) renderStepsTable(state.lastSnap);
  });
}
