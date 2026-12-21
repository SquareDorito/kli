import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const CONTAINER_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const ALLOWED_ACTIONS = new Set(['start', 'stop', 'restart']);

async function findDockerBinary() {
  for (const candidate of ['/usr/local/bin/docker', '/opt/homebrew/bin/docker', 'docker']) {
    if (candidate === 'docker' || fs.existsSync(candidate)) return candidate;
  }
  return 'docker';
}

export function detectDockerDesktopApp() {
  if (fs.existsSync('/Applications/OrbStack.app')) return 'OrbStack';
  if (fs.existsSync('/Applications/Docker.app')) return 'Docker';
  return null;
}

export async function getDockerStatus() {
  const dockerBin = await findDockerBinary();
  const desktopApp = detectDockerDesktopApp();

  try {
    const { stdout } = await execFileAsync(
      dockerBin,
      ['ps', '-a', '--format', '{{json .}}'],
      { timeout: 6000, maxBuffer: 4 * 1024 * 1024 }
    );
    const containers = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        try {
          const item = JSON.parse(line);
          return {
            id: item.ID || '',
            name: item.Names || item.ID || '',
            image: item.Image || '',
            state: item.State || '',
            status: item.Status || '',
            ports: item.Ports || '',
            createdAt: item.CreatedAt || '',
            running: String(item.State || '').toLowerCase() === 'running',
          };
        } catch {
          return null;
        }
      })
      .filter(Boolean);

    return {
      installed: true,
      running: true,
      desktopApp,
      containers,
      error: null,
    };
  } catch (err) {
    const msg = String(err?.stderr || err?.message || 'Docker unavailable').trim();
    const notInstalled = err?.code === 'ENOENT';
    return {
      installed: !notInstalled,
      running: false,
      desktopApp,
      containers: [],
      error: notInstalled ? 'Docker CLI not installed' : msg.split('\n')[0],
    };
  }
}

export async function runDockerContainerAction(containerId, action) {
  const id = String(containerId || '').trim();
  const act = String(action || '').trim().toLowerCase();
  if (!CONTAINER_ID_RE.test(id)) {
    throw new Error('Invalid Docker container ID or name');
  }
  if (!ALLOWED_ACTIONS.has(act)) {
    throw new Error(`Unsupported Docker action "${act}". Use start, stop, or restart.`);
  }
  const dockerBin = await findDockerBinary();
  await execFileAsync(dockerBin, [act, id], { timeout: 20000 });
  return { ok: true, id, action: act };
}

export async function startDockerDaemon() {
  const appName = detectDockerDesktopApp();
  if (!appName) {
    throw new Error('No Docker Desktop or OrbStack app found in /Applications');
  }
  await execFileAsync('open', ['-a', appName], { timeout: 8000 });
  return { ok: true, appName };
}
