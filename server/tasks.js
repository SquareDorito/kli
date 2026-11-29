import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const TASKS_FILE = path.join(DATA_DIR, 'tasks.json');

const VALID_STATUSES = new Set(['todo', 'in_progress', 'blocked', 'done']);
const VALID_PRIORITIES = new Set(['low', 'medium', 'high']);

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function loadTasks() {
  ensureDataDir();
  if (!fs.existsSync(TASKS_FILE)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(TASKS_FILE, 'utf-8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveTasks(tasks) {
  ensureDataDir();
  fs.writeFileSync(TASKS_FILE, JSON.stringify(tasks, null, 2));
}

export function listTasks({ projectId = null, status = null } = {}) {
  let tasks = loadTasks();
  if (projectId) {
    tasks = tasks.filter((t) => t.projectId === projectId);
  }
  if (status && VALID_STATUSES.has(status)) {
    tasks = tasks.filter((t) => t.status === status);
  }
  return tasks.sort((a, b) => {
    const order = { in_progress: 0, blocked: 1, todo: 2, done: 3 };
    const diff = (order[a.status] ?? 9) - (order[b.status] ?? 9);
    if (diff !== 0) return diff;
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });
}

export function createTask({
  projectId = null,
  title,
  description = '',
  status = 'todo',
  assignee = '',
  priority = 'medium',
  planNotes = '',
} = {}) {
  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) {
    throw new Error('Task title is required');
  }
  const now = new Date().toISOString();
  const task = {
    id: `task_${crypto.randomBytes(4).toString('hex')}`,
    projectId: projectId || null,
    title: cleanTitle,
    description: String(description || '').trim(),
    status: VALID_STATUSES.has(status) ? status : 'todo',
    assignee: String(assignee || '').trim(),
    priority: VALID_PRIORITIES.has(priority) ? priority : 'medium',
    planNotes: String(planNotes || '').trim(),
    createdAt: now,
    updatedAt: now,
  };
  const tasks = loadTasks();
  tasks.unshift(task);
  saveTasks(tasks);
  return task;
}

export function updateTask(id, patch = {}) {
  const tasks = loadTasks();
  const idx = tasks.findIndex((t) => t.id === id);
  if (idx === -1) {
    throw new Error(`Task not found: ${id}`);
  }
  const existing = tasks[idx];
  const next = {
    ...existing,
    ...(patch.projectId !== undefined ? { projectId: patch.projectId || null } : {}),
    ...(patch.title !== undefined && String(patch.title).trim()
      ? { title: String(patch.title).trim() }
      : {}),
    ...(patch.description !== undefined ? { description: String(patch.description) } : {}),
    ...(patch.status !== undefined && VALID_STATUSES.has(patch.status)
      ? { status: patch.status }
      : {}),
    ...(patch.assignee !== undefined ? { assignee: String(patch.assignee || '').trim() } : {}),
    ...(patch.priority !== undefined && VALID_PRIORITIES.has(patch.priority)
      ? { priority: patch.priority }
      : {}),
    ...(patch.planNotes !== undefined ? { planNotes: String(patch.planNotes) } : {}),
    updatedAt: new Date().toISOString(),
  };
  tasks[idx] = next;
  saveTasks(tasks);
  return next;
}

export function deleteTask(id) {
  const tasks = loadTasks();
  const next = tasks.filter((t) => t.id !== id);
  if (next.length === tasks.length) {
    throw new Error(`Task not found: ${id}`);
  }
  saveTasks(next);
  return { ok: true, id };
}
