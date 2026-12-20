import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  listTmuxSessions,
  captureSessionPane,
  sendKeysToSession,
  hasActiveKindInMeta,
} from './tmuxManager.js';
import { usageTracker } from './usageTracker.js';
import { isGeminiTriageConfigured, triageDevError } from './geminiTriage.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const MONITOR_CONFIG_FILE = path.join(DATA_DIR, 'dev-monitor.json');

const DEFAULT_CONFIG = {
  enabled: true,
  autoForward: true,
  autoTriage: true,
  onlyWhenIdle: true,
  pollIntervalMs: 3000,
  dedupeWindowMs: 30000,
  forwardCooldownMs: 15000,
};

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function stripAnsi(text) {
  // eslint-disable-next-line no-control-regex
  return String(text || '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07]*\x07/g, '')
    .replace(/\r/g, '');
}

const IGNORE_LINE_RE =
  /(?:\b0\s+errors?\b|\bfound\s+0\s+errors?\b|\bno\s+errors?\b|\berrors?\s*[:=]\s*0\b|\[dev server exited|optimized dependencies|press Enter for shell|watching for file changes)/i;

const ERROR_START_RE = new RegExp(
  [
    // JS / Node / Runtime errors
    '(?:^|\\s)(?:Uncaught\\s+)?(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|AggregateError|Error):\\s*\\S',
    'Unhandled\\s+(?:Runtime\\s+Error|Rejection|Promise\\s+Rejection|Exception)',
    'UnhandledPromiseRejection',
    '\\b(?:EADDRINUSE|ECONNREFUSED|ENOTFOUND|MODULE_NOT_FOUND)\\b',
    'Cannot\\s+find\\s+(?:module|package)\\b',
    // Vite / Rollup / Esbuild
    '\\[vite\\]\\s*(?:Internal\\s+server\\s+error|Pre-transform\\s+error|hmr\\s+error)',
    'Pre-transform\\s+error:',
    'Failed\\s+to\\s+resolve\\s+import\\b',
    '✘\\s*\\[ERROR\\]',
    'Build\\s+failed\\s+with\\s+[1-9]\\d*\\s+error',
    // Next.js / Webpack / Turbopack
    '^\\s*⨯\\s+\\S',
    'Failed\\s+to\\s+compile\\b',
    '\\bBuild\\s+Error\\b',
    'Module\\s+not\\s+found:',
    'Application\\s+error:\\s+a\\s+(?:client|server)-side\\s+exception',
    // HTTP 5xx server logs (Next/Vite/Express/Fastify)
    '\\b(?:GET|POST|PUT|PATCH|DELETE)\\s+\\S+\\s+5\\d\\d\\b',
    // Metro / React Native / Expo
    'Metro\\s+has\\s+encountered\\s+an\\s+error',
    'Unable\\s+to\\s+resolve\\s+module\\b',
    'Invariant\\s+Violation:',
    '\\b(?:Render\\s+Error|TransformError|Bundling\\s+failed)\\b',
    'BUNDLE\\s+.*\\berror:',
    // TypeScript / Prisma / Python
    '\\berror\\s+TS\\d{4}:',
    'PrismaClient(?:KnownRequest|UnknownRequest|Validation|Initialization|RustPanic)Error',
    'Traceback\\s+\\(most\\s+recent\\s+call\\s+last\\):',
  ].join('|'),
  'i'
);

const STACK_CONTINUATION_RE =
  /^\s*(?:at\s+\S+|\d+\s*\||>?\s*\d+\s*\||\|\s*\^+|File\s+"|Caused\s+by:|Plugin:|File:|Import\s+trace|node:|webpack|turbopack|http:\/\/|https:\/\/|Error:|SyntaxError:|TypeError:|ReferenceError:|Module\s+not\s+found|Unable\s+to\s+resolve|⨯|\^+|~+|\.{3})/;

const NORMAL_ACCESS_LOG_RE =
  /^\s*(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\S+\s+[23]\d\d\b/;

/**
 * Computes newly appended lines between two consecutive pane captures.
 * Uses longest suffix-prefix overlap on the trimmed line arrays.
 */
export function diffAppendedLines(prevLines, nextLines) {
  if (!Array.isArray(prevLines) || prevLines.length === 0) return [];
  if (!Array.isArray(nextLines) || nextLines.length === 0) return [];

  const maxOverlap = Math.min(prevLines.length, nextLines.length);
  for (let overlap = maxOverlap; overlap >= 1; overlap -= 1) {
    let matches = true;
    const prevStart = prevLines.length - overlap;
    for (let i = 0; i < overlap; i += 1) {
      if (prevLines[prevStart + i] !== nextLines[i]) {
        matches = false;
        break;
      }
    }
    if (matches) {
      return nextLines.slice(overlap);
    }
  }

  // Screen completely scrolled past the previous capture window
  return nextLines.slice(-25);
}

/**
 * Extracts structured error blocks from newly appended log lines.
 */
export function extractErrorBlocks(lines) {
  if (!Array.isArray(lines) || lines.length === 0) return [];
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line || IGNORE_LINE_RE.test(line) || !ERROR_START_RE.test(line)) {
      i += 1;
      continue;
    }

    // Include 1 preceding context line if it looks like a file path or framework banner
    const collected = [];
    if (
      i > 0 &&
      lines[i - 1] &&
      !IGNORE_LINE_RE.test(lines[i - 1]) &&
      !NORMAL_ACCESS_LOG_RE.test(lines[i - 1]) &&
      /(?:file|error|failed|compile|bundle|vite|next|metro|\.[jt]sx?:)/i.test(lines[i - 1])
    ) {
      collected.push(lines[i - 1]);
    }

    collected.push(line);
    let j = i + 1;
    let nonStackStreak = 0;

    while (j < lines.length && collected.length < 20) {
      const next = lines[j];
      if (!next) {
        // Stop on blank line once we already have at least 2 lines
        if (collected.length >= 2) break;
        j += 1;
        continue;
      }
      if (NORMAL_ACCESS_LOG_RE.test(next)) break;
      if (ERROR_START_RE.test(next) && collected.length >= 4) break;

      if (STACK_CONTINUATION_RE.test(next) || /^\s{2,}\S/.test(next)) {
        collected.push(next);
        nonStackStreak = 0;
      } else if (nonStackStreak === 0 && collected.length < 8) {
        collected.push(next);
        nonStackStreak += 1;
      } else {
        break;
      }
      j += 1;
    }

    const rawText = collected.join('\n').slice(0, 1800).trim();
    const headline = line.trim().slice(0, 180);
    if (rawText) {
      blocks.push({ headline, snippet: rawText });
    }
    i = Math.max(i + 1, j);
  }

  return blocks;
}

function buildErrorSignature(headline, snippet) {
  const normalized = `${headline}\n${snippet.split('\n').slice(0, 3).join('\n')}`
    .toLowerCase()
    .replace(/\b\d{1,2}:\d{2}:\d{2}(?:\.\d+)?\s*(?:am|pm)?\b/gi, '')
    .replace(/\b\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}:\d{2}\S*/gi, '')
    .replace(/\b\d+\s*ms\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return crypto.createHash('sha1').update(normalized).digest('hex').slice(0, 12);
}

export function formatForwardPrompt(errEntry) {
  const compactLines = errEntry.snippet
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 12)
    .join(' | ')
    .slice(0, 1200);
  const src = errEntry.serverLabel || errEntry.serverTmuxName || 'dev server';
  const triage = errEntry.triage;
  const triageHint = triage?.summary
    ? ` [Gemini Triage (${triage.severity || 'medium'}): ${triage.summary}${
        triage.likelyFile ? ` | File: ${triage.likelyFile}` : ''
      }${triage.suggestedFix ? ` | Hint: ${triage.suggestedFix}` : ''}]`
    : '';
  return `[Dev Server Error (${src})]: ${compactLines}${triageHint} — Please diagnose and fix this error.`;
}

function loadConfig() {
  ensureDataDir();
  if (!fs.existsSync(MONITOR_CONFIG_FILE)) return { ...DEFAULT_CONFIG };
  try {
    const parsed = JSON.parse(fs.readFileSync(MONITOR_CONFIG_FILE, 'utf-8'));
    return { ...DEFAULT_CONFIG, ...(parsed || {}) };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function saveConfig(cfg) {
  ensureDataDir();
  fs.writeFileSync(MONITOR_CONFIG_FILE, JSON.stringify(cfg, null, 2));
}

class DevLogMonitor extends EventEmitter {
  constructor() {
    super();
    this.config = loadConfig();
    this.errors = []; // newest first, capped at 50
    this._lastLinesBySession = new Map(); // tmuxName -> string[]
    this._seenSignatureAt = new Map(); // `${projectKey}:${sig}` -> ts
    this._lastForwardByProject = new Map(); // projectKey -> ts
    this._monitoredServers = [];
    this._timer = null;
    this._polling = false;
  }

  getState() {
    return {
      config: { ...this.config },
      triageAvailable: isGeminiTriageConfigured(),
      errors: this.errors.slice(0, 50),
      unreadCount: this.errors.filter((e) => !e.forwarded && !e.dismissed).length,
      monitoredServers: this._monitoredServers,
    };
  }

  updateConfig(patch = {}) {
    if (typeof patch.enabled === 'boolean') this.config.enabled = patch.enabled;
    if (typeof patch.autoForward === 'boolean') this.config.autoForward = patch.autoForward;
    if (typeof patch.autoTriage === 'boolean') this.config.autoTriage = patch.autoTriage;
    if (typeof patch.onlyWhenIdle === 'boolean') this.config.onlyWhenIdle = patch.onlyWhenIdle;
    saveConfig(this.config);
    this.emit('updated', this.getState());
    return { ...this.config };
  }

  clearErrors() {
    this.errors = [];
    this.emit('updated', this.getState());
    return this.getState();
  }

  dismissError(errorId) {
    this.errors = this.errors.filter((e) => e.id !== errorId);
    this.emit('updated', this.getState());
    return this.getState();
  }

  start() {
    if (this._timer) return;
    const pollMs = Number(process.env.KLI_DEV_LOG_POLL_MS || this.config.pollIntervalMs || 3000);
    if (!Number.isFinite(pollMs) || pollMs <= 0) return;

    this._timer = setInterval(() => {
      this.pollOnce().catch(() => {});
    }, pollMs);
    // Initial baseline capture so we don't replay pre-existing scrollback
    setTimeout(() => {
      this.pollOnce().catch(() => {});
    }, 1500);
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  _pickTargetWorker(serverSess, allSessions, preferredTmuxName = null) {
    const agentWorkers = allSessions.filter((s) => {
      const kind = s.kind || 'agy';
      if (kind !== 'agy' && kind !== 'codex') return false;
      if (s.tmuxName === serverSess.tmuxName) return false;
      if (serverSess.projectId && s.projectId) {
        return s.projectId === serverSess.projectId;
      }
      return Boolean(serverSess.projectPath && s.projectPath === serverSess.projectPath);
    });

    if (agentWorkers.length === 0) return null;

    const usageSnap = usageTracker.getSnapshot();
    const isBusy = (w) => usageSnap.sessions?.[w.tmuxName]?.status === 'green';

    if (preferredTmuxName) {
      const preferred = agentWorkers.find((w) => w.tmuxName === preferredTmuxName);
      if (preferred) {
        return { worker: preferred, busy: isBusy(preferred) };
      }
    }

    const idleWorker = agentWorkers.find((w) => !isBusy(w));
    if (idleWorker) return { worker: idleWorker, busy: false };
    return { worker: agentWorkers[0], busy: true };
  }

  async triageError(errorId, options = {}) {
    const entry = this.errors.find((e) => e.id === errorId);
    if (!entry) throw new Error('Error entry not found');

    entry.triageStatus = 'pending';
    entry.triageError = null;
    this.emit('updated', this.getState());

    try {
      const triage = await triageDevError(entry, options);
      entry.triage = triage;
      entry.triageStatus = 'done';
      this.emit('updated', this.getState());
      return { ok: true, error: entry, triage, state: this.getState() };
    } catch (err) {
      entry.triageStatus = 'failed';
      entry.triageError = err instanceof Error ? err.message : String(err);
      this.emit('updated', this.getState());
      throw err;
    }
  }

  async forwardError(errorId, targetTmuxName = null) {
    const entry = this.errors.find((e) => e.id === errorId);
    if (!entry) throw new Error('Error entry not found');

    const sessions = await listTmuxSessions();
    let target = null;

    if (targetTmuxName) {
      target = sessions.find((s) => s.tmuxName === targetTmuxName);
      if (!target) throw new Error('Target worker session is not running');
    } else {
      const picked = this._pickTargetWorker(
        {
          tmuxName: entry.serverTmuxName,
          projectId: entry.projectId,
          projectPath: entry.projectPath,
        },
        sessions
      );
      target = picked?.worker || null;
      if (!target) throw new Error('No running agy worker found for this project');
    }

    const prompt = formatForwardPrompt(entry);
    await sendKeysToSession(target.tmuxName, prompt, true, { preferAgy: true });

    entry.forwarded = true;
    entry.forwardedAt = Date.now();
    entry.forwardedToTmuxName = target.tmuxName;
    entry.forwardedToLabel = target.label;
    entry.status = 'forwarded';

    this.emit('updated', this.getState());
    return { ok: true, error: entry, target: { tmuxName: target.tmuxName, label: target.label } };
  }

  async pollOnce() {
    if (this._polling) return;
    if (!this.config.enabled || !hasActiveKindInMeta('server')) {
      this._monitoredServers = [];
      this._lastLinesBySession.clear();
      return;
    }
    this._polling = true;

    try {
      const sessions = await listTmuxSessions();
      const serverSessions = sessions.filter((s) => s.kind === 'server');
      this._monitoredServers = serverSessions.map((s) => ({
        tmuxName: s.tmuxName,
        label: s.label,
        projectId: s.projectId,
        projectPath: s.projectPath,
      }));

      // Prune state for stopped server sessions
      const liveSet = new Set(serverSessions.map((s) => s.tmuxName));
      for (const key of this._lastLinesBySession.keys()) {
        if (!liveSet.has(key)) this._lastLinesBySession.delete(key);
      }

      if (serverSessions.length === 0) return;

      for (const srv of serverSessions) {
        let captured;
        try {
          captured = await captureSessionPane(srv.tmuxName, {
            lines: 80,
            preferAgy: false,
          });
        } catch {
          continue;
        }

        const nextLines = stripAnsi(captured.output)
          .split('\n')
          .map((l) => l.trimEnd());

        // Trim trailing blank lines from tmux screen padding
        while (nextLines.length > 0 && !nextLines[nextLines.length - 1].trim()) {
          nextLines.pop();
        }

        const prevLines = this._lastLinesBySession.get(srv.tmuxName);
        this._lastLinesBySession.set(srv.tmuxName, nextLines);

        // First observation of this server: establish baseline without alerting on old scrollback
        if (!prevLines) continue;

        const appended = diffAppendedLines(prevLines, nextLines);
        if (appended.length === 0) continue;

        const blocks = extractErrorBlocks(appended);
        if (blocks.length === 0) continue;

        const now = Date.now();
        const projectKey = srv.projectId || srv.projectPath || srv.tmuxName;

        for (const block of blocks) {
          const sig = buildErrorSignature(block.headline, block.snippet);
          const dedupeKey = `${projectKey}:${sig}`;
          const lastSeen = this._seenSignatureAt.get(dedupeKey) || 0;
          if (now - lastSeen < this.config.dedupeWindowMs) {
            continue;
          }
          this._seenSignatureAt.set(dedupeKey, now);

          const entry = {
            id: crypto.randomBytes(4).toString('hex'),
            ts: now,
            projectId: srv.projectId || null,
            projectPath: srv.projectPath || '',
            serverTmuxName: srv.tmuxName,
            serverLabel: srv.label,
            headline: block.headline,
            snippet: block.snippet,
            signature: sig,
            forwarded: false,
            forwardedAt: null,
            forwardedToTmuxName: null,
            forwardedToLabel: null,
            status: 'new',
          };

          let autoForwarded = false;
          if (this.config.autoForward) {
            const lastFwd = this._lastForwardByProject.get(projectKey) || 0;
            const cooldownOk = now - lastFwd >= this.config.forwardCooldownMs;
            const picked = this._pickTargetWorker(srv, sessions);

            if (picked?.worker && cooldownOk && (!this.config.onlyWhenIdle || !picked.busy)) {
              try {
                const prompt = formatForwardPrompt(entry);
                await sendKeysToSession(picked.worker.tmuxName, prompt, true, { preferAgy: true });
                entry.forwarded = true;
                entry.forwardedAt = now;
                entry.forwardedToTmuxName = picked.worker.tmuxName;
                entry.forwardedToLabel = picked.worker.label;
                entry.status = 'forwarded';
                this._lastForwardByProject.set(projectKey, now);
                autoForwarded = true;
              } catch {
                entry.status = 'forward_failed';
              }
            } else if (picked?.busy && this.config.onlyWhenIdle) {
              entry.status = 'worker_busy';
            }
          }

          this.errors.unshift(entry);
          if (this.errors.length > 50) {
            this.errors.length = 50;
          }

          if (this.config.autoTriage && isGeminiTriageConfigured()) {
            void this.triageError(entry.id).catch(() => {});
          }

          this.emit('error-detected', {
            error: entry,
            autoForwarded,
            state: this.getState(),
          });
        }
      }
    } finally {
      this._polling = false;
    }
  }
}

export const devLogMonitor = new DevLogMonitor();
