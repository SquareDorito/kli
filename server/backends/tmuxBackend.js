import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnPty } from '../ptyBridge.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TMUX_CONF = path.join(__dirname, '..', 'tmux', 'kli-tmux.conf');
const TMUX_LIGHT_CONF = path.join(__dirname, '..', 'tmux', 'kli-tmux-light.conf');

const SESSION_PREFIX = 'kli_';
let currentTmuxTheme = 'dark';
let themeConfApplied = false;

export function getTmuxConfigPath() {
  return TMUX_CONF;
}

export async function checkAvailable() {
  try {
    const { stdout } = await execFileAsync('tmux', ['-V'], { timeout: 2000 });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

export async function listPanesBySession() {
  const bySession = new Map();
  try {
    const format = [
      '#{session_name}',
      '#{pane_id}',
      '#{pane_active}',
      '#{pane_current_command}',
      '#{pane_current_path}',
      '#{pane_pid}',
    ].join('\t');
    const { stdout } = await execFileAsync('tmux', ['list-panes', '-a', '-F', format], {
      timeout: 2500,
    });
    for (const raw of stdout.split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      const [sessionName, paneId, active, command, currentPath, pid] = line.split('\t');
      if (!sessionName?.startsWith(SESSION_PREFIX)) continue;
      if (!bySession.has(sessionName)) bySession.set(sessionName, []);
      bySession.get(sessionName).push({
        paneId,
        active: active === '1',
        command: command || '',
        currentPath: currentPath || '',
        pid: pid ? Number(pid) : null,
      });
    }
  } catch {
    // ignore
  }
  return bySession;
}

export async function listSessions(metaAll = {}) {
  try {
    const format = [
      '#{session_name}',
      '#{session_created}',
      '#{session_attached}',
      '#{session_windows}',
      '#{pane_current_path}',
      '#{pane_current_command}',
    ].join('\t');

    const [{ stdout }, panesMap] = await Promise.all([
      execFileAsync('tmux', ['list-sessions', '-F', format], { timeout: 2500 }),
      listPanesBySession(),
    ]);

    return stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [name, created, attached, windows, currentPath, currentCommand] = line.split('\t');
        const meta = metaAll[name] || {};
        const panes = panesMap.get(name) || [];
        const agyPanes = panes.filter((p) => /agy|codex/i.test(p.command));
        return {
          tmuxName: name,
          backend: 'tmux',
          isKli: name.startsWith(SESSION_PREFIX),
          label: meta.label || name.replace(/^kli_/, ''),
          projectId: meta.projectId || null,
          projectPath: meta.projectPath || currentPath || process.cwd(),
          currentPath: currentPath || meta.projectPath || process.cwd(),
          currentCommand: currentCommand || 'agy',
          model: meta.model || 'default',
          mode: meta.mode || 'auto',
          effort: meta.effort || 'medium',
          sandbox: Boolean(meta.sandbox),
          kind: meta.kind || 'agy',
          attached: attached === '1',
          windows: Number(windows || 1),
          panes,
          paneCount: panes.length || 1,
          agyPaneCount: agyPanes.length,
          agyConversationId: meta.agyConversationId || null,
          agyWindowId: meta.agyWindowId || null,
          agyWindowIndex: meta.agyWindowIndex ?? null,
          agyPaneId: meta.agyPaneId || null,
          agyWindows: meta.agyWindows || null,
          createdAt: created
            ? new Date(Number(created) * 1000).toISOString()
            : meta.createdAt || new Date().toISOString(),
        };
      })
      .filter((s) => s.isKli);
  } catch {
    // No tmux server running yet
    return [];
  }
}

export async function sourceThemeConf() {
  try {
    await execFileAsync('tmux', ['source-file', TMUX_CONF], { timeout: 2000 });
    if (currentTmuxTheme === 'light') {
      await execFileAsync('tmux', ['source-file', TMUX_LIGHT_CONF], { timeout: 2000 });
    }
    themeConfApplied = true;
  } catch {
    // ignore
  }
}

export async function createSession({ name, cwd, launchCmd, env = {}, applyConf = true }) {
  await execFileAsync(
    'tmux',
    [
      '-f',
      TMUX_CONF,
      'new-session',
      '-d',
      '-s',
      name,
      '-c',
      cwd,
      '-x',
      '140',
      '-y',
      '38',
      launchCmd,
    ],
    {
      timeout: 5000,
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
        ...env,
      },
    }
  );

  if (applyConf && !themeConfApplied) {
    await sourceThemeConf();
  }

  return { name };
}

export async function killSession(name) {
  try {
    await execFileAsync('tmux', ['kill-session', '-t', name], { timeout: 3000 });
  } catch {
    // already gone
  }
  return { killed: name };
}

/**
 * Recycles all KLI-managed tmux sessions without deleting KLI session metadata.
 * If no unrelated (non-KLI) tmux sessions exist, executes `tmux kill-server` so
 * the tmux daemon itself restarts completely fresh on the next session creation.
 */
export async function recycleAllKliSessions() {
  let allNames = [];
  try {
    const { stdout } = await execFileAsync('tmux', ['list-sessions', '-F', '#{session_name}'], {
      timeout: 3000,
    });
    allNames = stdout
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return { killedServer: false, killedSessions: [], preservedSessions: [] };
  }

  const kliSessions = allNames.filter((n) => n.startsWith(SESSION_PREFIX));
  const otherSessions = allNames.filter((n) => !n.startsWith(SESSION_PREFIX));

  if (kliSessions.length === 0) {
    return { killedServer: false, killedSessions: [], preservedSessions: otherSessions };
  }

  if (otherSessions.length === 0) {
    try {
      await execFileAsync('tmux', ['kill-server'], { timeout: 4000 });
      themeConfApplied = false;
      return { killedServer: true, killedSessions: kliSessions, preservedSessions: [] };
    } catch {
      // fall back to killing individual sessions
    }
  }

  const killedSessions = [];
  for (const name of kliSessions) {
    await killSession(name);
    killedSessions.push(name);
  }
  return { killedServer: false, killedSessions, preservedSessions: otherSessions };
}

export async function resolveTargetPane(tmuxName, preferAgy = false) {
  if (!preferAgy) return tmuxName;
  try {
    const panesMap = await listPanesBySession();
    const panes = panesMap.get(tmuxName) || [];
    const activeAgy = panes.find((p) => p.active && /agy|codex/i.test(p.command));
    if (activeAgy) return activeAgy.paneId;
    const anyAgy = panes.find((p) => /agy|codex/i.test(p.command));
    if (anyAgy) return anyAgy.paneId;
  } catch {
    // fallback to session target
  }
  return tmuxName;
}

async function getDescendantPids(rootPid) {
  if (!Number.isFinite(rootPid) || rootPid <= 1) return [];
  try {
    const { stdout } = await execFileAsync('ps', ['-A', '-o', 'pid=,ppid='], { timeout: 2000 });
    const childrenByParent = new Map();
    for (const line of stdout.split('\n')) {
      const m = line.trim().match(/^(\d+)\s+(\d+)$/);
      if (!m) continue;
      const pid = Number(m[1]);
      const ppid = Number(m[2]);
      if (!childrenByParent.has(ppid)) childrenByParent.set(ppid, []);
      childrenByParent.get(ppid).push(pid);
    }
    const descendants = [];
    const queue = [...(childrenByParent.get(rootPid) || [])];
    const seen = new Set([rootPid]);
    while (queue.length > 0) {
      const pid = queue.shift();
      if (seen.has(pid)) continue;
      seen.add(pid);
      descendants.push(pid);
      for (const child of childrenByParent.get(pid) || []) {
        queue.push(child);
      }
    }
    return descendants;
  } catch {
    return [];
  }
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Gracefully terminates child processes (e.g. codex / agy) inside a tmux pane
 * and waits for them to exit before `respawn-pane -k` launches a new process.
 * Prevents Codex's "This conversation is open in another app" lock race on resume.
 */
async function waitForPaneChildrenToExit(name, target, timeoutMs = 2500) {
  const panePid = await getPanePid(name, target);
  if (!panePid) return;
  const pids = await getDescendantPids(panePid);
  if (pids.length === 0) return;

  // Signal deepest children first so CLI processes flush state & release conversation locks cleanly
  for (const pid of [...pids].reverse()) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // already exited
    }
  }

  const deadline = Date.now() + timeoutMs;
  let escalated = false;
  while (Date.now() < deadline) {
    const alive = pids.filter(isPidAlive);
    if (alive.length === 0) break;
    if (!escalated && deadline - Date.now() < 500) {
      escalated = true;
      for (const pid of alive) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // ignore
        }
      }
    }
    await new Promise((r) => setTimeout(r, 25));
  }

  // Brief settle delay for OS file/lock release before `codex resume --last` opens the session
  await new Promise((r) => setTimeout(r, 80));
}

export async function restartSession(
  name,
  { cwd, launchCmd, preferAgy = true, targetPaneId = null, env = {} }
) {
  let target = null;
  if (targetPaneId) {
    try {
      const panesMap = await listPanesBySession();
      const panes = panesMap.get(name) || [];
      if (panes.some((p) => p.paneId === targetPaneId)) {
        target = targetPaneId;
      }
    } catch {
      // fall back to resolveTargetPane
    }
  }
  if (!target) {
    target = await resolveTargetPane(name, preferAgy);
  }
  await waitForPaneChildrenToExit(name, target).catch(() => {});
  await execFileAsync(
    'tmux',
    ['respawn-pane', '-k', '-t', target, '-c', cwd, launchCmd],
    {
      timeout: 5000,
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
        ...env,
      },
    }
  );
  return { restarted: name, target };
}

export async function capturePane(
  name,
  { lines = 120, paneId = null, preferAgy = true } = {}
) {
  const boundedLines = Math.max(10, Math.min(500, Number(lines) || 120));
  const target = paneId || (await resolveTargetPane(name, preferAgy));
  const { stdout } = await execFileAsync(
    'tmux',
    ['capture-pane', '-p', '-t', target, '-S', `-${boundedLines}`],
    { timeout: 3000, maxBuffer: 2 * 1024 * 1024 }
  );
  return {
    tmuxName: name,
    target,
    lines: boundedLines,
    output: stdout,
  };
}

export async function sendKeys(
  name,
  keys,
  { pressEnter = true, submitKey = null, paneId = null, preferAgy = false } = {}
) {
  const target = paneId || (await resolveTargetPane(name, preferAgy));
  const finalSubmitKey = submitKey || (pressEnter ? 'Enter' : null);

  if (keys !== undefined && keys !== null && String(keys).length > 0) {
    const text = String(keys);
    if (text.includes('\n')) {
      // Use bracketed paste via a temporary tmux buffer so multiline prompts don't submit per line
      const bufName = `kli_paste_${process.pid}_${Date.now()}`;
      await new Promise((resolve, reject) => {
        const child = execFile('tmux', ['load-buffer', '-b', bufName, '-'], { timeout: 2000 }, (err) => {
          if (err) reject(err);
          else resolve();
        });
        child.stdin?.end(text);
      });
      try {
        await execFileAsync('tmux', ['paste-buffer', '-p', '-d', '-b', bufName, '-t', target], {
          timeout: 2000,
        });
      } catch (err) {
        await execFileAsync('tmux', ['delete-buffer', '-b', bufName], { timeout: 1000 }).catch(() => {});
        throw err;
      }
    } else {
      await execFileAsync('tmux', ['send-keys', '-t', target, '-l', '--', text], {
        timeout: 2000,
      });
    }
  }
  if (finalSubmitKey) {
    if (keys && String(keys).length > 0) {
      const delayMs = String(keys).length > 100 ? 150 : 60;
      await new Promise((r) => setTimeout(r, delayMs));
    }
    await execFileAsync('tmux', ['send-keys', '-t', target, finalSubmitKey], { timeout: 2000 });
  }
  return { ok: true, target, submitKey: finalSubmitKey };
}

export async function getPanePid(name, target = null) {
  const resolved = target || (await resolveTargetPane(name, true));
  try {
    const { stdout } = await execFileAsync(
      'tmux',
      ['display-message', '-p', '-t', resolved, '#{pane_pid}'],
      { timeout: 1000 }
    );
    const pid = Number(stdout.trim());
    return Number.isFinite(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export async function attachSession(name, { cols = 120, rows = 34, cwd = process.cwd() } = {}) {
  return spawnPty('tmux', ['attach-session', '-t', name], {
    cols,
    rows,
    cwd,
  });
}

export async function listAllPanesAndSessions() {
  let panes = [];
  let tmuxSessions = [];
  try {
    const [{ stdout: panesOut }, { stdout: sessOut }] = await Promise.all([
      execFileAsync(
        'tmux',
        [
          'list-panes',
          '-a',
          '-F',
          '#{session_name}\t#{window_index}\t#{window_name}\t#{pane_id}\t#{pane_current_command}\t#{pane_current_path}\t#{pane_pid}',
        ],
        { timeout: 2500 }
      ),
      execFileAsync(
        'tmux',
        [
          'list-sessions',
          '-F',
          '#{session_name}\t#{session_attached}\t#{session_windows}\t#{pane_current_path}\t#{pane_current_command}',
        ],
        { timeout: 2500 }
      ),
    ]);
    panes = panesOut
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const [sessionName, windowIndex, windowName, paneId, command, currentPath, pid] =
          l.split('\t');
        return {
          sessionName,
          windowIndex: Number(windowIndex || 1),
          windowName: windowName || '',
          paneId,
          command: command || '',
          currentPath: currentPath || '',
          pid: pid ? Number(pid) : null,
        };
      });
    tmuxSessions = sessOut
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const [sessionName, attached, windows, currentPath, currentCommand] = l.split('\t');
        return {
          tmuxName: sessionName,
          isKli: sessionName.startsWith(SESSION_PREFIX),
          attached: attached === '1',
          windows: Number(windows || 1),
          currentPath: currentPath || '',
          currentCommand: currentCommand || '',
        };
      });
  } catch {
    // No tmux server running
  }
  return { panes, tmuxSessions };
}

export async function adoptExternalSession(tmuxName, newTmuxName) {
  const { stdout } = await execFileAsync(
    'tmux',
    [
      'list-panes',
      '-t',
      tmuxName,
      '-F',
      '#{pane_current_path}\t#{pane_current_command}',
    ],
    { timeout: 2000 }
  );
  const firstLine = stdout.split('\n')[0]?.trim() || '';
  const [currentPath, currentCommand] = firstLine.split('\t');
  await execFileAsync('tmux', ['rename-session', '-t', tmuxName, newTmuxName], { timeout: 2000 });
  await sourceThemeConf();
  return { currentPath, currentCommand };
}

export async function killExternalSession(tmuxName) {
  await execFileAsync('tmux', ['kill-session', '-t', tmuxName], { timeout: 2000 });
  return { ok: true, tmuxName };
}

export async function applyTheme(theme = 'dark') {
  currentTmuxTheme = theme === 'light' ? 'light' : 'dark';
  try {
    await execFileAsync('tmux', ['source-file', TMUX_CONF], { timeout: 2000 });
    if (currentTmuxTheme === 'light') {
      await execFileAsync('tmux', ['source-file', TMUX_LIGHT_CONF], { timeout: 2000 });
    }
    themeConfApplied = true;
    const { stdout } = await execFileAsync('tmux', ['list-clients', '-F', '#{client_name}'], {
      timeout: 1500,
    });
    const clients = stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    await Promise.all(
      clients.map((client) =>
        execFileAsync('tmux', ['refresh-client', '-t', client], { timeout: 1500 }).catch(() => {})
      )
    );
  } catch {
    // No tmux server running yet; currentTmuxTheme will be applied on session creation
  }
  return currentTmuxTheme;
}

export const tmuxBackend = {
  name: 'tmux',
  checkAvailable,
  listPanesBySession,
  listSessions,
  createSession,
  sourceThemeConf,
  killSession,
  resolveTargetPane,
  restartSession,
  capturePane,
  sendKeys,
  getPanePid,
  attachSession,
  listAllPanesAndSessions,
  adoptExternalSession,
  killExternalSession,
  applyTheme,
  getTmuxConfigPath,
};
