import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { EventEmitter } from 'node:events';
import { captureSessionPane, listTmuxSessions, sendKeysToSession } from './tmuxManager.js';
import { findCodexThreadId } from './codexUsage.js';
import { usageTracker } from './usageTracker.js';

const execFileAsync = promisify(execFile);

const DATA_DIR = path.resolve(process.cwd(), 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'github-monitor.json');

export const DEFAULT_GITHUB_CONFIG = {
  enabled: true,
  notifyOnCiFail: true,
  notifyOnCiPass: true,
  onlyWhenIdle: true,
  gitPollIntervalMs: 12_000,
  ghPollIntervalMs: 45_000,
};

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function loadConfig(configFile = CONFIG_FILE) {
  try {
    if (!fs.existsSync(configFile)) return { ...DEFAULT_GITHUB_CONFIG };
    const parsed = JSON.parse(fs.readFileSync(configFile, 'utf-8'));
    return { ...DEFAULT_GITHUB_CONFIG, ...(parsed || {}) };
  } catch {
    return { ...DEFAULT_GITHUB_CONFIG };
  }
}

function saveConfig(cfg, configFile = CONFIG_FILE) {
  ensureDataDir();
  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2));
}

/**
 * Parses `git status --porcelain=v2 --branch` output into structured branch,
 * ahead/behind, and staged/unstaged/untracked counts.
 */
export function parsePorcelainV2(stdout) {
  let branch = null;
  let headSha = null;
  let upstream = null;
  let ahead = 0;
  let behind = 0;
  let hasUpstreamInfo = false;
  let stagedCount = 0;
  let unstagedCount = 0;
  let untrackedCount = 0;
  let conflictedCount = 0;

  for (const rawLine of String(stdout || '').split('\n')) {
    const line = rawLine.trimEnd();
    if (!line) continue;

    if (line.startsWith('# branch.oid ')) {
      const oid = line.slice('# branch.oid '.length).trim();
      if (oid && oid !== '(initial)') headSha = oid.slice(0, 7);
    } else if (line.startsWith('# branch.head ')) {
      const h = line.slice('# branch.head '.length).trim();
      if (h && h !== '(detached)') branch = h;
    } else if (line.startsWith('# branch.upstream ')) {
      upstream = line.slice('# branch.upstream '.length).trim() || null;
    } else if (line.startsWith('# branch.ab ')) {
      const m = line.match(/\+(\d+)\s+-(\d+)/);
      if (m) {
        ahead = Number(m[1]) || 0;
        behind = Number(m[2]) || 0;
        hasUpstreamInfo = true;
      }
    } else if (line.startsWith('? ')) {
      untrackedCount += 1;
    } else if (line.startsWith('u ')) {
      conflictedCount += 1;
      unstagedCount += 1;
    } else if (line.startsWith('1 ') || line.startsWith('2 ')) {
      const xy = line.slice(2, 4);
      const x = xy[0] || '.';
      const y = xy[1] || '.';
      if (x !== '.') stagedCount += 1;
      if (y !== '.') unstagedCount += 1;
    }
  }

  const dirtyCount = stagedCount + unstagedCount + untrackedCount;
  return {
    branch: branch || (headSha ? `detached@${headSha}` : 'unknown'),
    detached: !branch,
    headSha,
    upstream,
    ahead,
    behind,
    hasUpstreamInfo,
    dirtyCount,
    stagedCount,
    unstagedCount,
    untrackedCount,
    conflictedCount,
  };
}

/**
 * Extracts `owner/repo` from HTTPS or SSH GitHub remote URLs.
 */
export function parseGitHubRepoSlug(remoteUrl) {
  const raw = String(remoteUrl || '').trim();
  if (!raw) return null;
  const sshMatch = raw.match(/github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i);
  if (sshMatch) {
    return `${sshMatch[1]}/${sshMatch[2]}`;
  }
  return null;
}

const FAIL_CONCLUSIONS = new Set([
  'FAILURE',
  'TIMED_OUT',
  'CANCELLED',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
  'ERROR',
  'STALE',
]);

const PASS_CONCLUSIONS = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);

const DEFAULT_BRANCHES = new Set(['main', 'master', 'develop', 'dev']);

function normalizeSha(sha) {
  return String(sha || '').trim().toLowerCase();
}

function shasMatch(a, b) {
  const sa = normalizeSha(a);
  const sb = normalizeSha(b);
  if (!sa || !sb) return false;
  return sa === sb || sa.startsWith(sb) || sb.startsWith(sa);
}

/**
 * Normalizes GitHub `statusCheckRollup` entries (CheckRun or StatusContext)
 * or fallback Actions workflow run into a single CI summary.
 */
export function summarizeChecks(rollup, fallbackRun = null) {
  const checks = [];

  if (Array.isArray(rollup) && rollup.length > 0) {
    for (const item of rollup) {
      if (!item || typeof item !== 'object') continue;
      // CheckRun uses `name`, `status`, `conclusion`, `detailsUrl`
      // StatusContext uses `context`, `state`, `targetUrl`
      const name = String(item.name || item.context || 'check').trim();
      const rawStatus = String(item.status || '').toUpperCase();
      const rawConclusion = String(item.conclusion || item.state || '').toUpperCase();
      const url = item.detailsUrl || item.targetUrl || null;

      let state = 'pending';
      if (FAIL_CONCLUSIONS.has(rawConclusion)) {
        state = 'failing';
      } else if (PASS_CONCLUSIONS.has(rawConclusion)) {
        state = 'passing';
      } else if (rawStatus === 'COMPLETED' && !rawConclusion) {
        state = 'passing';
      } else if (rawConclusion === 'PENDING' || rawConclusion === 'EXPECTED') {
        state = 'pending';
      }

      checks.push({
        name,
        state,
        status: rawStatus || rawConclusion || 'PENDING',
        conclusion: rawConclusion || null,
        url,
      });
    }
  } else if (fallbackRun && typeof fallbackRun === 'object') {
    const rawStatus = String(fallbackRun.status || '').toUpperCase();
    const rawConclusion = String(fallbackRun.conclusion || '').toUpperCase();
    let state = 'pending';
    if (FAIL_CONCLUSIONS.has(rawConclusion)) {
      state = 'failing';
    } else if (PASS_CONCLUSIONS.has(rawConclusion)) {
      state = 'passing';
    } else if (rawStatus === 'COMPLETED' && !rawConclusion) {
      state = 'passing';
    }

    checks.push({
      name: String(fallbackRun.name || fallbackRun.displayTitle || 'GitHub Actions').trim(),
      state,
      status: rawStatus || 'UNKNOWN',
      conclusion: rawConclusion || null,
      url: fallbackRun.url || null,
    });
  }

  const totalChecks = checks.length;
  const failingChecks = checks.filter((c) => c.state === 'failing');
  const pendingChecks = checks.filter((c) => c.state === 'pending');
  const passingChecks = checks.filter((c) => c.state === 'passing');

  let ciState = 'none';
  if (failingChecks.length > 0) {
    ciState = 'failing';
  } else if (pendingChecks.length > 0) {
    ciState = 'pending';
  } else if (passingChecks.length > 0) {
    ciState = 'passing';
  }

  return {
    ciState,
    totalChecks,
    passingCount: passingChecks.length,
    failingCount: failingChecks.length,
    pendingCount: pendingChecks.length,
    checks: checks.slice(0, 20),
    failedChecks: failingChecks.slice(0, 8),
  };
}

/**
 * Detects whether a Codex CLI TUI pane is currently executing a turn
 * (in which case pressing `Tab` queues a follow-up natively instead of steering with `Enter`).
 */
export function isCodexPaneBusy(paneOutput) {
  const tail = String(paneOutput || '')
    .split('\n')
    .slice(-18)
    .join('\n');
  return /(?:tab\s+to\s+queue|esc\s+to\s+interrupt|working\s*\(\d+s|thinking\s*\(\d+s|enter\s+to\s+steer)/i.test(
    tail
  );
}

/**
 * Formats the automated hook message injected into an agy/codex worker when CI transitions.
 */
export function formatCiHookPrompt(event) {
  const refLabel = event.prNumber
    ? `PR #${event.prNumber} (${event.branch}${event.headSha ? ` @ ${event.headSha}` : ''})`
    : `branch ${event.branch}${event.headSha ? ` @ ${event.headSha}` : ''}`;

  if (event.ciState === 'failing') {
    const failedList = (event.failedChecks || [])
      .map((c) => (c.url ? `${c.name} (${c.url})` : c.name))
      .join(', ');
    const prLink = event.prUrl ? ` ${event.prUrl}` : '';
    return `[GitHub CI Failed on ${refLabel}]: ${
      failedList || 'One or more checks failed'
    }.${prLink} — Please inspect the failure (e.g. \`gh run view --log-failed\` or \`gh pr checks\`), fix the root cause, re-verify locally, and push an update.`;
  }

  const checkNote =
    event.totalChecks > 0
      ? `all ${event.passingCount}/${event.totalChecks} check${event.totalChecks === 1 ? '' : 's'} passed`
      : 'CI checks passed';
  const prLink = event.prUrl ? ` (${event.prUrl})` : '';
  return `[GitHub CI Passed on ${refLabel}]: ${checkNote}!${prLink} Your latest push is green and ready for review/merge.`;
}

function resolveCandidateGitDirs(sess) {
  const candidates = [];
  const add = (p) => {
    if (p && typeof p === 'string' && !candidates.includes(p)) {
      candidates.push(p);
    }
  };
  add(sess.currentPath);
  add(sess.projectPath);
  if (Array.isArray(sess.panes)) {
    for (const pane of sess.panes) {
      add(pane?.currentPath);
    }
  }
  return candidates;
}

function findSingleNestedGitRepo(dir) {
  try {
    if (!dir || !fs.existsSync(dir)) return null;
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const child = path.join(dir, entry.name);
      if (fs.existsSync(path.join(child, '.git'))) {
        return child;
      }
    }
  } catch {
    // ignore unreadable directory
  }
  return null;
}

async function inspectLocalGitStatus(cwd, execImpl = execFileAsync) {
  if (!cwd || !fs.existsSync(cwd)) return null;

  try {
    const { stdout: statusOut } = await execImpl(
      'git',
      ['-C', cwd, 'status', '--porcelain=v2', '--branch'],
      { timeout: 3000 }
    );
    const parsed = parsePorcelainV2(statusOut);

    // Detect whether this checkout is a linked git worktree vs primary repo checkout
    let isWorktree = false;
    try {
      const { stdout: dirOut } = await execImpl(
        'git',
        ['-C', cwd, 'rev-parse', '--git-dir', '--git-common-dir'],
        { timeout: 2000 }
      );
      const [gitDirRaw, commonDirRaw] = dirOut.trim().split('\n');
      if (gitDirRaw && commonDirRaw) {
        const resolvedGitDir = path.resolve(cwd, gitDirRaw.trim());
        const resolvedCommonDir = path.resolve(cwd, commonDirRaw.trim());
        isWorktree = resolvedGitDir !== resolvedCommonDir;
      }
    } catch {
      // ignore worktree check failure
    }

    // If no upstream tracking branch is set, compare against origin/main or origin/master
    let ahead = parsed.ahead;
    let behind = parsed.behind;
    let compareRef = parsed.upstream;

    if (!parsed.hasUpstreamInfo && !parsed.detached) {
      for (const candidate of ['origin/main', 'origin/master', 'main', 'master']) {
        if (candidate === parsed.branch) continue;
        try {
          const { stdout: lrOut } = await execImpl(
            'git',
            ['-C', cwd, 'rev-list', '--left-right', '--count', `${candidate}...HEAD`],
            { timeout: 2000 }
          );
          const parts = lrOut.trim().split(/\s+/);
          if (parts.length === 2) {
            behind = Number(parts[0]) || 0;
            ahead = Number(parts[1]) || 0;
            compareRef = candidate;
            break;
          }
        } catch {
          // try next base ref
        }
      }
    }

    let repoSlug = null;
    try {
      const { stdout: remoteOut } = await execImpl(
        'git',
        ['-C', cwd, 'remote', 'get-url', 'origin'],
        { timeout: 2000 }
      );
      repoSlug = parseGitHubRepoSlug(remoteOut);
    } catch {
      // no origin remote
    }

    let upstreamRepoSlug = null;
    try {
      const { stdout: upstreamOut } = await execImpl(
        'git',
        ['-C', cwd, 'remote', 'get-url', 'upstream'],
        { timeout: 2000 }
      );
      const slug = parseGitHubRepoSlug(upstreamOut);
      if (slug && slug !== repoSlug) {
        upstreamRepoSlug = slug;
      }
    } catch {
      // no upstream remote
    }

    return {
      isGit: true,
      cwd,
      isWorktree,
      branch: parsed.branch,
      detached: parsed.detached,
      headSha: parsed.headSha,
      upstream: parsed.upstream,
      compareRef,
      ahead,
      behind,
      dirtyCount: parsed.dirtyCount,
      stagedCount: parsed.stagedCount,
      unstagedCount: parsed.unstagedCount,
      untrackedCount: parsed.untrackedCount,
      conflictedCount: parsed.conflictedCount,
      repoSlug,
      upstreamRepoSlug,
      updatedAt: Date.now(),
    };
  } catch {
    return {
      isGit: false,
      cwd,
      updatedAt: Date.now(),
    };
  }
}

async function fetchGitHubBranchInfo(repoSlug, branch, execImpl = execFileAsync, upstreamRepoSlug = null) {
  if (!branch || branch.startsWith('detached@')) return null;

  const repoOrder = [repoSlug, upstreamRepoSlug].filter(Boolean);
  if (repoOrder.length === 0) return null;

  let resolvedRepo = repoOrder[0];
  let pr = null;
  let latestRun = null;
  let ciSummary = summarizeChecks([], null);
  let anyQuerySucceeded = false;

  // 1. Check for an open PR matching this branch on origin (and upstream if this is a fork)
  for (const targetRepo of repoOrder) {
    try {
      const { stdout } = await execImpl(
        'gh',
        [
          'pr',
          'list',
          '--repo',
          targetRepo,
          '--head',
          branch,
          '--state',
          'open',
          '--limit',
          '1',
          '--json',
          'number,title,url,state,isDraft,mergeable,reviewDecision,headRefOid,statusCheckRollup',
        ],
        { timeout: 10_000, maxBuffer: 2 * 1024 * 1024 }
      );
      const list = JSON.parse(stdout || '[]');
      anyQuerySucceeded = true;
      if (Array.isArray(list) && list.length > 0) {
        const item = list[0];
        resolvedRepo = targetRepo;
        pr = {
          number: item.number,
          title: item.title || '',
          url: item.url || '',
          state: item.state || 'OPEN',
          isDraft: Boolean(item.isDraft),
          mergeable: item.mergeable || null,
          reviewDecision: item.reviewDecision || null,
          headSha: item.headRefOid ? String(item.headRefOid).slice(0, 7) : null,
        };
        ciSummary = summarizeChecks(item.statusCheckRollup || [], null);
        break;
      }
    } catch {
      // ignore gh pr list failures (e.g. offline/unauthenticated)
    }
  }

  // 2. If no PR checks were found, inspect latest Actions workflow run on this branch
  if (ciSummary.ciState === 'none') {
    for (const targetRepo of pr ? [resolvedRepo] : repoOrder) {
      try {
        const { stdout } = await execImpl(
          'gh',
          [
            'run',
            'list',
            '--repo',
            targetRepo,
            '--branch',
            branch,
            '--limit',
            '1',
            '--json',
            'databaseId,name,displayTitle,status,conclusion,url,headSha',
          ],
          { timeout: 10_000, maxBuffer: 1024 * 1024 }
        );
        const runs = JSON.parse(stdout || '[]');
        anyQuerySucceeded = true;
        if (Array.isArray(runs) && runs.length > 0) {
          const r = runs[0];
          resolvedRepo = targetRepo;
          latestRun = {
            id: r.databaseId,
            name: r.name || r.displayTitle || 'GitHub Actions',
            status: r.status || null,
            conclusion: r.conclusion || null,
            url: r.url || null,
            headSha: r.headSha ? String(r.headSha).slice(0, 7) : null,
          };
          ciSummary = summarizeChecks([], latestRun);
          break;
        }
      } catch {
        // ignore repos without GitHub Actions
      }
    }
  }

  if (!anyQuerySucceeded) {
    return null;
  }

  return {
    repoSlug: resolvedRepo,
    branch,
    pr,
    latestRun,
    ...ciSummary,
    fetchedAt: Date.now(),
  };
}

export class GitHubMonitor extends EventEmitter {
  constructor(options = {}) {
    super();
    this.configFile = options.configFile || CONFIG_FILE;
    this.execImpl = options.execImpl || execFileAsync;
    this.listSessionsImpl = options.listSessionsImpl || listTmuxSessions;
    this.sendKeysImpl = options.sendKeysImpl || sendKeysToSession;
    this.capturePaneImpl = options.capturePaneImpl || captureSessionPane;
    this.findCodexThreadIdImpl = options.findCodexThreadIdImpl || findCodexThreadId;
    this.usageTrackerImpl = options.usageTrackerImpl || usageTracker;

    this.config = loadConfig(this.configFile);
    this.ghAvailable = null;
    this.workers = {}; // tmuxName -> combined git + github status
    this.events = []; // recent CI transition events (newest first, max 40)
    this._ghCache = new Map(); // `${repoSlug}:${branch}` -> gh info
    this._lastCiByWorker = new Map(); // tmuxName -> { refKey, headSha, ciState, foreign }
    this._notifiedCiByWorker = new Map(); // tmuxName -> Set<string> of delivered `${refKey}:${headSha}:${ciState}`
    this._pendingCiEventByWorker = new Map(); // tmuxName -> event waiting for worker to go idle
    this._deliveringWorkers = new Set(); // tmuxName currently delivering a CI message
    this.lastGitPollAt = null;
    this.lastGhPollAt = null;
    this._gitTimer = null;
    this._ghTimer = null;
    this._gitPolling = false;
    this._ghPolling = false;
  }

  getState() {
    return {
      config: { ...this.config },
      ghAvailable: this.ghAvailable,
      workers: { ...this.workers },
      events: this.events.slice(0, 40),
      lastGitPollAt: this.lastGitPollAt,
      lastGhPollAt: this.lastGhPollAt,
    };
  }

  updateConfig(patch = {}) {
    if (typeof patch.enabled === 'boolean') this.config.enabled = patch.enabled;
    if (typeof patch.notifyOnCiFail === 'boolean') {
      this.config.notifyOnCiFail = patch.notifyOnCiFail;
    }
    if (typeof patch.notifyOnCiPass === 'boolean') {
      this.config.notifyOnCiPass = patch.notifyOnCiPass;
    }
    if (typeof patch.onlyWhenIdle === 'boolean') {
      this.config.onlyWhenIdle = patch.onlyWhenIdle;
    }
    saveConfig(this.config, this.configFile);
    const state = this.getState();
    this.emit('updated', state);
    return state;
  }

  clearEvents() {
    this.events = [];
    this._pendingCiEventByWorker.clear();
    const state = this.getState();
    this.emit('updated', state);
    return state;
  }

  async checkGhAvailable() {
    try {
      await this.execImpl('gh', ['auth', 'status'], { timeout: 4000 });
      this.ghAvailable = true;
    } catch {
      this.ghAvailable = false;
    }
    return this.ghAvailable;
  }

  start() {
    if (this._gitTimer || this._ghTimer) return;
    const gitMs = Number(process.env.KLI_GIT_POLL_MS || this.config.gitPollIntervalMs || 12_000);
    const ghMs = Number(process.env.KLI_GH_POLL_MS || this.config.ghPollIntervalMs || 45_000);

    setTimeout(() => {
      this.pollGitOnce()
        .then(() => this.pollGitHubOnce())
        .catch(() => {});
    }, 2500);

    if (Number.isFinite(gitMs) && gitMs > 0) {
      this._gitTimer = setInterval(() => {
        this.pollGitOnce().catch(() => {});
      }, gitMs);
      this._gitTimer.unref?.();
    }

    if (Number.isFinite(ghMs) && ghMs > 0) {
      this._ghTimer = setInterval(() => {
        this.pollGitHubOnce().catch(() => {});
      }, ghMs);
      this._ghTimer.unref?.();
    }
  }

  stop() {
    if (this._gitTimer) {
      clearInterval(this._gitTimer);
      this._gitTimer = null;
    }
    if (this._ghTimer) {
      clearInterval(this._ghTimer);
      this._ghTimer = null;
    }
  }

  _isWorkerBusy(tmuxName) {
    const snap = this.usageTrackerImpl?.getSnapshot?.();
    return snap?.sessions?.[tmuxName]?.status === 'green';
  }

  async _isCodexWorkerBusy(tmuxName) {
    if (this._isWorkerBusy(tmuxName)) return true;
    try {
      const cap = await this.capturePaneImpl(tmuxName, { lines: 20, preferAgy: true });
      return isCodexPaneBusy(cap?.output || '');
    } catch {
      return false;
    }
  }

  async _deliverCiEventToWorker(event, { force = false } = {}) {
    if (!force && event.notified) return false;
    if (!force && this._deliveringWorkers.has(event.tmuxName)) return false;

    const workerKind = this.workers[event.tmuxName]?.kind || event.workerKind || 'agy';
    const prompt = formatCiHookPrompt(event);

    this._deliveringWorkers.add(event.tmuxName);
    try {
      // Codex CLI provides `codex queue --thread <uuid> --message <text> --resume`
      // to enqueue messages directly into the session's native queue without touching
      // the TUI prompt box. Fall back to `Tab` (busy) / `Enter` (idle) if unavailable.
      if (workerKind === 'codex') {
        try {
          const threadId = await this.findCodexThreadIdImpl(event.tmuxName);
          if (threadId) {
            await this.execImpl(
              'codex',
              ['queue', '--thread', threadId, '--message', prompt, '--resume'],
              { timeout: 15_000 }
            );
            event.notified = true;
            event.notifiedAt = Date.now();
            event.status = 'queued_codex';
            event.deliveryMethod = 'codex_queue';
            this._pendingCiEventByWorker.delete(event.tmuxName);
            return true;
          }
        } catch (err) {
          // If `codex queue` timed out or output indicates the message was already
          // queued before `--resume` finished, avoid falling back to TUI sendKeys
          // so we never double-queue the same CI notification.
          const combinedOut = `${err?.stdout || ''}\n${err?.stderr || ''}`;
          const maybeQueued =
            Boolean(err?.killed) ||
            err?.code === 'ETIMEDOUT' ||
            /\bqueued\b/i.test(combinedOut);
          if (maybeQueued) {
            event.notified = true;
            event.notifiedAt = Date.now();
            event.status = 'queued_codex';
            event.deliveryMethod = 'codex_queue_unconfirmed';
            this._pendingCiEventByWorker.delete(event.tmuxName);
            return true;
          }
          // fall back to TUI sendKeys below
        }

        const codexBusy = await this._isCodexWorkerBusy(event.tmuxName);
        const submitKey = codexBusy ? 'Tab' : 'Enter';
        try {
          await this.sendKeysImpl(event.tmuxName, prompt, true, {
            preferAgy: true,
            submitKey,
          });
          event.notified = true;
          event.notifiedAt = Date.now();
          event.status = codexBusy ? 'queued_codex' : 'notified';
          event.deliveryMethod = `tui_${submitKey.toLowerCase()}`;
          this._pendingCiEventByWorker.delete(event.tmuxName);
          return true;
        } catch (err) {
          event.status = 'notify_failed';
          event.error = err instanceof Error ? err.message : String(err);
          return false;
        }
      }

      const busy = this._isWorkerBusy(event.tmuxName);
      if (!force && this.config.onlyWhenIdle && busy) {
        event.status = 'queued_busy';
        this._pendingCiEventByWorker.set(event.tmuxName, event);
        return false;
      }

      try {
        await this.sendKeysImpl(event.tmuxName, prompt, true, { preferAgy: true });
        event.notified = true;
        event.notifiedAt = Date.now();
        event.status = 'notified';
        this._pendingCiEventByWorker.delete(event.tmuxName);
        return true;
      } catch (err) {
        event.status = 'notify_failed';
        event.error = err instanceof Error ? err.message : String(err);
        return false;
      }
    } finally {
      this._deliveringWorkers.delete(event.tmuxName);
    }
  }

  async notifyEvent(eventId) {
    const event = this.events.find((e) => e.id === eventId);
    if (!event) throw new Error('CI event not found');
    const ok = await this._deliverCiEventToWorker(event, { force: true });
    this.emit('updated', this.getState());
    return { ok, event, state: this.getState() };
  }

  async _flushQueuedCiEvents(liveSet) {
    for (const [tmuxName, event] of this._pendingCiEventByWorker.entries()) {
      if (!liveSet.has(tmuxName)) {
        this._pendingCiEventByWorker.delete(tmuxName);
        continue;
      }
      if (!this._isWorkerBusy(tmuxName)) {
        const delivered = await this._deliverCiEventToWorker(event, { force: false });
        if (delivered) {
          this.emit('ci-event', { event, state: this.getState() });
          this.emit('updated', this.getState());
        }
      }
    }
  }

  async _evaluateCiTransition(sess, gitInfo, ghInfo) {
    if (!this.config.enabled || !ghInfo) return;
    const kind = sess.kind || 'agy';
    if ((kind !== 'agy' && kind !== 'codex') || sess.suspended) return;

    const ciState = ghInfo.ciState || 'none';
    const remoteSha = ghInfo.pr?.headSha || ghInfo.latestRun?.headSha || '';
    const localSha = gitInfo.headSha || '';
    const headSha = remoteSha || localSha || '';
    const refKey = `${ghInfo.repoSlug}:${gitInfo.branch}`;
    const prev = this._lastCiByWorker.get(sess.tmuxName);

    // Do not overwrite a known state with transient `none` on the same ref/commit
    if (ciState === 'none' && prev && prev.refKey === refKey && shasMatch(prev.headSha, headSha)) {
      return;
    }

    const hasPr = Boolean(ghInfo.pr);
    const isDefaultBranch = DEFAULT_BRANCHES.has(String(gitInfo.branch || '').toLowerCase());
    let isForeignCommit = false;
    if (localSha && remoteSha && !shasMatch(localSha, remoteSha)) {
      if (!hasPr) {
        // On non-PR branches (e.g. `main`), remote CI runs for other commits do not
        // belong to this worker's checkout.
        isForeignCommit = true;
      } else if ((gitInfo.behind || 0) > 0 || (gitInfo.ahead || 0) === 0) {
        // On an open PR, skip if local checkout is behind remote or has no local commits
        // ahead of the PR head (e.g. someone else pushed or checkout is out of sync).
        isForeignCommit = true;
      }
    }

    this._lastCiByWorker.set(sess.tmuxName, {
      refKey,
      headSha,
      ciState,
      foreign: isForeignCommit,
    });

    // Never notify for commits that don't belong to this worker
    if (isForeignCommit) return;

    // Establish initial baseline silently so booting KLI, switching branches, or
    // catching up from a foreign commit doesn't spam workers with old CI runs.
    if (!prev || prev.refKey !== refKey || prev.foreign) return;

    // Ignore unchanged state on the same commit
    if (shasMatch(prev.headSha, headSha) && prev.ciState === ciState) {
      return;
    }

    const shaChanged = Boolean(prev.headSha && headSha && !shasMatch(prev.headSha, headSha));

    const transitionedToFail =
      ciState === 'failing' &&
      (prev.ciState !== 'failing' || shaChanged);

    // On a default branch without an open PR, do not fire `passing -> passing`
    // when HEAD changes (e.g. after `git pull` of an already-green commit).
    const transitionedToPass =
      ciState === 'passing' &&
      (prev.ciState === 'pending' ||
        prev.ciState === 'failing' ||
        (shaChanged && (hasPr || !isDefaultBranch)));

    if (!transitionedToFail && !transitionedToPass) return;

    // Deduplicate per worker + ref + commit + CI state so transient check
    // oscillations or multi-workflow runs never queue duplicate messages.
    const dedupeKey = `${refKey}:${normalizeSha(headSha)}:${ciState}`;
    let notifiedSet = this._notifiedCiByWorker.get(sess.tmuxName);
    if (!notifiedSet) {
      notifiedSet = new Set();
      this._notifiedCiByWorker.set(sess.tmuxName, notifiedSet);
    }
    if (notifiedSet.has(dedupeKey)) {
      return;
    }

    const shouldNotify =
      (transitionedToFail && this.config.notifyOnCiFail) ||
      (transitionedToPass && this.config.notifyOnCiPass);

    const event = {
      id: crypto.randomBytes(4).toString('hex'),
      ts: Date.now(),
      tmuxName: sess.tmuxName,
      workerLabel: sess.label || sess.tmuxName,
      workerKind: sess.kind || 'agy',
      projectId: sess.projectId || null,
      repoSlug: ghInfo.repoSlug,
      branch: gitInfo.branch,
      headSha: headSha || null,
      prNumber: ghInfo.pr?.number || null,
      prTitle: ghInfo.pr?.title || null,
      prUrl: ghInfo.pr?.url || ghInfo.latestRun?.url || null,
      ciState,
      previousCiState: prev.ciState,
      totalChecks: ghInfo.totalChecks || 0,
      passingCount: ghInfo.passingCount || 0,
      failingCount: ghInfo.failingCount || 0,
      failedChecks: ghInfo.failedChecks || [],
      notified: false,
      notifiedAt: null,
      status: shouldNotify ? 'pending' : 'hook_disabled',
    };

    this.events.unshift(event);
    if (this.events.length > 40) this.events.length = 40;

    if (shouldNotify) {
      notifiedSet.add(dedupeKey);
      if (notifiedSet.size > 100) {
        const oldest = notifiedSet.values().next().value;
        notifiedSet.delete(oldest);
      }
      await this._deliverCiEventToWorker(event, { force: false });
    }

    this.emit('ci-event', { event, state: this.getState() });
  }

  async pollGitOnce() {
    if (this._gitPolling) return this.getState();
    this._gitPolling = true;
    try {
      const sessions = await this.listSessionsImpl();
      const workerSessions = sessions.filter((s) => (s.kind || 'agy') !== 'server');
      const liveSet = new Set(workerSessions.map((s) => s.tmuxName));

      // Prune stale workers
      for (const key of Object.keys(this.workers)) {
        if (!liveSet.has(key)) {
          delete this.workers[key];
          this._lastCiByWorker.delete(key);
          this._notifiedCiByWorker.delete(key);
          this._pendingCiEventByWorker.delete(key);
        }
      }

      // Deduplicate git calls across primary cwd, all tmux panes, and nested wrapper repos
      const gitByCwd = new Map();
      const uniqueCwds = new Set();
      const resolvedCwdByWorker = new Map();

      for (const sess of workerSessions) {
        const candidates = resolveCandidateGitDirs(sess);
        for (const c of candidates) {
          uniqueCwds.add(c);
          const nested = findSingleNestedGitRepo(c);
          if (nested) uniqueCwds.add(nested);
        }
        resolvedCwdByWorker.set(sess.tmuxName, candidates);
      }

      await Promise.all(
        Array.from(uniqueCwds).map(async (cwd) => {
          const info = await inspectLocalGitStatus(cwd, this.execImpl);
          if (info) gitByCwd.set(cwd, info);
        })
      );

      for (const sess of workerSessions) {
        const candidates = resolvedCwdByWorker.get(sess.tmuxName) || [];
        let git = null;
        let chosenCwd = sess.currentPath || sess.projectPath || null;

        // Prefer the first candidate (currentPath -> projectPath -> other panes) that is a git repo
        for (const c of candidates) {
          const info = gitByCwd.get(c);
          if (info?.isGit) {
            git = info;
            chosenCwd = c;
            break;
          }
          const nested = findSingleNestedGitRepo(c);
          if (nested && gitByCwd.get(nested)?.isGit) {
            git = gitByCwd.get(nested);
            chosenCwd = nested;
            break;
          }
        }
        if (!git && chosenCwd) {
          git = gitByCwd.get(chosenCwd) || null;
        }

        const cacheKey = git?.repoSlug && git?.branch
          ? `${git.repoSlug}|${git.upstreamRepoSlug || ''}:${git.branch}`
          : null;
        const gh = cacheKey ? this._ghCache.get(cacheKey) || null : null;

        this.workers[sess.tmuxName] = {
          tmuxName: sess.tmuxName,
          label: sess.label,
          kind: sess.kind || 'agy',
          projectId: sess.projectId || null,
          cwd: chosenCwd,
          git,
          github: gh,
        };
      }

      this.lastGitPollAt = Date.now();
      await this._flushQueuedCiEvents(liveSet);
      this.emit('updated', this.getState());
      return this.getState();
    } finally {
      this._gitPolling = false;
    }
  }

  async pollGitHubOnce({ forceRefresh = false } = {}) {
    if (this._ghPolling) return this.getState();
    if (!this.config.enabled && !forceRefresh) return this.getState();
    this._ghPolling = true;
    try {
      if (this.ghAvailable === null || forceRefresh) {
        await this.checkGhAvailable();
      }
      if (!this.ghAvailable) {
        return this.getState();
      }

      if (Object.keys(this.workers).length === 0) {
        await this.pollGitOnce();
      }

      const sessions = await this.listSessionsImpl();
      const sessionByName = new Map(sessions.map((s) => [s.tmuxName, s]));

      // Deduplicate GitHub queries by (repoSlug, upstreamRepoSlug, branch)
      const targets = new Map();
      for (const worker of Object.values(this.workers)) {
        const g = worker.git;
        if (g?.isGit && (g.repoSlug || g.upstreamRepoSlug) && g.branch && !g.detached) {
          const key = `${g.repoSlug}|${g.upstreamRepoSlug || ''}:${g.branch}`;
          if (!targets.has(key)) {
            targets.set(key, {
              repoSlug: g.repoSlug,
              upstreamRepoSlug: g.upstreamRepoSlug || null,
              branch: g.branch,
            });
          }
        }
      }

      await Promise.all(
        Array.from(targets.entries()).map(
          async ([key, { repoSlug, upstreamRepoSlug, branch }]) => {
            const info = await fetchGitHubBranchInfo(
              repoSlug,
              branch,
              this.execImpl,
              upstreamRepoSlug
            );
            if (info) {
              this._ghCache.set(key, info);
            }
          }
        )
      );

      for (const [tmuxName, worker] of Object.entries(this.workers)) {
        const g = worker.git;
        const key = g?.repoSlug && g?.branch
          ? `${g.repoSlug}|${g.upstreamRepoSlug || ''}:${g.branch}`
          : null;
        const gh = key ? this._ghCache.get(key) || null : null;
        worker.github = gh;

        const sess = sessionByName.get(tmuxName);
        if (sess && g && gh) {
          await this._evaluateCiTransition(sess, g, gh);
        }
      }

      this.lastGhPollAt = Date.now();
      this.emit('updated', this.getState());
      return this.getState();
    } finally {
      this._ghPolling = false;
    }
  }

  async refreshNow() {
    await this.pollGitOnce();
    await this.pollGitHubOnce({ forceRefresh: true });
    return this.getState();
  }
}

export const githubMonitor = new GitHubMonitor();
