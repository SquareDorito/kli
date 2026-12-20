import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';

const execFileAsync = promisify(execFile);

const SESSION_PREFIX = 'kli_';
const REX_APP_BUNDLE_BIN =
  '/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex';

let cachedRexBin = undefined;
let cachedSessions = null;
let cachedSessionsAt = 0;
const LIST_CACHE_TTL_MS = 1500;

export function invalidateCache() {
  cachedSessions = null;
  cachedSessionsAt = 0;
}

export async function resolveRexBin() {
  if (cachedRexBin !== undefined) return cachedRexBin;
  try {
    const { stdout } = await execFileAsync('which', ['rex'], { timeout: 1500 });
    const found = stdout.trim();
    if (found && fs.existsSync(found)) {
      cachedRexBin = found;
      return cachedRexBin;
    }
  } catch {
    // fallback to Rex.app bundled binary
  }

  if (fs.existsSync(REX_APP_BUNDLE_BIN)) {
    cachedRexBin = REX_APP_BUNDLE_BIN;
    return cachedRexBin;
  }

  cachedRexBin = null;
  return null;
}

async function execRex(
  args,
  { autostart = false, timeout = 4000, maxBuffer = 8 * 1024 * 1024 } = {}
) {
  const bin = await resolveRexBin();
  if (!bin) {
    throw new Error('Rex CLI is not installed');
  }
  const fullArgs = [`--autostart=${autostart ? 'true' : 'false'}`, ...args];
  return execFileAsync(bin, fullArgs, {
    timeout,
    maxBuffer,
    env: {
      ...process.env,
      LANG: process.env.LANG || 'en_US.UTF-8',
      LC_ALL: process.env.LC_ALL || 'en_US.UTF-8',
    },
  });
}

export async function checkAvailable() {
  const bin = await resolveRexBin();
  if (!bin) return null;
  try {
    const { stdout } = await execFileAsync(bin, ['version'], { timeout: 2000 });
    const firstLine = stdout.split('\n')[0]?.trim();
    return firstLine || 'rex';
  } catch {
    return null;
  }
}

function stripAnsi(text) {
  // eslint-disable-next-line no-control-regex
  return String(text || '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\r/g, '');
}

function diffAppendedLines(prevLines, nextLines) {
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
  return nextLines.slice(-15);
}

function extractBlocksFromInspect(inspectData) {
  const blocks = [];
  const activeWinId = inspectData?.active_window_id || null;
  for (const win of inspectData?.windows || []) {
    const isActiveWin = win.window_id === activeWinId;
    const focusedBlockId = win.focused_block_id || null;
    for (const layer of win.layers || []) {
      for (const blk of layer.blocks || []) {
        blocks.push({
          blockId: blk.block_id,
          label: blk.label || '',
          windowId: win.window_id,
          windowName: win.label || '',
          owner: blk.owner || null,
          active: Boolean(isActiveWin && blk.block_id === focusedBlockId),
          focusedInWindow: blk.block_id === focusedBlockId,
        });
      }
    }
  }
  return blocks;
}

async function inspectRexSession(sessionId) {
  const { stdout } = await execRex(['session', 'inspect', sessionId, '--json'], {
    autostart: false,
    timeout: 2500,
  });
  return JSON.parse(stdout);
}

async function getBlockProcessInfo(blockId) {
  try {
    const { stdout } = await execRex(['block', 'call', '-b', blockId, 'process', '{}'], {
      autostart: false,
      timeout: 1800,
    });
    const parsed = JSON.parse(stdout);
    const fg = parsed?.foreground || null;
    const child = parsed?.child || null;
    return {
      command: fg?.name || child?.name || 'zsh',
      currentPath: fg?.cwd || parsed?.home || '',
      pid: child?.pid || fg?.pid || null,
      foregroundPid: fg?.pid || null,
    };
  } catch {
    return { command: '', currentPath: '', pid: null, foregroundPid: null };
  }
}

export async function listSessions(metaAll = {}, { forceRefresh = false } = {}) {
  const bin = await resolveRexBin();
  if (!bin) return [];

  const now = Date.now();
  if (!forceRefresh && cachedSessions && now - cachedSessionsAt < LIST_CACHE_TTL_MS) {
    // Re-apply latest labels from metaAll without hitting CLI
    return cachedSessions.map((s) => {
      const meta = metaAll[s.tmuxName] || {};
      return {
        ...s,
        label: meta.label || s.label,
        projectId: meta.projectId ?? s.projectId,
        projectPath: meta.projectPath || s.projectPath,
        kind: meta.kind || s.kind,
      };
    });
  }

  let rawList = [];
  try {
    const { stdout } = await execRex(['ls', '--json'], {
      autostart: false,
      timeout: 2500,
    });
    const parsed = JSON.parse(stdout);
    rawList = Array.isArray(parsed?.sessions) ? parsed.sessions : [];
  } catch {
    // Rex server not running or unreachable
    return [];
  }

  const rexIdToMetaEntry = new Map();
  for (const [tmuxName, meta] of Object.entries(metaAll || {})) {
    if (tmuxName.startsWith(SESSION_PREFIX) && meta?.rexSessionId) {
      rexIdToMetaEntry.set(meta.rexSessionId, { tmuxName, meta });
    }
  }

  const matched = [];
  for (const item of rawList) {
    const sid = item?.session_id;
    const rexLabel = String(item?.label || '');
    if (!sid) continue;
    const tracked = rexIdToMetaEntry.get(sid);
    if (tracked) {
      matched.push({
        rexSessionId: sid,
        rexLabel,
        tmuxName: tracked.tmuxName,
        meta: tracked.meta,
      });
    } else if (rexLabel.startsWith(SESSION_PREFIX)) {
      matched.push({
        rexSessionId: sid,
        rexLabel,
        tmuxName: rexLabel,
        meta: metaAll[rexLabel] || {},
      });
    }
  }

  if (matched.length === 0) {
    cachedSessions = [];
    cachedSessionsAt = now;
    return [];
  }

  const results = await Promise.all(
    matched.map(async ({ rexSessionId, rexLabel, tmuxName, meta }) => {
      let inspectData = null;
      try {
        inspectData = await inspectRexSession(rexSessionId);
      } catch {
        inspectData = null;
      }

      const rawBlocks = inspectData ? extractBlocksFromInspect(inspectData) : [];
      const panes = await Promise.all(
        rawBlocks.map(async (blk) => {
          const proc = await getBlockProcessInfo(blk.blockId);
          return {
            paneId: blk.blockId,
            active: blk.active,
            command: proc.command || blk.label || 'zsh',
            currentPath: proc.currentPath || meta.projectPath || process.cwd(),
            pid: proc.pid,
          };
        })
      );

      const activePane = panes.find((p) => p.active) || panes[0] || null;
      const agyPanes = panes.filter((p) => /agy|codex/i.test(p.command));
      const appClients = (inspectData?.clients || []).filter(
        (c) => c.connection_state === 'connected' && c.info?.kind === 'app'
      );

      return {
        tmuxName,
        backend: 'rex',
        rexSessionId,
        rexLabel,
        isKli: true,
        label: meta.label || rexLabel.replace(/^kli_/, ''),
        projectId: meta.projectId || null,
        projectPath: meta.projectPath || activePane?.currentPath || process.cwd(),
        currentPath: activePane?.currentPath || meta.projectPath || process.cwd(),
        currentCommand: activePane?.command || meta.kind || 'agy',
        model: meta.model || 'default',
        mode: meta.mode || 'auto',
        effort: meta.effort || 'medium',
        sandbox: Boolean(meta.sandbox),
        kind: meta.kind || 'agy',
        attached: appClients.length > 0,
        windows: inspectData?.windows?.length || 1,
        panes,
        paneCount: panes.length || 1,
        agyPaneCount: agyPanes.length,
        createdAt: meta.createdAt || new Date().toISOString(),
      };
    })
  );

  cachedSessions = results;
  cachedSessionsAt = Date.now();
  return results;
}

export async function createSession({
  name,
  rexLabel,
  cwd,
  launchScript,
  env = {},
}) {
  const userShell = process.env.SHELL || '/bin/zsh';
  const args = [
    'new',
    rexLabel || name,
    '--cwd',
    cwd,
    '--shell=none',
    '--keep-open',
    '--env',
    `KLI_SESSION_NAME=${name}`,
    '--env',
    `KLI_CALLER_SESSION=${name}`,
  ];

  for (const [k, v] of Object.entries(env || {})) {
    if (k === 'KLI_SESSION_NAME' || k === 'KLI_CALLER_SESSION') continue;
    if (v !== undefined && v !== null) {
      args.push('--env', `${k}=${String(v)}`);
    }
  }

  args.push('--json', '--');
  if (launchScript) {
    args.push(userShell, '-lc', launchScript);
  } else {
    args.push(userShell);
  }

  const { stdout } = await execRex(args, { autostart: true, timeout: 8000 });
  invalidateCache();

  let parsed = null;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    parsed = null;
  }

  const rexSessionId =
    parsed?.session_id ||
    parsed?.session?.session_id ||
    stdout.trim();
  const blockId =
    parsed?.block_id ||
    parsed?.initial_windows?.[0]?.block_ids?.[0] ||
    null;

  return { rexSessionId, blockId };
}

export async function renameSession(rexSessionId, newLabel) {
  if (!rexSessionId) return;
  try {
    await execRex(['session', 'rename', rexSessionId, newLabel], {
      autostart: false,
      timeout: 2500,
    });
    invalidateCache();
  } catch {
    // ignore if Rex server is unavailable
  }
}

export async function killSession(rexSessionId) {
  if (!rexSessionId) return { killed: null };
  try {
    await execRex(['kill', rexSessionId], { autostart: false, timeout: 3000 });
  } catch {
    // already gone
  }
  invalidateCache();
  return { killed: rexSessionId };
}

export async function resolveBlockId(rexSessionId, { paneId = null, preferAgy = false } = {}) {
  if (paneId) return paneId;
  const inspectData = await inspectRexSession(rexSessionId);
  const blocks = extractBlocksFromInspect(inspectData);
  if (blocks.length === 0) return null;

  if (preferAgy && blocks.length > 1) {
    const withProc = await Promise.all(
      blocks.map(async (b) => ({ ...b, proc: await getBlockProcessInfo(b.blockId) }))
    );
    const activeAgy = withProc.find((b) => b.active && /agy|codex/i.test(b.proc.command));
    if (activeAgy) return activeAgy.blockId;
    const anyAgy = withProc.find((b) => /agy|codex/i.test(b.proc.command));
    if (anyAgy) return anyAgy.blockId;
  }

  const active = blocks.find((b) => b.active);
  return (active || blocks[0]).blockId;
}

export async function restartSession(rexSessionId, createOpts) {
  await killSession(rexSessionId);
  const created = await createSession(createOpts);
  return {
    restarted: createOpts.name,
    rexSessionId: created.rexSessionId,
    target: created.blockId || created.rexSessionId,
  };
}

export async function capturePane(
  rexSessionId,
  { lines = 120, paneId = null, preferAgy = true, tmuxName = rexSessionId } = {}
) {
  const boundedLines = Math.max(10, Math.min(500, Number(lines) || 120));
  const blockId = await resolveBlockId(rexSessionId, { paneId, preferAgy });
  const targetArgs = blockId ? ['-b', blockId] : ['-s', rexSessionId];
  const { stdout } = await execRex(['capture', ...targetArgs, '--trim'], {
    autostart: false,
    timeout: 3000,
    maxBuffer: 8 * 1024 * 1024,
  });

  const allLines = stdout.replace(/\r/g, '').split('\n');
  while (allLines.length > 0 && !allLines[allLines.length - 1].trim()) {
    allLines.pop();
  }
  const tail = allLines.slice(-boundedLines).join('\n');

  return {
    tmuxName,
    target: blockId || rexSessionId,
    lines: boundedLines,
    output: tail,
  };
}

export async function sendKeys(
  rexSessionId,
  keys,
  { pressEnter = true, submitKey = null, paneId = null, preferAgy = false } = {}
) {
  const blockId = await resolveBlockId(rexSessionId, { paneId, preferAgy });
  if (!blockId) {
    throw new Error('Could not resolve Rex terminal block');
  }
  const finalSubmitKey = submitKey || (pressEnter ? 'Enter' : null);
  const suffix = finalSubmitKey === 'Tab' ? '\t' : finalSubmitKey === 'Enter' ? '\r' : '';

  if (keys && String(keys).length > 0) {
    await execRex(
      ['block', 'call', '-b', blockId, 'write', JSON.stringify({ data: String(keys) })],
      { autostart: false, timeout: 2500 }
    );
  }
  if (suffix) {
    if (keys && String(keys).length > 0) {
      await new Promise((r) => setTimeout(r, 40));
    }
    await execRex(
      ['block', 'call', '-b', blockId, 'write', JSON.stringify({ data: suffix })],
      { autostart: false, timeout: 2500 }
    );
  }
  return { ok: true, target: blockId, submitKey: finalSubmitKey };
}

export async function getPanePid(rexSessionId, paneId = null) {
  try {
    const blockId = await resolveBlockId(rexSessionId, { paneId, preferAgy: true });
    if (!blockId) return null;
    const proc = await getBlockProcessInfo(blockId);
    return proc.pid;
  } catch {
    return null;
  }
}

function hasConnectedAppOwner(inspectData, blockId) {
  const clients = inspectData?.clients || [];
  const connectedAppIds = new Set(
    clients
      .filter((c) => c.connection_state === 'connected' && c.info?.kind === 'app')
      .map((c) => c.client_id)
  );
  if (connectedAppIds.size === 0) return false;
  const blocks = extractBlocksFromInspect(inspectData);
  const blk = blocks.find((b) => b.blockId === blockId);
  if (blk?.owner && connectedAppIds.has(blk.owner)) return true;
  return connectedAppIds.size > 0;
}

/**
 * Interactive WebSocket bridge for Rex-backed sessions.
 * Uses bounded VT capture diffs for xterm.js rendering, plain-text line diffs
 * for usageTracker (preventing scrollback double-counting), and sequential
 * `block call write` for input. Respects Rex.app ownership on resize.
 */
export async function attachSession(rexSessionId, { cols = 120, rows = 34 } = {}) {
  const blockId = await resolveBlockId(rexSessionId, { preferAgy: false });
  if (!blockId) {
    throw new Error('Rex session has no active terminal block');
  }

  const emitter = new EventEmitter();
  let closed = false;
  let pollTimer = null;
  let pollInFlight = false;
  let lastVtHash = null;
  let lastPlainLines = null;
  let lastChangeAt = Date.now();
  let consecutiveErrors = 0;
  let writeChain = Promise.resolve();

  const schedulePoll = (delayMs) => {
    if (closed) return;
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = setTimeout(() => {
      pollTimer = null;
      pollOnce();
    }, delayMs);
  };

  const pollOnce = async () => {
    if (closed || pollInFlight) return;
    pollInFlight = true;
    try {
      const { stdout } = await execRex(
        ['capture', '-b', blockId, '--format=vt'],
        { autostart: false, timeout: 2500, maxBuffer: 8 * 1024 * 1024 }
      );
      consecutiveErrors = 0;

      // Bound to the recent ~250 lines so huge scrollback doesn't choke xterm.js
      const rawLines = stdout.split('\n');
      while (rawLines.length > 0 && !stripAnsi(rawLines[rawLines.length - 1]).trim()) {
        rawLines.pop();
      }
      const tailVt = rawLines.slice(-250).join('\r\n');
      const cappedVt =
        tailVt.length > 262144 ? tailVt.slice(-262144) : tailVt;

      const hash = crypto.createHash('sha1').update(cappedVt).digest('hex');
      const isFirst = lastVtHash === null;

      if (hash !== lastVtHash) {
        lastVtHash = hash;
        lastChangeAt = Date.now();
        // Clear + reset style + draw bounded VT tail
        emitter.emit('data', `\x1b[0m\x1b[2J\x1b[3J\x1b[H${cappedVt}`);

        // Compute plain-text appended line delta for usageTracker (no full-scrollback recount)
        const plainLines = stripAnsi(cappedVt)
          .split('\n')
          .map((l) => l.trimEnd());
        if (!isFirst && lastPlainLines) {
          const appended = diffAppendedLines(lastPlainLines, plainLines);
          if (appended.length > 0) {
            emitter.emit('usageChunk', appended.join('\n'));
          }
        }
        lastPlainLines = plainLines;
      }
    } catch (err) {
      consecutiveErrors += 1;
      const msg = `${err?.stderr || ''} ${err?.message || ''}`;
      if (/not[_ ]found|no such|does not exist/i.test(msg) || consecutiveErrors >= 6) {
        closed = true;
        emitter.emit('exit', 0);
        return;
      }
    } finally {
      pollInFlight = false;
      if (!closed) {
        const idleMs = Date.now() - lastChangeAt;
        const nextDelay = idleMs < 4000 ? 220 : idleMs < 15000 ? 500 : 1000;
        schedulePoll(nextDelay);
      }
    }
  };

  // Start initial paint promptly
  schedulePoll(20);

  // Best-effort initial resize only when no Rex.app client owns the block
  const maybeResize = async (newCols, newRows) => {
    try {
      const inspectData = await inspectRexSession(rexSessionId);
      if (hasConnectedAppOwner(inspectData, blockId)) return;
      await execRex(
        [
          'block',
          'call',
          '-b',
          blockId,
          'resize',
          JSON.stringify({
            columns: Math.max(20, Math.min(500, Math.round(newCols || 120))),
            rows: Math.max(5, Math.min(200, Math.round(newRows || 34))),
          }),
        ],
        { autostart: false, timeout: 1500 }
      );
    } catch {
      // ignore resize errors
    }
  };
  maybeResize(cols, rows);

  return {
    backend: 'rex-bridge',
    onData: (cb) => emitter.on('data', cb),
    onUsageChunk: (cb) => emitter.on('usageChunk', cb),
    onExit: (cb) => emitter.on('exit', cb),
    write: (data) => {
      if (closed || !data) return;
      lastChangeAt = Date.now();
      writeChain = writeChain
        .then(async () => {
          if (closed) return;
          await execRex(
            ['block', 'call', '-b', blockId, 'write', JSON.stringify({ data })],
            { autostart: false, timeout: 2000 }
          );
          if (!closed) schedulePoll(60);
        })
        .catch(() => {
          // ignore write error after close
        });
    },
    resize: (newCols, newRows) => {
      if (closed) return;
      maybeResize(newCols, newRows);
    },
    kill: () => {
      closed = true;
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
    },
  };
}

export async function focusInRexApp(rexSessionId) {
  if (!rexSessionId) {
    throw new Error('Missing Rex session ID');
  }

  let clientId = null;
  try {
    const { stdout } = await execRex(['client', 'ls', '--json'], {
      autostart: false,
      timeout: 2500,
    });
    const parsed = JSON.parse(stdout);
    const appClients = (parsed?.clients || []).filter(
      (c) => c.connection_state === 'connected' && c.info?.kind === 'app'
    );
    const macClient = appClients.find((c) => c.info?.platform === 'macos') || appClients[0];
    clientId = macClient?.client_id || null;
  } catch {
    clientId = null;
  }

  let selected = false;
  if (clientId) {
    try {
      await execRex(
        ['-C', clientId, 'do', 'session.select', `session_id=${rexSessionId}`],
        { autostart: false, timeout: 2500 }
      );
      selected = true;
    } catch {
      selected = false;
    }
  }

  if (process.platform === 'darwin') {
    await execFileAsync('open', ['-a', 'Rex'], { timeout: 2500 }).catch(() => {});
  }

  return { ok: true, rexSessionId, clientId, selected };
}

export const rexBackend = {
  name: 'rex',
  resolveRexBin,
  checkAvailable,
  invalidateCache,
  listSessions,
  createSession,
  renameSession,
  killSession,
  resolveBlockId,
  restartSession,
  capturePane,
  sendKeys,
  getPanePid,
  attachSession,
  focusInRexApp,
};
