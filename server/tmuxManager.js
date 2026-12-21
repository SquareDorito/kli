import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { slugify } from './projects.js';
import { tmuxBackend } from './backends/tmuxBackend.js';
import { rexBackend } from './backends/rexBackend.js';
import {
  conversationExistsOnDisk,
  discoverLiveAgyMappings,
  isValidConversationId,
  mergeAgyMappingIntoMeta,
} from './agySessionTracker.js';

const execFileAsync = promisify(execFile);
const DATA_DIR = path.resolve(process.cwd(), 'data');
const SESSIONS_META_FILE = path.join(DATA_DIR, 'sessions.json');
const MESSAGES_FILE = path.join(DATA_DIR, 'messages.json');

const SESSION_PREFIX = 'kli_';

export function isAgentWorkerKind(kind) {
  const k = kind || 'agy';
  return k === 'agy' || k === 'codex';
}
export const WORKER_CODENAMES = [
  'atlas', 'vega', 'nova', 'pulse', 'orion', 'flux', 'spark', 'echo',
  'zenith', 'kestrel', 'cobalt', 'cipher', 'lyra', 'rigel', 'draco', 'helix',
  'quill', 'stride', 'beacon', 'prism', 'apex', 'nimbus', 'vertex', 'solis',
];

function generateUniqueWorkerName(existingLabels = []) {
  const taken = new Set(existingLabels.map((l) => String(l || '').toLowerCase()));
  for (const name of WORKER_CODENAMES) {
    if (!taken.has(name)) return name;
  }
  for (let i = 1; i < 1000; i += 1) {
    const candidate = `worker-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `worker-${crypto.randomBytes(2).toString('hex')}`;
}

export function normalizeWorkerLabel(rawLabel, { concise = false, maxWords = 3, maxLen = 36 } = {}) {
  let cleaned = String(rawLabel || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (concise) {
    cleaned = cleaned
      .replace(/^["'`[\]().,:;!?\-]+|["'`[\]().,:;!?\-]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const words = cleaned.split(' ').filter(Boolean).slice(0, maxWords);
    cleaned = words.join(' ');
    if (cleaned.length > maxLen) {
      cleaned = cleaned.slice(0, maxLen).trim();
    }
  }
  return cleaned;
}

let cachedSessionMeta = null;
let cachedSessionMetaMtimeMs = 0;

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function loadSessionMeta() {
  ensureDataDir();
  try {
    const st = fs.statSync(SESSIONS_META_FILE);
    if (cachedSessionMeta && st.mtimeMs === cachedSessionMetaMtimeMs) {
      return cachedSessionMeta;
    }
    const parsed = JSON.parse(fs.readFileSync(SESSIONS_META_FILE, 'utf-8')) || {};
    cachedSessionMeta = parsed;
    cachedSessionMetaMtimeMs = st.mtimeMs;
    return cachedSessionMeta;
  } catch {
    cachedSessionMeta = {};
    cachedSessionMetaMtimeMs = 0;
    return cachedSessionMeta;
  }
}

function saveSessionMeta(meta) {
  ensureDataDir();
  const tmpFile = `${SESSIONS_META_FILE}.tmp.${process.pid}`;
  fs.writeFileSync(tmpFile, JSON.stringify(meta, null, 2));
  fs.renameSync(tmpFile, SESSIONS_META_FILE);
  try {
    cachedSessionMeta = meta;
    cachedSessionMetaMtimeMs = fs.statSync(SESSIONS_META_FILE).mtimeMs;
  } catch {
    cachedSessionMeta = meta;
    cachedSessionMetaMtimeMs = 0;
  }
}

export function getSessionMeta(tmuxName) {
  const all = loadSessionMeta();
  return all[tmuxName] || null;
}

export function hasActiveKindInMeta(kind) {
  const all = loadSessionMeta();
  for (const [tmuxName, meta] of Object.entries(all)) {
    if (!tmuxName.startsWith(SESSION_PREFIX) || !meta || meta.suspended) continue;
    if ((meta.kind || 'agy') === kind) return true;
  }
  return false;
}

export function updateSessionMeta(tmuxName, patch) {
  const all = { ...loadSessionMeta() };
  all[tmuxName] = { ...(all[tmuxName] || {}), ...patch };
  saveSessionMeta(all);
  return all[tmuxName];
}

/**
 * Dynamically records an agy conversation <-> tmux window/pane mapping (e.g. from hooks).
 */
export function recordSessionAgyMapping(
  tmuxName,
  { conversationId, windowId = null, windowIndex = null, paneId = null, agyPid = null, source = 'hook' } = {}
) {
  if (!tmuxName || !tmuxName.startsWith(SESSION_PREFIX)) return null;
  if (!isValidConversationId(conversationId)) return null;

  const all = loadSessionMeta();
  const existing = all[tmuxName] || { tmuxName };
  const { changed, nextMeta } = mergeAgyMappingIntoMeta(existing, {
    conversationId,
    windowId,
    windowIndex,
    paneId,
    agyPid,
    source,
  });
  if (changed) {
    all[tmuxName] = nextMeta;
    saveSessionMeta(all);
  }
  return nextMeta;
}

/**
 * Dynamically discovers live agy processes via OS presence locks + process tree + tmux panes
 * and updates data/sessions.json for any KLI worker whose active conversation or pane changed.
 */
export async function syncLiveAgySessionMappings({ targetTmuxName = null } = {}) {
  const { bySession, entries } = await discoverLiveAgyMappings();
  if (bySession.size === 0) {
    return { updated: [], bySession, entries };
  }

  const all = loadSessionMeta();
  let dirty = false;
  const updated = [];

  for (const [tmuxName, bucket] of bySession.entries()) {
    if (!tmuxName.startsWith(SESSION_PREFIX)) continue;
    if (targetTmuxName && tmuxName !== targetTmuxName) continue;
    const primary = bucket.primary;
    if (!primary || !isValidConversationId(primary.conversationId)) continue;

    const existing = all[tmuxName] || { tmuxName };
    const { changed, nextMeta } = mergeAgyMappingIntoMeta(existing, {
      conversationId: primary.conversationId,
      windowId: primary.windowId,
      windowIndex: primary.windowIndex,
      paneId: primary.paneId,
      agyPid: primary.agyPid,
      source: 'lsof',
      windowsMap: bucket.windows,
    });
    if (changed) {
      all[tmuxName] = nextMeta;
      dirty = true;
      updated.push({
        tmuxName,
        conversationId: nextMeta.agyConversationId,
        windowId: nextMeta.agyWindowId,
        paneId: nextMeta.agyPaneId,
      });
    }
  }

  if (dirty) {
    saveSessionMeta(all);
  }

  return { updated, bySession, entries };
}

function shellQuote(arg) {
  return `'${String(arg).replace(/'/g, `'\\''`)}'`;
}

function getBackendForMeta(meta) {
  return meta?.backend === 'rex' ? 'rex' : 'tmux';
}

async function resolveSessionTarget(tmuxName) {
  const meta = getSessionMeta(tmuxName) || {};
  const backend = getBackendForMeta(meta);
  if (backend === 'rex') {
    let rexSessionId = meta.rexSessionId || null;
    if (!rexSessionId) {
      const liveRex = await rexBackend.listSessions(loadSessionMeta(), { forceRefresh: true });
      const found = liveRex.find((s) => s.tmuxName === tmuxName);
      rexSessionId = found?.rexSessionId || tmuxName;
    }
    return { backend: 'rex', driver: rexBackend, id: rexSessionId, meta };
  }
  return { backend: 'tmux', driver: tmuxBackend, id: tmuxName, meta };
}

let cachedEnvInfo = null;
let cachedEnvAt = 0;
let envCheckInFlight = null;
const ENV_CACHE_TTL_MS = 60_000;

export async function checkEnvironment({ forceRefresh = false } = {}) {
  const now = Date.now();
  if (!forceRefresh && cachedEnvInfo && now - cachedEnvAt < ENV_CACHE_TTL_MS) {
    return cachedEnvInfo;
  }
  if (!forceRefresh && envCheckInFlight) {
    return envCheckInFlight;
  }
  envCheckInFlight = (async () => {
    const [tmuxVer, rexVer, agyBin] = await Promise.all([
      tmuxBackend.checkAvailable(),
      rexBackend.checkAvailable(),
      (async () => {
        try {
          const { stdout } = await execFileAsync('which', ['agy'], { timeout: 2000 });
          return stdout.trim() || null;
        } catch {
          const fallback = path.join(process.env.HOME || '', '.local', 'bin', 'agy');
          return fs.existsSync(fallback) ? fallback : null;
        }
      })(),
    ]);
    cachedEnvInfo = { tmux: tmuxVer, rex: rexVer, agy: agyBin };
    cachedEnvAt = Date.now();
    return cachedEnvInfo;
  })();
  try {
    return await envCheckInFlight;
  } finally {
    envCheckInFlight = null;
  }
}

let cachedSessionsList = null;
let cachedSessionsListAt = 0;
let sessionsListInFlight = null;
const SESSIONS_LIST_CACHE_TTL_MS = 1500;

export function invalidateSessionListCache() {
  cachedSessionsList = null;
  cachedSessionsListAt = 0;
}

export async function listTmuxSessions({ forceRefresh = false } = {}) {
  const now = Date.now();
  if (!forceRefresh && cachedSessionsList && now - cachedSessionsListAt < SESSIONS_LIST_CACHE_TTL_MS) {
    return cachedSessionsList;
  }
  if (!forceRefresh && sessionsListInFlight) {
    return sessionsListInFlight;
  }
  sessionsListInFlight = (async () => {
    const metaAll = loadSessionMeta();
    const [tmuxSessions, rexSessions] = await Promise.all([
      tmuxBackend.listSessions(metaAll),
      rexBackend.listSessions(metaAll),
    ]);
    const live = [...tmuxSessions, ...rexSessions];
    const liveNames = new Set(live.map((s) => s.tmuxName));
    const suspended = [];

    for (const [tmuxName, meta] of Object.entries(metaAll)) {
      if (!tmuxName.startsWith(SESSION_PREFIX) || !meta || !meta.suspended) continue;
      if (liveNames.has(tmuxName)) continue;
      suspended.push({
        tmuxName,
        label: meta.label || tmuxName.replace(SESSION_PREFIX, ''),
        projectId: meta.projectId || null,
        projectPath: meta.projectPath || null,
        kind: meta.kind || 'agy',
        model: meta.model || 'default',
        mode: meta.mode || 'auto',
        effort: meta.effort || 'medium',
        sandbox: Boolean(meta.sandbox),
        backend: getBackendForMeta(meta),
        attached: false,
        suspended: true,
        suspendedAt: meta.suspendedAt || null,
        createdAt: meta.createdAt || null,
        agyConversationId: meta.agyConversationId || null,
        agyWindowId: meta.agyWindowId || null,
        agyWindowIndex: meta.agyWindowIndex ?? null,
        agyPaneId: meta.agyPaneId || null,
        currentPath: meta.projectPath || null,
        currentCommand: 'sleeping',
      });
    }

    const result = [...live, ...suspended]
      .map((session, idx) => {
        const meta = metaAll[session.tmuxName];
        const base =
          session.kind === 'codex'
            ? {
                ...session,
                codexCompactPct: meta?.codexCompactPct ?? null,
                codexCompactTokenLimit: meta?.codexCompactTokenLimit ?? null,
              }
            : session;
        return {
          session: base,
          sortOrder: typeof meta?.sortOrder === 'number' ? meta.sortOrder : Number.MAX_SAFE_INTEGER,
          idx,
        };
      })
      .sort((a, b) => (a.sortOrder !== b.sortOrder ? a.sortOrder - b.sortOrder : a.idx - b.idx))
      .map((item) => item.session);
    cachedSessionsList = result;
    cachedSessionsListAt = Date.now();
    return result;
  })();
  try {
    return await sessionsListInFlight;
  } finally {
    sessionsListInFlight = null;
  }
}

async function buildLaunchSpec({
  sessionName = '',
  kind = 'agy',
  model = '',
  mode = 'auto',
  effort = 'medium',
  sandbox = false,
  continueLast = false,
  resumeConversationId = '',
  codexCompactTokenLimit = null,
  initialPrompt = '',
  customCommand = '',
} = {}) {
  const userShell = process.env.SHELL || '/bin/zsh';
  const envExports = sessionName
    ? `export KLI_SESSION_NAME=${shellQuote(sessionName)} KLI_CALLER_SESSION=${shellQuote(sessionName)}; `
    : '';

  if (kind === 'shell') {
    const script = envExports ? `${envExports}exec ${userShell}` : null;
    return {
      launchScript: script,
      tmuxCommand: script ? `${userShell} -lc ${shellQuote(script)}` : userShell,
    };
  }

  if (kind === 'server' && customCommand) {
    const script = `${envExports}${customCommand}; echo ""; echo "[dev server exited — press Enter for shell]"; exec ${userShell}`;
    return {
      launchScript: script,
      tmuxCommand: `${userShell} -lc ${shellQuote(script)}`,
    };
  }

  if (kind === 'codex') {
    const args = ['codex', '--yolo', '--dangerously-bypass-hook-trust'];
    // Skip interactive zsh shell_snapshot (~550ms+ with OMZ/p10k) unless explicitly enabled
    if (process.env.KLI_CODEX_SHELL_SNAPSHOT !== '1') {
      args.push('--disable', 'shell_snapshot');
    }
    if (model && model !== 'default') args.push('--model', model);
    if (codexCompactTokenLimit !== null) {
      args.push('-c', 'model_auto_compact_token_limit=' + codexCompactTokenLimit);
    }
    if (continueLast) args.push('resume', '--last');
    if (initialPrompt && initialPrompt.trim()) args.push(initialPrompt.trim());
    const line = args.map(shellQuote).join(' ');
    const script = `${envExports}${line}; echo ""; echo "[codex exited — press Enter for shell or run codex again]"; exec ${userShell}`;
    return { launchScript: script, tmuxCommand: `${userShell} -lc ${shellQuote(script)}` };
  }

  const envInfo = await checkEnvironment();
  const agyBin = envInfo.agy || 'agy';
  const args = [agyBin];
  if (model && model !== 'default') {
    args.push('--model', model);
  }
  if (mode && ['auto', 'plan', 'accept-edits'].includes(mode)) {
    args.push('--mode', mode);
  }
  if (effort && ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) {
    args.push('--effort', effort);
  }
  if (sandbox) {
    args.push('--sandbox');
  }
  const canResumeExact =
    resumeConversationId && conversationExistsOnDisk(resumeConversationId);
  if (canResumeExact) {
    args.push('--resume', resumeConversationId.trim());
  } else if (continueLast) {
    args.push('--continue');
  }
  if (initialPrompt && initialPrompt.trim()) {
    args.push('-i', initialPrompt.trim());
  }
  const agyLine = args.map(shellQuote).join(' ');
  const script = `${envExports}${agyLine}; echo ""; echo "[agy exited — press Enter for shell or run agy again]"; exec ${userShell}`;
  return {
    launchScript: script,
    tmuxCommand: `${userShell} -lc ${shellQuote(script)}`,
  };
}

export async function createTmuxSession({
  projectId,
  projectName,
  projectPath,
  label,
  kind = 'agy',
  model = '',
  mode = 'auto',
  effort = 'medium',
  sandbox = false,
  continueLast = false,
  initialPrompt = '',
  customCommand = '',
  port = null,
  backend = 'tmux',
}) {
  const chosenBackend = backend === 'rex' ? 'rex' : 'tmux';
  if (chosenBackend === 'rex') {
    const rexVer = await rexBackend.checkAvailable();
    if (!rexVer) {
      throw new Error('Rex CLI is not available on this machine');
    }
  }

  const maxWorkers = Number(process.env.KLI_MAX_WORKERS || 16);
  const currentSessions = await listTmuxSessions();
  const liveCount = currentSessions.filter((s) => !s.suspended).length;
  if (Number.isFinite(maxWorkers) && maxWorkers > 0 && liveCount >= maxWorkers) {
    throw new Error(
      `Worker limit reached (${liveCount}/${maxWorkers}). Kill or sleep an unused worker, or raise KLI_MAX_WORKERS.`
    );
  }

  const cwd = projectPath && fs.existsSync(projectPath) ? projectPath : process.cwd();
  const existingLabels = currentSessions.map((s) => s.label);
  const projPrefix = (projectName || path.basename(cwd) || '').trim();
  const baseLabel =
    label && label.trim() ? label.trim() : generateUniqueWorkerName(existingLabels);
  let workerLabel =
    projPrefix && !baseLabel.toLowerCase().startsWith(`${projPrefix.toLowerCase()} `)
      ? `${projPrefix} ${baseLabel}`
      : baseLabel;
  if (existingLabels.some((l) => l.toLowerCase() === workerLabel.toLowerCase())) {
    workerLabel = `${workerLabel}-${crypto.randomBytes(1).toString('hex')}`;
  }

  const baseSlug = slugify(label || projectName || path.basename(cwd));
  const suffix = crypto.randomBytes(2).toString('hex');
  const tmuxName = `${SESSION_PREFIX}${baseSlug}_${suffix}`;

  const effectiveCodexLimit =
    kind === 'codex' ? resolveEffectiveCodexCompactLimit(null) : null;

  const { launchScript, tmuxCommand } = await buildLaunchSpec({
    sessionName: tmuxName,
    kind,
    model,
    mode,
    effort,
    sandbox,
    continueLast,
    codexCompactTokenLimit: effectiveCodexLimit,
    initialPrompt,
    customCommand,
  });

  const sessionEnv = {
    KLI_SESSION_NAME: tmuxName,
    KLI_CALLER_SESSION: tmuxName,
  };

  let rexSessionId = null;
  if (chosenBackend === 'rex') {
    const created = await rexBackend.createSession({
      name: tmuxName,
      rexLabel: workerLabel,
      cwd,
      launchScript,
      env: sessionEnv,
    });
    rexSessionId = created.rexSessionId;
  } else {
    await tmuxBackend.createSession({
      name: tmuxName,
      cwd,
      launchCmd: tmuxCommand,
      env: sessionEnv,
    });
  }

  const meta = {
    tmuxName,
    backend: chosenBackend,
    ...(rexSessionId ? { rexSessionId } : {}),
    label: workerLabel,
    labelSource: label && label.trim() ? 'manual' : 'default',
    projectId: projectId || null,
    projectPath: cwd,
    kind,
    model: model || 'default',
    mode: mode || 'auto',
    effort: effort || 'medium',
    sandbox: Boolean(sandbox),
    ...(customCommand ? { customCommand } : {}),
    ...(port ? { port: Number(port) } : {}),
    createdAt: new Date().toISOString(),
  };

  updateSessionMeta(tmuxName, meta);
  invalidateSessionListCache();
  return meta;
}

let codexCompactDefaultProvider = null;

export function setCodexCompactDefaultProvider(fn) {
  codexCompactDefaultProvider = typeof fn === 'function' ? fn : null;
}

export function resolveEffectiveCodexCompactLimit(explicitTokenLimit = null, contextWindowTokens = 200000) {
  if (explicitTokenLimit !== null && explicitTokenLimit !== undefined) {
    return explicitTokenLimit;
  }
  const cfg = codexCompactDefaultProvider ? codexCompactDefaultProvider() : null;
  if (!cfg || cfg.codexAutocompactEnabled === false) return null;
  const pct = Number(cfg.codexAutocompactThresholdPct);
  if (!Number.isFinite(pct) || pct < 10 || pct > 99) return null;
  return computeCodexCompactTokenLimit(pct, contextWindowTokens);
}

export function computeCodexCompactTokenLimit(pct, contextWindowTokens = 200000) {
  const windowTokens =
    Number.isFinite(contextWindowTokens) && contextWindowTokens > 0
      ? contextWindowTokens
      : 200000;
  return Math.max(1000, Math.round((pct / 100) * windowTokens));
}

export function setCodexCompactTokenLimit(tmuxName, input) {
  if (!tmuxName.startsWith(SESSION_PREFIX) || getSessionMeta(tmuxName)?.kind !== 'codex') {
    throw new Error('Select a Codex worker');
  }

  // Support both `{ pct, tokenLimit, contextWindowTokens }` and legacy `(tmuxName, tokenLimit)`
  const opts =
    input !== null && typeof input === 'object' ? input : { tokenLimit: input };

  if (opts.pct !== undefined) {
    if (opts.pct === null || opts.pct === '') {
      return updateSessionMeta(tmuxName, {
        codexCompactPct: null,
        codexCompactTokenLimit: null,
      });
    }
    const pct = Math.round(Number(opts.pct));
    if (!Number.isFinite(pct) || pct < 10 || pct > 99) {
      throw new Error('Enter a compaction percentage between 10% and 99%');
    }
    const tokenLimit = computeCodexCompactTokenLimit(pct, opts.contextWindowTokens);
    return updateSessionMeta(tmuxName, {
      codexCompactPct: pct,
      codexCompactTokenLimit: tokenLimit,
    });
  }

  const limit = opts.tokenLimit ?? null;
  if (limit !== null && (!Number.isSafeInteger(limit) || limit < 1)) {
    throw new Error('Enter a positive whole number of tokens or use the default');
  }
  const pct =
    limit !== null && Number.isFinite(opts.contextWindowTokens) && opts.contextWindowTokens > 0
      ? Math.min(99, Math.max(10, Math.round((limit / opts.contextWindowTokens) * 100)))
      : null;
  return updateSessionMeta(tmuxName, {
    codexCompactPct: pct,
    codexCompactTokenLimit: limit,
  });
}

export function reorderSessions(orderedNames) {
  if (!Array.isArray(orderedNames)) {
    throw new Error('tmuxNames must be an array');
  }
  const meta = loadSessionMeta();
  let order = 0;
  const seen = new Set();
  for (const rawName of orderedNames) {
    const name = String(rawName || '');
    if (!name.startsWith(SESSION_PREFIX) || seen.has(name)) continue;
    seen.add(name);
    meta[name] = { ...(meta[name] || {}), sortOrder: order++ };
  }
  for (const name of Object.keys(meta)) {
    if (!name.startsWith(SESSION_PREFIX) || seen.has(name)) continue;
    meta[name] = { ...(meta[name] || {}), sortOrder: order++ };
  }
  saveSessionMeta(meta);
  invalidateSessionListCache();
  return { ok: true, count: seen.size };
}

export async function renameTmuxSession(
  tmuxName,
  label,
  { concise = false, source = 'manual' } = {}
) {
  if (!tmuxName || !tmuxName.startsWith(SESSION_PREFIX)) {
    throw new Error('Invalid KLI session name');
  }
  const normalized = normalizeWorkerLabel(label, { concise });
  if (!normalized) throw new Error('Session name cannot be empty');

  const existing = await listTmuxSessions();
  let finalLabel = normalized;
  if (
    existing.some(
      (s) => s.tmuxName !== tmuxName && s.label.toLowerCase() === finalLabel.toLowerCase()
    )
  ) {
    if (concise) {
      finalLabel = `${finalLabel} ${crypto.randomBytes(1).toString('hex')}`;
    } else {
      throw new Error(`Worker name "${finalLabel}" is already in use`);
    }
  }

  const updated = updateSessionMeta(tmuxName, { label: finalLabel, labelSource: source });
  if (updated?.backend === 'rex' && updated?.rexSessionId) {
    await rexBackend.renameSession(updated.rexSessionId, finalLabel);
  }
  invalidateSessionListCache();
  return updated;
}

export async function killTmuxSession(tmuxName) {
  if (!tmuxName || !tmuxName.startsWith(SESSION_PREFIX)) {
    throw new Error('Invalid KLI session name');
  }
  const { driver, id } = await resolveSessionTarget(tmuxName);
  await driver.killSession(id);

  const all = { ...loadSessionMeta() };
  delete all[tmuxName];
  saveSessionMeta(all);
  invalidateSessionListCache();
  return { killed: tmuxName };
}

export async function suspendTmuxSession(tmuxName) {
  if (!tmuxName || !tmuxName.startsWith(SESSION_PREFIX)) {
    throw new Error('Invalid KLI session name');
  }
  const meta = getSessionMeta(tmuxName);
  if (!meta) {
    throw new Error('Worker metadata not found');
  }
  // Snapshot the live agy conversation ID before killing the session so wake resumes it accurately
  if ((meta.kind || 'agy') === 'agy') {
    await syncLiveAgySessionMappings({ targetTmuxName: tmuxName }).catch(() => {});
  }
  const { driver, id } = await resolveSessionTarget(tmuxName);
  await driver.killSession(id);
  updateSessionMeta(tmuxName, {
    suspended: true,
    suspendedAt: new Date().toISOString(),
  });
  invalidateSessionListCache();
  return { suspended: tmuxName, label: meta.label || tmuxName };
}

export async function wakeTmuxSession(tmuxName) {
  if (!tmuxName || !tmuxName.startsWith(SESSION_PREFIX)) {
    throw new Error('Invalid KLI session name');
  }
  const meta = getSessionMeta(tmuxName);
  if (!meta) {
    throw new Error('Worker metadata not found');
  }

  const liveSessions = await listTmuxSessions();
  const alreadyLive = liveSessions.find((s) => s.tmuxName === tmuxName && !s.suspended);
  if (alreadyLive) {
    if (meta.suspended) {
      updateSessionMeta(tmuxName, { suspended: false, suspendedAt: null });
    }
    return { woke: tmuxName, alreadyRunning: true, session: alreadyLive };
  }

  const cwd =
    meta.projectPath && fs.existsSync(meta.projectPath) ? meta.projectPath : process.cwd();
  const kind = meta.kind || 'agy';
  const isAgent = isAgentWorkerKind(kind);
  const backend = getBackendForMeta(meta);

  const { launchScript, tmuxCommand } = await buildLaunchSpec({
    sessionName: tmuxName,
    kind,
    model: meta.model && meta.model !== 'default' ? meta.model : '',
    mode: meta.mode || 'auto',
    effort: meta.effort || 'medium',
    sandbox: Boolean(meta.sandbox),
    continueLast: isAgent,
    resumeConversationId: kind === 'agy' ? meta.agyConversationId || '' : '',
    codexCompactTokenLimit:
      kind === 'codex'
        ? resolveEffectiveCodexCompactLimit(meta.codexCompactTokenLimit ?? null)
        : null,
    customCommand: meta.customCommand || '',
  });

  const sessionEnv = {
    KLI_SESSION_NAME: tmuxName,
    KLI_CALLER_SESSION: tmuxName,
  };

  if (backend === 'rex') {
    const rexVer = await rexBackend.checkAvailable();
    if (!rexVer) {
      throw new Error('Rex CLI is not available on this machine');
    }
    const created = await rexBackend.createSession({
      name: tmuxName,
      rexLabel: meta.label || tmuxName,
      cwd,
      launchScript,
      env: sessionEnv,
    });
    updateSessionMeta(tmuxName, {
      rexSessionId: created.rexSessionId,
      suspended: false,
      suspendedAt: null,
      resumedAt: new Date().toISOString(),
    });
  } else {
    await tmuxBackend.createSession({
      name: tmuxName,
      cwd,
      launchCmd: tmuxCommand,
      env: sessionEnv,
      applyConf: true,
    });
    updateSessionMeta(tmuxName, {
      suspended: false,
      suspendedAt: null,
      resumedAt: new Date().toISOString(),
    });
  }

  invalidateSessionListCache();
  return { woke: tmuxName, label: meta.label || tmuxName, backend };
}

export async function suspendIdleWorkers({ excludeTmuxName = null, usageTracker = null } = {}) {
  const sessions = await listTmuxSessions();
  const liveAgents = sessions.filter((s) => isAgentWorkerKind(s.kind) && !s.suspended);
  const snap = usageTracker ? usageTracker.getSnapshot() : null;

  const suspended = [];
  const skipped = [];

  for (const sess of liveAgents) {
    if (excludeTmuxName && sess.tmuxName === excludeTmuxName) {
      skipped.push({ tmuxName: sess.tmuxName, label: sess.label, reason: 'active' });
      continue;
    }
    const status = snap?.sessions?.[sess.tmuxName]?.status;
    if (status === 'green') {
      skipped.push({ tmuxName: sess.tmuxName, label: sess.label, reason: 'busy' });
      continue;
    }
    try {
      await suspendTmuxSession(sess.tmuxName);
      suspended.push({ tmuxName: sess.tmuxName, label: sess.label });
    } catch (err) {
      skipped.push({ tmuxName: sess.tmuxName, label: sess.label, reason: err.message });
    }
  }

  return { suspended, skipped };
}

export async function killProjectSessions({ projectId, projectPath = null } = {}) {
  if (!projectId && !projectPath) return { killedSessions: [] };

  const matchesProject = (entry) =>
    (projectId && entry?.projectId === projectId) ||
    (!entry?.projectId && projectPath && entry?.projectPath === projectPath);

  const [liveSessions, metaAll] = await Promise.all([
    listTmuxSessions(),
    Promise.resolve(loadSessionMeta()),
  ]);

  const targets = new Set();
  for (const s of liveSessions) {
    if (matchesProject(s)) targets.add(s.tmuxName);
  }
  for (const [tmuxName, meta] of Object.entries(metaAll)) {
    if (tmuxName.startsWith(SESSION_PREFIX) && matchesProject(meta)) {
      targets.add(tmuxName);
    }
  }

  const killedSessions = [];
  for (const tmuxName of targets) {
    try {
      await killTmuxSession(tmuxName);
      killedSessions.push(tmuxName);
    } catch {
      // ignore individual kill failures
    }
  }

  return { killedSessions };
}

export async function restartTmuxSession(tmuxName) {
  if (!tmuxName || !tmuxName.startsWith(SESSION_PREFIX)) {
    throw new Error('Invalid KLI session name');
  }
  const sessions = await listTmuxSessions();
  const sess = sessions.find((s) => s.tmuxName === tmuxName);
  if (!sess) {
    throw new Error('Worker session is not running');
  }

  // Dynamically refresh the live tmux-window <-> agy-conversation mapping right before restarting
  // so any interactive /resume or /new switches are preserved accurately.
  if ((sess.kind || 'agy') === 'agy') {
    await syncLiveAgySessionMappings({ targetTmuxName: tmuxName }).catch(() => {});
  }

  const meta = loadSessionMeta()[tmuxName] || {};
  const backend = getBackendForMeta(meta);
  const cwd =
    (meta.projectPath && fs.existsSync(meta.projectPath) && meta.projectPath) ||
    (sess.currentPath && fs.existsSync(sess.currentPath) && sess.currentPath) ||
    process.cwd();

  const kind = meta.kind || 'agy';
  const isAgent = isAgentWorkerKind(kind);
  const resumeConversationId = kind === 'agy' ? meta.agyConversationId || '' : '';

  const { launchScript, tmuxCommand } = await buildLaunchSpec({
    sessionName: tmuxName,
    kind,
    model: meta.model || '',
    mode: meta.mode || 'auto',
    effort: meta.effort || 'medium',
    sandbox: Boolean(meta.sandbox),
    continueLast: isAgent,
    resumeConversationId,
    codexCompactTokenLimit:
      kind === 'codex'
        ? resolveEffectiveCodexCompactLimit(meta.codexCompactTokenLimit ?? null)
        : null,
    customCommand: meta.customCommand || '',
  });

  const sessionEnv = {
    KLI_SESSION_NAME: tmuxName,
    KLI_CALLER_SESSION: tmuxName,
  };

  if (backend === 'rex') {
    const res = await rexBackend.restartSession(meta.rexSessionId || sess.rexSessionId, {
      name: tmuxName,
      rexLabel: meta.label || sess.label || tmuxName,
      cwd,
      launchScript,
      env: sessionEnv,
    });
    updateSessionMeta(tmuxName, {
      rexSessionId: res.rexSessionId,
      restartedAt: new Date().toISOString(),
    });
    invalidateSessionListCache();
    return {
      restarted: tmuxName,
      target: res.target,
      rexSessionId: res.rexSessionId,
      resumedConversationId: resumeConversationId || null,
    };
  }

  const res = await tmuxBackend.restartSession(tmuxName, {
    cwd,
    launchCmd: tmuxCommand,
    preferAgy: true,
    targetPaneId: meta.agyPaneId || null,
    env: sessionEnv,
  });
  updateSessionMeta(tmuxName, { restartedAt: new Date().toISOString() });
  invalidateSessionListCache();
  return { ...res, resumedConversationId: resumeConversationId || null };
}

export async function reloadTmuxConfig() {
  await tmuxBackend.sourceThemeConf();
}

export async function recycleAllKliTmuxSessions() {
  if (hasActiveKindInMeta('agy')) {
    await syncLiveAgySessionMappings().catch(() => {});
  }
  const res = await tmuxBackend.recycleAllKliSessions();
  invalidateSessionListCache();
  return res;
}

async function runWithConcurrency(items, concurrency, fn) {
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  let idx = 0;
  const workers = Array.from({ length: limit }, async () => {
    while (idx < items.length) {
      const current = idx;
      idx += 1;
      await fn(items[current], current);
    }
  });
  await Promise.all(workers);
}

export async function restartAllAgyWorkers({
  skipBusy = false,
  usageTracker = null,
  excludeTmuxNames = null,
} = {}) {
  await tmuxBackend.sourceThemeConf();
  const sessions = await listTmuxSessions({ forceRefresh: true });
  const agentSessions = sessions.filter((s) => isAgentWorkerKind(s.kind) && !s.suspended);
  const snap = usageTracker ? usageTracker.getSnapshot() : null;
  const excludeSet = excludeTmuxNames ? new Set(excludeTmuxNames) : null;

  const restarted = [];
  const skipped = [];
  const failed = [];
  const toRestart = [];

  for (const sess of agentSessions) {
    if (excludeSet?.has(sess.tmuxName)) {
      skipped.push({ tmuxName: sess.tmuxName, label: sess.label, reason: 'just_recreated' });
      continue;
    }
    const isBusy = snap?.sessions?.[sess.tmuxName]?.status === 'green';
    if (skipBusy && isBusy) {
      skipped.push({ tmuxName: sess.tmuxName, label: sess.label, reason: 'busy' });
      continue;
    }
    toRestart.push(sess);
  }

  // Snapshot all live agy mappings once up front instead of per worker
  if (toRestart.some((s) => (s.kind || 'agy') === 'agy')) {
    await syncLiveAgySessionMappings().catch(() => {});
  }

  await runWithConcurrency(toRestart, 4, async (sess) => {
    try {
      await restartTmuxSession(sess.tmuxName);
      restarted.push({ tmuxName: sess.tmuxName, label: sess.label, backend: sess.backend || 'tmux' });
    } catch (err) {
      failed.push({ tmuxName: sess.tmuxName, label: sess.label, error: err.message });
    }
  });

  invalidateSessionListCache();
  return { restarted, skipped, failed, totalAgy: agentSessions.length };
}

let restoreInFlight = null;

/**
 * Automatically recreates any KLI worker sessions recorded in data/sessions.json
 * that are not currently running (e.g. after a reboot or server restart).
 * Idempotent: live sessions are skipped untouched.
 */
export async function restoreSavedSessions({ continueLast = true } = {}) {
  if (restoreInFlight) return restoreInFlight;

  restoreInFlight = (async () => {
    const metaAll = loadSessionMeta();
    const entries = Object.entries(metaAll).filter(
      ([tmuxName, meta]) =>
        tmuxName.startsWith(SESSION_PREFIX) && meta && typeof meta === 'object'
    );
    if (entries.length === 0) {
      return { resumed: [], skipped: [], failed: [] };
    }

    const liveSessions = await listTmuxSessions();
    const liveNames = new Set(liveSessions.filter((s) => !s.suspended).map((s) => s.tmuxName));
    const maxWorkers = Number(process.env.KLI_MAX_WORKERS || 16);
    let runningCount = liveNames.size;

    const resumed = [];
    const skipped = [];
    const failed = [];
    let appliedTmuxConf = false;

    const toRestore = [];
    for (const [tmuxName, meta] of entries) {
      if (meta.suspended) {
        skipped.push({ tmuxName, reason: 'suspended' });
        continue;
      }
      if (liveNames.has(tmuxName)) {
        skipped.push({ tmuxName, reason: 'already_running' });
        continue;
      }
      if (Number.isFinite(maxWorkers) && maxWorkers > 0 && runningCount >= maxWorkers) {
        skipped.push({ tmuxName, reason: 'max_workers_reached' });
        continue;
      }
      runningCount += 1;
      liveNames.add(tmuxName);
      toRestore.push([tmuxName, meta]);
    }

    await runWithConcurrency(toRestore, 4, async ([tmuxName, meta]) => {
      try {
        const cwd =
          meta.projectPath && fs.existsSync(meta.projectPath)
            ? meta.projectPath
            : process.cwd();
        const kind = meta.kind || 'agy';
        const isAgent = isAgentWorkerKind(kind);
        const backend = getBackendForMeta(meta);

        const { launchScript, tmuxCommand } = await buildLaunchSpec({
          sessionName: tmuxName,
          kind,
          model: meta.model && meta.model !== 'default' ? meta.model : '',
          mode: meta.mode || 'auto',
          effort: meta.effort || 'medium',
          sandbox: Boolean(meta.sandbox),
          continueLast: isAgent ? Boolean(continueLast) : false,
          resumeConversationId: kind === 'agy' && continueLast ? meta.agyConversationId || '' : '',
          codexCompactTokenLimit:
            kind === 'codex'
              ? resolveEffectiveCodexCompactLimit(meta.codexCompactTokenLimit ?? null)
              : null,
          customCommand: meta.customCommand || '',
        });

        const sessionEnv = {
          KLI_SESSION_NAME: tmuxName,
          KLI_CALLER_SESSION: tmuxName,
        };

        if (backend === 'rex') {
          const rexVer = await rexBackend.checkAvailable();
          if (!rexVer) {
            skipped.push({ tmuxName, reason: 'rex_unavailable' });
            return;
          }
          const created = await rexBackend.createSession({
            name: tmuxName,
            rexLabel: meta.label || tmuxName,
            cwd,
            launchScript,
            env: sessionEnv,
          });
          updateSessionMeta(tmuxName, {
            rexSessionId: created.rexSessionId,
            resumedAt: new Date().toISOString(),
          });
        } else {
          await tmuxBackend.createSession({
            name: tmuxName,
            cwd,
            launchCmd: tmuxCommand,
            env: sessionEnv,
            applyConf: false,
          });
          appliedTmuxConf = true;
          updateSessionMeta(tmuxName, { resumedAt: new Date().toISOString() });
        }

        resumed.push({
          tmuxName,
          backend,
          label: meta.label || tmuxName,
          projectPath: cwd,
          kind,
        });
      } catch (err) {
        if (/duplicate session/i.test(err?.stderr || err?.message || '')) {
          skipped.push({ tmuxName, reason: 'already_running' });
          return;
        }
        failed.push({
          tmuxName,
          label: meta.label || tmuxName,
          error: err.message,
        });
      }
    });

    if (appliedTmuxConf) {
      await tmuxBackend.sourceThemeConf();
    }
    invalidateSessionListCache();

    return { resumed, skipped, failed };
  })();

  try {
    return await restoreInFlight;
  } finally {
    restoreInFlight = null;
  }
}

/**
 * Classifies the live status of a captured tmux pane tail for agy, codex, or shell workers.
 * Priority: red (approval/blocked) > green (actively working) > idle (prompt visible).
 */
export function classifyPaneStatus(output, { kind = 'agy', currentCommand = '' } = {}) {
  const lines = String(output || '')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);

  // Inspect bottom 14 non-empty lines so spinners above input boxes, tips, and custom status lines are caught
  const tail14 = lines.slice(-14).join('\n');
  const tail8 = lines.slice(-8).join('\n');

  // 1. Blocked / needs approval (highest priority)
  const isRed =
    /(?:\[y\/N\]|\[Y\/n\]|\(y\/n\)|Allow\s+(?:once|always)|Press Enter to (?:continue|confirm)|Would you like to run|Yes,\s*proceed|Waiting for (?:user|approval)|Enter to submit|Space to select|↑\/↓ to (?:navigate|select)|!\s*approval\b|\[agy exited —|\[codex exited —)/i.test(
      tail14
    );
  if (isRed) {
    return { state: 'red', hasBg: false };
  }

  // 2. Actively working (MUST run before idle prompt check, since Codex keeps `? for shortcuts` visible while working)
  // Exclude completed past tool-call lines starting with filled bullet `●`
  const activeCandidateLines = lines
    .slice(-14)
    .filter((l) => !/^\s*●\s/.test(l))
    .join('\n');

  const isWorking =
    /(?:esc\s+to\s+(?:cancel|interrupt)|[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⢿⣻⣽⣾⣷⣯⣟⡿]|^\s*○\s+(?:Running|Thinking|Searching|Reading|Editing|Executing|Waiting)\b|^\s*[•◦]\s*(?:Working|Thinking|Running|Reasoning|Planning|Searching|Reading|Editing)\b|Running\s+command\.\.\.|Thinking\.\.\.|tab\s+to\s+queue\s+message)/im.test(
      activeCandidateLines
    );
  if (isWorking) {
    return { state: 'green', hasBg: false };
  }

  // 3. Idle prompt (supports default agy, custom agy statusLine, Codex prompt, and bare shell)
  const hasAgyInputBox =
    /──\s*ctx\s+\d+%\s*──/i.test(tail8) ||
    /^[─━]{8,}\s*$/m.test(tail8) && /^\s*[>❯]\s*/m.test(tail8);
  const hasCodexPrompt = /^\s*›(?:\s|$)/m.test(tail8);
  const isIdlePrompt =
    /\?\s+for\s+shortcuts/i.test(tail8) ||
    hasAgyInputBox ||
    hasCodexPrompt ||
    /^(?:zsh|bash|fish)$/i.test(currentCommand || '');

  const hasBg =
    /\b\d+\s+(?:background\s+)?(?:tasks?|subagents?|agents?|shells?)\b|\bbackground\s+(?:tasks?|processes?|commands?|agents?)\b|[◈⚙]\s*[1-9]\d*\s*(?:sub|bg)\b/i.test(
      tail8
    );

  if (isIdlePrompt) {
    return { state: 'idle', hasBg };
  }

  return { state: 'unknown', hasBg };
}

/**
 * Inspects the bottom lines of each live session's active/agy pane
 * to reconcile live 'green' / 'blue' / 'red' / 'bg' / 'grey' statuses.
 */
export async function reconcileSessionStatuses(sessions, usageTracker) {
  if (!Array.isArray(sessions) || !usageTracker) return;
  if (typeof usageTracker.pruneSessions === 'function') {
    usageTracker.pruneSessions(sessions.map((s) => s.tmuxName));
  }
  if (!sessions.length) return;
  const snap = usageTracker.getSnapshot();
  // Lazily fetch the process table once across all idle sessions instead of spawning `pgrep` per session
  let childrenByPpidPromise = null;
  const getChildrenByPpid = () => {
    if (!childrenByPpidPromise) {
      childrenByPpidPromise = execFileAsync('ps', ['-eo', 'pid=,ppid=,comm='], { timeout: 1500 })
        .then(({ stdout }) => {
          const map = new Map();
          for (const line of stdout.split('\n')) {
            const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
            if (!m) continue;
            const ppid = Number(m[2]);
            const comm = path.basename(m[3].trim());
            if (!map.has(ppid)) map.set(ppid, []);
            map.get(ppid).push(comm);
          }
          return map;
        })
        .catch(() => new Map());
    }
    return childrenByPpidPromise;
  };

  await Promise.all(
    sessions.map(async (sess) => {
      if (sess.suspended || sess.kind === 'server') return;
      try {
        const captured = await captureSessionPane(sess.tmuxName, {
          lines: 30,
          preferAgy: true,
        });
        const target = captured.target;
        const curStatus = snap.sessions?.[sess.tmuxName]?.status || 'grey';
        const classified = classifyPaneStatus(captured.output, {
          kind: sess.kind || 'agy',
          currentCommand: sess.currentCommand || '',
        });

        if (classified.state === 'red') {
          if (curStatus !== 'red') {
            usageTracker.setSessionStatus(sess.tmuxName, 'red', { source: 'reconcile' });
          }
          return;
        }

        if (classified.state === 'green') {
          if (curStatus !== 'green') {
            usageTracker.setSessionStatus(sess.tmuxName, 'green', { source: 'reconcile' });
          }
          return;
        }

        if (classified.state === 'idle') {
          let hasBg =
            classified.hasBg ||
            (Array.isArray(sess.panes) &&
              sess.panes.some(
                (p) => p.paneId !== target && !/^(?:zsh|bash|fish|agy|codex)$/i.test(p.command || '')
              ));

          if (!hasBg) {
            try {
              const matchedPane = Array.isArray(sess.panes)
                ? sess.panes.find((p) => p.paneId === target) || sess.panes.find((p) => p.active) || sess.panes[0]
                : null;
              let panePid = matchedPane?.pid || null;
              if (!panePid) {
                const { driver, id } = await resolveSessionTarget(sess.tmuxName);
                panePid = await driver.getPanePid(id, target);
              }
              if (panePid) {
                const childrenMap = await getChildrenByPpid();
                const kids = childrenMap.get(panePid) || [];
                hasBg = kids.some(
                  (proc) => proc && !/^(?:agy|codex|zsh|bash|fish|caffeinate)$/i.test(proc)
                );
              }
            } catch {
              // ignore
            }
          }

          usageTracker.setSessionBackground(sess.tmuxName, hasBg);
          if (curStatus === 'green' || curStatus === 'red') {
            usageTracker.setSessionStatus(
              sess.tmuxName,
              curStatus === 'green' ? 'blue' : hasBg ? 'bg' : 'grey',
              { source: 'reconcile' }
            );
          }
        }
      } catch {
        // ignore transient capture errors
      }
    })
  );
}

export async function captureSessionPane(
  tmuxName,
  { lines = 120, paneId = null, preferAgy = true } = {}
) {
  if (!tmuxName || !tmuxName.startsWith(SESSION_PREFIX)) {
    throw new Error('Invalid KLI session name');
  }
  const { driver, id } = await resolveSessionTarget(tmuxName);
  return driver.capturePane(id, { lines, paneId, preferAgy, tmuxName });
}

export async function sendKeysToSession(
  tmuxName,
  keys,
  pressEnter = true,
  { paneId = null, preferAgy = false, submitKey = null } = {}
) {
  if (!tmuxName || !tmuxName.startsWith(SESSION_PREFIX)) {
    throw new Error('Invalid KLI session name');
  }
  const { driver, id } = await resolveSessionTarget(tmuxName);
  return driver.sendKeys(id, keys, { pressEnter, submitKey, paneId, preferAgy });
}

export async function sendCompactCommand(tmuxName) {
  return sendKeysToSession(tmuxName, '/compact', true, { preferAgy: true });
}

export async function attachSessionPty(
  tmuxName,
  { cols = 120, rows = 34, cwd = process.cwd() } = {}
) {
  if (!tmuxName || !tmuxName.startsWith(SESSION_PREFIX)) {
    throw new Error('Invalid KLI session name');
  }
  const { driver, id } = await resolveSessionTarget(tmuxName);
  return driver.attachSession(id, { cols, rows, cwd });
}

export async function focusRexSession(tmuxName) {
  if (!tmuxName || !tmuxName.startsWith(SESSION_PREFIX)) {
    throw new Error('Invalid KLI session name');
  }
  const { backend, id } = await resolveSessionTarget(tmuxName);
  if (backend !== 'rex') {
    throw new Error('Session is not backed by Rex');
  }
  return rexBackend.focusInRexApp(id);
}

export function getWorkerMessages() {
  ensureDataDir();
  if (!fs.existsSync(MESSAGES_FILE)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(MESSAGES_FILE, 'utf-8'));
    return Array.isArray(parsed) ? parsed.slice(-100) : [];
  } catch {
    return [];
  }
}

export async function sendWorkerMessage({
  fromTmuxName,
  toTmuxName,
  message,
  usageTracker = null,
}) {
  if (!toTmuxName || !toTmuxName.startsWith(SESSION_PREFIX)) {
    throw new Error('Invalid target worker session');
  }
  const cleanMsg = String(message || '').trim();
  if (!cleanMsg) throw new Error('Message cannot be empty');

  const sessions = await listTmuxSessions();
  const fromSess = sessions.find((s) => s.tmuxName === fromTmuxName);
  const toSess = sessions.find((s) => s.tmuxName === toTmuxName);
  if (!toSess) throw new Error('Target worker session is not running');

  const senderLabel = fromSess ? fromSess.label : (fromTmuxName && fromTmuxName !== 'ui' ? fromTmuxName : 'coordinator');
  const replyHint = fromSess ? ` (reply via kli_send_worker_message to ${fromSess.tmuxName})` : '';
  const formatted = `[Message from ${senderLabel}${replyHint}]: ${cleanMsg}`;

  // If targeting a busy Codex worker, use Tab to queue natively into Codex's prompt queue
  let submitKey = null;
  if (toSess.kind === 'codex' && usageTracker) {
    const snap = usageTracker.getSnapshot();
    const targetStatus = snap?.sessions?.[toTmuxName]?.status;
    if (targetStatus === 'green') {
      submitKey = 'Tab';
    }
  }
  await sendKeysToSession(toTmuxName, formatted, true, { preferAgy: true, submitKey });

  const entry = {
    id: crypto.randomBytes(4).toString('hex'),
    ts: Date.now(),
    fromTmuxName: fromTmuxName || 'ui',
    fromLabel: senderLabel,
    toTmuxName,
    toLabel: toSess.label,
    message: cleanMsg,
  };

  const history = getWorkerMessages();
  history.push(entry);
  fs.writeFileSync(MESSAGES_FILE, JSON.stringify(history.slice(-100), null, 2));
  return entry;
}

export async function getListeningPortsForSessions(sessions) {
  if (!sessions || sessions.length === 0) return {};
  try {
    const [{ stdout: psOut }, { stdout: lsofOut }] = await Promise.all([
      execFileAsync('ps', ['-eo', 'pid=,ppid='], { timeout: 2000 }),
      execFileAsync('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'], { timeout: 2500 }),
    ]);

    const childrenMap = new Map();
    for (const line of psOut.split('\n')) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 2) continue;
      const pid = Number(parts[0]);
      const ppid = Number(parts[1]);
      if (!childrenMap.has(ppid)) childrenMap.set(ppid, []);
      childrenMap.get(ppid).push(pid);
    }

    const collectDescendants = (rootPid) => {
      const set = new Set([rootPid]);
      const queue = [rootPid];
      while (queue.length > 0) {
        const cur = queue.shift();
        for (const child of childrenMap.get(cur) || []) {
          if (!set.has(child)) {
            set.add(child);
            queue.push(child);
          }
        }
      }
      return set;
    };

    const pidToPorts = new Map();
    for (const line of lsofOut.split('\n').slice(1)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 9) continue;
      const command = parts[0];
      if (/^agy$/i.test(command)) continue;
      const pid = Number(parts[1]);
      const nameCol = parts[8] || '';
      const portMatch = nameCol.match(/:(\d+)$/);
      if (!portMatch) continue;
      const port = Number(portMatch[1]);
      if (port >= 49152) continue;
      if (!pidToPorts.has(pid)) pidToPorts.set(pid, []);
      pidToPorts.get(pid).push({ port, command });
    }

    const result = {};
    for (const sess of sessions) {
      const ports = [];
      const seen = new Set();
      for (const pane of sess.panes || []) {
        if (!pane.pid) continue;
        const tree = collectDescendants(pane.pid);
        for (const pid of tree) {
          for (const item of pidToPorts.get(pid) || []) {
            if (!seen.has(item.port)) {
              seen.add(item.port);
              ports.push(item);
            }
          }
        }
      }
      if (ports.length > 0) {
        result[sess.tmuxName] = ports.sort((a, b) => a.port - b.port);
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function getTmuxConfigPath() {
  return tmuxBackend.getTmuxConfigPath();
}

const SYSTEM_DAEMON_RE =
  /^(ControlCe|ControlCenter|rapportd|AirPlayXP|AirPlayUIAgent|mDNSResponder|sharingd|identityservicesd|symptomsd|WindowServer|apsd|bluetoothd|cloudd|coreservicesd|distnoted|UserEventAgent|loginwindow|launchd|systemd|Spotify|Dropbox|OneDrive|Raycast|Alfred|1Password|Tailscale|tailscaled)$/i;

export async function listAllLocalServers() {
  const metaAll = loadSessionMeta();

  const [{ panes: tmuxPanes, tmuxSessions }, rexSessions] = await Promise.all([
    tmuxBackend.listAllPanesAndSessions(),
    rexBackend.listSessions(metaAll),
  ]);

  const rexPanes = [];
  for (const s of rexSessions) {
    for (const p of s.panes || []) {
      rexPanes.push({
        sessionName: s.tmuxName,
        windowIndex: 1,
        windowName: s.label,
        paneId: p.paneId,
        command: p.command,
        currentPath: p.currentPath,
        pid: p.pid,
      });
    }
  }
  const panes = [...tmuxPanes, ...rexPanes];

  let psOut = '';
  let lsofOut = '';
  try {
    const [psRes, lsofRes] = await Promise.all([
      execFileAsync('ps', ['-eo', 'pid=,ppid=,args='], { timeout: 2500, maxBuffer: 4 * 1024 * 1024 }),
      execFileAsync('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'], {
        timeout: 2500,
        maxBuffer: 4 * 1024 * 1024,
      }),
    ]);
    psOut = psRes.stdout;
    lsofOut = lsofRes.stdout;
  } catch {
    return { servers: [], externalTmux: [], kliPid: process.pid };
  }

  const childrenMap = new Map();
  const pidArgsMap = new Map();
  for (const line of psOut.split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    const args = match[3] || '';
    pidArgsMap.set(pid, args);
    if (!childrenMap.has(ppid)) childrenMap.set(ppid, []);
    childrenMap.get(ppid).push(pid);
  }

  const pidToPane = new Map();
  for (const pane of panes) {
    if (!pane.pid) continue;
    const queue = [pane.pid];
    const visited = new Set([pane.pid]);
    while (queue.length > 0) {
      const cur = queue.shift();
      if (!pidToPane.has(cur)) pidToPane.set(cur, pane);
      for (const child of childrenMap.get(cur) || []) {
        if (!visited.has(child)) {
          visited.add(child);
          queue.push(child);
        }
      }
    }
  }

  const rawListeners = [];
  const listeningPids = new Set();
  for (const line of lsofOut.split('\n').slice(1)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 9) continue;
    const command = parts[0];
    const pid = Number(parts[1]);
    const nameCol = parts[8] || '';
    const portMatch = nameCol.match(/^(.*):(\d+)$/);
    if (!portMatch) continue;
    const hostRaw = portMatch[1].replace(/^\[|\]$/g, '');
    const port = Number(portMatch[2]);
    if (!Number.isFinite(port) || port >= 49152) continue;
    listeningPids.add(pid);
    rawListeners.push({ command, pid, hostRaw, port });
  }

  const pidCwdMap = new Map();
  if (listeningPids.size > 0) {
    try {
      const pidList = Array.from(listeningPids).join(',');
      const { stdout: cwdOut } = await execFileAsync(
        'lsof',
        ['-nP', '-a', '-d', 'cwd', '-Fn', '-p', pidList],
        { timeout: 2500, maxBuffer: 2 * 1024 * 1024 }
      );
      let currentPid = null;
      for (const line of cwdOut.split('\n')) {
        if (line.startsWith('p')) {
          currentPid = Number(line.slice(1));
        } else if (line.startsWith('n') && currentPid) {
          pidCwdMap.set(currentPid, line.slice(1));
        }
      }
    } catch {
      // ignore cwd lookup errors
    }
  }

  const deduped = new Map();
  for (const item of rawListeners) {
    const key = `${item.pid}:${item.port}`;
    const hostLabel =
      item.hostRaw === '*' || item.hostRaw === '0.0.0.0' || item.hostRaw === '::'
        ? '0.0.0.0'
        : item.hostRaw === '127.0.0.1' || item.hostRaw === '::1'
          ? 'localhost'
          : item.hostRaw;
    if (deduped.has(key)) {
      const existing = deduped.get(key);
      if (!existing.hosts.includes(hostLabel)) existing.hosts.push(hostLabel);
      continue;
    }

    const pane = pidToPane.get(item.pid) || null;
    const isKli = Boolean(pane?.sessionName?.startsWith(SESSION_PREFIX));
    const meta = pane?.sessionName ? metaAll[pane.sessionName] || {} : {};
    const sourceType = pane ? (isKli ? 'kli' : 'tmux') : 'standalone';
    const cwd = pidCwdMap.get(item.pid) || pane?.currentPath || '';
    const args = pidArgsMap.get(item.pid) || item.command;
    const isSystem = !pane && SYSTEM_DAEMON_RE.test(item.command);

    deduped.set(key, {
      id: key,
      pid: item.pid,
      port: item.port,
      command: item.command,
      args,
      cwd,
      hosts: [hostLabel],
      url: `http://localhost:${item.port}`,
      sourceType,
      isSystem,
      isSelf: item.pid === process.pid,
      tmuxName: pane?.sessionName || null,
      tmuxLabel: isKli
        ? meta.label || pane.sessionName.replace(/^kli_/, '')
        : pane?.sessionName || null,
      projectId: meta.projectId || null,
      windowIndex: pane?.windowIndex ?? null,
      windowName: pane?.windowName || null,
      paneId: pane?.paneId || null,
    });
  }

  const servers = Array.from(deduped.values()).sort((a, b) => {
    if (a.isSystem !== b.isSystem) return a.isSystem ? 1 : -1;
    return a.port - b.port;
  });

  const portsByExternalTmux = new Map();
  for (const srv of servers) {
    if (srv.sourceType === 'tmux' && srv.tmuxName) {
      if (!portsByExternalTmux.has(srv.tmuxName)) portsByExternalTmux.set(srv.tmuxName, []);
      portsByExternalTmux.get(srv.tmuxName).push({ port: srv.port, command: srv.command });
    }
  }

  const externalTmux = tmuxSessions
    .filter((s) => !s.isKli)
    .map((s) => ({
      ...s,
      ports: portsByExternalTmux.get(s.tmuxName) || [],
    }));

  return { servers, externalTmux, kliPid: process.pid };
}

export async function killLocalServer(pid, signal = 'SIGTERM') {
  const numPid = Number(pid);
  if (!Number.isInteger(numPid) || numPid <= 1) {
    throw new Error('Invalid PID');
  }
  if (numPid === process.pid || numPid === process.ppid) {
    throw new Error('Refusing to kill KLI server process');
  }
  const sig = signal === 'SIGKILL' ? 'SIGKILL' : 'SIGTERM';
  process.kill(numPid, sig);
  return { ok: true, pid: numPid, signal: sig };
}

export async function adoptExternalTmuxSession(tmuxName, projectId = null) {
  if (!tmuxName || tmuxName.startsWith(SESSION_PREFIX)) {
    throw new Error('Provide a non-KLI tmux session name');
  }
  const newTmuxName = `${SESSION_PREFIX}${slugify(tmuxName)}_${crypto.randomBytes(2).toString('hex')}`;
  const { currentPath, currentCommand } = await tmuxBackend.adoptExternalSession(
    tmuxName,
    newTmuxName
  );
  const meta = updateSessionMeta(newTmuxName, {
    tmuxName: newTmuxName,
    backend: 'tmux',
    label: tmuxName,
    projectId: projectId || null,
    projectPath: currentPath || process.cwd(),
    kind: /codex/i.test(currentCommand || '')
      ? 'codex'
      : /agy/i.test(currentCommand || '')
        ? 'agy'
        : 'shell',
    createdAt: new Date().toISOString(),
  });
  invalidateSessionListCache();
  return meta;
}

export async function killExternalTmuxSession(tmuxName) {
  if (!tmuxName || tmuxName.startsWith(SESSION_PREFIX)) {
    throw new Error('Refusing to kill KLI session via external endpoint');
  }
  const res = await tmuxBackend.killExternalSession(tmuxName);
  invalidateSessionListCache();
  return res;
}

export async function applyTmuxTheme(theme = 'dark') {
  return tmuxBackend.applyTheme(theme);
}
