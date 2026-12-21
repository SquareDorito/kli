import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { EventEmitter } from 'node:events';

const execFileAsync = promisify(execFile);
const AGY_DATA_DIR = path.join(os.homedir(), '.gemini', 'antigravity-cli');
const AGY_SUMMARIES_DB = path.join(AGY_DATA_DIR, 'conversation_summaries.db');
const AGY_BRAIN_DIR = path.join(AGY_DATA_DIR, 'brain');

function inferContextWindowTokens(modelName) {
  const m = String(modelName || '').toLowerCase();
  if (m.includes('gemini')) return 1_000_000;
  if (m.includes('claude')) return 200_000;
  if (m.includes('gpt-5') || m.includes('o3') || m.includes('o4')) return 200_000;
  return 200_000;
}

async function readLatestTranscriptContext(conversationId) {
  const transcriptPath = path.join(
    AGY_BRAIN_DIR,
    conversationId,
    '.system_generated',
    'logs',
    'transcript.jsonl'
  );
  let handle = null;
  try {
    const st = await fs.promises.stat(transcriptPath);
    if (!st.isFile() || st.size === 0) return null;
    const readSize = Math.min(st.size, 96 * 1024);
    const offset = Math.max(0, st.size - readSize);
    handle = await fs.promises.open(transcriptPath, 'r');
    const buf = Buffer.alloc(readSize);
    const { bytesRead } = await handle.read(buf, 0, readSize, offset);
    const text = buf.subarray(0, bytesRead).toString('utf-8');
    const lines = text.split('\n');
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i].trim();
      if (!line || !line.startsWith('{') || !line.includes('input_tokens')) continue;
      try {
        const entry = JSON.parse(line);
        if (entry.type !== 'PLANNER_RESPONSE' && entry.type !== 'CHECKPOINT') continue;
        const inputTok = Number(entry.input_tokens || 0);
        const cacheTok = Number(entry.cache_read_tokens || 0);
        const outputTok = Number(entry.output_tokens || 0);
        const total = inputTok + cacheTok + outputTok;
        if (total > 0) {
          return {
            contextTokens: total,
            model: entry.model || null,
            conversationId,
            mtimeMs: st.mtimeMs,
          };
        }
      } catch {
        // partial first line or malformed json
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    if (handle) {
      await handle.close().catch(() => {});
    }
  }
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const USAGE_FILE = path.join(DATA_DIR, 'usage.json');

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const EVENT_BUCKET_MS = 5 * 60 * 1000; // 5-minute rollup buckets (max ~2,016 entries/week)

function compactEvents(rawEvents, now = Date.now()) {
  if (!Array.isArray(rawEvents) || rawEvents.length === 0) return [];
  const cutoff = now - ONE_WEEK_MS;
  const byBucket = new Map();
  for (const ev of rawEvents) {
    if (!ev || typeof ev.ts !== 'number' || ev.ts < cutoff) continue;
    const tok = Number(ev.tokens || 0);
    if (!Number.isFinite(tok) || tok <= 0) continue;
    const bucketTs = Math.floor(ev.ts / EVENT_BUCKET_MS) * EVENT_BUCKET_MS;
    byBucket.set(bucketTs, (byBucket.get(bucketTs) || 0) + tok);
  }
  return Array.from(byBucket.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([ts, tokens]) => ({ ts, tokens }));
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function stripAnsi(text) {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*\x07/g, '');
}

const DEFAULT_CONFIG = {
  autocompactEnabled: true,
  autocompactThresholdPct: 80,
  autocompactCooldownSec: 120,
  codexAutocompactEnabled: true,
  codexAutocompactThresholdPct: 80,
};

// Internal fallback baselines used only until real /usage or status output is parsed
const FALLBACK_CONTEXT_WINDOW = 200000;
const FALLBACK_FIVE_HOUR_TOKENS = 2500000;
const FALLBACK_DAILY_TOKENS = 8000000;
const FALLBACK_WEEKLY_TOKENS = 40000000;

function loadState() {
  ensureDataDir();
  if (!fs.existsSync(USAGE_FILE)) {
    return {
      config: { ...DEFAULT_CONFIG },
      events: [],
      parsedQuotas: {
        fiveHourPct: null,
        fiveHourResetText: null,
        dailyPct: null,
        dailyResetText: null,
        weeklyPct: null,
        weeklyResetText: null,
        updatedAt: 0,
      },
      sessions: {},
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf-8'));
    const rawSessions = parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {};
    for (const key of Object.keys(rawSessions)) {
      if (rawSessions[key]?.status === 'green') {
        rawSessions[key].status = 'grey';
      }
    }
    const loadedQuotas = {
      fiveHourPct: null,
      fiveHourResetText: null,
      dailyPct: null,
      dailyResetText: null,
      weeklyPct: null,
      weeklyResetText: null,
      updatedAt: 0,
      ...(parsed.parsedQuotas || {}),
    };
    const validResetRe =
      /^(?:(?:\d+\s*[dhm]\s*){1,3}|\d{1,2}:\d{2}\s*(?:am|pm)?|(?:mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:,?\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?)$/i;
    for (const [pctKey, resetKey] of [
      ['fiveHourPct', 'fiveHourResetText'],
      ['dailyPct', 'dailyResetText'],
      ['weeklyPct', 'weeklyResetText'],
    ]) {
      if (loadedQuotas[resetKey] && !validResetRe.test(String(loadedQuotas[resetKey]).trim())) {
        loadedQuotas[pctKey] = null;
        loadedQuotas[resetKey] = null;
      }
    }
    const rawEvents = Array.isArray(parsed.events) ? parsed.events : [];
    const compactedEvents = compactEvents(rawEvents);
    return {
      config: { ...DEFAULT_CONFIG, ...(parsed.config || {}) },
      events: compactedEvents,
      parsedQuotas: loadedQuotas,
      sessions: rawSessions,
      _needsCompactionSave: rawEvents.length !== compactedEvents.length,
    };
  } catch {
    return {
      config: { ...DEFAULT_CONFIG },
      events: [],
      parsedQuotas: {
        fiveHourPct: null,
        fiveHourResetText: null,
        dailyPct: null,
        dailyResetText: null,
        weeklyPct: null,
        weeklyResetText: null,
        updatedAt: 0,
      },
      sessions: {},
    };
  }
}

class UsageTracker extends EventEmitter {
  constructor() {
    super();
    const loaded = loadState();
    const needsSave = Boolean(loaded._needsCompactionSave);
    delete loaded._needsCompactionSave;
    this.state = loaded;
    this._recentBuffers = new Map(); // tmuxName -> rolling stripped output for multi-line /usage parsing
    this._idleTimers = new Map(); // tmuxName -> timer to mark turn completed (blue)
    this._saveTimer = null;
    this._saveInFlight = false;
    this._saveDirty = false;
    this._emitTimer = null;
    this._pendingEmitSession = null;
    if (needsSave) {
      this._scheduleSave();
    }
  }

  _scheduleSave() {
    this._saveDirty = true;
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this._flushSave();
    }, 2500);
  }

  async _flushSave() {
    if (this._saveInFlight || !this._saveDirty) return;
    this._saveInFlight = true;
    this._saveDirty = false;
    try {
      ensureDataDir();
      const cutoff = Date.now() - ONE_WEEK_MS;
      if (this.state.events.length > 0 && this.state.events[0].ts < cutoff) {
        this.state.events = this.state.events.filter((e) => e.ts >= cutoff);
      }
      const tmpFile = `${USAGE_FILE}.tmp`;
      const payload = JSON.stringify(this.state);
      await fs.promises.writeFile(tmpFile, payload, 'utf-8');
      await fs.promises.rename(tmpFile, USAGE_FILE);
    } catch {
      // ignore disk write issues
    } finally {
      this._saveInFlight = false;
      if (this._saveDirty) {
        this._scheduleSave();
      }
    }
  }

  _recordTokenEvent(tokens, now = Date.now()) {
    if (!Number.isFinite(tokens) || tokens <= 0) return;
    const bucketTs = Math.floor(now / EVENT_BUCKET_MS) * EVENT_BUCKET_MS;
    const events = this.state.events;
    const last = events.length > 0 ? events[events.length - 1] : null;
    if (last && last.ts === bucketTs) {
      last.tokens += tokens;
    } else {
      events.push({ ts: bucketTs, tokens });
    }
  }

  _emitUpdateThrottled(tmuxName = null) {
    this._pendingEmitSession = tmuxName || this._pendingEmitSession;
    if (this._emitTimer) return;
    this._emitTimer = setTimeout(() => {
      this._emitTimer = null;
      const target = this._pendingEmitSession;
      this._pendingEmitSession = null;
      this.emit('update', this.getSnapshot(target));
    }, 500);
  }

  removeSession(tmuxName) {
    if (!tmuxName) return;
    const timer = this._idleTimers.get(tmuxName);
    if (timer) {
      clearTimeout(timer);
      this._idleTimers.delete(tmuxName);
    }
    this._recentBuffers.delete(tmuxName);
    if (this.state.sessions[tmuxName]) {
      delete this.state.sessions[tmuxName];
      this._scheduleSave();
    }
  }

  pruneSessions(liveTmuxNames) {
    if (!liveTmuxNames) return 0;
    const liveSet = liveTmuxNames instanceof Set ? liveTmuxNames : new Set(liveTmuxNames);
    const now = Date.now();
    let pruned = 0;

    for (const [name, timer] of this._idleTimers.entries()) {
      if (!liveSet.has(name)) {
        clearTimeout(timer);
        this._idleTimers.delete(name);
      }
    }
    for (const name of this._recentBuffers.keys()) {
      if (!liveSet.has(name)) {
        this._recentBuffers.delete(name);
      }
    }

    for (const [name, stats] of Object.entries(this.state.sessions)) {
      if (liveSet.has(name)) {
        stats.lastSeenAt = now;
        continue;
      }
      const lastSeen = stats.lastSeenAt || stats.lastHookAt || stats.lastRedAt || stats.lastCompactAt || 0;
      // Drop dead sessions immediately if they have no recent activity (older than 24h or never stamped)
      if (!lastSeen || now - lastSeen > ONE_DAY_MS) {
        delete this.state.sessions[name];
        pruned += 1;
      }
    }

    if (pruned > 0) {
      this._scheduleSave();
    }
    return pruned;
  }

  _ensureSession(tmuxName) {
    if (!this.state.sessions[tmuxName]) {
      this.state.sessions[tmuxName] = {
        contextTokens: 0,
        contextWindowTokens: FALLBACK_CONTEXT_WINDOW,
        contextPct: 0,
        totalTokens: 0,
        costUsd: 0,
        model: null,
        mode: null,
        compactions: 0,
        lastCompactAt: 0,
        status: 'grey',
        hasBg: false,
        lastRedAt: 0,
        lastHookAt: 0,
        source: 'estimated',
      };
    }
    return this.state.sessions[tmuxName];
  }

  getConfig() {
    return { ...this.state.config };
  }

  updateConfig(patch) {
    const next = { ...this.state.config };
    if (typeof patch.autocompactEnabled === 'boolean') {
      next.autocompactEnabled = patch.autocompactEnabled;
    }
    if (typeof patch.autocompactThresholdPct === 'number') {
      next.autocompactThresholdPct = Math.min(
        95,
        Math.max(20, Math.round(patch.autocompactThresholdPct))
      );
    }
    if (typeof patch.codexAutocompactEnabled === 'boolean') {
      next.codexAutocompactEnabled = patch.codexAutocompactEnabled;
    }
    if (typeof patch.codexAutocompactThresholdPct === 'number') {
      next.codexAutocompactThresholdPct = Math.min(
        99,
        Math.max(10, Math.round(patch.codexAutocompactThresholdPct))
      );
    }
    this.state.config = next;
    this._scheduleSave();
    this.emit('update', this.getSnapshot());
    return this.getConfig();
  }

  /**
   * Parses live agy CLI output & /usage tables to automatically deduce
   * context window %, 5-hour quota %, and daily/weekly quota %.
   */
  updateCodexUsage(tmuxName, usage) {
    const sess = this._ensureSession(tmuxName);
    const prev = sess.codexUsage;
    const same =
      prev &&
      prev.context === usage.context &&
      prev.contextTokens === usage.contextTokens &&
      prev.contextWindowTokens === usage.contextWindowTokens &&
      prev.totalTokens === usage.totalTokens &&
      prev.fiveHour === usage.fiveHour &&
      prev.weekly === usage.weekly;
    if (same) return;
    sess.codexUsage = { ...usage, updatedAt: Date.now() };
    if (Number.isFinite(usage.context)) sess.contextPct = usage.context;
    if (Number.isFinite(usage.contextTokens)) sess.contextTokens = usage.contextTokens;
    if (Number.isFinite(usage.contextWindowTokens)) {
      sess.contextWindowTokens = usage.contextWindowTokens;
    }
    if (Number.isFinite(usage.totalTokens)) sess.totalTokens = usage.totalTokens;
    this._scheduleSave();
    this._emitUpdateThrottled(tmuxName);
  }

  ingestTerminalChunk(tmuxName, rawChunk, direction = 'output', options = {}) {
    if (!tmuxName || !rawChunk) return;
    const isAttachBurst = Boolean(options?.ignoreAttachBurst);
    const clean = stripAnsi(rawChunk);
    if (!clean.trim()) return;

    const sess = this._ensureSession(tmuxName);
    const cfg = this.state.config;
    let changed = false;

    // Maintain a 2.5KB rolling window for multi-line /usage output (output only)
    const prevBuf = this._recentBuffers.get(tmuxName) || '';
    const rolling = direction === 'output' ? (prevBuf + clean).slice(-2500) : prevBuf;
    if (direction === 'output') {
      this._recentBuffers.set(tmuxName, rolling);
    }

    // 1. Deduce Context % from status lines or /usage
    const ctxPctMatch = clean.match(
      /(?:context(?:\s+window)?|ctx)\s*[:=\-]?\s*(\d{1,3}(?:\.\d+)?)\s*%|(\d{1,3}(?:\.\d+)?)\s*%\s*(?:context|ctx|of context|used)/i
    );
    if (ctxPctMatch) {
      const pct = parseFloat(ctxPctMatch[1] || ctxPctMatch[2]);
      if (!Number.isNaN(pct) && pct >= 0 && pct <= 100) {
        sess.contextPct = Math.round(pct * 10) / 10;
        const win = sess.contextWindowTokens || FALLBACK_CONTEXT_WINDOW;
        sess.contextTokens = Math.round((pct / 100) * win);
        sess.source = 'parsed';
        changed = true;
      }
    }

    // 2. Deduce Context used / max tokens (e.g. "45.2k / 200k tokens" or "120k / 1M")
    const fracMatch = clean.match(
      /(\d+(?:\.\d+)?)\s*([kKmM])?\s*\/\s*(\d+(?:\.\d+)?)\s*([kKmM])?\s*(?:tokens?|tok|ctx)/i
    );
    if (fracMatch) {
      const mult = (u) =>
        u && u.toLowerCase() === 'm' ? 1_000_000 : u && u.toLowerCase() === 'k' ? 1_000 : 1;
      const used = Math.round(parseFloat(fracMatch[1]) * mult(fracMatch[2]));
      const max = Math.round(parseFloat(fracMatch[3]) * mult(fracMatch[4]));
      if (max > 0 && used >= 0) {
        sess.contextTokens = used;
        sess.contextWindowTokens = max;
        sess.contextPct = Math.min(100, Math.round((used / max) * 1000) / 10);
        sess.source = 'parsed';
        changed = true;
      }
    }

    // 3-4b. Deduce 5-hour / Daily / Weekly quotas strictly from /usage output
    const RESET_TIME_RE =
      /resets?\s+(?:in\s+|at\s+)?((?:\d+\s*[dhm](?:\s+|$)){1,3}|\d{1,2}:\d{2}\s*(?:am|pm)?|(?:mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:,?\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?)/i;

    if (direction === 'output') {
      // 3. Deduce 5-hour / session quota from /usage output
      const fiveHrMatch = rolling.match(
        /(?:5[\s-]*h(?:our|r)?|current\s+session|session\s+limit)[^\n]{0,60}?(\d{1,3}(?:\.\d+)?)\s*%\s*(used|remaining|left)/i
      );
      if (fiveHrMatch) {
        let pct = parseFloat(fiveHrMatch[1]);
        if (!Number.isNaN(pct) && pct >= 0 && pct <= 100) {
          if (/remaining|left/i.test(fiveHrMatch[2])) pct = Math.max(0, 100 - pct);
          const tail = rolling.slice(rolling.lastIndexOf(fiveHrMatch[0]), rolling.lastIndexOf(fiveHrMatch[0]) + 140);
          const resetMatch = tail.match(RESET_TIME_RE);
          this.state.parsedQuotas.fiveHourPct = Math.round(pct * 10) / 10;
          if (resetMatch) this.state.parsedQuotas.fiveHourResetText = resetMatch[1].trim();
          this.state.parsedQuotas.updatedAt = Date.now();
          changed = true;
        }
      }

      // 4. Deduce Daily / 24h quota from /usage output
      const dailyMatch = rolling.match(
        /(?:daily|24[\s-]*h(?:our|r)?)[^\n]{0,60}?(\d{1,3}(?:\.\d+)?)\s*%\s*(used|remaining|left)/i
      );
      if (dailyMatch) {
        let pct = parseFloat(dailyMatch[1]);
        if (!Number.isNaN(pct) && pct >= 0 && pct <= 100) {
          if (/remaining|left/i.test(dailyMatch[2])) pct = Math.max(0, 100 - pct);
          const tail = rolling.slice(rolling.lastIndexOf(dailyMatch[0]), rolling.lastIndexOf(dailyMatch[0]) + 140);
          const resetMatch = tail.match(RESET_TIME_RE);
          this.state.parsedQuotas.dailyPct = Math.round(pct * 10) / 10;
          if (resetMatch) this.state.parsedQuotas.dailyResetText = resetMatch[1].trim();
          this.state.parsedQuotas.updatedAt = Date.now();
          changed = true;
        }
      }

      // 4b. Deduce Weekly / 7d quota from /usage output
      const weeklyMatch = rolling.match(
        /(?:weekly|7[\s-]*d(?:ay|ays)?|all\s+models)[^\n]{0,60}?(\d{1,3}(?:\.\d+)?)\s*%\s*(used|remaining|left)/i
      );
      if (weeklyMatch) {
        let pct = parseFloat(weeklyMatch[1]);
        if (!Number.isNaN(pct) && pct >= 0 && pct <= 100) {
          if (/remaining|left/i.test(weeklyMatch[2])) pct = Math.max(0, 100 - pct);
          const tail = rolling.slice(rolling.lastIndexOf(weeklyMatch[0]), rolling.lastIndexOf(weeklyMatch[0]) + 140);
          const resetMatch = tail.match(RESET_TIME_RE);
          this.state.parsedQuotas.weeklyPct = Math.round(pct * 10) / 10;
          if (resetMatch) this.state.parsedQuotas.weeklyResetText = resetMatch[1].trim();
          this.state.parsedQuotas.updatedAt = Date.now();
          changed = true;
        }
      }
    }

    // 5. Detect model name hints
    const modelMatch = clean.match(
      /\b(gemini-[a-z0-9.-]+|claude-[a-z0-9.-]+|Gemini\s+\d+(?:\.\d+)?\s+[A-Za-z]+|Claude\s+[A-Za-z]+\s+\d+(?:\.\d+)?)\b/i
    );
    if (modelMatch && modelMatch[1]) {
      sess.model = modelMatch[1].trim();
      sess.contextWindowTokens = inferContextWindowTokens(sess.model);
      changed = true;
    }

    // 6. Detect cost hints like "$0.14"
    const costMatch = clean.match(/\$(\d+\.\d{2,4})/);
    if (costMatch) {
      const parsedCost = parseFloat(costMatch[1]);
      if (!Number.isNaN(parsedCost) && parsedCost < 1000) {
        sess.costUsd = parsedCost;
        changed = true;
      }
    }

    // 7. Detect compaction confirmation (including agy's "context 104.7k → ~18.3k" line)
    const compactDetail = clean.match(
      /context\s+(\d+(?:\.\d+)?)\s*([kKmM])?\s*(?:→|->)\s*~?(\d+(?:\.\d+)?)\s*([kKmM])?/i
    );
    if (compactDetail) {
      const mult = (u) =>
        u && u.toLowerCase() === 'm' ? 1_000_000 : u && u.toLowerCase() === 'k' ? 1_000 : 1;
      const afterTok = Math.round(parseFloat(compactDetail[3]) * mult(compactDetail[4]));
      if (Number.isFinite(afterTok) && afterTok > 0) {
        const win = sess.contextWindowTokens || inferContextWindowTokens(sess.model);
        sess.contextWindowTokens = win;
        sess.contextTokens = afterTok;
        sess.contextPct = Math.min(100, Math.round((afterTok / win) * 1000) / 10);
        sess.source = 'parsed';
        sess.compactions += 1;
        sess.lastCompactAt = Date.now();
        changed = true;
      }
    } else if (/(?:conversation compacted|context compacted)/i.test(clean)) {
      const win = sess.contextWindowTokens || FALLBACK_CONTEXT_WINDOW;
      sess.contextTokens = Math.round(sess.contextTokens * 0.22);
      sess.contextPct = Math.min(100, Math.round((sess.contextTokens / win) * 1000) / 10);
      sess.compactions += 1;
      sess.lastCompactAt = Date.now();
      changed = true;
    }

    // 8. Lightweight token accounting (~4 chars per token) — skip initial tmux attach-session screen repaint
    const approxTokens = isAttachBurst ? 0 : Math.max(0, Math.floor(clean.length / 4));
    if (approxTokens >= 6) {
      const weight = direction === 'input' ? 1.2 : 0.85;
      const delta = Math.round(approxTokens * weight);
      sess.totalTokens += delta;
      if (sess.source !== 'parsed') {
        const win = sess.contextWindowTokens || FALLBACK_CONTEXT_WINDOW;
        sess.contextTokens = Math.min(win, sess.contextTokens + delta);
        sess.contextPct = Math.min(100, Math.round((sess.contextTokens / win) * 1000) / 10);
      }
      this._recordTokenEvent(delta);
      changed = true;
    }

    const now = Date.now();
    if (direction === 'input' && !/^\x1b/.test(rawChunk)) {
      sess.lastInputAt = now;
    }

    if (changed) {
      this._scheduleSave();
      this._emitUpdateThrottled(tmuxName);

      if (
        cfg.autocompactEnabled &&
        sess.source === 'parsed' &&
        sess.status !== 'green' &&
        sess.contextPct >= cfg.autocompactThresholdPct &&
        now - (sess.lastInputAt || 0) > 15_000 &&
        now - (sess.lastCompactAt || 0) > cfg.autocompactCooldownSec * 1000
      ) {
        sess.lastCompactAt = now;
        this.emit('autocompact-trigger', {
          tmuxName,
          contextPct: sess.contextPct,
          thresholdPct: cfg.autocompactThresholdPct,
        });
      }
    }

    // 9. Worker status tracking: red (action required / failure) > blue (turn completed) > green (working) > grey (idle/acknowledged)
    if (direction === 'input') {
      // Ignore terminal mouse clicks, focus-in/out events, and escape sequences so clicking into the terminal doesn't flash green
      const isControlOrMouse = /^\x1b/.test(rawChunk);
      const isSubmit = rawChunk.includes('\r') || rawChunk.includes('\n');
      const shouldActivate =
        !isControlOrMouse && (isSubmit || sess.status === 'red');

      if (shouldActivate) {
        if (this._idleTimers.has(tmuxName)) {
          clearTimeout(this._idleTimers.get(tmuxName));
          this._idleTimers.delete(tmuxName);
        }
        if (sess.status !== 'green' || sess.lastRedAt) {
          sess.status = 'green';
          sess.lastRedAt = 0;
          this._scheduleSave();
          this.emit('update', this.getSnapshot(tmuxName));
        }
      } else if (!isControlOrMouse && sess.status === 'blue') {
        // Typing into a completed (blue) worker acknowledges it immediately
        sess.status = sess.hasBg ? 'bg' : 'grey';
        this._scheduleSave();
        this.emit('update', this.getSnapshot(tmuxName));
      }
    } else if (direction === 'output' && !isAttachBurst) {
      const approvalMatch = clean.match(
        /(?:^|\n)\s*(?:[❯>●│┃]?\s*)?(?:\[y\/N\]|\[Y\/n\]|\(y\/n\)|Allow\s+(?:once|always)|Press Enter to continue|Waiting for (?:user|approval)|Enter to submit|Space to select|↑\/↓ to (?:navigate|select))/i
      );
      const failureMatch = clean.match(
        /(?:^|\n)\s*(?:\[agy exited —|FATAL:|UnhandledRejection:)/i
      );
      const redMatch = approvalMatch || failureMatch;

      if (redMatch) {
        if (this._idleTimers.has(tmuxName)) {
          clearTimeout(this._idleTimers.get(tmuxName));
          this._idleTimers.delete(tmuxName);
        }
        sess.status = 'red';
        sess.lastRedAt = now;
        this._scheduleSave();
        this.emit('update', this.getSnapshot(tmuxName));

        const lastAttention = this._lastAttentionAt?.get(tmuxName) || 0;
        if (now - lastAttention > 15000) {
          if (!this._lastAttentionAt) this._lastAttentionAt = new Map();
          this._lastAttentionAt.set(tmuxName, now);
          this.emit('session-attention', {
            tmuxName,
            kind: approvalMatch ? 'approval' : 'failure',
            snippet: redMatch[0],
            ts: now,
          });
        }
      } else if (now - (sess.lastRedAt || 0) > 1500) {
        const compactLen = clean.replace(/\s+/g, '').length;
        const hasIdlePrompt = /\?\s+for\s+shortcuts/i.test(clean);
        const hasLiveWorkingHint =
          !hasIdlePrompt &&
          /(?:esc\s+to\s+(?:cancel|interrupt)|[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⢿⣻⣽⣾⣷⣯⣟⡿])/i.test(clean);

        // When already green, keep the idle timer alive on output bursts;
        // when idle (grey/blue/bg), ONLY transition to green on an explicit live working indicator
        // (never on generic redraw/scroll bursts or static "Thought for" scrollback text).
        const shouldStartWork =
          sess.status === 'green' ? compactLen >= 4 : hasLiveWorkingHint;

        if (shouldStartWork) {
          if (sess.status !== 'green') {
            sess.status = 'green';
            this._scheduleSave();
            this.emit('update', this.getSnapshot(tmuxName));
          }
          if (this._idleTimers.has(tmuxName)) {
            clearTimeout(this._idleTimers.get(tmuxName));
            this._idleTimers.delete(tmuxName);
          }
          // When agy hooks are actively driving this session, let the Stop hook flip green -> blue
          // instead of a short PTY silence timeout during LLM thinking pauses.
          const hooksActive = now - (sess.lastHookAt || 0) < 120000;
          if (!hooksActive) {
            const timer = setTimeout(() => {
              this._idleTimers.delete(tmuxName);
              const cur = this.state.sessions[tmuxName];
              if (cur && cur.status === 'green') {
                cur.status = 'blue';
                this._scheduleSave();
                this.emit('update', this.getSnapshot(tmuxName));
              }
            }, 15000);
            this._idleTimers.set(tmuxName, timer);
          }
        }
      }
    }
  }

  acknowledgeSession(tmuxName) {
    const sess = this._ensureSession(tmuxName);
    if (sess.status === 'blue') {
      sess.status = sess.hasBg ? 'bg' : 'grey';
      this._scheduleSave();
      const snap = this.getSnapshot(tmuxName);
      this.emit('update', snap);
      return snap;
    }
    return this.getSnapshot(tmuxName);
  }

  setSessionBackground(tmuxName, hasBg) {
    const sess = this._ensureSession(tmuxName);
    const nextBg = Boolean(hasBg);
    let changed = sess.hasBg !== nextBg;
    sess.hasBg = nextBg;
    if (nextBg && sess.status === 'grey') {
      sess.status = 'bg';
      changed = true;
    } else if (!nextBg && sess.status === 'bg') {
      sess.status = 'grey';
      changed = true;
    }
    if (changed) {
      this._scheduleSave();
      const snap = this.getSnapshot(tmuxName);
      this.emit('update', snap);
      return snap;
    }
    return this.getSnapshot(tmuxName);
  }

  setSessionStatus(tmuxName, status, { source = 'hook' } = {}) {
    if (!['red', 'blue', 'green', 'bg', 'grey'].includes(status)) {
      throw new Error(`Invalid status: ${status}`);
    }
    const sess = this._ensureSession(tmuxName);
    if (this._idleTimers.has(tmuxName)) {
      clearTimeout(this._idleTimers.get(tmuxName));
      this._idleTimers.delete(tmuxName);
    }
    if (source === 'hook') {
      sess.lastHookAt = Date.now();
    }
    // Preserve 'red' failure/approval state if a Stop hook fires right after an error
    if (status === 'blue' && sess.status === 'red' && Date.now() - (sess.lastRedAt || 0) < 5000) {
      return this.getSnapshot(tmuxName);
    }
    const prevStatus = sess.status;
    sess.status = status;
    sess.lastRedAt = status === 'red' ? Date.now() : 0;
    this._scheduleSave();
    const snap = this.getSnapshot(tmuxName);
    this.emit('update', snap);
    if (status === 'red' && prevStatus !== 'red' && source === 'reconcile') {
      this.emit('session-attention', {
        tmuxName,
        kind: 'approval',
        snippet: 'Worker requires approval or input',
      });
    }
    return snap;
  }

  recordCompaction(tmuxName) {
    const sess = this._ensureSession(tmuxName);
    const win = sess.contextWindowTokens || FALLBACK_CONTEXT_WINDOW;
    sess.contextTokens = Math.round(sess.contextTokens * 0.2);
    sess.contextPct = Math.min(100, Math.round((sess.contextTokens / win) * 1000) / 10);
    sess.compactions += 1;
    sess.lastCompactAt = Date.now();
    this._scheduleSave();
    this.emit('update', this.getSnapshot(tmuxName));
    return this.getSnapshot(tmuxName);
  }

  /**
   * Parses output from `agy -p "/usage"` and updates 5-hour / weekly / daily quotas.
   * Example lines:
   *   Gemini Models          Weekly Limit Remaining     38%   2026-12-03 08:40 EST
   *   Gemini Models          Five Hour Limit Remaining  100%  2026-12-01 04:37 EST
   */
  ingestAgyUsageOutput(rawText) {
    if (!rawText || typeof rawText !== 'string') return false;
    const clean = stripAnsi(rawText);
    const lines = clean.split('\n').map((l) => l.trim()).filter(Boolean);
    const now = Date.now();

    const formatRelativeReset = (resetMs) => {
      if (!Number.isFinite(resetMs) || resetMs <= 0) return null;
      const diffMs = Math.max(0, resetMs - now);
      const totalMin = Math.ceil(diffMs / 60000);
      if (totalMin <= 0) return 'now';
      const d = Math.floor(totalMin / 1440);
      const h = Math.floor((totalMin % 1440) / 60);
      const m = totalMin % 60;
      if (d > 0) return `${d}d ${h}h`;
      if (h > 0) return `${h}h ${m}m`;
      return `${m}m`;
    };

    const parseResetTs = (rawTs) => {
      const s = String(rawTs || '').trim();
      if (!s || /^1969-|^1970-/.test(s)) return null;
      const ms = Date.parse(s);
      return Number.isFinite(ms) ? ms : null;
    };

    const parsed = { fiveHour: null, daily: null, weekly: null };
    const rowRe =
      /^(.*?)\s+(Five\s+Hour|5[\s-]*h(?:our|r)?|Weekly|7[\s-]*d(?:ay|ays)?|Daily|24[\s-]*h(?:our|r)?)\s+Limit\s+(Remaining|Used)\s+(\d{1,3}(?:\.\d+)?)\s*%(?:\s+(.*))?$/i;

    for (const line of lines) {
      const m = line.match(rowRe);
      if (!m) continue;
      const group = (m[1] || '').trim();
      const windowRaw = (m[2] || '').toLowerCase();
      const kind = (m[3] || '').toLowerCase();
      let pct = parseFloat(m[4]);
      if (Number.isNaN(pct) || pct < 0 || pct > 100) continue;
      if (kind === 'remaining') pct = Math.max(0, Math.min(100, 100 - pct));
      pct = Math.round(pct * 10) / 10;

      const resetAt = parseResetTs(m[5]);
      const isGemini = /gemini/i.test(group);
      const key = windowRaw.includes('week') || windowRaw.includes('7')
        ? 'weekly'
        : windowRaw.includes('daily') || windowRaw.includes('24')
          ? 'daily'
          : 'fiveHour';

      // Prefer Gemini Models rows over secondary model rows (which may be unused / 1969)
      if (!parsed[key] || (isGemini && !parsed[key].isGemini)) {
        parsed[key] = { pct, resetAt, isGemini };
      }
    }

    let changed = false;
    if (parsed.fiveHour) {
      this.state.parsedQuotas.fiveHourPct = parsed.fiveHour.pct;
      if (parsed.fiveHour.resetAt) {
        this.state.parsedQuotas.fiveHourResetAt = parsed.fiveHour.resetAt;
        this.state.parsedQuotas.fiveHourResetText = formatRelativeReset(parsed.fiveHour.resetAt);
      }
      changed = true;
    }
    if (parsed.daily) {
      this.state.parsedQuotas.dailyPct = parsed.daily.pct;
      if (parsed.daily.resetAt) {
        this.state.parsedQuotas.dailyResetAt = parsed.daily.resetAt;
        this.state.parsedQuotas.dailyResetText = formatRelativeReset(parsed.daily.resetAt);
      }
      changed = true;
    }
    if (parsed.weekly) {
      this.state.parsedQuotas.weeklyPct = parsed.weekly.pct;
      if (parsed.weekly.resetAt) {
        this.state.parsedQuotas.weeklyResetAt = parsed.weekly.resetAt;
        this.state.parsedQuotas.weeklyResetText = formatRelativeReset(parsed.weekly.resetAt);
      }
      changed = true;
    }

    if (changed) {
      this.state.parsedQuotas.updatedAt = now;
      this._scheduleSave();
      this.emit('update', this.getSnapshot());
    }
    return changed;
  }

  /**
   * Syncs real per-worker context window usage from agy's local conversation_summaries.db
   * and per-conversation transcript.jsonl (PLANNER_RESPONSE / CHECKPOINT token counts).
   */
  async syncAgyContexts(sessions) {
    if (!Array.isArray(sessions) || sessions.length === 0) return false;
    if (!fs.existsSync(AGY_SUMMARIES_DB)) return false;

    const agySessions = sessions.filter((s) => (s.kind || 'agy') === 'agy' && !s.suspended);
    if (agySessions.length === 0) return false;

    let rows = [];
    try {
      const { stdout } = await execFileAsync(
        'sqlite3',
        [
          `file:${AGY_SUMMARIES_DB}?immutable=1`,
          "SELECT conversation_id, workspace_uris FROM conversation_summaries WHERE workspace_uris != '' ORDER BY last_modified_time DESC LIMIT 60;",
        ],
        { timeout: 3000 }
      );
      rows = stdout
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const sep = line.indexOf('|');
          if (sep === -1) return null;
          const id = line.slice(0, sep).trim();
          const urisRaw = line.slice(sep + 1).trim();
          let uris = [];
          try {
            const parsed = JSON.parse(urisRaw);
            if (Array.isArray(parsed)) uris = parsed;
          } catch {
            // fallback substring match
            uris = [urisRaw];
          }
          const paths = uris.map((u) =>
            String(u || '')
              .replace(/^file:\/\//i, '')
              .replace(/\/+$/, '')
          );
          return { id, paths };
        })
        .filter(Boolean);
    } catch {
      return false;
    }

    if (rows.length === 0) return false;

    // Map each projectPath -> most recent conversation IDs
    const convsByPath = new Map();
    for (const row of rows) {
      for (const p of row.paths) {
        if (!p) continue;
        if (!convsByPath.has(p)) convsByPath.set(p, []);
        convsByPath.get(p).push(row.id);
      }
    }

    let anyChanged = false;
    const now = Date.now();
    const cfg = this.state.config;

    // Group sessions by normalized projectPath so if a project has 1 worker it gets the newest
    // conversation; if multiple workers share a projectPath, assign distinct recent conversations
    const sessionsByPath = new Map();
    for (const sess of agySessions) {
      const p = String(sess.projectPath || sess.currentPath || '').replace(/\/+$/, '');
      if (!p) continue;
      if (!sessionsByPath.has(p)) sessionsByPath.set(p, []);
      sessionsByPath.get(p).push(sess);
    }

    for (const [projPath, group] of sessionsByPath.entries()) {
      const convIds = convsByPath.get(projPath) || [];

      for (let idx = 0; idx < group.length; idx += 1) {
        const s = group[idx];
        const convId = s.agyConversationId || convIds[idx] || convIds[0];
        if (!convId) continue;
        const info = await readLatestTranscriptContext(convId);
        if (!info) continue;

        const tracked = this._ensureSession(s.tmuxName);
        const nextModel = info.model || tracked.model;
        const win = inferContextWindowTokens(nextModel);
        const pct = Math.min(100, Math.round((info.contextTokens / win) * 1000) / 10);

        if (
          tracked.contextTokens !== info.contextTokens ||
          tracked.contextWindowTokens !== win ||
          tracked.contextPct !== pct ||
          tracked.source !== 'parsed' ||
          (nextModel && tracked.model !== nextModel)
        ) {
          tracked.contextTokens = info.contextTokens;
          tracked.contextWindowTokens = win;
          tracked.contextPct = pct;
          if (nextModel) tracked.model = nextModel;
          tracked.source = 'parsed';
          anyChanged = true;
        }

        if (
          cfg.autocompactEnabled &&
          tracked.source === 'parsed' &&
          tracked.status !== 'green' &&
          tracked.contextPct >= cfg.autocompactThresholdPct &&
          now - (tracked.lastInputAt || 0) > 15_000 &&
          now - (tracked.lastCompactAt || 0) > cfg.autocompactCooldownSec * 1000
        ) {
          tracked.lastCompactAt = now;
          this.emit('autocompact-trigger', {
            tmuxName: s.tmuxName,
            contextPct: tracked.contextPct,
            thresholdPct: cfg.autocompactThresholdPct,
          });
        }
      }
    }

    if (anyChanged) {
      this._scheduleSave();
      this.emit('update', this.getSnapshot());
    }
    return anyChanged;
  }

  getSnapshot(activeSessionName = null) {
    const now = Date.now();
    const cfg = this.state.config;
    const pq = this.state.parsedQuotas || {};

    let fiveHourTokens = 0;
    let oldestFiveHourTs = null;
    let dailyTokens = 0;
    let oldestDailyTs = null;
    let weeklyTokens = 0;
    let oldestWeeklyTs = null;

    for (const ev of this.state.events) {
      if (now - ev.ts <= FIVE_HOURS_MS) {
        fiveHourTokens += ev.tokens;
        if (oldestFiveHourTs === null || ev.ts < oldestFiveHourTs) oldestFiveHourTs = ev.ts;
      }
      if (now - ev.ts <= ONE_DAY_MS) {
        dailyTokens += ev.tokens;
        if (oldestDailyTs === null || ev.ts < oldestDailyTs) oldestDailyTs = ev.ts;
      }
      if (now - ev.ts <= ONE_WEEK_MS) {
        weeklyTokens += ev.tokens;
        if (oldestWeeklyTs === null || ev.ts < oldestWeeklyTs) oldestWeeklyTs = ev.ts;
      }
    }

    const estFiveHourPct = Math.min(
      100,
      Math.round((fiveHourTokens / FALLBACK_FIVE_HOUR_TOKENS) * 1000) / 10
    );
    const estDailyPct = Math.min(
      100,
      Math.round((dailyTokens / FALLBACK_DAILY_TOKENS) * 1000) / 10
    );
    const estWeeklyPct = Math.min(
      100,
      Math.round((weeklyTokens / FALLBACK_WEEKLY_TOKENS) * 1000) / 10
    );

    const fiveHourResetMs = oldestFiveHourTs
      ? Math.max(0, oldestFiveHourTs + FIVE_HOURS_MS - now)
      : FIVE_HOURS_MS;
    const dailyResetMs = oldestDailyTs
      ? Math.max(0, oldestDailyTs + ONE_DAY_MS - now)
      : ONE_DAY_MS;
    const weeklyResetMs = oldestWeeklyTs
      ? Math.max(0, oldestWeeklyTs + ONE_WEEK_MS - now)
      : ONE_WEEK_MS;

    const activeSess = activeSessionName ? this._ensureSession(activeSessionName) : null;

    return {
      config: { ...cfg },
      fiveHour: {
        tokens: fiveHourTokens,
        pct: pq.fiveHourPct !== null && pq.fiveHourPct !== undefined ? pq.fiveHourPct : estFiveHourPct,
        source: pq.fiveHourPct !== null && pq.fiveHourPct !== undefined ? 'usage' : 'estimated',
        resetText: pq.fiveHourResetText || null,
        resetInMs: fiveHourResetMs,
      },
      daily: {
        tokens: dailyTokens,
        pct: pq.dailyPct !== null && pq.dailyPct !== undefined ? pq.dailyPct : estDailyPct,
        source: pq.dailyPct !== null && pq.dailyPct !== undefined ? 'usage' : 'estimated',
        resetText: pq.dailyResetText || null,
        resetInMs: dailyResetMs,
      },
      weekly: {
        tokens: weeklyTokens,
        pct: pq.weeklyPct !== null && pq.weeklyPct !== undefined ? pq.weeklyPct : estWeeklyPct,
        source: pq.weeklyPct !== null && pq.weeklyPct !== undefined ? 'usage' : 'estimated',
        resetText: pq.weeklyResetText || null,
        resetInMs: weeklyResetMs,
      },
      activeSession: activeSess
        ? {
            tmuxName: activeSessionName,
            ...activeSess,
          }
        : null,
      sessions: this.state.sessions,
      events: this.state.events.slice(-288),
    };
  }
}

export const usageTracker = new UsageTracker();
