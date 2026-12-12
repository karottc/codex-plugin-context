const rate = (cached, input) =>
  input ? Math.min(cached === input ? 100 : 99.9, Math.round((1000 * cached) / input) / 10) : null;
export const count = (n) => (Number.isSafeInteger(n) && n > 0 ? n : 0);
const estimate = (text) => {
  if (typeof text !== 'string') return 0;
  const wide = text.match(/[\u3000-\u9fff]/g)?.length || 0;
  return Math.ceil((text.length - wide) / 3.8 + wide / 1.5);
};
const blank = () => ({ args: 0, results: 0, user: 0, assistant: 0, thinking: 0 });
const ranked = (map) =>
  Array.from(map, ([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
const inc = (m, k) => m.set(k, (m.get(k) || 0) + 1);

export class Meter {
  workspaceRoots = [];
  parts = blank();
  turns = [];
  timeline = [];
  tools = new Map();
  compactions = [];
  pending = [];
  calls = new Map();
  toolMs = 0;
  total = {};
  window = 0;
  model = 'Codex';
  used = 0;

  start(id, ms) {
    if (this.turn?.inProgress) this.finish({}, this.lastMs || ms);
    this.turn = {
      turnIndex: this.turns.length + 1,
      startMs: ms,
      inProgress: true,
      title: '',
      steps: 0,
      toolCalls: 0,
      promptTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      uncachedInputTokens: 0,
      deltaPrompt: 0,
    };
    this.turns.push(this.turn);
    this.turnId = id;
    this.hasUsageRecords = false;
    this.turnTools = new Map();
    this.basePrompt = this.timeline.at(-1)?.promptTokens || 0;
    this.pending = [];
    this.calls.clear();
  }

  finish(p, ms) {
    if (!this.turn?.inProgress) return;
    const t = this.turn;
    t.inProgress = false;
    t.durationExact = Number.isFinite(p.duration_ms);
    t.durationMs = t.durationExact ? count(p.duration_ms) : Math.max(0, ms - t.startMs);
  }

  ingest({ type, timestamp, payload: p }, threadId) {
    if (!p) return;
    const ms = Date.parse(timestamp) || 0;
    const event = type === 'event_msg' ? p.type : type;
    // Settings are a replacement, not an accumulation of past directories.
    // Never infer workspace roots from commands, messages or write permissions.
    let settings;
    if (type === 'session_meta' || type === 'turn_context') settings = p;
    if (type === 'event_msg' && event === 'thread_settings_applied' &&
        (!p.thread_id || p.thread_id === threadId)) settings = p.thread_settings;
    if (settings) {
      if (typeof settings.cwd === 'string' && settings.cwd && settings.cwd !== this.cwd) {
        this.cwd = settings.cwd;
        this.workspaceRoots = [];
      }
      if (Array.isArray(settings.runtime_workspace_roots)) {
        this.workspaceRoots = settings.runtime_workspace_roots;
      }
    }
    if (event === 'session_meta') {
      this.branch = typeof p.git?.branch === 'string' ? p.git.branch : '';
      return;
    }
    if (event === 'task_started') {
      this.window = count(p.model_context_window) || this.window;
      this.start(p.turn_id, ms);
    }
    if (event === 'turn_context') {
      if (p.model) this.model = p.model;
      if (!this.turn || (p.turn_id && p.turn_id !== this.turnId)) this.start(p.turn_id, ms);
    }
    if (event === 'compacted' || event === 'context_compacted') {
      if (!this.compacting) this.compactions.push({ step: this.timeline.length + 1 });
      this.compacting = true;
      this.parts = blank();
    }
    if (event === 'task_complete' || event === 'turn_aborted') this.finish(p, ms);
    if (event === 'response_item') this.item(p, ms);
    if (event === 'token_usage_record' && p.usage && count(p.thread_token_usage?.total_tokens)) {
      this.step(p.usage, p.thread_token_usage, ms);
      this.hasUsageRecords = true;
    }
    if (event === 'token_count' && p.info) {
      this.window = count(p.info.model_context_window) || this.window;
      // Legacy totals can omit compaction calls. Use only one source per turn.
      if (!this.hasUsageRecords) this.step(p.info.last_token_usage, p.info.total_token_usage, ms);
    }
    this.lastMs = ms;
  }

  item(p, ms) {
    if (p.type === 'message' && ['user', 'assistant'].includes(p.role)) {
      let text = (p.content || [])
        .map((c) => c.text || '')
        .join(' ')
        .trim();
      if (
        /^(# AGENTS.md instructions|<environment_context>|<permissions instructions>|<turn_aborted>)/.test(
          text,
        )
      )
        return;
      this.parts[p.role] += estimate(text);
      if (!this.turn) return;
      text = text.split('# My request:').at(-1).trim().replace(/\s+/g, ' ');
      if (p.role === 'user' && !this.turn.title) {
        this.turn.title = text.slice(0, 44);
        this.turn.searchKey = text.slice(0, 24);
        this.turn.userPreview = text.slice(0, 240);
      } else if (p.role === 'assistant' && (!p.phase || p.phase === 'final_answer')) {
        this.turn.replyPreview = text.slice(0, 240);
      }
    } else if (
      ['function_call', 'custom_tool_call', 'web_search_call', 'local_shell_call'].includes(p.type)
    ) {
      const name = String(p.name || p.type).slice(0, 100);
      this.pending.push(name);
      this.parts.args += estimate(p.arguments || p.input);
      inc(this.tools, name);
      if (p.call_id) this.calls.set(p.call_id, ms);
      if (this.turn) {
        this.turn.toolCalls++;
        inc(this.turnTools, name);
        this.turn.toolList = ranked(this.turnTools);
      }
    } else if (p.type?.endsWith('_call_output')) {
      this.parts.results += estimate(typeof p.output === 'string' ? p.output : JSON.stringify(p.output));
      const start = this.calls.get(p.call_id);
      if (start) {
        this.toolMs += Math.max(0, ms - Math.max(this.toolEnd || 0, start));
        this.toolEnd = ms;
        this.calls.delete(p.call_id);
      }
    }
  }

  step(last, total, ms) {
    if (!last || !total || !count(total.total_tokens)) return;
    // Recent versions log both a usage record and a token_count per response.
    if (this.total.total_tokens === total.total_tokens) return;
    if (!this.turn) this.start(null, ms);
    const t = this.turn;
    const input = count(last.input_tokens),
      output = count(last.output_tokens);
    const cached = Math.min(input, count(last.cached_input_tokens));
    // The first prompt already contains model instructions and tool definitions.
    // Keep that baseline when raw log text overestimates retained tool output.
    if (!this.timeline.length) {
      this.baseline = Math.max(0, input - this.parts.user - this.parts.results);
    }
    const prev = this.timeline.at(-1)?.promptTokens || 0;
    this.timeline.push({
      stepIndex: this.timeline.length + 1,
      promptTokens: input,
      outputTokens: output,
      tools: this.pending.splice(0),
      deltaPrompt: input - prev,
      cacheHitPercent: rate(cached, input),
      compacted: !!this.compacting,
    });
    this.compacting = false;
    this.total = total;
    this.used = count(last.total_tokens) || input + output;
    this.parts.thinking += count(last.reasoning_output_tokens);
    this.measured = { ...this.parts };
    t.steps++;
    t.promptTokens = input;
    t.deltaPrompt = input - this.basePrompt;
    t.outputTokens += output;
    t.cacheReadTokens += cached;
    t.uncachedInputTokens += input - cached;
    t.cacheHitPercent = rate(t.cacheReadTokens, t.cacheReadTokens + t.uncachedInputTokens);
  }

  snapshot(id, override = 0) {
    const now = Date.now(),
      limit = count(override) || this.window,
      used = this.used;
    const h = this.measured || blank();
    const budget = Math.max(0, used - (this.baseline || 0));
    const scale = Math.min(
      1,
      budget /
        Math.max(
          1,
          Object.values(h).reduce((a, b) => a + b, 0),
        ),
    );
    const [args, results, user, assistant, thinking] = [
      h.args,
      h.results,
      h.user,
      h.assistant,
      h.thinking,
    ].map((n) => Math.floor(n * scale));
    const input = count(this.total.input_tokens),
      cached = Math.min(input, count(this.total.cached_input_tokens));
    const turns = this.turns.map((t) =>
      t.inProgress ? { ...t, durationMs: Math.max(0, now - t.startMs) } : t,
    );
    const elapsedMs = turns.reduce((sum, t) => sum + t.durationMs, 0);
    const toolMs = Math.min(this.toolMs, elapsedMs);
    const topTools = ranked(this.tools);
    const steps = this.timeline.length;
    const output = count(this.total.output_tokens);
    return {
      found: true,
      conversationId: id,
      serverNowMs: now,
      branch: this.branch,
      model: {
        id: this.model,
        displayName: this.model,
        detectedWindow: this.window,
        contextWindow: limit,
      },
      occupancy: {
        contextWindow: limit,
        usedTokens: used,
        remainingTokens: Math.max(0, limit - used),
        percent: limit ? (used * 100) / limit : 0,
        lastStepCacheHitPercent: this.timeline.at(-1)?.cacheHitPercent ?? null,
        compactions: this.compactions,
        awaitingUsage: !!this.compacting,
      },
      breakdown: {
        systemTokens: used - args - results - user - assistant - thinking,
        toolsTokens: args + results,
        messageTokens: user + assistant,
        thinkingTokens: thinking,
        heuristic: {
          toolCallArgsTokens: args,
          toolResultTokens: results,
          userMsgTokens: user,
          assistantMsgTokens: assistant,
          thinkingTokens: thinking,
        },
      },
      usage: {
        totalTokens: count(this.total.total_tokens),
        uncachedInputTokens: input - cached,
        cacheReadTokens: cached,
        cacheHitPercent: rate(cached, input),
        outputTokens: output,
        reasoningTokens: count(this.total.reasoning_output_tokens),
      },
      stats: {
        turns: turns.length,
        steps,
        toolCalls: topTools.reduce((a, b) => a + b.count, 0),
        topTools: topTools.slice(0, 10),
        elapsedMs,
        toolMs,
        llmMs: elapsedMs - toolMs,
        avgOutputTokens: steps ? Math.round(output / steps) : 0,
      },
      turns,
      timeline: this.timeline,
    };
  }
}
