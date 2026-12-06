#!/usr/bin/env node
/**
 * KLI Native TUI — Mouse-clickable & keyboard-driven control center for Rex (Mac + iOS).
 *
 * Renders live KLI projects, workers, real context %, 5h/weekly quota bars,
 * dev servers, and devLogMonitor errors inside Rex using native SGR mouse reporting.
 * Clicking a worker switches Rex directly to its native session/tab (no nested PTY).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const KLI_URL = (process.env.KLI_URL || 'http://127.0.0.1:3001').replace(/\/+$/, '');
const REX_APP_BIN =
  '/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex';
const FORCE_SIDEBAR = process.argv.includes('--sidebar');

// ---------- ANSI & Styling Helpers ----------
const ESC = '\x1b[';
const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';
const DIM = '\x1b[2m';

const fg = (n) => `\x1b[38;5;${n}m`;
const bg = (n) => `\x1b[48;5;${n}m`;

const C = {
  bgMain: bg(235),
  bgHeader: bg(236),
  bgRowSel: bg(24),
  bgBtn: bg(238),
  bgBtnAct: bg(31),
  bgDanger: bg(52),
  cyan: fg(51),
  sky: fg(81),
  green: fg(84),
  blue: fg(75),
  red: fg(203),
  yellow: fg(221),
  magenta: fg(177),
  white: fg(255),
  text: fg(250),
  muted: fg(244),
  dim: fg(240),
  dark: fg(16),
};

function stripAnsi(str) {
  // eslint-disable-next-line no-control-regex
  return String(str || '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

function visLen(str) {
  return stripAnsi(str).length;
}

function trunc(str, max) {
  const s = String(str || '');
  if (max <= 0) return '';
  if (s.length <= max) return s;
  if (max <= 1) return s.slice(0, max);
  return `${s.slice(0, max - 1)}…`;
}

function padRight(str, width) {
  const diff = width - visLen(str);
  return diff > 0 ? str + ' '.repeat(diff) : str;
}

function progressBar(pct, width = 10) {
  const clamped = Math.max(0, Math.min(100, Number(pct || 0)));
  const filled = Math.round((clamped / 100) * width);
  const color = clamped >= 85 ? C.red : clamped >= 65 ? C.yellow : C.cyan;
  return `${color}${'█'.repeat(filled)}${C.dim}${'░'.repeat(Math.max(0, width - filled))}${RESET}`;
}

// ---------- Auth & KLI HTTP Client ----------
function getAuthHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  if (process.env.KLI_AUTH_TOKEN) {
    headers.Authorization = `Bearer ${process.env.KLI_AUTH_TOKEN}`;
    return headers;
  }
  try {
    const authPath = path.join(ROOT_DIR, 'data', 'auth.json');
    if (fs.existsSync(authPath)) {
      const cfg = JSON.parse(fs.readFileSync(authPath, 'utf-8'));
      if (cfg?.enabled && cfg?.tokenHash) {
        headers.Cookie = `kli_auth=${encodeURIComponent(cfg.tokenHash)}`;
      }
    }
  } catch {
    // ignore
  }
  return headers;
}

async function kliApi(method, apiPath, body = undefined) {
  const opts = {
    method,
    headers: getAuthHeaders(),
  };
  if (body !== undefined) {
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(`${KLI_URL}${apiPath}`, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data;
}

// ---------- Rex CLI Helpers ----------
let resolvedRexBin = undefined;
async function getRexBin() {
  if (resolvedRexBin !== undefined) return resolvedRexBin;
  try {
    const { stdout } = await execFileAsync('which', ['rex'], { timeout: 1500 });
    if (stdout.trim()) {
      resolvedRexBin = stdout.trim();
      return resolvedRexBin;
    }
  } catch {
    // fallback
  }
  resolvedRexBin = fs.existsSync(REX_APP_BIN) ? REX_APP_BIN : null;
  return resolvedRexBin;
}

async function focusRexSessionDirect(rexSessionId) {
  const bin = await getRexBin();
  if (!bin || !rexSessionId) return false;
  try {
    const { stdout } = await execFileAsync(bin, ['--autostart=false', 'client', 'ls', '--json'], {
      timeout: 2500,
    });
    const parsed = JSON.parse(stdout);
    const apps = (parsed?.clients || []).filter(
      (c) => c.connection_state === 'connected' && c.info?.kind === 'app'
    );
    if (apps.length === 0) return false;
    await Promise.all(
      apps.map((c) =>
        execFileAsync(
          bin,
          ['--autostart=false', '-C', c.client_id, 'do', 'session.select', `session_id=${rexSessionId}`],
          { timeout: 2500 }
        ).catch(() => {})
      )
    );
    return true;
  } catch {
    return false;
  }
}

async function openTmuxInRexTab(sess) {
  const bin = await getRexBin();
  if (!bin) return false;
  const label = sess.label || sess.tmuxName;
  const args = ['--autostart=false', 'window', 'new', label, '--', '/opt/homebrew/bin/tmux', 'attach-session', '-t', sess.tmuxName];
  try {
    await execFileAsync(bin, args, {
      timeout: 3000,
      env: process.env,
    });
    return true;
  } catch {
    return false;
  }
}

// ---------- App State ----------
const state = {
  tab: 'workers', // 'workers' | 'servers'
  projects: [],
  sessions: [],
  usage: null,
  devServers: [],
  devMonitor: { config: {}, errors: [], unreadCount: 0 },
  selectedIdx: 0,
  scrollOffset: 0,
  toast: '',
  toastUntil: 0,
  confirmAction: null, // { label, onConfirm }
  loading: true,
  lastError: null,
};

let clickZones = []; // { row, colStart, colEnd, action }
let flatItems = []; // selectable list items for keyboard navigation
let wsClient = null;
let refreshTimer = null;
let toastTimer = null;
let exiting = false;

function setToast(msg, ms = 3200) {
  state.toast = msg;
  state.toastUntil = Date.now() + ms;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (Date.now() >= state.toastUntil) {
      state.toast = '';
      render();
    }
  }, ms + 50);
  render();
}

function getWorkerStatus(sess) {
  if (sess.suspended) return 'sleep';
  return state.usage?.sessions?.[sess.tmuxName]?.status || 'grey';
}

function statusDot(status) {
  switch (status) {
    case 'red':
      return `${C.red}●${RESET}`;
    case 'green':
      return `${C.green}●${RESET}`;
    case 'blue':
      return `${C.blue}●${RESET}`;
    case 'bg':
      return `${C.yellow}◐${RESET}`;
    case 'sleep':
      return `${C.sky}☾${RESET}`;
    default:
      return `${C.muted}○${RESET}`;
  }
}

async function refreshAll() {
  try {
    const [projData, devData, monData] = await Promise.all([
      kliApi('GET', '/api/projects'),
      kliApi('GET', '/api/dev-servers').catch(() => ({ projects: [] })),
      kliApi('GET', '/api/dev-monitor').catch(() => ({ config: {}, errors: [], unreadCount: 0 })),
    ]);
    state.projects = projData.projects || [];
    state.sessions = projData.sessions || [];
    state.usage = projData.usage || state.usage;
    state.devServers = devData.projects || [];
    state.devMonitor = monData || state.devMonitor;
    state.loading = false;
    state.lastError = null;
  } catch (err) {
    state.loading = false;
    state.lastError = err.message;
  }
  render();
}

// ---------- Actions ----------
async function openWorker(sess) {
  if (!sess) return;
  try {
    let target = sess;
    if (target.suspended) {
      setToast(`Waking ${target.label}…`);
      await kliApi('POST', `/api/sessions/${encodeURIComponent(target.tmuxName)}/wake`, {});
      await refreshAll();
      target = state.sessions.find((s) => s.tmuxName === sess.tmuxName) || target;
    }

    // Acknowledge blue status when focusing
    if (getWorkerStatus(target) === 'blue') {
      kliApi('POST', `/api/sessions/${encodeURIComponent(target.tmuxName)}/ack`, {}).catch(() => {});
    }

    if (target.backend === 'rex' && target.rexSessionId) {
      const ok = await focusRexSessionDirect(target.rexSessionId);
      setToast(ok ? `Focused ${target.label} in Rex` : `Could not focus Rex session`);
      return;
    }

    const opened = await openTmuxInRexTab(target);
    if (opened) {
      setToast(`Opened ${target.label} in Rex tab`);
    } else {
      setToast(`tmux attach -t ${target.tmuxName}`);
    }
  } catch (err) {
    setToast(`Open failed: ${err.message}`);
  }
}

async function createRexWorker(project) {
  if (!project) return;
  const name = project.alias || project.name;
  setToast(`Launching agy in ${name}…`);
  try {
    const res = await kliApi('POST', '/api/sessions', {
      projectId: project.id,
      projectName: name,
      projectPath: project.path,
      kind: 'agy',
      mode: 'auto',
      effort: 'medium',
      backend: 'rex',
    });
    await refreshAll();
    if (res?.session) {
      await openWorker(res.session);
    }
  } catch (err) {
    setToast(`Launch failed: ${err.message}`);
  }
}

async function toggleSleepWorker(sess) {
  if (!sess) return;
  try {
    if (sess.suspended) {
      setToast(`Waking ${sess.label}…`);
      await kliApi('POST', `/api/sessions/${encodeURIComponent(sess.tmuxName)}/wake`, {});
      setToast(`Woke ${sess.label}`);
    } else {
      setToast(`Sleeping ${sess.label}…`);
      await kliApi('POST', `/api/sessions/${encodeURIComponent(sess.tmuxName)}/suspend`, {});
      setToast(`Put ${sess.label} to sleep`);
    }
    await refreshAll();
  } catch (err) {
    setToast(`Sleep/wake failed: ${err.message}`);
  }
}

async function sleepIdleWorkers() {
  setToast('Sleeping idle workers…');
  try {
    const res = await kliApi('POST', '/api/sessions/suspend-idle', {});
    const n = res?.suspended?.length || 0;
    await refreshAll();
    setToast(n ? `Put ${n} idle worker${n === 1 ? '' : 's'} to sleep` : 'No idle workers to sleep');
  } catch (err) {
    setToast(`Sleep idle failed: ${err.message}`);
  }
}

async function restartWorker(sess) {
  if (!sess || sess.suspended) return;
  setToast(`Restarting ${sess.label}…`);
  try {
    await kliApi('POST', `/api/sessions/${encodeURIComponent(sess.tmuxName)}/restart`, {});
    await refreshAll();
    setToast(`Restarted ${sess.label}`);
  } catch (err) {
    setToast(`Restart failed: ${err.message}`);
  }
}

function requestKillWorker(sess) {
  if (!sess) return;
  state.confirmAction = {
    label: `Kill worker "${sess.label}"?`,
    onConfirm: async () => {
      state.confirmAction = null;
      try {
        await kliApi('DELETE', `/api/sessions/${encodeURIComponent(sess.tmuxName)}`);
        await refreshAll();
        setToast(`Closed ${sess.label}`);
      } catch (err) {
        setToast(`Kill failed: ${err.message}`);
      }
    },
  };
  render();
}

async function devServerAction(projectId, action, name) {
  setToast(`${action} ${name}…`);
  try {
    await kliApi('POST', `/api/dev-servers/${encodeURIComponent(projectId)}/${action}`, {});
    await refreshAll();
    setToast(`${name}: ${action} complete`);
  } catch (err) {
    setToast(`${action} failed: ${err.message}`);
  }
}

async function forwardDevError(errEntry) {
  try {
    await kliApi('POST', `/api/dev-monitor/errors/${encodeURIComponent(errEntry.id)}/forward`, {});
    await refreshAll();
    setToast(`Forwarded error to ${errEntry.projectName} worker`);
  } catch (err) {
    setToast(`Forward failed: ${err.message}`);
  }
}

async function clearDevErrors() {
  try {
    await kliApi('DELETE', '/api/dev-monitor/errors');
    await refreshAll();
    setToast('Cleared dev error log');
  } catch (err) {
    setToast(`Clear failed: ${err.message}`);
  }
}

// ---------- Rendering ----------
function buildRows(cols, compact) {
  const rows = []; // { render: (rowNum) => string, selectable?: boolean, item?: any, onRowClick?: fn }
  const workers = state.sessions.filter((s) => s.kind !== 'server');

  if (state.tab === 'workers') {
    const matched = new Set();

    for (const proj of state.projects) {
      const projName = proj.alias || proj.name;
      const projWorkers = workers.filter(
        (s) => s.projectId === proj.id || (!s.projectId && s.projectPath === proj.path)
      );
      projWorkers.forEach((s) => matched.add(s.tmuxName));

      rows.push({
        selectable: true,
        item: { kind: 'project', project: proj },
        render: (rowNum, isSel) => {
          const prefix = isSel ? `${C.bgRowSel}${C.cyan}▸ ` : `${C.cyan}▾ `;
          const title = `${BOLD}${trunc(projName, Math.max(10, cols - 14))}${RESET}`;
          const btnText = '[+ agy]';
          const btnCol = Math.max(2, cols - btnText.length);
          clickZones.push({
            row: rowNum,
            colStart: btnCol,
            colEnd: cols,
            action: () => createRexWorker(proj),
          });
          clickZones.push({
            row: rowNum,
            colStart: 1,
            colEnd: btnCol - 1,
            action: () => {
              if (projWorkers[0]) openWorker(projWorkers[0]);
              else createRexWorker(proj);
            },
          });
          const left = `${prefix}${title}${isSel ? C.bgRowSel : ''}`;
          const gap = Math.max(1, btnCol - 1 - visLen(left));
          const btn = `${C.bgBtn}${C.cyan}${btnText}${RESET}`;
          return padRight(`${left}${' '.repeat(gap)}${btn}`, cols);
        },
      });

      if (projWorkers.length === 0) {
        rows.push({
          selectable: false,
          render: () => padRight(`   ${C.dim}(no workers — click + agy)${RESET}`, cols),
        });
      }

      for (const sess of projWorkers) {
        const st = getWorkerStatus(sess);
        const u = state.usage?.sessions?.[sess.tmuxName] || {};
        const ctxStr =
          u.source === 'parsed' && typeof u.contextPct === 'number'
            ? `${Math.round(u.contextPct)}%`
            : '';
        const backendTag = sess.backend === 'rex' ? 'rex' : 'tmux';

        rows.push({
          selectable: true,
          item: { kind: 'worker', session: sess, project: proj },
          render: (rowNum, isSel) => {
            const rowBg = isSel ? C.bgRowSel : '';
            const dot = statusDot(st);

            // Right-side clickable buttons
            const btns = [];
            if (!compact) {
              const sleepTxt = sess.suspended ? '[wake]' : '[sleep]';
              btns.push({ text: sleepTxt, color: C.sky, action: () => toggleSleepWorker(sess) });
              if (!sess.suspended) {
                btns.push({ text: '[↻]', color: C.text, action: () => restartWorker(sess) });
              }
              btns.push({ text: '[×]', color: C.red, action: () => requestKillWorker(sess) });
            } else {
              btns.push({
                text: sess.suspended ? '[☀]' : '[☾]',
                color: C.sky,
                action: () => toggleSleepWorker(sess),
              });
              btns.push({ text: '[×]', color: C.red, action: () => requestKillWorker(sess) });
            }

            const btnsWidth = btns.reduce((sum, b) => sum + b.text.length + 1, 0);
            const metaText = compact
              ? ctxStr
                ? ` ${ctxStr}`
                : ''
              : ` [${backendTag}]${ctxStr ? ` ctx:${ctxStr}` : ''}`;

            const labelMax = Math.max(8, cols - 6 - btnsWidth - metaText.length);
            let shortLabel = sess.label || sess.tmuxName;
            if (shortLabel.toLowerCase().startsWith(`${proj.name.toLowerCase()} `)) {
              shortLabel = shortLabel.slice(proj.name.length + 1);
            } else if (proj.alias && shortLabel.toLowerCase().startsWith(`${proj.alias.toLowerCase()} `)) {
              shortLabel = shortLabel.slice(proj.alias.length + 1);
            }

            const labelColor = sess.suspended ? C.muted : isSel ? C.white : C.text;
            const left = `${rowBg}  ${dot} ${labelColor}${trunc(shortLabel, labelMax)}${C.muted}${metaText}${RESET}${rowBg}`;

            // Register button hitboxes right-aligned
            let cursorCol = cols - btnsWidth + 2;
            const renderedBtns = btns
              .map((b) => {
                const start = cursorCol;
                const end = start + b.text.length - 1;
                clickZones.push({ row: rowNum, colStart: start, colEnd: end, action: b.action });
                cursorCol = end + 2;
                return `${C.bgBtn}${b.color}${b.text}${RESET}${rowBg}`;
              })
              .join(' ');

            clickZones.push({
              row: rowNum,
              colStart: 1,
              colEnd: Math.max(1, cols - btnsWidth),
              action: () => openWorker(sess),
            });

            const gap = Math.max(1, cols - btnsWidth + 1 - visLen(left));
            return `${padRight(`${left}${' '.repeat(gap)}${renderedBtns}`, cols)}${RESET}`;
          },
        });
      }
    }

    // Any unassigned workers
    const orphans = workers.filter((s) => !matched.has(s.tmuxName));
    if (orphans.length > 0) {
      rows.push({
        selectable: false,
        render: () => padRight(`${C.muted}${BOLD}Other Workers${RESET}`, cols),
      });
      for (const sess of orphans) {
        const st = getWorkerStatus(sess);
        rows.push({
          selectable: true,
          item: { kind: 'worker', session: sess },
          render: (rowNum, isSel) => {
            clickZones.push({
              row: rowNum,
              colStart: 1,
              colEnd: cols,
              action: () => openWorker(sess),
            });
            const rowBg = isSel ? C.bgRowSel : '';
            return `${padRight(`${rowBg}  ${statusDot(st)} ${C.text}${trunc(sess.label, cols - 6)}`, cols)}${RESET}`;
          },
        });
      }
    }
  } else {
    // Dev Servers & Error Monitor tab
    rows.push({
      selectable: false,
      render: () => padRight(`${C.cyan}${BOLD}Local Dev Servers${RESET}`, cols),
    });

    if (state.devServers.length === 0) {
      rows.push({
        selectable: false,
        render: () => padRight(`  ${C.dim}No projects with dev scripts found.${RESET}`, cols),
      });
    }

    for (const p of state.devServers) {
      const srv = p.runningServers?.[0] || null;
      rows.push({
        selectable: true,
        item: { kind: 'devserver', project: p, running: srv },
        render: (rowNum, isSel) => {
          const rowBg = isSel ? C.bgRowSel : '';
          const dot = srv ? `${C.green}●${RESET}` : `${C.dim}○${RESET}`;
          const portStr = srv ? `${C.cyan}:${srv.port}${RESET}` : `${C.dim}stopped${RESET}`;
          const btns = srv
            ? [
                {
                  text: '[stop]',
                  color: C.red,
                  action: () => devServerAction(p.projectId, 'stop', p.projectName),
                },
                {
                  text: '[↻]',
                  color: C.text,
                  action: () => devServerAction(p.projectId, 'restart', p.projectName),
                },
              ]
            : [
                {
                  text: '[start]',
                  color: C.green,
                  action: () => devServerAction(p.projectId, 'start', p.projectName),
                },
              ];

          const btnsWidth = btns.reduce((s, b) => s + b.text.length + 1, 0);
          const nameMax = Math.max(8, cols - 14 - btnsWidth);
          const left = `${rowBg}  ${dot} ${C.white}${trunc(p.projectName, nameMax)} ${portStr}${rowBg}`;

          let cursorCol = cols - btnsWidth + 2;
          const renderedBtns = btns
            .map((b) => {
              const start = cursorCol;
              const end = start + b.text.length - 1;
              clickZones.push({ row: rowNum, colStart: start, colEnd: end, action: b.action });
              cursorCol = end + 2;
              return `${C.bgBtn}${b.color}${b.text}${RESET}${rowBg}`;
            })
            .join(' ');

          const gap = Math.max(1, cols - btnsWidth + 1 - visLen(left));
          return `${padRight(`${left}${' '.repeat(gap)}${renderedBtns}`, cols)}${RESET}`;
        },
      });
    }

    // Recent devLogMonitor errors
    const errs = state.devMonitor?.errors || [];
    rows.push({ selectable: false, render: () => '' });
    rows.push({
      selectable: false,
      render: (rowNum) => {
        const clearTxt = errs.length > 0 ? '[Clear All]' : '';
        if (clearTxt) {
          clickZones.push({
            row: rowNum,
            colStart: Math.max(1, cols - clearTxt.length),
            colEnd: cols,
            action: clearDevErrors,
          });
        }
        const left = `${C.yellow}${BOLD}Dev Log Errors (${errs.length})${RESET}`;
        const gap = Math.max(1, cols - visLen(left) - clearTxt.length);
        return padRight(`${left}${' '.repeat(gap)}${C.red}${clearTxt}${RESET}`, cols);
      },
    });

    if (errs.length === 0) {
      rows.push({
        selectable: false,
        render: () => padRight(`  ${C.dim}No recent runtime/bundler errors detected.${RESET}`, cols),
      });
    } else {
      for (const e of errs.slice(0, 12)) {
        rows.push({
          selectable: true,
          item: { kind: 'deverror', error: e },
          render: (rowNum, isSel) => {
            const rowBg = isSel ? C.bgRowSel : '';
            const fwdTxt = e.forwarded ? '[sent]' : '[send→worker]';
            const btnCol = Math.max(2, cols - fwdTxt.length);
            clickZones.push({
              row: rowNum,
              colStart: btnCol,
              colEnd: cols,
              action: () => forwardDevError(e),
            });
            const firstLine = String(e.snippet || '').split('\n')[0] || 'Error';
            const left = `${rowBg}  ${C.red}✖${RESET}${rowBg} ${C.white}${trunc(e.serverLabel || e.projectName, 14)}${C.muted}: ${trunc(firstLine, Math.max(8, btnCol - 20))}`;
            const gap = Math.max(1, btnCol - 1 - visLen(left));
            const btnColor = e.forwarded ? C.green : C.cyan;
            return `${padRight(`${left}${' '.repeat(gap)}${C.bgBtn}${btnColor}${fwdTxt}${RESET}${rowBg}`, cols)}${RESET}`;
          },
        });
      }
    }
  }

  return rows;
}

function render() {
  if (exiting) return;
  const cols = process.stdout.columns || 80;
  const rowsCount = process.stdout.rows || 28;
  const compact = FORCE_SIDEBAR || cols < 64;

  clickZones = [];
  const out = [];
  out.push(`${ESC}H`); // cursor home

  // ---- Row 1: Title & Live Quotas ----
  const liveCount = state.sessions.filter((s) => s.kind !== 'server' && !s.suspended).length;
  const sleepCount = state.sessions.filter((s) => s.kind !== 'server' && s.suspended).length;
  const fhPct = state.usage?.fiveHour?.pct ?? 0;
  const wkPct = state.usage?.weekly?.pct ?? 0;

  let header1 = `${C.bgHeader}${C.cyan}${BOLD} KLI ${RESET}${C.bgHeader}${C.muted} ${liveCount} live`;
  if (sleepCount > 0) header1 += ` · ${sleepCount} sleep`;
  if (!compact) {
    header1 += `   ${C.text}5h ${progressBar(fhPct, 8)} ${C.white}${Math.round(fhPct)}%`;
    header1 += `   ${C.text}wk ${progressBar(wkPct, 8)} ${C.white}${Math.round(wkPct)}%`;
  } else {
    header1 += `  ${C.cyan}5h:${Math.round(fhPct)}% ${C.sky}wk:${Math.round(wkPct)}%`;
  }
  out.push(`${padRight(header1, cols)}${RESET}`);

  // ---- Row 2: Clickable Tab & Action Bar ----
  const errBadge = state.devMonitor?.unreadCount ? ` (${state.devMonitor.unreadCount})` : '';
  const navButtons = [
    {
      text: compact ? ' Workers ' : ' 1:Workers ',
      active: state.tab === 'workers',
      action: () => {
        state.tab = 'workers';
        state.selectedIdx = 0;
        state.scrollOffset = 0;
        render();
      },
    },
    {
      text: compact ? ` Srv${errBadge} ` : ` 2:Servers${errBadge} `,
      active: state.tab === 'servers',
      action: () => {
        state.tab = 'servers';
        state.selectedIdx = 0;
        state.scrollOffset = 0;
        render();
      },
    },
    {
      text: compact ? ' ☾Idle ' : ' Sleep Idle ',
      active: false,
      action: sleepIdleWorkers,
    },
    {
      text: compact ? ' ↻ ' : ' Refresh ',
      active: false,
      action: () => {
        setToast('Refreshing…', 1200);
        refreshAll();
      },
    },
  ];

  let bar = `${C.bgMain} `;
  let colPos = 2;
  for (const b of navButtons) {
    const start = colPos;
    const end = start + b.text.length - 1;
    clickZones.push({ row: 2, colStart: start, colEnd: end, action: b.action });
    bar += b.active
      ? `${C.bgBtnAct}${C.white}${BOLD}${b.text}${RESET}${C.bgMain} `
      : `${C.bgBtn}${C.text}${b.text}${RESET}${C.bgMain} `;
    colPos = end + 2;
  }
  out.push(`${padRight(bar, cols)}${RESET}`);

  // ---- Row 3: Separator ----
  out.push(`${C.dim}${'─'.repeat(cols)}${RESET}`);

  // ---- Body Rows ----
  const bodyHeight = Math.max(1, rowsCount - 5);
  const builtRows = buildRows(cols, compact);
  flatItems = builtRows
    .map((r, idx) => ({ ...r, rowIdx: idx }))
    .filter((r) => r.selectable);

  if (state.selectedIdx >= flatItems.length) {
    state.selectedIdx = Math.max(0, flatItems.length - 1);
  }

  const selectedRowIdx = flatItems[state.selectedIdx]?.rowIdx ?? 0;
  if (selectedRowIdx < state.scrollOffset) {
    state.scrollOffset = selectedRowIdx;
  } else if (selectedRowIdx >= state.scrollOffset + bodyHeight) {
    state.scrollOffset = selectedRowIdx - bodyHeight + 1;
  }
  state.scrollOffset = Math.max(0, Math.min(state.scrollOffset, Math.max(0, builtRows.length - bodyHeight)));

  for (let i = 0; i < bodyHeight; i += 1) {
    const rowNum = 4 + i;
    const idx = state.scrollOffset + i;
    if (state.loading && i === 0) {
      out.push(padRight(`  ${C.muted}Connecting to KLI (${KLI_URL})…${RESET}`, cols));
    } else if (state.lastError && i === 0) {
      out.push(padRight(`  ${C.red}KLI error: ${trunc(state.lastError, cols - 14)}${RESET}`, cols));
    } else if (idx < builtRows.length) {
      const r = builtRows[idx];
      const isSel = r.selectable && idx === selectedRowIdx;
      out.push(r.render(rowNum, isSel));
    } else {
      out.push(' '.repeat(cols));
    }
  }

  // ---- Row N-1: Toast / Confirmation Bar ----
  const statusRow = rowsCount - 1;
  if (state.confirmAction) {
    const yesBtn = '[Confirm (y)]';
    const noBtn = '[Cancel (n)]';
    const msg = `${C.bgDanger}${C.white} ${trunc(state.confirmAction.label, Math.max(10, cols - 30))} `;
    const yesStart = visLen(msg) + 1;
    const yesEnd = yesStart + yesBtn.length - 1;
    const noStart = yesEnd + 2;
    const noEnd = noStart + noBtn.length - 1;
    clickZones.push({ row: statusRow, colStart: yesStart, colEnd: yesEnd, action: state.confirmAction.onConfirm });
    clickZones.push({
      row: statusRow,
      colStart: noStart,
      colEnd: noEnd,
      action: () => {
        state.confirmAction = null;
        render();
      },
    });
    out.push(
      `${padRight(`${msg}${C.bgBtn}${C.red}${yesBtn}${C.bgDanger} ${C.bgBtn}${C.text}${noBtn}${C.bgDanger}`, cols)}${RESET}`
    );
  } else if (state.toast) {
    out.push(`${padRight(`${C.bgHeader}${C.cyan} ▸ ${trunc(state.toast, cols - 4)}`, cols)}${RESET}`);
  } else {
    out.push(`${C.dim}${'─'.repeat(cols)}${RESET}`);
  }

  // ---- Row N: Footer Key Hints ----
  const footer = compact
    ? `${C.bgHeader}${C.muted} Click/↑↓ · ↵ open · n new · s sleep · q quit`
    : `${C.bgHeader}${C.muted} Click any row/btn · ↑↓ move · ↵ open in Rex · n new · s sleep/wake · r restart · x kill · Tab switch · q quit`;
  out.push(`${padRight(trunc(footer, cols + 40), cols)}${RESET}`);

  process.stdout.write(out.join('\r\n'));
}

// ---------- Input & Mouse Parsing ----------
function handleSgrMouse(btn, col, row, isRelease) {
  if (isRelease) return;
  if (btn === 64) {
    state.scrollOffset = Math.max(0, state.scrollOffset - 2);
    render();
    return;
  }
  if (btn === 65) {
    state.scrollOffset += 2;
    render();
    return;
  }
  if (btn === 0) {
    // Check click zones (reverse order so inline buttons win over full-row clickboxes)
    for (let i = clickZones.length - 1; i >= 0; i -= 1) {
      const z = clickZones[i];
      if (z.row === row && col >= z.colStart && col <= z.colEnd) {
        z.action();
        return;
      }
    }
  }
}

function handleKey(str) {
  if (state.confirmAction) {
    if (str === 'y' || str === 'Y' || str === '\r') {
      state.confirmAction.onConfirm();
      return;
    }
    if (str === 'n' || str === 'N' || str === '\x1b') {
      state.confirmAction = null;
      render();
      return;
    }
    return;
  }

  if (str === '\x03' || str === 'q' || str === 'Q') {
    cleanupAndExit(0);
    return;
  }
  if (str === '\x1b[A' || str === 'k') {
    state.selectedIdx = Math.max(0, state.selectedIdx - 1);
    render();
    return;
  }
  if (str === '\x1b[B' || str === 'j') {
    state.selectedIdx = Math.min(Math.max(0, flatItems.length - 1), state.selectedIdx + 1);
    render();
    return;
  }
  if (str === '\t') {
    state.tab = state.tab === 'workers' ? 'servers' : 'workers';
    state.selectedIdx = 0;
    state.scrollOffset = 0;
    render();
    return;
  }
  if (str === '1') {
    state.tab = 'workers';
    state.selectedIdx = 0;
    render();
    return;
  }
  if (str === '2') {
    state.tab = 'servers';
    state.selectedIdx = 0;
    render();
    return;
  }

  const sel = flatItems[state.selectedIdx]?.item;
  if (str === '\r' || str === '\n') {
    if (!sel) return;
    if (sel.kind === 'worker') openWorker(sel.session);
    else if (sel.kind === 'project') createRexWorker(sel.project);
    else if (sel.kind === 'devserver') {
      devServerAction(sel.project.projectId, sel.running ? 'stop' : 'start', sel.project.projectName);
    } else if (sel.kind === 'deverror') {
      forwardDevError(sel.error);
    }
    return;
  }
  if (str === 'n') {
    const proj = sel?.project || state.projects[0];
    if (proj) createRexWorker(proj);
    return;
  }
  if (str === 's' && sel?.kind === 'worker') {
    toggleSleepWorker(sel.session);
    return;
  }
  if (str === 'S') {
    sleepIdleWorkers();
    return;
  }
  if (str === 'r') {
    if (sel?.kind === 'worker') restartWorker(sel.session);
    else refreshAll();
    return;
  }
  if (str === 'x' && sel?.kind === 'worker') {
    requestKillWorker(sel.session);
  }
}

function onStdinData(buf) {
  let str = buf.toString('utf-8');
  // Parse all SGR mouse sequences (\x1b[<btn;col;rowM or m) in this chunk
  const mouseRe = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;
  let lastIdx = 0;
  let m;
  let handledMouse = false;
  while ((m = mouseRe.exec(str)) !== null) {
    handledMouse = true;
    const before = str.slice(lastIdx, m.index);
    if (before) handleKey(before);
    handleSgrMouse(Number(m[1]), Number(m[2]), Number(m[3]), m[4] === 'm');
    lastIdx = m.index + m[0].length;
  }
  const rest = str.slice(lastIdx);
  if (rest && !handledMouse) {
    handleKey(rest);
  } else if (rest && handledMouse) {
    handleKey(rest);
  }
}

// ---------- Live WebSocket Events ----------
function connectEventsWs() {
  const wsUrl = `${KLI_URL.replace(/^http/, 'ws')}/ws/events`;
  const headers = getAuthHeaders();
  const ws = new WebSocket(wsUrl, { headers });
  wsClient = ws;

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString('utf-8'));
      if (msg.type === 'usage' && msg.snapshot) {
        state.usage = msg.snapshot;
        render();
      } else if (msg.type === 'dev-monitor-updated' && msg.state) {
        state.devMonitor = msg.state;
        render();
      } else if (msg.type === 'dev-server-error' && msg.state) {
        state.devMonitor = msg.state;
        setToast(`Dev error: ${msg.error?.serverLabel || 'server'}`);
      } else if (msg.type === 'sessions-restored') {
        refreshAll();
      }
    } catch {
      // ignore
    }
  });

  ws.on('close', () => {
    if (!exiting) {
      setTimeout(connectEventsWs, 2500);
    }
  });
  ws.on('error', () => {
    // reconnect handled by close
  });
}

// ---------- Lifecycle ----------
function cleanupAndExit(code = 0) {
  if (exiting) return;
  exiting = true;
  clearInterval(refreshTimer);
  clearTimeout(toastTimer);
  try {
    wsClient?.close();
  } catch {
    // ignore
  }
  // Disable SGR mouse, show cursor, leave alternate screen
  process.stdout.write('\x1b[?1006l\x1b[?1000l\x1b[?25h\x1b[?1049l');
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(false);
  }
  process.exit(code);
}

function main() {
  // Enter alternate screen, hide cursor, enable SGR mouse clicks + wheel
  process.stdout.write('\x1b[?1049h\x1b[?25l\x1b[?1000h\x1b[?1006h');
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
  }
  process.stdin.resume();
  process.stdin.on('data', onStdinData);
  process.stdout.on('resize', render);

  process.on('SIGINT', () => cleanupAndExit(0));
  process.on('SIGTERM', () => cleanupAndExit(0));

  render();
  refreshAll();
  connectEventsWs();
  refreshTimer = setInterval(refreshAll, 5000);
}

main();
