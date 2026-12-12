const { App, applyHostStyleVariables } = McpApps;
const $ = (id) => document.getElementById(id);

const MODE_STORAGE_KEY = 'context-meter:mode';
const urlParams = new URLSearchParams(location.search);

function loadMode() {
  const q = urlParams.get('mode');
  if (q === 'compact' || q === 'detail') return q;
  try {
    const saved = localStorage.getItem(MODE_STORAGE_KEY);
    if (saved === 'compact' || saved === 'detail') return saved;
  } catch {
    // Isolated iframe may disallow localStorage.
  }
  return 'compact';
}

function saveMode(mode) {
  try {
    localStorage.setItem(MODE_STORAGE_KEY, mode);
  } catch {
    // Non-fatal.
  }
}

const state = {
  hostConvId: '',
  selectedConvId: '',
  windowOverride: 0,
  mode: loadMode(),
  detailTab: 'turns',
  expandedTurns: new Set(),
  controlsOpen: false,
  showAllSteps: false,
  lastEtag: '',
  lastSnap: null,

  clockSkewMs: 0,
  liveTickTimer: null,
  gitTarget: null,

  conversations: [],
  timer: null,
  inFlight: false,
  retry: false,
};

const POLL_MS = 1500;
const GIT_POLL_MS = 5000;
const app = new App({ name: 'Context Meter', version }, {});
const dark = matchMedia('(prefers-color-scheme: dark)');
function theme(ctx = {}) {
  const root = document.documentElement;
  root.dataset.theme = ctx.theme || (dark.matches ? 'dark' : 'light');
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.safeAreaInsets) {
    const { top, right, bottom, left } = ctx.safeAreaInsets;
    document.body.style.padding = [top, right, bottom, left].map((n) => (n || 0) + 'px').join(' ');
  }
}

async function poll(force = false) {
  clearTimeout(state.timer);
  if (state.inFlight) {
    state.retry = true;
    return;
  }
  if (!app.getHostCapabilities()?.serverTools) {
    disconnected('当前宿主仅支持快照，请重新调用查看最新数据。');
    return;
  }
  state.inFlight = true;
  const args = {
    // In follow mode the host supplies threadId for every call. Only pin a manual choice.
    ...(state.selectedConvId ? { conversationId: state.selectedConvId } : {}),
    windowOverride: state.windowOverride,
    etag: force ? '' : state.lastEtag,
  };
  try {
    const res = await app.callServerTool({ name: 'refresh_context_card', arguments: args });
    const snap = res._meta?.snapshot;
    if (!state.retry) accept(snap);
  } catch {
    disconnected('刷新失败，请检查本地服务后重试。');
  } finally {
    state.inFlight = false;
    if (state.retry) {
      state.retry = false;
      poll(true);
    } else scheduleNext();
  }
}

function scheduleNext() {
  clearTimeout(state.timer);
  if (!document.hidden) state.timer = setTimeout(() => poll(false), POLL_MS);
}

function scheduleGit(target) {
  if (target === state.gitTarget && !document.hidden && app.getHostCapabilities()?.serverTools) {
    target.timer = setTimeout(refreshGit, GIT_POLL_MS);
  }
}

async function refreshGit() {
  const target = state.gitTarget;
  if (!target || target.busy || document.hidden || !app.getHostCapabilities()?.serverTools) return;
  clearTimeout(target.timer);
  target.busy = true;
  try {
    const result = await app.callServerTool({
      name: 'refresh_git_branch',
      arguments: { conversationId: target.conversationId },
    });
    const git = result._meta?.git;
    // A previous panel selection may have finished its request after a switch.
    if (target === state.gitTarget && git?.conversationId === target.conversationId &&
        git.workspaceId === target.workspaceId) renderGitBranch(git);
  } catch {
    // A transient Git failure must not interrupt the usage poll.
  } finally {
    target.busy = false;
    scheduleGit(target);
  }
}

function trackGit(snap) {
  const { conversationId, workspaceId } = snap;
  const old = state.gitTarget;
  if (old && old.conversationId === conversationId && old.workspaceId === workspaceId) return;
  clearTimeout(old?.timer);
  state.gitTarget = null;
  renderGitBranch(snap);
  if (!workspaceId) return;
  state.gitTarget = { conversationId, workspaceId };
  if (snap.branch === undefined) refreshGit();
  else scheduleGit(state.gitTarget);
}

function connect(onInput) {
  theme();
  dark.addEventListener('change', () => theme(app.getHostContext()));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearTimeout(state.timer);
      clearTimeout(state.gitTarget?.timer);
    } else {
      poll(false);
      refreshGit();
    }
  });
  app.ontoolinput = ({ arguments: args }) => onInput(args);
  app.ontoolresult = (res) => {
    if (res._meta?.snapshot) {
      const snap = res._meta.snapshot;
      if (snap.hostId && snap.hostId === state.selectedConvId) state.selectedConvId = '';
      accept(snap);
    } else disconnected(res.structuredContent?.summary || '未收到面板数据。');
    scheduleNext();
  };
  app.onhostcontextchanged = (ctx) => theme({ ...app.getHostContext(), ...ctx });
  app
    .connect()
    .then(() => theme(app.getHostContext()))
    .catch(() => disconnected('请在 Codex 内打开 Context Meter。'));
}

const COLLAPSIBLE_IDS = ['sec-usage', 'sec-stats', 'sec-trend'];

function applyMode(mode, { persist = true } = {}) {
  state.mode = mode === 'detail' ? 'detail' : 'compact';
  document.documentElement.dataset.mode = state.mode;
  const isDetail = state.mode === 'detail';

  $('mode-compact-btn').classList.toggle('active', !isDetail);
  $('mode-compact-btn').setAttribute('aria-pressed', String(!isDetail));
  $('mode-detail-btn').classList.toggle('active', isDetail);
  $('mode-detail-btn').setAttribute('aria-pressed', String(isDetail));

  for (const id of COLLAPSIBLE_IDS) {
    const el = $(id);
    if (el) el.open = isDetail;
  }

  if (isDetail) {
    state.controlsOpen = true;
    $('controls-drawer').classList.add('open');
    $('controls-toggle-btn').setAttribute('aria-expanded', 'true');
  } else {
    state.controlsOpen = false;
    $('controls-drawer').classList.remove('open');
    $('controls-toggle-btn').setAttribute('aria-expanded', 'false');
  }

  if (persist) saveMode(state.mode);
}

$('mode-compact-btn').addEventListener('click', () => applyMode('compact'));
$('mode-detail-btn').addEventListener('click', () => applyMode('detail'));

$('controls-toggle-btn').addEventListener('click', () => {
  state.controlsOpen = !state.controlsOpen;
  $('controls-drawer').classList.toggle('open', state.controlsOpen);
  $('controls-toggle-btn').setAttribute('aria-expanded', String(state.controlsOpen));
});

document.querySelectorAll('[data-toggle-section]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = $(btn.dataset.toggleSection);
    if (!target) return;
    target.open = !target.open;
    if (target.open) target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
});

$('conv-select').addEventListener('change', (e) => {
  state.selectedConvId = e.target.value === state.hostConvId ? '' : e.target.value;
  state.lastEtag = '';
  state.showAllSteps = false;
  state.expandedTurns.clear();
  poll(true);
});

$('window-select').addEventListener('change', (e) => {
  state.windowOverride = Number(e.target.value) || 0;
  state.lastEtag = '';
  poll(true);
});

$('reset-conv-btn').addEventListener('click', () => {
  if (!state.hostConvId) return;
  state.selectedConvId = '';
  state.lastEtag = '';
  renderConvSelect();
  poll(true);
});

$('refresh-btn').addEventListener('click', () => {
  state.lastEtag = '';
  poll(true);
  refreshGit();
});

bindTurnControls();
applyMode(state.mode, { persist: false });
connect((args) => {
  state.selectedConvId = args?.conversationId || '';
  state.windowOverride = Number(args?.windowOverride) || 0;
  if (
    state.windowOverride &&
    !Array.from($('window-select').options).some((o) => +o.value === state.windowOverride)
  )
    $('window-select').add(new Option(formatExact(state.windowOverride), state.windowOverride));
  $('window-select').value = String(state.windowOverride);
});
