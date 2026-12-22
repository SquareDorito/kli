import express from 'express';
import cors from 'cors';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { WebSocketServer } from 'ws';

const execFileAsync = promisify(execFile);
import {
  listProjects,
  addProject,
  removeProject,
  reorderProjects,
  updateProject,
  getProjectById,
  browseDirectories,
  createDirectory,
  getGitDiff,
  createGitWorktree,
  readFileSnippet,
} from './projects.js';
import {
  checkEnvironment,
  listTmuxSessions,
  getSessionMeta,
  hasActiveKindInMeta,
  createTmuxSession,
  renameTmuxSession,
  reorderSessions,
  setCodexCompactTokenLimit,
  setCodexCompactDefaultProvider,
  killTmuxSession,
  killProjectSessions,
  restartTmuxSession,
  restartAllAgyWorkers,
  restoreSavedSessions,
  suspendTmuxSession,
  wakeTmuxSession,
  suspendIdleWorkers,
  sendKeysToSession,
  sendCompactCommand,
  getWorkerMessages,
  sendWorkerMessage,
  getListeningPortsForSessions,
  reconcileSessionStatuses,
  getTmuxConfigPath,
  applyTmuxTheme,
  listAllLocalServers,
  killLocalServer,
  adoptExternalTmuxSession,
  killExternalTmuxSession,
  captureSessionPane,
  attachSessionPty,
  focusRexSession,
  recordSessionAgyMapping,
  syncLiveAgySessionMappings,
  reloadTmuxConfig,
  recycleAllKliTmuxSessions,
} from './tmuxManager.js';
import {
  listTasks,
  createTask,
  updateTask,
  deleteTask,
} from './tasks.js';
import {
  discoverProjectDevServers,
  startProjectDevServer,
  stopProjectDevServer,
  restartProjectDevServer,
  moveProjectDevServer,
  updateProjectDevConfig,
} from './devServers.js';
import {
  AUTH_COOKIE_NAME,
  getAuthCookieValue,
  getAuthStatus,
  isRequestAuthenticated,
  setAuthConfig,
  verifyToken,
} from './auth.js';
import { usageTracker } from './usageTracker.js';
import { collectCodexUsage, listCodexSessionRollouts } from './codexUsage.js';
import { autoNameWorkers } from './workerAutoNamer.js';
import { devLogMonitor } from './devLogMonitor.js';
import { agyUpdater } from './agyUpdater.js';
import { githubMonitor } from './githubMonitor.js';
import {
  getDockerStatus,
  runDockerContainerAction,
  startDockerDaemon,
} from './docker.js';
import {
  listGcpProjects,
  provisionFreeGeminiKey,
} from './provisioning/gcp.js';
import {
  getVercelStatus,
  redeployLatestVercel,
  provisionGeminiToVercel,
} from './provisioning/vercel.js';
import { getToneStatus, applyToneDesign } from './tone.js';

setCodexCompactDefaultProvider(() => usageTracker.getConfig());

const PORT = Number(process.env.PORT || 3001);
if (!process.env.LANG) process.env.LANG = 'en_US.UTF-8';
if (!process.env.LC_ALL) process.env.LC_ALL = 'en_US.UTF-8';
const app = express();
app.use(cors());
app.use(express.json());

// ---------- Auth Middleware & Routes ----------
app.get('/api/auth/status', (req, res) => {
  res.json(getAuthStatus(req));
});

app.post('/api/auth/login', (req, res) => {
  const { token } = req.body || {};
  if (!verifyToken(token)) {
    return res.status(401).json({ error: 'Invalid PIN or token' });
  }
  const hash = getAuthCookieValue(String(token || ''));
  res.setHeader(
    'Set-Cookie',
    `${AUTH_COOKIE_NAME}=${encodeURIComponent(hash)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`
  );
  res.json({ ok: true, authenticated: true });
});

app.post('/api/auth/logout', (_req, res) => {
  res.setHeader(
    'Set-Cookie',
    `${AUTH_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
  );
  res.json({ ok: true });
});

// Short project navigator: /go/:slug and http://<project>.localhost:3001
async function resolveGoRedirect(slugRaw, req, res) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const needle = norm(slugRaw);
  const projects = await listProjects();
  const data = await discoverProjectDevServers(projects);
  const host = (req.hostname || 'localhost').replace(/^[^.]+\.localhost$/i, 'localhost');

  if (!needle) {
    const items = (data.projects || [])
      .map((p) => {
        const srv = p.runningServers?.[0];
        const link = srv
          ? `<a href="http://${host}:${srv.port}" style="color:#00ffff">:${srv.port}</a>`
          : '<span style="color:#808080">stopped</span>';
        return `<li style="margin:6px 0"><strong>${p.projectName}</strong> — ${link} <span style="color:#808080">(/go/${encodeURIComponent(p.rawName)})</span></li>`;
      })
      .join('');
    return res.send(
      `<!doctype html><body style="background:#1c1c1c;color:#eee;font-family:system-ui;padding:24px"><h3>KLI Local Projects</h3><ul>${items}</ul><p><a href="/" style="color:#00ffff">Open KLI</a></p></body>`
    );
  }

  const candidates = data.projects || [];
  const match =
    candidates.find((p) => norm(p.projectName) === needle || norm(p.rawName) === needle) ||
    candidates.find((p) => norm(p.projectName).startsWith(needle) || norm(p.rawName).startsWith(needle)) ||
    candidates.find((p) => norm(p.projectName).includes(needle) || norm(p.rawName).includes(needle));

  if (!match) {
    return res
      .status(404)
      .send(
        `<!doctype html><body style="background:#1c1c1c;color:#eee;font-family:system-ui;padding:24px"><h3>No KLI project matching "${slugRaw}"</h3><p><a href="/go" style="color:#00ffff">View all projects</a> · <a href="/" style="color:#00ffff">Open KLI</a></p></body>`
      );
  }

  const running = match.runningServers?.[0];
  if (running?.port) {
    return res.redirect(302, `http://${host}:${running.port}`);
  }

  return res
    .status(200)
    .send(
      `<!doctype html><body style="background:#1c1c1c;color:#eee;font-family:system-ui;padding:24px"><h3>${match.projectName} is not running</h3><p>Open <a href="/" style="color:#00ffff">KLI → Local Servers</a> to start <code>npm run dev</code> on an auto-allocated port.</p></body>`
    );
}

app.use((req, res, next) => {
  const hostHeader = String(req.headers.host || '').split(':')[0];
  const subMatch = hostHeader.match(/^([a-z0-9-]+)\.localhost$/i);
  if (subMatch && req.method === 'GET' && !req.path.startsWith('/api')) {
    return resolveGoRedirect(subMatch[1], req, res).catch(next);
  }
  next();
});

app.get('/go', (req, res, next) => resolveGoRedirect('', req, res).catch(next));
app.get('/go/:slug', (req, res, next) => resolveGoRedirect(req.params.slug, req, res).catch(next));

app.use('/api', (req, res, next) => {
  if (req.path === '/health' || req.path.startsWith('/auth/')) {
    return next();
  }
  if (!isRequestAuthenticated(req)) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  next();
});

app.post('/api/auth/config', (req, res) => {
  try {
    const { enabled, token } = req.body || {};
    const result = setAuthConfig({ enabled: Boolean(enabled), token });
    if (result.enabled && token) {
      const hash = getAuthCookieValue(String(token).trim());
      res.setHeader(
        'Set-Cookie',
        `${AUTH_COOKIE_NAME}=${encodeURIComponent(hash)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`
      );
    }
    res.json({ ok: true, enabled: result.enabled });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ---------- REST API ----------

app.get('/api/health', async (_req, res) => {
  const env = await checkEnvironment();
  res.json({ ok: true, env, tmuxConf: getTmuxConfigPath() });
});

let lastReconcileAt = 0;
const RECONCILE_MIN_INTERVAL_MS = 10_000;

// Projects
app.get('/api/projects', async (req, res) => {
  try {
    const [projects, sessions] = await Promise.all([listProjects(), listTmuxSessions()]);
    const skipReconcile = req.query.reconcile === '0' || req.query.reconcile === 'false';
    const now = Date.now();
    if (!skipReconcile && now - lastReconcileAt >= RECONCILE_MIN_INTERVAL_MS) {
      lastReconcileAt = now;
      await reconcileSessionStatuses(sessions, usageTracker);
    } else if (typeof usageTracker.pruneSessions === 'function') {
      usageTracker.pruneSessions(sessions.map((s) => s.tmuxName));
    }
    res.json({ projects, sessions, usage: usageTracker.getSnapshot() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/projects', async (req, res) => {
  try {
    const project = await addProject(req.body || {});
    res.status(201).json({ project });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/projects/:id', async (req, res) => {
  try {
    const proj = getProjectById(req.params.id);
    const { killedSessions } = await killProjectSessions({
      projectId: req.params.id,
      projectPath: proj?.path || null,
    });
    for (const name of killedSessions || []) {
      usageTracker.removeSession(name);
    }
    const result = removeProject(req.params.id);
    res.json({ ...result, killedSessions });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/projects/reorder', async (req, res) => {
  try {
    const ordered = reorderProjects(req.body?.ids);
    res.json({ ok: true, projects: ordered });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.patch('/api/projects/:id', async (req, res) => {
  try {
    const project = await updateProject(req.params.id, req.body || {});
    res.json({ project });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/fs/browse', (req, res) => {
  try {
    const data = browseDirectories(req.query.path ? String(req.query.path) : undefined);
    res.json(data);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/fs/mkdir', (req, res) => {
  try {
    const { parentPath, name } = req.body || {};
    const data = createDirectory(parentPath, name);
    res.status(201).json(data);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Theme sync for tmux windows/status bar
app.post('/api/theme', async (req, res) => {
  try {
    const applied = await applyTmuxTheme(req.body?.theme);
    res.json({ ok: true, theme: applied });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Tmux / agy sessions
app.get('/api/sessions', async (_req, res) => {
  try {
    const sessions = await listTmuxSessions();
    res.json({ sessions });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/sessions', async (req, res) => {
  try {
    const body = req.body || {};
    let projectPath = body.projectPath;
    let projectName = body.projectName;
    if (body.projectId && !projectPath) {
      const proj = getProjectById(body.projectId);
      if (proj) {
        projectPath = proj.path;
        projectName = proj.name;
      }
    }
    if ((body.useHomeDir || !body.projectId) && !projectPath) {
      projectPath = os.homedir();
      projectName = projectName || '~';
    }
    if (body.worktreeBranch && projectPath) {
      const wt = await createGitWorktree(projectPath, body.worktreeBranch);
      projectPath = wt.path;
    }
    const session = await createTmuxSession({
      projectId: body.projectId || null,
      projectName,
      projectPath,
      label: body.label,
      kind: body.kind || 'agy',
      model: body.model || '',
      mode: body.mode || 'auto',
      effort: body.effort || 'medium',
      sandbox: Boolean(body.sandbox),
      continueLast: Boolean(body.continueLast),
      initialPrompt: body.initialPrompt || '',
      backend: body.backend === 'rex' ? 'rex' : 'tmux',
    });
    res.status(201).json({ session });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/sessions/resume', async (req, res) => {
  try {
    const continueLast = req.body?.continueLast !== false;
    const result = await restoreSavedSessions({ continueLast });
    if (result.resumed.length > 0) {
      broadcastEvent({ type: 'sessions-restored', resumed: result.resumed });
    }
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/sessions/restart-all', async (req, res) => {
  try {
    const skipBusy = Boolean(req.body?.skipBusy);
    const result = await restartAllAgyWorkers({ skipBusy, usageTracker });
    broadcastEvent({ type: 'sessions-restarted', ...result });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const PENDING_WORKER_RESTART_FILE = path.join(
  process.cwd(),
  'data',
  '.pending-worker-restart.json'
);

async function scheduleSystemRestart({
  restartWorkers = true,
  restartAllTmux = false,
  skipBusy = false,
  reason = 'manual-restart',
  versionBefore = null,
  versionAfter = null,
} = {}) {
  // Snapshot latest tmux <-> agy conversation mappings before exiting
  await syncLiveAgySessionMappings().catch(() => {});

  if (restartWorkers || restartAllTmux) {
    // Schedule tmux recycle & worker restarts to run immediately AFTER the new KLI server boots
    // so workers are restarted using the freshly loaded server code, tmux config & upgraded agy.
    fs.mkdirSync(path.dirname(PENDING_WORKER_RESTART_FILE), { recursive: true });
    fs.writeFileSync(
      PENDING_WORKER_RESTART_FILE,
      JSON.stringify({
        requestedAt: Date.now(),
        skipBusy: Boolean(skipBusy),
        restartWorkers: Boolean(restartWorkers),
        restartAllTmux: Boolean(restartAllTmux),
        reason,
        versionBefore,
        versionAfter,
      })
    );
  }

  setTimeout(() => {
    try {
      agyUpdater.stop();
      githubMonitor.stop();
      devLogMonitor.stop();
      server.close(() => process.exit(0));
    } catch {
      process.exit(0);
    }
    setTimeout(() => process.exit(0), 1000).unref();
  }, 300);

  return {
    ok: true,
    serverRestarting: true,
    workersScheduledAfterBoot: Boolean(restartWorkers),
    tmuxRecycleScheduledAfterBoot: Boolean(restartAllTmux),
  };
}

agyUpdater.setRestartHandler(async (opts) => {
  if (opts.restartKli) {
    await scheduleSystemRestart({
      restartWorkers: opts.restartWorkers,
      restartAllTmux: opts.restartAllTmux,
      skipBusy: opts.skipBusy,
      reason: opts.reason,
      versionBefore: opts.versionBefore,
      versionAfter: opts.versionAfter,
    });
    return;
  }

  // Fallback when restartKli=false: recycle tmux + restore/restart workers in-place
  let recycled = null;
  let resumed = [];
  if (opts.restartAllTmux) {
    recycled = await recycleAllKliTmuxSessions();
    const restored = await restoreSavedSessions({ continueLast: true });
    resumed = restored.resumed || [];
  }
  let restarted = [];
  if (opts.restartWorkers) {
    const exclude = resumed.map((r) => r.tmuxName);
    const workerRes = await restartAllAgyWorkers({
      skipBusy: Boolean(opts.skipBusy),
      usageTracker,
      excludeTmuxNames: exclude,
    });
    restarted = workerRes.restarted || [];
    broadcastEvent({ type: 'sessions-restarted', ...workerRes });
  }
  agyUpdater.recordPostBootResult({
    inPlace: true,
    killedServer: Boolean(recycled?.killedServer),
    recycledTmuxCount: recycled?.killedSessions?.length || 0,
    resumedCount: resumed.length,
    restartedCount: restarted.length,
  });
});

app.get('/api/system/agy-updater', (_req, res) => {
  res.json(agyUpdater.getState());
});

app.patch('/api/system/agy-updater/config', (req, res) => {
  const state = agyUpdater.updateConfig(req.body || {});
  res.json({ ok: true, state });
});

app.post('/api/system/agy-updater/run', async (req, res) => {
  try {
    const skipRestart = Boolean(req.body?.skipRestart);
    const dryRun = Boolean(req.body?.dryRun);
    const result = await agyUpdater.runNow({
      trigger: 'manual',
      skipRestart,
      dryRun,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/system/restart', async (req, res) => {
  try {
    const restartWorkers = req.body?.restartWorkers !== false;
    const restartAllTmux = Boolean(req.body?.restartAllTmux);
    const skipBusy = Boolean(req.body?.skipBusy);

    const result = await scheduleSystemRestart({
      restartWorkers,
      restartAllTmux,
      skipBusy,
      reason: 'manual-restart',
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/sessions/:tmuxName/codex-compaction', (req, res) => {
  try {
    const snapSess = usageTracker.getSnapshot().sessions?.[req.params.tmuxName];
    const contextWindowTokens =
      Number(req.body?.contextWindowTokens) ||
      snapSess?.codexUsage?.contextWindowTokens ||
      snapSess?.contextWindowTokens ||
      200000;
    const session = setCodexCompactTokenLimit(req.params.tmuxName, {
      pct: req.body?.pct,
      tokenLimit: req.body?.tokenLimit,
      contextWindowTokens,
    });
    res.json({
      pct: session.codexCompactPct ?? null,
      tokenLimit: session.codexCompactTokenLimit ?? null,
      contextWindowTokens,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.patch('/api/sessions/:tmuxName', async (req, res) => {
  try {
    const source =
      typeof req.body?.source === 'string' && req.body.source.trim()
        ? req.body.source.trim()
        : req.body?.concise
          ? 'mcp'
          : 'manual';
    const updated = await renameTmuxSession(req.params.tmuxName, req.body?.label, {
      concise: Boolean(req.body?.concise),
      source,
    });
    broadcastEvent({
      type: 'session-renamed',
      tmuxName: req.params.tmuxName,
      label: updated.label,
    });
    res.json({ session: updated });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/sessions/:tmuxName/open-in-rex', async (req, res) => {
  try {
    const result = await focusRexSession(req.params.tmuxName);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/sessions/:tmuxName', async (req, res) => {
  try {
    const caller = req.query.callerSession || req.headers['x-kli-caller-session'] || '';
    const force = req.query.force === '1' || req.query.force === 'true';
    if (caller && caller === req.params.tmuxName && !force) {
      return res.status(400).json({
        error: 'Refusing to kill caller own tmux session without force=true',
      });
    }
    const result = await killTmuxSession(req.params.tmuxName);
    usageTracker.removeSession(req.params.tmuxName);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/sessions/:tmuxName/output', async (req, res) => {
  try {
    const lines = Number(req.query.lines || 120);
    const paneId = req.query.paneId ? String(req.query.paneId) : null;
    const preferAgy = req.query.preferAgy !== '0' && req.query.preferAgy !== 'false';
    const data = await captureSessionPane(req.params.tmuxName, { lines, paneId, preferAgy });
    res.json(data);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/sessions/reorder', (req, res) => {
  try {
    const result = reorderSessions(req.body?.tmuxNames);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/sessions/suspend-idle', async (req, res) => {
  try {
    const excludeTmuxName = req.body?.activeSessionName || null;
    const result = await suspendIdleWorkers({ excludeTmuxName, usageTracker });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/sessions/:tmuxName/suspend', async (req, res) => {
  try {
    const result = await suspendTmuxSession(req.params.tmuxName);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/sessions/:tmuxName/wake', async (req, res) => {
  try {
    const result = await wakeTmuxSession(req.params.tmuxName);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/sessions/:tmuxName/restart', async (req, res) => {
  try {
    const result = await restartTmuxSession(req.params.tmuxName);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/sessions/:tmuxName/compact', async (req, res) => {
  try {
    const tmuxName = req.params.tmuxName;
    await sendCompactCommand(tmuxName);
    const usage = usageTracker.recordCompaction(tmuxName);
    broadcastEvent({
      type: 'compact',
      tmuxName,
      manual: true,
      usage,
    });
    res.json({ ok: true, usage });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/sessions/:tmuxName/keys', async (req, res) => {
  try {
    const { keys, enter = true, preferAgy = false } = req.body || {};
    if (typeof keys !== 'string') {
      return res.status(400).json({ error: 'keys must be a string' });
    }
    await sendKeysToSession(req.params.tmuxName, keys, Boolean(enter), {
      preferAgy: Boolean(preferAgy),
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/sessions/:tmuxName/sync-usage', async (req, res) => {
  try {
    const session = (await listTmuxSessions()).find((s) => s.tmuxName === req.params.tmuxName);
    if (!session || session.suspended || !['agy', 'codex'].includes(session.kind || 'agy')) throw new Error('Select a running agent worker');
    const status = usageTracker.getSnapshot().sessions?.[session.tmuxName]?.status;
    if (status === 'green' || status === 'red') throw new Error('Wait until the worker is idle before syncing usage');
    if (session.kind === 'codex') {
      const usage = (await collectCodexUsage())[session.tmuxName];
      if (!usage) throw new Error('Codex usage is not available yet');
      usageTracker.updateCodexUsage(session.tmuxName, usage);
      return res.json({ ok: true, command: 'Codex usage' });
    }
    await sendKeysToSession(session.tmuxName, '/usage', true, { preferAgy: true });
    res.json({ ok: true, command: '/usage' });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/sessions/:tmuxName/ack', (req, res) => {
  const usage = usageTracker.acknowledgeSession(req.params.tmuxName);
  res.json({ ok: true, usage });
});

app.post('/api/sessions/:tmuxName/status', (req, res) => {
  try {
    const {
      status,
      source,
      conversationId,
      windowId,
      windowIndex,
      paneId,
      agyPid,
    } = req.body || {};

    if (conversationId) {
      recordSessionAgyMapping(req.params.tmuxName, {
        conversationId,
        windowId: windowId || null,
        windowIndex: windowIndex ?? null,
        paneId: paneId || null,
        agyPid: agyPid || null,
        source: source || 'hook',
      });
    }

    if (status === 'sync') {
      return res.json({ ok: true, mapped: Boolean(conversationId) });
    }

    const usage = usageTracker.setSessionStatus(req.params.tmuxName, status, { source });
    res.json({ ok: true, usage });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Git diff, file preview, ports, cross-worker messaging
app.get('/api/projects/:id/git-diff', async (req, res) => {
  try {
    const proj = getProjectById(req.params.id);
    if (!proj) return res.status(404).json({ error: 'Project not found' });
    const reqCwd = req.query.cwd ? String(req.query.cwd).trim() : '';
    const targetPath = reqCwd && fs.existsSync(reqCwd) ? reqCwd : proj.path;
    const diff = await getGitDiff(targetPath);
    res.json(diff);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/fs/read', (req, res) => {
  try {
    const filePath = req.query.path ? String(req.query.path) : '';
    const basePath = req.query.base ? String(req.query.base) : null;
    const line = req.query.line ? Number(req.query.line) : null;
    const data = readFileSnippet(filePath, basePath, line);
    res.json(data);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/ports', async (_req, res) => {
  try {
    const sessions = await listTmuxSessions();
    const ports = await getListeningPortsForSessions(sessions);
    res.json({ ports });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/servers', async (_req, res) => {
  try {
    const data = await listAllLocalServers();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/servers/kill', async (req, res) => {
  try {
    const { pid, signal } = req.body || {};
    const result = await killLocalServer(pid, signal);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/servers/adopt-tmux', async (req, res) => {
  try {
    const { tmuxName, projectId } = req.body || {};
    const session = await adoptExternalTmuxSession(tmuxName, projectId || null);
    res.json({ ok: true, session });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/servers/kill-tmux', async (req, res) => {
  try {
    const { tmuxName } = req.body || {};
    const result = await killExternalTmuxSession(tmuxName);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Per-Project Dev Server & Auto-Port Manager
app.get('/api/dev-servers', async (_req, res) => {
  try {
    const projects = await listProjects();
    const data = await discoverProjectDevServers(projects);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/dev-servers/:projectId/config', (req, res) => {
  try {
    const proj = getProjectById(req.params.projectId);
    if (!proj) return res.status(404).json({ error: 'Project not found' });
    const { command, extraArgs, preferredPort } = req.body || {};
    const config = updateProjectDevConfig(proj.id, { command, extraArgs, preferredPort });
    res.json({ ok: true, projectId: proj.id, config });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/dev-servers/:projectId/start', async (req, res) => {
  try {
    const proj = getProjectById(req.params.projectId);
    if (!proj) return res.status(404).json({ error: 'Project not found' });
    const { port, command, extraArgs } = req.body || {};
    const result = await startProjectDevServer(proj, { port, command, extraArgs });
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/dev-servers/:projectId/restart', async (req, res) => {
  try {
    const proj = getProjectById(req.params.projectId);
    if (!proj) return res.status(404).json({ error: 'Project not found' });
    const { port, command, extraArgs } = req.body || {};
    const result = await restartProjectDevServer(proj, { port, command, extraArgs });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/dev-servers/:projectId/move', async (req, res) => {
  try {
    const proj = getProjectById(req.params.projectId);
    if (!proj) return res.status(404).json({ error: 'Project not found' });
    const { newPort, fromPid, fromTmuxName, command, extraArgs } = req.body || {};
    const result = await moveProjectDevServer(proj, {
      newPort,
      fromPid,
      fromTmuxName,
      command,
      extraArgs,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/dev-servers/:projectId/stop', async (req, res) => {
  try {
    const proj = getProjectById(req.params.projectId);
    if (!proj) return res.status(404).json({ error: 'Project not found' });
    const result = await stopProjectDevServer(proj);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Dev Server Log Monitor (auto-detect & forward errors to project workers)
app.get('/api/dev-monitor', (_req, res) => {
  res.json(devLogMonitor.getState());
});

app.patch('/api/dev-monitor/config', (req, res) => {
  const config = devLogMonitor.updateConfig(req.body || {});
  res.json({ ok: true, config, state: devLogMonitor.getState() });
});

app.post('/api/dev-monitor/errors/:id/forward', async (req, res) => {
  try {
    const targetTmuxName = req.body?.targetTmuxName ? String(req.body.targetTmuxName) : null;
    const result = await devLogMonitor.forwardError(req.params.id, targetTmuxName);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/dev-monitor/errors/:id/triage', async (req, res) => {
  try {
    const model = req.body?.model ? String(req.body.model) : undefined;
    const result = await devLogMonitor.triageError(req.params.id, model ? { model } : {});
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/dev-monitor/errors', (_req, res) => {
  res.json({ ok: true, state: devLogMonitor.clearErrors() });
});

app.delete('/api/dev-monitor/errors/:id', (req, res) => {
  res.json({ ok: true, state: devLogMonitor.dismissError(req.params.id) });
});

// GitHub & Worktree Status Monitor (per-worker git worktree status, PRs, CI fail/pass hooks)
app.get('/api/github/status', (_req, res) => {
  res.json(githubMonitor.getState());
});

app.patch('/api/github/config', (req, res) => {
  const state = githubMonitor.updateConfig(req.body || {});
  res.json({ ok: true, state });
});

app.post('/api/github/refresh', async (_req, res) => {
  try {
    const state = await githubMonitor.refreshNow();
    res.json({ ok: true, state });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/github/events/:id/notify', async (req, res) => {
  try {
    const result = await githubMonitor.notifyEvent(req.params.id);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/github/events', (_req, res) => {
  res.json({ ok: true, state: githubMonitor.clearEvents() });
});

// Shared Tasks & Plans Board
app.get('/api/tasks', (req, res) => {
  try {
    const projectId = req.query.projectId ? String(req.query.projectId) : null;
    const status = req.query.status ? String(req.query.status) : null;
    const tasks = listTasks({ projectId, status });
    res.json({ tasks });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/tasks', (req, res) => {
  try {
    const task = createTask(req.body || {});
    broadcastEvent({ type: 'tasks-updated', task });
    res.status(201).json({ task });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.patch('/api/tasks/:id', (req, res) => {
  try {
    const task = updateTask(req.params.id, req.body || {});
    broadcastEvent({ type: 'tasks-updated', task });
    res.json({ task });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/tasks/:id', (req, res) => {
  try {
    const result = deleteTask(req.params.id);
    broadcastEvent({ type: 'tasks-updated', deletedId: req.params.id });
    res.json(result);
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

app.get('/api/workers/messages', (_req, res) => {
  res.json({ messages: getWorkerMessages() });
});

app.post(['/api/workers/message', '/api/workers/send'], async (req, res) => {
  try {
    const { fromTmuxName, toTmuxName, message } = req.body || {};
    const entry = await sendWorkerMessage({ fromTmuxName, toTmuxName, message, usageTracker });
    broadcastEvent({ type: 'worker-message', entry });
    res.status(201).json({ entry });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Usage & Autocompact
app.get('/api/usage', (req, res) => {
  const session = req.query.session ? String(req.query.session) : null;
  res.json(usageTracker.getSnapshot(session));
});

app.patch('/api/usage/config', (req, res) => {
  const config = usageTracker.updateConfig(req.body || {});
  res.json({ config, snapshot: usageTracker.getSnapshot() });
});

let quotaPollInFlight = false;

async function refreshQuotaFromAgy() {
  if (quotaPollInFlight) return { ok: false, skipped: true };
  quotaPollInFlight = true;
  try {
    const env = await checkEnvironment();
    const agyBin = env.agy || 'agy';
    const { stdout, stderr } = await execFileAsync(
      agyBin,
      ['-p', '/usage', '--print-timeout', '15s'],
      {
        timeout: 20000,
        cwd: os.homedir(),
        env: { ...process.env },
      }
    );
    const updated = usageTracker.ingestAgyUsageOutput(`${stdout || ''}\n${stderr || ''}`);
    return { ok: true, updated, snapshot: usageTracker.getSnapshot() };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    quotaPollInFlight = false;
  }
}

app.post('/api/usage/refresh', async (_req, res) => {
  const result = await refreshQuotaFromAgy();
  if (!result.ok && !result.skipped) {
    return res.status(500).json(result);
  }
  res.json(result);
});

// ---------- Dev Tools (Docker, GCP, Vercel, Tone) ----------
app.get('/api/tools/docker', async (_req, res) => {
  try {
    const status = await getDockerStatus();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/tools/docker/start-daemon', async (_req, res) => {
  try {
    const result = await startDockerDaemon();
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/tools/docker/containers/:id/:action', async (req, res) => {
  try {
    const result = await runDockerContainerAction(req.params.id, req.params.action);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/tools/gcp/projects', async (req, res) => {
  try {
    const limit = req.query.limit ? Number(req.query.limit) : 25;
    const result = await listGcpProjects({ limit });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/tools/gcp/provision-gemini', async (req, res) => {
  try {
    const { projectId, displayName, createIfMissing, writeEnvPath } = req.body || {};
    const result = await provisionFreeGeminiKey({
      projectId,
      displayName,
      createIfMissing: Boolean(createIfMissing),
      writeEnvPath: writeEnvPath || null,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/tools/vercel/status', async (req, res) => {
  try {
    const projectPath = req.query.projectPath ? String(req.query.projectPath) : null;
    const project = req.query.project ? String(req.query.project) : null;
    const result = await getVercelStatus({ project, projectPath });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/tools/vercel/redeploy', async (req, res) => {
  try {
    const { project, projectPath } = req.body || {};
    const result = await redeployLatestVercel({ project: project || null, projectPath: projectPath || null });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/tools/vercel/provision-gemini', async (req, res) => {
  try {
    const {
      gcpProjectId,
      vercelProject,
      projectPath,
      environments,
      redeploy,
      createIfMissing,
    } = req.body || {};
    const result = await provisionGeminiToVercel({
      gcpProjectId,
      vercelProject: vercelProject || null,
      projectPath: projectPath || null,
      environments: environments || ['production', 'preview'],
      redeploy: redeploy !== false,
      createIfMissing: Boolean(createIfMissing),
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/tools/tone/status', async (req, res) => {
  try {
    const projectPath = req.query.projectPath ? String(req.query.projectPath) : null;
    if (!projectPath) return res.status(400).json({ error: 'projectPath is required' });
    const result = await getToneStatus({ projectPath, ensureServer: false });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/tools/tone/apply', async (req, res) => {
  try {
    const { projectPath, archetype, colorMode, useGlobalDefault } = req.body || {};
    if (!projectPath) return res.status(400).json({ error: 'projectPath is required' });
    const result = await applyToneDesign({
      projectPath,
      archetype: archetype || null,
      colorMode: colorMode || null,
      useGlobalDefault: Boolean(useGlobalDefault),
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Serve production build if present
const distDir = path.resolve(process.cwd(), 'dist');
if (process.env.NODE_ENV === 'production' && fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

// ---------- HTTP + WebSocket Server ----------

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
const eventClients = new Set();

function broadcastEvent(payload) {
  const data = JSON.stringify(payload);
  for (const ws of eventClients) {
    if (ws.readyState === 1) {
      ws.send(data);
    }
  }
}

usageTracker.on('update', (snapshot) => {
  broadcastEvent({ type: 'usage', snapshot });
});

usageTracker.on('session-attention', (payload) => {
  broadcastEvent({ type: 'session-attention', ...payload });
});

devLogMonitor.on('error-detected', (payload) => {
  broadcastEvent({
    type: 'dev-server-error',
    error: payload.error,
    autoForwarded: payload.autoForwarded,
    state: payload.state,
  });
});

devLogMonitor.on('updated', (state) => {
  broadcastEvent({ type: 'dev-monitor-updated', state });
});

agyUpdater.on('updated', (state) => {
  broadcastEvent({ type: 'agy-updater-updated', state });
});

githubMonitor.on('updated', (state) => {
  broadcastEvent({ type: 'github-status-updated', state });
});

githubMonitor.on('ci-event', (payload) => {
  const ev = payload.event || null;
  broadcastEvent({
    type: 'github-ci-event',
    tmuxName: ev?.tmuxName || null,
    label: ev?.workerLabel || null,
    event: ev,
    state: payload.state,
  });
});

usageTracker.on('autocompact-trigger', async ({ tmuxName, contextPct, thresholdPct }) => {
  try {
    await sendCompactCommand(tmuxName);
    const snapshot = usageTracker.recordCompaction(tmuxName);
    broadcastEvent({
      type: 'autocompact-fired',
      tmuxName,
      contextPct,
      thresholdPct,
      snapshot,
    });
  } catch (err) {
    broadcastEvent({
      type: 'autocompact-error',
      tmuxName,
      error: err.message,
    });
  }
});

server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  if (url.pathname === '/ws/terminal' || url.pathname === '/ws/events') {
    if (!isRequestAuthenticated(request, url)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request, url);
    });
  } else {
    socket.destroy();
  }
});

wss.on('connection', async (ws, _request, url) => {
  if (url.pathname === '/ws/events') {
    eventClients.add(ws);
    ws.send(JSON.stringify({ type: 'usage', snapshot: usageTracker.getSnapshot() }));
    ws.send(JSON.stringify({ type: 'dev-monitor-updated', state: devLogMonitor.getState() }));
    ws.send(JSON.stringify({ type: 'github-status-updated', state: githubMonitor.getState() }));
    ws.on('close', () => eventClients.delete(ws));
    return;
  }

  // /ws/terminal?session=<tmuxName>&cols=120&rows=34
  const tmuxName = url.searchParams.get('session');
  const cols = Number(url.searchParams.get('cols') || 120);
  const rows = Number(url.searchParams.get('rows') || 34);

  if (!tmuxName || !tmuxName.startsWith('kli_')) {
    ws.send(JSON.stringify({ type: 'error', message: 'Invalid tmux session name' }));
    ws.close();
    return;
  }

  let ptyProc = null;
  try {
    ptyProc = await attachSessionPty(tmuxName, {
      cols,
      rows,
      cwd: process.cwd(),
    });
  } catch (err) {
    ws.send(JSON.stringify({ type: 'error', message: `Failed to attach session: ${err.message}` }));
    ws.close();
    return;
  }

  const attachedMeta = getSessionMeta(tmuxName);
  const isCodex = attachedMeta?.kind === 'codex';
  const attachedAt = Date.now();
  let lastResizeAt = 0;
  const isRepaintBurst = () => {
    const now = Date.now();
    return now - attachedAt < 2000 || (lastResizeAt > 0 && now - lastResizeAt < 1200);
  };
  ws.send(JSON.stringify({ type: 'ready', backend: ptyProc.backend, session: tmuxName }));

  // Coalesce bursty PTY redraw chunks (e.g. agy spinner + prompt repaints) so xterm.js
  // receives complete ANSI redraw frames instead of tearing mid-line.
  let outBuf = '';
  let outFlushTimer = null;
  const flushOutput = () => {
    if (outFlushTimer) {
      clearTimeout(outFlushTimer);
      outFlushTimer = null;
    }
    if (!outBuf) return;
    const payload = outBuf;
    outBuf = '';
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'output', data: payload }));
    }
  };

  const hasSeparateUsageStream = typeof ptyProc.onUsageChunk === 'function';
  if (hasSeparateUsageStream) {
    ptyProc.onUsageChunk((deltaText) => {
      if (!isCodex) usageTracker.ingestTerminalChunk(tmuxName, deltaText, 'output', {
        ignoreAttachBurst: isRepaintBurst(),
      });
    });
  }

  ptyProc.onData((data) => {
    if (!hasSeparateUsageStream) {
      if (!isCodex) usageTracker.ingestTerminalChunk(tmuxName, data, 'output', {
        ignoreAttachBurst: isRepaintBurst(),
      });
    }
    outBuf += data;
    if (outBuf.length >= 32768) {
      flushOutput();
    } else if (!outFlushTimer) {
      outFlushTimer = setTimeout(flushOutput, 4);
    }
  });

  ptyProc.onExit((exitCode) => {
    flushOutput();
    if (ws.readyState === 1) {
      ws.send(JSON.stringify({ type: 'exit', exitCode }));
      ws.close();
    }
  });

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString('utf-8'));
      if (msg.type === 'input' && typeof msg.data === 'string') {
        if (!isCodex) usageTracker.ingestTerminalChunk(tmuxName, msg.data, 'input');
        ptyProc.write(msg.data);
      } else if (msg.type === 'resize') {
        lastResizeAt = Date.now();
        ptyProc.resize(Number(msg.cols || 120), Number(msg.rows || 34));
      }
    } catch {
      // ignore malformed messages
    }
  });

  ws.on('close', () => {
    if (outFlushTimer) {
      clearTimeout(outFlushTimer);
      outFlushTimer = null;
    }
    outBuf = '';
    if (ptyProc) {
      ptyProc.kill();
    }
  });
});

server.listen(PORT, () => {
  console.log(`[KLI] Server listening on http://localhost:${PORT}`);
  // Always reload tmux config on server boot so kli-tmux.conf updates take effect immediately
  reloadTmuxConfig().catch(() => {});

  // If /api/system/restart or nightly agy updater scheduled a post-boot recycle/restart, run it now under the new code
  let pendingRestart = null;
  try {
    if (fs.existsSync(PENDING_WORKER_RESTART_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(PENDING_WORKER_RESTART_FILE, 'utf-8'));
      fs.unlinkSync(PENDING_WORKER_RESTART_FILE);
      if (parsed?.requestedAt && Date.now() - Number(parsed.requestedAt) < 120_000) {
        pendingRestart = parsed;
      }
    }
  } catch {
    // ignore corrupt/missing marker
  }

  const autoResumeEnv = String(process.env.KLI_AUTO_RESUME ?? '1').toLowerCase();
  const bootPromise = (async () => {
    let recycled = null;
    if (pendingRestart?.restartAllTmux) {
      try {
        recycled = await recycleAllKliTmuxSessions();
        console.log(
          `[KLI] Post-boot recycled ${recycled.killedSessions.length} KLI tmux session(s) (killedServer=${recycled.killedServer})`
        );
      } catch (err) {
        console.warn('[KLI] Post-boot tmux recycle failed:', err.message);
      }
    }

    let resumedList = [];
    if (
      (autoResumeEnv !== '0' && autoResumeEnv !== 'false') ||
      pendingRestart?.restartAllTmux
    ) {
      try {
        const result = await restoreSavedSessions({ continueLast: true });
        resumedList = result.resumed || [];
        if (resumedList.length > 0) {
          console.log(
            `[KLI] Auto-resumed ${resumedList.length} worker(s): ${resumedList
              .map((r) => r.label)
              .join(', ')}`
          );
          broadcastEvent({ type: 'sessions-restored', resumed: resumedList });
        }
        if (result.failed.length > 0) {
          console.warn(
            `[KLI] Failed to auto-resume ${result.failed.length} worker(s):`,
            result.failed
          );
        }
      } catch (err) {
        console.warn('[KLI] Auto-resume failed:', err.message);
      }
    }

    if (pendingRestart) {
      try {
        await reloadTmuxConfig().catch(() => {});
        await syncLiveAgySessionMappings().catch(() => {});
        const shouldRestartWorkers = pendingRestart.restartWorkers !== false;
        let workerRes = { restarted: [], skipped: [], failed: [] };
        if (shouldRestartWorkers) {
          const freshlyCreated = resumedList.map((r) => r.tmuxName);
          workerRes = await restartAllAgyWorkers({
            skipBusy: Boolean(pendingRestart.skipBusy),
            usageTracker,
            excludeTmuxNames: freshlyCreated,
          });
          console.log(
            `[KLI] Post-boot restarted ${workerRes.restarted.length} remaining worker(s) with updated config & --resume`
          );
          broadcastEvent({ type: 'sessions-restarted', ...workerRes });
        }
        if (String(pendingRestart.reason || '').includes('agy-update')) {
          agyUpdater.recordPostBootResult({
            killedServer: Boolean(recycled?.killedServer),
            recycledTmuxCount: recycled?.killedSessions?.length || 0,
            resumedCount: resumedList.length,
            restartedCount: workerRes.restarted.length,
            failedCount: workerRes.failed.length,
          });
        }
      } catch (err) {
        console.warn('[KLI] Post-boot worker restart failed:', err.message);
      }
    }
  })();
  void bootPromise;

  const quotaPollMs = Number(process.env.KLI_QUOTA_POLL_MS ?? 180_000);
  if (Number.isFinite(quotaPollMs) && quotaPollMs > 0) {
    const pollQuota = () => {
      if (!hasActiveKindInMeta('agy')) return;
      refreshQuotaFromAgy().catch(() => {});
    };
    setTimeout(pollQuota, 3000);
    setInterval(pollQuota, quotaPollMs);
  }

  const contextPollMs = Number(process.env.KLI_CONTEXT_POLL_MS ?? 15_000);
  if (Number.isFinite(contextPollMs) && contextPollMs > 0) {
    const pollContexts = async () => {
      if (!hasActiveKindInMeta('agy')) return;
      try {
        await syncLiveAgySessionMappings();
        const live = await listTmuxSessions();
        await usageTracker.syncAgyContexts(live);
        await autoNameWorkers({
          sessions: live.filter((s) => (s.kind || 'agy') === 'agy'),
          getMetaFn: getSessionMeta,
          renameFn: renameTmuxSession,
          onRenamed: ({ tmuxName, label }) =>
            broadcastEvent({ type: 'session-renamed', tmuxName, label }),
        });
      } catch {
        // ignore transient sync errors
      }
    };
    setTimeout(() => {
      pollContexts().catch(() => {});
    }, 3000);
    setInterval(() => {
      pollContexts().catch(() => {});
    }, contextPollMs);
  }

  const pollCodex = async () => {
    if (!hasActiveKindInMeta('codex')) return;
    try {
      const rollouts = await listCodexSessionRollouts();
      const sessions = await collectCodexUsage(rollouts);
      for (const [name, usage] of Object.entries(sessions)) usageTracker.updateCodexUsage(name, usage);
      if (rollouts.length > 0) {
        const live = await listTmuxSessions();
        await autoNameWorkers({
          sessions: live.filter((s) => s.kind === 'codex'),
          codexRollouts: rollouts,
          getMetaFn: getSessionMeta,
          renameFn: renameTmuxSession,
          onRenamed: ({ tmuxName, label }) =>
            broadcastEvent({ type: 'session-renamed', tmuxName, label }),
        });
      }
    } catch { /* tmux or Codex may not be running. */ }
  };
  setTimeout(pollCodex, 1500);
  setInterval(pollCodex, 15000);

  // Server-side worker status reconciler so native clients (bypassing /ws/terminal)
  // still receive live red/green/blue status transitions over /ws/events.
  const statusReconcileMs = Number(process.env.KLI_STATUS_RECONCILE_MS ?? 2000);
  if (Number.isFinite(statusReconcileMs) && statusReconcileMs > 0) {
    let reconciling = false;
    const pollStatuses = async () => {
      if (reconciling) return;
      if (!hasActiveKindInMeta('agy') && !hasActiveKindInMeta('codex')) return;
      reconciling = true;
      try {
        const live = await listTmuxSessions();
        const activeAgents = live.filter(
          (s) => !s.suspended && ['agy', 'codex'].includes(s.kind || 'agy')
        );
        if (activeAgents.length > 0) {
          lastReconcileAt = Date.now();
          await reconcileSessionStatuses(activeAgents, usageTracker);
        }
      } catch {
        // ignore transient capture errors
      } finally {
        reconciling = false;
      }
    };
    setTimeout(() => {
      pollStatuses().catch(() => {});
    }, 4000);
    setInterval(() => {
      pollStatuses().catch(() => {});
    }, statusReconcileMs);
  }

  devLogMonitor.start();
  agyUpdater.start();
  githubMonitor.start();
});
