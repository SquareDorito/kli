import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const defaultExecFileAsync = promisify(execFile);

export const AGY_DATA_DIR = path.join(os.homedir(), '.gemini', 'antigravity-cli');
export const AGY_PRESENCE_DIR = path.join(AGY_DATA_DIR, 'presence');
export const AGY_CONVERSATIONS_DIR = path.join(AGY_DATA_DIR, 'conversations');
export const AGY_BRAIN_DIR = path.join(AGY_DATA_DIR, 'brain');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRESENCE_LOCK_RE = /\/presence\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.lock$/i;

export function isValidConversationId(id) {
  return typeof id === 'string' && UUID_RE.test(id.trim());
}

/**
 * Checks whether an agy conversation ID exists on disk so we never pass a stale/deleted ID
 * to `agy --resume <id>`.
 */
export function conversationExistsOnDisk(conversationId, agyDataDir = AGY_DATA_DIR) {
  if (!isValidConversationId(conversationId)) return false;
  const id = conversationId.trim();
  const dbPath = path.join(agyDataDir, 'conversations', `${id}.db`);
  const brainPath = path.join(agyDataDir, 'brain', id);
  return fs.existsSync(dbPath) || fs.existsSync(brainPath);
}

/**
 * Parse `lsof -F pcn +D ~/.gemini/antigravity-cli/presence` output into
 * `{ pid, command, conversationId }[]`.
 */
export function parseLsofPresenceOutput(stdout) {
  const records = [];
  let currentPid = null;
  let currentCommand = '';
  const seen = new Set();

  for (const rawLine of String(stdout || '').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const tag = line[0];
    const value = line.slice(1);
    if (tag === 'p') {
      const parsed = Number(value);
      currentPid = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
      currentCommand = '';
    } else if (tag === 'c') {
      currentCommand = value;
    } else if (tag === 'n' && currentPid) {
      const m = value.match(PRESENCE_LOCK_RE);
      if (m) {
        const conversationId = m[1].toLowerCase();
        const key = `${currentPid}:${conversationId}`;
        if (!seen.has(key)) {
          seen.add(key);
          records.push({
            pid: currentPid,
            command: currentCommand,
            conversationId,
          });
        }
      }
    }
  }
  return records;
}

/**
 * Parse `ps -eo pid=,ppid=,comm=` into Map<pid, { ppid, comm }>.
 */
export function parsePsTreeOutput(stdout) {
  const map = new Map();
  for (const rawLine of String(stdout || '').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    const comm = match[3].trim();
    if (Number.isFinite(pid) && pid > 0) {
      map.set(pid, { ppid: Number.isFinite(ppid) ? ppid : 0, comm });
    }
  }
  return map;
}

/**
 * Parse `tmux list-panes -a -F ...` into an array of pane descriptors.
 */
export function parseTmuxPanesOutput(stdout) {
  const panes = [];
  for (const rawLine of String(stdout || '').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const [
      sessionName,
      windowId,
      windowIndex,
      windowName,
      paneId,
      panePid,
      paneActive,
      windowActive,
    ] = line.split('\t');
    const pid = Number(panePid);
    if (!sessionName || !paneId || !Number.isFinite(pid) || pid <= 0) continue;
    panes.push({
      tmuxName: sessionName,
      windowId: windowId || null,
      windowIndex: Number(windowIndex || 0),
      windowName: windowName || '',
      paneId,
      panePid: pid,
      paneActive: paneActive === '1',
      windowActive: windowActive === '1',
    });
  }
  return panes;
}

/**
 * Pure resolver: maps each open agy presence lock PID up through the process tree
 * to its owning tmux session, window, and pane.
 */
export function resolveAgyMappingsFromSnapshots({ lsofRecords = [], psMap = new Map(), panes = [] }) {
  const paneByPid = new Map();
  for (const pane of panes) {
    paneByPid.set(pane.panePid, pane);
  }

  const entries = [];
  for (const rec of lsofRecords) {
    if (!rec?.pid || !isValidConversationId(rec.conversationId)) continue;
    let cur = rec.pid;
    let matchedPane = null;
    for (let depth = 0; depth < 16 && cur > 1; depth += 1) {
      if (paneByPid.has(cur)) {
        matchedPane = paneByPid.get(cur);
        break;
      }
      const proc = psMap.get(cur);
      if (!proc || !proc.ppid || proc.ppid === cur) break;
      cur = proc.ppid;
    }
    if (!matchedPane) continue;

    entries.push({
      tmuxName: matchedPane.tmuxName,
      windowId: matchedPane.windowId,
      windowIndex: matchedPane.windowIndex,
      windowName: matchedPane.windowName,
      paneId: matchedPane.paneId,
      panePid: matchedPane.panePid,
      agyPid: rec.pid,
      conversationId: rec.conversationId,
      paneActive: matchedPane.paneActive,
      windowActive: matchedPane.windowActive,
      source: 'lsof',
    });
  }

  const bySession = new Map();
  for (const entry of entries) {
    if (!bySession.has(entry.tmuxName)) {
      bySession.set(entry.tmuxName, { primary: null, windows: {} });
    }
    const bucket = bySession.get(entry.tmuxName);
    const paneKey = entry.paneId || entry.windowId || 'default';
    bucket.windows[paneKey] = entry;

    // Prefer an active window+pane, then active window, then first discovered agy pane.
    if (!bucket.primary) {
      bucket.primary = entry;
    } else {
      const curScore = (bucket.primary.windowActive ? 2 : 0) + (bucket.primary.paneActive ? 1 : 0);
      const nextScore = (entry.windowActive ? 2 : 0) + (entry.paneActive ? 1 : 0);
      if (nextScore > curScore) {
        bucket.primary = entry;
      }
    }
  }

  return { bySession, entries };
}

/**
 * Live OS + tmux discovery of every running `agy` process and the exact tmux window/pane
 * hosting it. Reflects `/resume` and `/new` switches dynamically in real time.
 */
export async function discoverLiveAgyMappings(deps = {}) {
  const execFileAsync = deps.execFileAsync || defaultExecFileAsync;
  const presenceDir = deps.presenceDir || AGY_PRESENCE_DIR;

  if (!fs.existsSync(presenceDir) && !deps.execFileAsync) {
    return { bySession: new Map(), entries: [] };
  }

  // Run fast ps + tmux list-panes first so we only invoke `lsof -p <agyPids>` (~35ms)
  // instead of scanning the entire presence directory with `lsof +D` (~660ms).
  const [psOut, panesOut] = await Promise.all([
    execFileAsync('ps', ['-eo', 'pid=,ppid=,comm='], {
      timeout: 2500,
      maxBuffer: 2 * 1024 * 1024,
    })
      .then((r) => r.stdout || '')
      .catch(() => ''),
    execFileAsync(
      'tmux',
      [
        'list-panes',
        '-a',
        '-F',
        '#{session_name}\t#{window_id}\t#{window_index}\t#{window_name}\t#{pane_id}\t#{pane_pid}\t#{pane_active}\t#{window_active}',
      ],
      { timeout: 2500, maxBuffer: 2 * 1024 * 1024 }
    )
      .then((r) => r.stdout || '')
      .catch(() => ''),
  ]);

  const psMap = parsePsTreeOutput(psOut);
  const panes = parseTmuxPanesOutput(panesOut);
  if (panes.length === 0) {
    return { bySession: new Map(), entries: [] };
  }

  const agyPids = [];
  for (const [pid, proc] of psMap.entries()) {
    if (/(?:^|\/)agy$/i.test(proc.comm)) {
      agyPids.push(pid);
    }
  }
  if (agyPids.length === 0) {
    return { bySession: new Map(), entries: [] };
  }

  const lsofOut = await execFileAsync(
    'lsof',
    ['-nP', '-F', 'pcn', '-p', agyPids.join(',')],
    {
      timeout: 3000,
      maxBuffer: 4 * 1024 * 1024,
    }
  )
    .then((r) => r.stdout || '')
    .catch((err) => err?.stdout || '');

  const lsofRecords = parseLsofPresenceOutput(lsofOut);

  return resolveAgyMappingsFromSnapshots({ lsofRecords, psMap, panes });
}

/**
 * Pure helper to merge a discovered or hook-reported agy conversation mapping into
 * a session's persisted metadata, reporting whether anything materially changed.
 */
export function mergeAgyMappingIntoMeta(
  existingMeta = {},
  {
    conversationId,
    windowId = null,
    windowIndex = null,
    paneId = null,
    agyPid = null,
    source = 'lsof',
    windowsMap = null,
    nowIso = new Date().toISOString(),
  } = {}
) {
  if (!isValidConversationId(conversationId)) {
    return { changed: false, nextMeta: existingMeta };
  }

  const normalizedId = conversationId.trim().toLowerCase();
  const nextWindows = { ...(existingMeta.agyWindows || {}) };

  if (windowsMap && typeof windowsMap === 'object') {
    for (const [k, v] of Object.entries(windowsMap)) {
      if (!v || !isValidConversationId(v.conversationId)) continue;
      nextWindows[k] = {
        conversationId: v.conversationId.trim().toLowerCase(),
        windowId: v.windowId || null,
        windowIndex: v.windowIndex ?? null,
        paneId: v.paneId || k,
        agyPid: v.agyPid || null,
        updatedAt: nowIso,
      };
    }
  } else {
    const paneKey = paneId || windowId || 'default';
    nextWindows[paneKey] = {
      conversationId: normalizedId,
      windowId: windowId || existingMeta.agyWindowId || null,
      windowIndex: windowIndex ?? existingMeta.agyWindowIndex ?? null,
      paneId: paneId || existingMeta.agyPaneId || null,
      agyPid: agyPid || existingMeta.agyPid || null,
      updatedAt: nowIso,
    };
  }

  const resolvedWindowId = windowId || existingMeta.agyWindowId || null;
  const resolvedWindowIndex = windowIndex ?? existingMeta.agyWindowIndex ?? null;
  const resolvedPaneId = paneId || existingMeta.agyPaneId || null;
  const resolvedPid = agyPid || existingMeta.agyPid || null;

  const changed =
    existingMeta.agyConversationId !== normalizedId ||
    existingMeta.agyWindowId !== resolvedWindowId ||
    existingMeta.agyWindowIndex !== resolvedWindowIndex ||
    existingMeta.agyPaneId !== resolvedPaneId ||
    existingMeta.agyPid !== resolvedPid ||
    JSON.stringify(existingMeta.agyWindows || {}) !==
      JSON.stringify(
        Object.fromEntries(
          Object.entries(nextWindows).map(([k, v]) => [
            k,
            { ...v, updatedAt: existingMeta.agyWindows?.[k]?.updatedAt || v.updatedAt },
          ])
        )
      );

  if (!changed) {
    return { changed: false, nextMeta: existingMeta };
  }

  return {
    changed: true,
    nextMeta: {
      ...existingMeta,
      agyConversationId: normalizedId,
      agyWindowId: resolvedWindowId,
      agyWindowIndex: resolvedWindowIndex,
      agyPaneId: resolvedPaneId,
      agyPid: resolvedPid,
      agyMappedAt: nowIso,
      agyMappingSource: source,
      agyWindows: nextWindows,
    },
  };
}
