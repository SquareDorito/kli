import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';

const execFileAsync = promisify(execFile);

const DATA_DIR = path.resolve(process.cwd(), 'data');
const PROJECTS_FILE = path.join(DATA_DIR, 'projects.json');

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function slugify(str) {
  return String(str || 'project')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || 'project';
}

export function expandHome(p) {
  if (!p) return process.cwd();
  if (p.startsWith('~/')) {
    return path.join(os.homedir(), p.slice(2));
  }
  if (p === '~') return os.homedir();
  return path.resolve(p);
}

export function compactPath(p) {
  const home = os.homedir();
  if (p && p.startsWith(home)) {
    return '~' + p.slice(home.length);
  }
  return p || '';
}

function readGitBranchFallback(dirPath) {
  try {
    const headPath = path.join(dirPath, '.git', 'HEAD');
    if (fs.existsSync(headPath)) {
      const content = fs.readFileSync(headPath, 'utf-8').trim();
      const match = content.match(/^ref:\s+refs\/heads\/(.+)$/);
      if (match) return match[1];
      return content.slice(0, 8);
    }
  } catch {
    // ignore
  }
  return null;
}

const gitInfoCache = new Map(); // dirPath -> { value, ts }
const GIT_INFO_CACHE_TTL_MS = 5000;

export async function getGitInfo(dirPath, { forceRefresh = false } = {}) {
  const now = Date.now();
  if (!forceRefresh) {
    const cached = gitInfoCache.get(dirPath);
    if (cached && now - cached.ts < GIT_INFO_CACHE_TTL_MS) {
      return cached.value;
    }
  }

  const exists = fs.existsSync(dirPath);
  if (!exists) {
    const res = { exists: false, isGit: false, branch: null, dirtyCount: 0 };
    gitInfoCache.set(dirPath, { value: res, ts: now });
    return res;
  }

  let branch = readGitBranchFallback(dirPath);
  let dirtyCount = 0;
  let isGit = Boolean(branch);

  try {
    // Single git call for both branch name and dirty file count
    const { stdout } = await execFileAsync(
      'git',
      ['-C', dirPath, 'status', '--porcelain=v2', '--branch'],
      { timeout: 1500 }
    );
    isGit = true;
    let oid = null;
    for (const rawLine of stdout.split('\n')) {
      const line = rawLine.trimEnd();
      if (!line) continue;
      if (line.startsWith('# branch.head ')) {
        const h = line.slice('# branch.head '.length).trim();
        if (h && h !== '(detached)') branch = h;
      } else if (line.startsWith('# branch.oid ')) {
        const o = line.slice('# branch.oid '.length).trim();
        if (o && o !== '(initial)') oid = o.slice(0, 7);
      } else if (!line.startsWith('#')) {
        dirtyCount += 1;
      }
    }
    if (!branch && oid) branch = oid;
  } catch {
    // Fallback to .git/HEAD if git binary is unavailable
  }

  const res = { exists, isGit, branch, dirtyCount };
  gitInfoCache.set(dirPath, { value: res, ts: Date.now() });
  return res;
}

function loadRawProjects() {
  ensureDataDir();
  if (!fs.existsSync(PROJECTS_FILE)) {
    const defaultDir = process.cwd();
    const initial = [
      {
        id: 'proj_' + slugify(path.basename(defaultDir)),
        name: path.basename(defaultDir) || 'Workspace',
        path: defaultDir,
        color: '#00ffff',
        createdAt: new Date().toISOString(),
      },
    ];
    fs.writeFileSync(PROJECTS_FILE, JSON.stringify(initial, null, 2));
    return initial;
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(PROJECTS_FILE, 'utf-8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveRawProjects(projects) {
  ensureDataDir();
  fs.writeFileSync(PROJECTS_FILE, JSON.stringify(projects, null, 2));
}

const PROJECT_COLORS = [
  '#00ffff',
  '#0087af',
  '#5fd787',
  '#5fd7ff',
  '#afafff',
  '#ffd75f',
  '#ff5f5f',
];

export async function listProjects() {
  const raw = loadRawProjects();
  const enriched = await Promise.all(
    raw.map(async (proj) => {
      const git = await getGitInfo(proj.path);
      return {
        ...proj,
        displayPath: compactPath(proj.path),
        ...git,
      };
    })
  );
  return enriched;
}

export function getProjectById(id) {
  return loadRawProjects().find((p) => p.id === id) || null;
}

export async function addProject({ name, path: rawPath, color }) {
  const resolved = expandHome(rawPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Directory does not exist: ${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    throw new Error(`Path is not a directory: ${resolved}`);
  }

  const projects = loadRawProjects();
  const existing = projects.find((p) => p.path === resolved);
  if (existing) {
    const git = await getGitInfo(existing.path);
    return { ...existing, displayPath: compactPath(existing.path), ...git };
  }

  const projName = (name && name.trim()) || path.basename(resolved) || 'Project';
  const newProj = {
    id: 'proj_' + slugify(projName) + '_' + crypto.randomBytes(2).toString('hex'),
    name: projName,
    path: resolved,
    color: color || PROJECT_COLORS[projects.length % PROJECT_COLORS.length],
    createdAt: new Date().toISOString(),
  };

  projects.push(newProj);
  saveRawProjects(projects);

  const git = await getGitInfo(newProj.path);
  return { ...newProj, displayPath: compactPath(newProj.path), ...git };
}

export function removeProject(id) {
  const projects = loadRawProjects();
  const next = projects.filter((p) => p.id !== id);
  saveRawProjects(next);
  return { removed: projects.length !== next.length };
}

export function reorderProjects(orderedIds) {
  if (!Array.isArray(orderedIds)) {
    throw new Error('ids must be an array');
  }
  const raw = loadRawProjects();
  const byId = new Map(raw.map((p) => [p.id, p]));
  const next = [];
  const seen = new Set();
  for (const id of orderedIds) {
    const proj = byId.get(String(id));
    if (proj && !seen.has(proj.id)) {
      next.push(proj);
      seen.add(proj.id);
    }
  }
  for (const proj of raw) {
    if (!seen.has(proj.id)) next.push(proj);
  }
  saveRawProjects(next);
  return next;
}

export async function updateProject(id, { alias, name, color } = {}) {
  const projects = loadRawProjects();
  const idx = projects.findIndex((p) => p.id === id);
  if (idx === -1) {
    throw new Error('Project not found');
  }
  const current = { ...projects[idx] };
  if (alias !== undefined) {
    const trimmed = String(alias || '').trim();
    if (trimmed) {
      current.alias = trimmed;
    } else {
      delete current.alias;
    }
  }
  if (name !== undefined && String(name).trim()) {
    current.name = String(name).trim();
  }
  if (color !== undefined && String(color).trim()) {
    current.color = String(color).trim();
  }
  projects[idx] = current;
  saveRawProjects(projects);
  const git = await getGitInfo(current.path);
  return { ...current, displayPath: compactPath(current.path), ...git };
}

export function browseDirectories(rawDir) {
  const target = expandHome(rawDir || os.homedir());
  if (!fs.existsSync(target)) {
    throw new Error(`Path not found: ${target}`);
  }
  const entries = fs.readdirSync(target, { withFileTypes: true });
  const dirs = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => ({
      name: e.name,
      path: path.join(target, e.name),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    current: target,
    displayCurrent: compactPath(target),
    parent: path.dirname(target) !== target ? path.dirname(target) : null,
    directories: dirs,
  };
}

export function createDirectory(parentPath, folderName) {
  const cleanName = String(folderName || '').trim();
  if (!cleanName || cleanName === '.' || cleanName === '..' || /[/\\]/.test(cleanName)) {
    throw new Error('Folder name must be a single valid directory name');
  }
  const base = expandHome(parentPath || os.homedir());
  if (!fs.existsSync(base) || !fs.statSync(base).isDirectory()) {
    throw new Error(`Parent directory does not exist: ${base}`);
  }
  const target = path.join(base, cleanName);
  if (!fs.existsSync(target)) {
    fs.mkdirSync(target, { recursive: true });
  }
  return browseDirectories(target);
}

function parseNumstatMap(stdout) {
  const map = new Map();
  for (const rawLine of String(stdout || '').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const add = parts[0] === '-' ? 0 : Number(parts[0]) || 0;
    const del = parts[1] === '-' ? 0 : Number(parts[1]) || 0;
    const filePath = parts.slice(2).join('\t').trim();
    const prev = map.get(filePath) || { additions: 0, deletions: 0 };
    map.set(filePath, {
      additions: prev.additions + add,
      deletions: prev.deletions + del,
    });
  }
  return map;
}

export async function getGitDiff(projectPath) {
  if (!projectPath || !fs.existsSync(projectPath)) {
    throw new Error('Project path does not exist');
  }
  const git = await getGitInfo(projectPath, { forceRefresh: true });
  if (!git.isGit) {
    return {
      isGit: false,
      branch: null,
      dirtyCount: 0,
      additions: 0,
      deletions: 0,
      recentCommits: [],
      files: [],
      diff: '',
    };
  }

  const [statusRes, unstagedRes, stagedRes, unstagedStatRes, stagedStatRes, logRes] =
    await Promise.all([
      execFileAsync('git', ['-C', projectPath, 'status', '--porcelain'], { timeout: 3000 }).catch(
        () => ({ stdout: '' })
      ),
      execFileAsync('git', ['-C', projectPath, 'diff', '--no-color'], {
        timeout: 4000,
        maxBuffer: 512 * 1024,
      }).catch(() => ({ stdout: '' })),
      execFileAsync('git', ['-C', projectPath, 'diff', '--cached', '--no-color'], {
        timeout: 4000,
        maxBuffer: 512 * 1024,
      }).catch(() => ({ stdout: '' })),
      execFileAsync('git', ['-C', projectPath, 'diff', '--numstat'], { timeout: 3000 }).catch(
        () => ({ stdout: '' })
      ),
      execFileAsync('git', ['-C', projectPath, 'diff', '--cached', '--numstat'], {
        timeout: 3000,
      }).catch(() => ({ stdout: '' })),
      execFileAsync(
        'git',
        ['-C', projectPath, 'log', '-n', '3', '--pretty=format:%h%x1f%s%x1f%cr%x1f%an'],
        { timeout: 3000 }
      ).catch(() => ({ stdout: '' })),
    ]);

  const numstatByFile = parseNumstatMap(
    `${stagedStatRes.stdout || ''}\n${unstagedStatRes.stdout || ''}`
  );

  let additions = 0;
  let deletions = 0;
  for (const counts of numstatByFile.values()) {
    additions += counts.additions;
    deletions += counts.deletions;
  }

  const files = (statusRes.stdout || '')
    .split('\n')
    .filter((l) => l.trim())
    .map((line) => {
      const filePath = line.slice(3).trim();
      const stat = numstatByFile.get(filePath) || { additions: 0, deletions: 0 };
      return {
        status: line.slice(0, 2).trim() || 'M',
        path: filePath,
        additions: stat.additions,
        deletions: stat.deletions,
      };
    });

  const recentCommits = (logRes.stdout || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const [sha, subject, relativeTime, author] = line.split('\x1f');
      return {
        sha: sha || '',
        subject: subject || '',
        relativeTime: relativeTime || '',
        author: author || '',
      };
    })
    .filter((c) => c.sha);

  const diff = [stagedRes.stdout, unstagedRes.stdout]
    .filter(Boolean)
    .join('\n')
    .slice(0, 200_000);

  return {
    isGit: true,
    branch: git.branch,
    dirtyCount: files.length,
    additions,
    deletions,
    recentCommits,
    files,
    diff,
  };
}

export async function createGitWorktree(projectPath, branchName) {
  if (!projectPath || !fs.existsSync(projectPath)) {
    throw new Error('Project path does not exist');
  }
  const cleanBranch = String(branchName || '')
    .trim()
    .replace(/[^a-zA-Z0-9._/-]+/g, '-');
  if (!cleanBranch) {
    throw new Error('Branch name is required for git worktree');
  }
  const worktreeSlug = slugify(cleanBranch);
  const worktreesDir = path.join(path.dirname(projectPath), '.kli-worktrees');
  if (!fs.existsSync(worktreesDir)) {
    fs.mkdirSync(worktreesDir, { recursive: true });
  }
  const targetDir = path.join(
    worktreesDir,
    `${path.basename(projectPath)}-${worktreeSlug}-${crypto.randomBytes(2).toString('hex')}`
  );

  try {
    await execFileAsync(
      'git',
      ['-C', projectPath, 'worktree', 'add', '-b', cleanBranch, targetDir],
      { timeout: 10000 }
    );
  } catch {
    // Fallback if branch already exists
    await execFileAsync(
      'git',
      ['-C', projectPath, 'worktree', 'add', targetDir, cleanBranch],
      { timeout: 10000 }
    );
  }

  return { path: targetDir, branch: cleanBranch };
}

export function readFileSnippet(rawPath, basePath = null, line = null) {
  if (!rawPath) throw new Error('File path is required');
  let resolved = rawPath;
  if (!path.isAbsolute(resolved)) {
    resolved = path.resolve(basePath || process.cwd(), rawPath);
  }
  if (!fs.existsSync(resolved)) {
    throw new Error(`File not found: ${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (stat.isDirectory()) {
    throw new Error(`Path is a directory: ${resolved}`);
  }
  if (stat.size > 512 * 1024) {
    throw new Error('File too large to preview (>512KB)');
  }
  const content = fs.readFileSync(resolved, 'utf-8');
  const lines = content.split('\n');
  const targetLine = line ? Math.max(1, Math.min(lines.length, Number(line))) : 1;
  const start = line ? Math.max(1, targetLine - 100) : 1;
  const end = line ? Math.min(lines.length, targetLine + 200) : Math.min(lines.length, 400);
  return {
    path: resolved,
    displayPath: compactPath(resolved),
    totalLines: lines.length,
    startLine: start,
    endLine: end,
    highlightLine: line ? targetLine : null,
    content: lines.slice(start - 1, end).join('\n'),
  };
}
