import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {
  listAllLocalServers,
  listTmuxSessions,
  createTmuxSession,
  killTmuxSession,
  killLocalServer,
  adoptExternalTmuxSession,
} from './tmuxManager.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DEV_SERVERS_FILE = path.join(DATA_DIR, 'dev-servers.json');

const RESERVED_SYSTEM_PORTS = new Set([3001, 5173]);

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function loadConfigMap() {
  ensureDataDir();
  if (!fs.existsSync(DEV_SERVERS_FILE)) return {};
  try {
    return JSON.parse(fs.readFileSync(DEV_SERVERS_FILE, 'utf-8')) || {};
  } catch {
    return {};
  }
}

function saveConfigMap(map) {
  ensureDataDir();
  fs.writeFileSync(DEV_SERVERS_FILE, JSON.stringify(map, null, 2));
}

function isPortAvailable(port) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => resolve(false));
    tester.once('listening', () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, '127.0.0.1');
  });
}

async function waitForPortRelease(port, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isPortAvailable(port)) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

export function inspectProjectDevConfig(project) {
  const pkgPath = project?.path ? path.join(project.path, 'package.json') : null;
  let devScript = null;
  let framework = 'node';
  if (pkgPath && fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      devScript = pkg?.scripts?.dev || null;
      const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
      if (devScript && /\bvite\b/i.test(devScript)) framework = 'vite';
      else if (devScript && /\bnext\b/i.test(devScript)) framework = 'next';
      else if (deps.vite) framework = 'vite';
      else if (deps.next) framework = 'next';
      else if (deps.express) framework = 'express';
    } catch {
      // ignore malformed package.json
    }
  }
  return {
    hasDevScript: Boolean(devScript),
    devScript,
    framework,
  };
}

export function buildDevLaunchCommand({
  port,
  framework,
  devScript,
  customCommand,
  extraArgs = '',
}) {
  const baseCmd = String(customCommand || '').trim();
  const extra = String(extraArgs || '').trim();
  const extraClean = extra.replace(/^--\s+/, '').trim();

  if (baseCmd) {
    return `PORT=${port} ${baseCmd}${extra ? ` ${extra}` : ''}`;
  }
  const script = String(devScript || '');
  const hasExplicitPort = /(?:--port|-p)\s+\d+/i.test(script) || /(?:--port|-p)(?:\s|=)\d+/i.test(extraClean);
  if (framework === 'vite' && !hasExplicitPort && !/concurrently/i.test(script)) {
    return `PORT=${port} npm run dev -- --port ${port} --strictPort${extraClean ? ` ${extraClean}` : ''}`;
  }
  if (framework === 'next' && !hasExplicitPort && !/concurrently/i.test(script)) {
    return `PORT=${port} npm run dev -- -p ${port}${extraClean ? ` ${extraClean}` : ''}`;
  }
  if (extraClean) {
    return `PORT=${port} npm run dev -- ${extraClean}`;
  }
  return `PORT=${port} npm run dev`;
}

export function updateProjectDevConfig(projectId, { command, extraArgs, preferredPort } = {}) {
  if (!projectId) throw new Error('Project ID is required');
  const cfgMap = loadConfigMap();
  const prev = cfgMap[projectId] || {};
  const next = {
    ...prev,
    ...(command !== undefined ? { command: String(command || '').trim() } : {}),
    ...(extraArgs !== undefined ? { extraArgs: String(extraArgs || '').trim() } : {}),
    ...(preferredPort !== undefined
      ? { preferredPort: preferredPort ? Number(preferredPort) : null }
      : {}),
    updatedAt: new Date().toISOString(),
  };
  cfgMap[projectId] = next;
  saveConfigMap(cfgMap);
  return next;
}

export async function allocateFreePort({ preferredPort = null, excludePorts = new Set() } = {}) {
  const live = await listAllLocalServers();
  const busy = new Set(excludePorts);
  for (const s of live.servers || []) busy.add(s.port);
  for (const p of RESERVED_SYSTEM_PORTS) busy.add(p);

  if (preferredPort && Number.isInteger(preferredPort) && preferredPort >= 1024 && preferredPort < 49152) {
    if (!busy.has(preferredPort) && (await isPortAvailable(preferredPort))) {
      return preferredPort;
    }
  }

  for (let p = 3100; p <= 3999; p += 1) {
    if (busy.has(p)) continue;
    if (await isPortAvailable(p)) return p;
  }
  throw new Error('No free port available in range 3100-3999');
}

export async function discoverProjectDevServers(projects = []) {
  const [live, sessions] = await Promise.all([listAllLocalServers(), listTmuxSessions()]);
  const cfgMap = loadConfigMap();

  const matchProject = (srv) => {
    if (srv.projectId) {
      const byId = projects.find((p) => p.id === srv.projectId);
      if (byId) return byId;
    }
    if (srv.cwd) {
      // Longest path prefix match
      const sorted = [...projects].sort((a, b) => (b.path?.length || 0) - (a.path?.length || 0));
      const byPath = sorted.find(
        (p) => p.path && (srv.cwd === p.path || srv.cwd.startsWith(`${p.path}/`))
      );
      if (byPath) return byPath;
    }
    return null;
  };

  const byProjectId = new Map();
  for (const p of projects) byProjectId.set(p.id, []);
  const unassignedServers = [];

  for (const srv of live.servers || []) {
    if (srv.isSystem) continue;
    const proj = matchProject(srv);
    if (proj) {
      byProjectId.get(proj.id).push(srv);
    } else {
      unassignedServers.push(srv);
    }
  }

  const projectEntries = projects.map((proj) => {
    const inspected = inspectProjectDevConfig(proj);
    const saved = cfgMap[proj.id] || {};
    const runningServers = byProjectId.get(proj.id) || [];
    const serverSessions = sessions.filter(
      (s) => s.projectId === proj.id && s.kind === 'server'
    );
    return {
      projectId: proj.id,
      projectName: proj.alias || proj.name,
      rawName: proj.name,
      projectPath: proj.path,
      ...inspected,
      preferredPort: saved.preferredPort || null,
      savedCommand: saved.command || '',
      savedExtraArgs: saved.extraArgs || '',
      runningServers,
      serverSessions: serverSessions.map((s) => ({
        tmuxName: s.tmuxName,
        label: s.label,
      })),
    };
  });

  return {
    projects: projectEntries,
    unassignedServers,
    externalTmux: live.externalTmux || [],
    kliPid: live.kliPid,
  };
}

export async function startProjectDevServer(
  project,
  { port = null, command = undefined, extraArgs = undefined } = {}
) {
  if (!project || !project.path) {
    throw new Error('Project not found');
  }
  const inspected = inspectProjectDevConfig(project);
  const cfgMap = loadConfigMap();
  const saved = cfgMap[project.id] || {};
  const cmdToUse = String(command !== undefined ? command : saved.command || '').trim();
  const extraToUse = String(extraArgs !== undefined ? extraArgs : saved.extraArgs || '').trim();
  if (!cmdToUse && !inspected.hasDevScript) {
    throw new Error(`No "dev" script found in ${project.name}/package.json (provide a custom command)`);
  }

  const otherReserved = new Set();
  for (const [pid, cfg] of Object.entries(cfgMap)) {
    if (pid !== project.id && cfg?.preferredPort) otherReserved.add(cfg.preferredPort);
  }

  const requestedPort = port ? Number(port) : saved.preferredPort || null;
  const allocatedPort = await allocateFreePort({
    preferredPort: requestedPort,
    excludePorts: otherReserved,
  });

  cfgMap[project.id] = {
    preferredPort: allocatedPort,
    command: cmdToUse,
    extraArgs: extraToUse,
    updatedAt: new Date().toISOString(),
  };
  saveConfigMap(cfgMap);

  const launchCommand = buildDevLaunchCommand({
    port: allocatedPort,
    framework: inspected.framework,
    devScript: inspected.devScript,
    customCommand: cmdToUse,
    extraArgs: extraToUse,
  });

  const session = await createTmuxSession({
    projectId: project.id,
    projectName: project.alias || project.name,
    projectPath: project.path,
    label: `dev :${allocatedPort}`,
    kind: 'server',
    customCommand: launchCommand,
    port: allocatedPort,
    backend: 'tmux',
  });

  return {
    ok: true,
    projectId: project.id,
    port: allocatedPort,
    url: `http://localhost:${allocatedPort}`,
    command: launchCommand,
    extraArgs: extraToUse,
    session,
  };
}

export async function stopProjectDevServer(project) {
  if (!project) throw new Error('Project not found');
  const [live, sessions] = await Promise.all([listAllLocalServers(), listTmuxSessions()]);
  const stoppedPids = [];
  const killedSessions = [];

  // Kill KLI-managed server tmux sessions for this project
  for (const s of sessions) {
    if (s.projectId === project.id && s.kind === 'server') {
      try {
        await killTmuxSession(s.tmuxName);
        killedSessions.push(s.tmuxName);
      } catch {
        // ignore
      }
    }
  }

  // Also stop any listening non-self processes matching this project's cwd
  const freedPorts = [];
  for (const srv of live.servers || []) {
    if (srv.isSelf || srv.isSystem) continue;
    const matches =
      srv.projectId === project.id ||
      (srv.cwd && (srv.cwd === project.path || srv.cwd.startsWith(`${project.path}/`)));
    if (!matches) continue;
    try {
      await killLocalServer(srv.pid, 'SIGTERM');
      stoppedPids.push(srv.pid);
      freedPorts.push(srv.port);
    } catch {
      // ignore already exited
    }
  }

  for (const p of freedPorts) {
    await waitForPortRelease(p, 1500);
  }

  return { ok: true, projectId: project.id, stoppedPids, killedSessions, freedPorts };
}

export async function restartProjectDevServer(
  project,
  { port = null, command = undefined, extraArgs = undefined } = {}
) {
  const stopResult = await stopProjectDevServer(project);
  const startPort = port || stopResult.freedPorts[0] || null;
  const started = await startProjectDevServer(project, { port: startPort, command, extraArgs });
  return { ...started, restarted: true, stoppedPids: stopResult.stoppedPids };
}

export async function moveProjectDevServer(
  project,
  { newPort = null, fromPid = null, fromTmuxName = null, command = undefined, extraArgs = undefined } = {}
) {
  if (!project) throw new Error('Project not found');

  // If adopting an external tmux session without changing port, adopt directly without downtime
  if (fromTmuxName && !fromTmuxName.startsWith('kli_') && !newPort) {
    const adopted = await adoptExternalTmuxSession(fromTmuxName, project.id);
    return { ok: true, movedMode: 'adopted', projectId: project.id, session: adopted };
  }

  // Otherwise stop the old process/session and start cleanly inside KLI on newPort (or auto free port)
  if (fromPid) {
    try {
      await killLocalServer(Number(fromPid), 'SIGTERM');
    } catch {
      // ignore
    }
  } else {
    await stopProjectDevServer(project);
  }

  const started = await startProjectDevServer(project, {
    port: newPort ? Number(newPort) : null,
    command,
    extraArgs,
  });
  return { ...started, movedMode: 'restarted_in_kli' };
}
