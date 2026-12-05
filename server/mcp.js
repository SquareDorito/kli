#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const KLI_URL = (process.env.KLI_URL || 'http://127.0.0.1:3001').replace(/\/+$/, '');
const KLI_AUTH_TOKEN = process.env.KLI_AUTH_TOKEN || '';

function resolveCallerSession() {
  const fromEnv = (process.env.KLI_CALLER_SESSION || process.env.KLI_SESSION_NAME || '').trim();
  if (fromEnv) return fromEnv;
  if (process.env.TMUX) {
    try {
      const detected = execFileSync('tmux', ['display-message', '-p', '#S'], {
        timeout: 1500,
        encoding: 'utf-8',
      }).trim();
      if (detected.startsWith('kli_')) return detected;
    } catch {
      // ignore if tmux lookup fails
    }
  }
  return '';
}

const KLI_CALLER_SESSION = resolveCallerSession();

function buildAuthHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  if (KLI_CALLER_SESSION) {
    headers['x-kli-caller-session'] = KLI_CALLER_SESSION;
  }
  if (KLI_AUTH_TOKEN) {
    headers.Authorization = `Bearer ${KLI_AUTH_TOKEN}`;
    return headers;
  }
  // If local PIN auth is enabled via data/auth.json, authenticate automatically on localhost
  try {
    const authPath = path.join(ROOT_DIR, 'data', 'auth.json');
    if (fs.existsSync(authPath)) {
      const parsed = JSON.parse(fs.readFileSync(authPath, 'utf-8'));
      if (parsed?.enabled && parsed?.tokenHash) {
        headers.Cookie = `kli_auth=${encodeURIComponent(parsed.tokenHash)}`;
      }
    }
  } catch {
    // ignore
  }
  return headers;
}

async function kliRequest(method, apiPath, body = null) {
  const res = await fetch(`${KLI_URL}${apiPath}`, {
    method,
    headers: buildAuthHeaders(),
    ...(body !== null ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    throw new Error(json?.error || `KLI API ${method} ${apiPath} failed (${res.status})`);
  }
  return json;
}

const TOOLS = [
  {
    name: 'kli_list_projects',
    description: 'List all projects registered in KLI along with paths, aliases, git branches, and dirty counts.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'kli_add_project',
    description: 'Register an existing local directory as a project in KLI.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path to the project directory' },
        name: { type: 'string', description: 'Optional display name' },
      },
      required: ['path'],
    },
  },
  {
    name: 'kli_list_workers',
    description: 'List active KLI tmux worker sessions, their project mapping, models, pane counts, and listening ports.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'kli_create_worker',
    description: 'Spawn a new agy or shell worker tmux session in a KLI project (with optional git worktree).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'KLI project ID (from kli_list_projects)' },
        projectPath: { type: 'string', description: 'Optional directory path if not using projectId' },
        label: { type: 'string', description: 'Short worker label' },
        kind: { type: 'string', enum: ['agy', 'shell'], default: 'agy' },
        model: { type: 'string', description: 'Optional agy model override' },
        mode: { type: 'string', enum: ['auto', 'plan', 'accept-edits'], default: 'auto' },
        effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' },
        worktreeBranch: { type: 'string', description: 'Optional git worktree branch to create' },
        initialPrompt: { type: 'string', description: 'Optional initial prompt for agy' },
        backend: { type: 'string', enum: ['tmux', 'rex'], default: 'tmux', description: 'Session backend (tmux or rex)' },
      },
    },
  },
  {
    name: 'kli_rename_worker',
    description:
      'Set a short, concise display label (3 words max, e.g. "fix auth redirect") for your own KLI worker session (or a specified tmuxName) so it is easy to see what you are working on in KLI and Rex.app.',
    inputSchema: {
      type: 'object',
      properties: {
        label: {
          type: 'string',
          description: 'Short, concise session title summarizing the current task (3 words max)',
        },
        tmuxName: {
          type: 'string',
          description: 'Optional KLI session name; omit to rename your own session',
        },
      },
      required: ['label'],
    },
  },
  {
    name: 'kli_read_worker_output',
    description: 'Capture the last N lines of a KLI worker tmux pane output.',
    inputSchema: {
      type: 'object',
      properties: {
        tmuxName: { type: 'string', description: 'KLI tmux session name (e.g. kli_relay_e0d1)' },
        lines: { type: 'number', description: 'Number of lines to capture (10-500, default 120)' },
      },
      required: ['tmuxName'],
    },
  },
  {
    name: 'kli_send_to_worker',
    description: 'Send a prompt or command string to a KLI worker tmux pane.',
    inputSchema: {
      type: 'object',
      properties: {
        tmuxName: { type: 'string', description: 'Target KLI tmux session name' },
        keys: { type: 'string', description: 'Text or command to send' },
        enter: { type: 'boolean', description: 'Press Enter after sending (default true)' },
        preferAgy: { type: 'boolean', description: 'Target the agy pane if split (default true)' },
      },
      required: ['tmuxName', 'keys'],
    },
  },
  {
    name: 'kli_kill_worker',
    description: 'Terminate a KLI worker tmux session.',
    inputSchema: {
      type: 'object',
      properties: {
        tmuxName: { type: 'string', description: 'Target KLI tmux session name' },
        force: { type: 'boolean', description: 'Allow killing own session if callerSession matches' },
      },
      required: ['tmuxName'],
    },
  },
  {
    name: 'kli_send_worker_message',
    description: 'Send a cross-worker message to another KLI worker and log it in KLI message history.',
    inputSchema: {
      type: 'object',
      properties: {
        toTmuxName: { type: 'string', description: 'Recipient KLI tmux session name' },
        message: { type: 'string', description: 'Message body to deliver' },
        fromTmuxName: { type: 'string', description: 'Optional sender tmux session name' },
      },
      required: ['toTmuxName', 'message'],
    },
  },
  {
    name: 'kli_get_worker_messages',
    description: 'Read recent cross-worker messages logged in KLI.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'kli_list_tasks',
    description: 'List shared tasks/plans on the KLI task board (optionally filtered by projectId or status).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        status: { type: 'string', enum: ['todo', 'in_progress', 'blocked', 'done'] },
      },
    },
  },
  {
    name: 'kli_upsert_task',
    description: 'Create a new shared task/plan item (omit id) or update an existing task (provide id).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Existing task ID to update; omit to create a new task' },
        projectId: { type: 'string', description: 'Associated KLI project ID' },
        title: { type: 'string', description: 'Task title (required when creating)' },
        description: { type: 'string' },
        status: { type: 'string', enum: ['todo', 'in_progress', 'blocked', 'done'] },
        assignee: { type: 'string', description: 'Worker tmuxName or label' },
        priority: { type: 'string', enum: ['low', 'medium', 'high'] },
        planNotes: { type: 'string', description: 'Implementation notes or plan details' },
      },
    },
  },
  {
    name: 'kli_list_dev_servers',
    description: 'Discover per-project dev servers (package.json dev script, preferred port, running ports across KLI, external tmux, and standalone processes).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'kli_manage_dev_server',
    description: 'Start (npm run dev with automatic conflict-free port allocation), restart, stop, or move a project dev server.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'KLI project ID (from kli_list_projects or kli_list_dev_servers)' },
        action: { type: 'string', enum: ['start', 'restart', 'stop', 'move'] },
        port: { type: 'number', description: 'Optional desired port (auto-allocated in 3100-3999 if omitted)' },
        command: { type: 'string', description: 'Optional custom dev command (overrides npm run dev)' },
        extraArgs: { type: 'string', description: 'Optional extra CLI arguments passed to npm run dev (e.g. "--host --open") while keeping auto-port flags' },
        fromPid: { type: 'number', description: 'Optional PID to stop when moving a standalone/external server' },
        fromTmuxName: { type: 'string', description: 'Optional external tmux session name to adopt/move into KLI' },
      },
      required: ['projectId', 'action'],
    },
  },
];

const server = new Server(
  { name: 'kli-mcp', version: '0.1.0' },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;
  try {
    let result;
    switch (name) {
      case 'kli_list_projects':
        result = await kliRequest('GET', '/api/projects');
        break;
      case 'kli_add_project':
        result = await kliRequest('POST', '/api/projects', {
          path: args.path,
          name: args.name,
        });
        break;
      case 'kli_list_workers': {
        const [sessData, portData] = await Promise.all([
          kliRequest('GET', '/api/sessions'),
          kliRequest('GET', '/api/ports'),
        ]);
        result = {
          sessions: (sessData.sessions || []).map((s) => ({
            ...s,
            ports: portData.ports?.[s.tmuxName] || [],
          })),
        };
        break;
      }
      case 'kli_create_worker':
        result = await kliRequest('POST', '/api/sessions', args);
        break;
      case 'kli_rename_worker': {
        const targetName = args.tmuxName || KLI_CALLER_SESSION;
        if (!targetName) {
          throw new Error('tmuxName is required when KLI_CALLER_SESSION is not set');
        }
        result = await kliRequest(
          'PATCH',
          `/api/sessions/${encodeURIComponent(targetName)}`,
          { label: args.label, concise: true }
        );
        break;
      }
      case 'kli_read_worker_output': {
        const qs = new URLSearchParams();
        if (args.lines) qs.set('lines', String(args.lines));
        result = await kliRequest(
          'GET',
          `/api/sessions/${encodeURIComponent(args.tmuxName)}/output?${qs.toString()}`
        );
        break;
      }
      case 'kli_send_to_worker':
        result = await kliRequest(
          'POST',
          `/api/sessions/${encodeURIComponent(args.tmuxName)}/keys`,
          {
            keys: args.keys,
            enter: args.enter !== false,
            preferAgy: args.preferAgy !== false,
          }
        );
        break;
      case 'kli_kill_worker': {
        const qs = new URLSearchParams();
        if (args.force) qs.set('force', 'true');
        if (KLI_CALLER_SESSION) qs.set('callerSession', KLI_CALLER_SESSION);
        result = await kliRequest(
          'DELETE',
          `/api/sessions/${encodeURIComponent(args.tmuxName)}?${qs.toString()}`
        );
        break;
      }
      case 'kli_send_worker_message':
        result = await kliRequest('POST', '/api/workers/send', {
          fromTmuxName: args.fromTmuxName || KLI_CALLER_SESSION || 'mcp',
          toTmuxName: args.toTmuxName,
          message: args.message,
        });
        break;
      case 'kli_get_worker_messages':
        result = await kliRequest('GET', '/api/workers/messages');
        break;
      case 'kli_list_tasks': {
        const qs = new URLSearchParams();
        if (args.projectId) qs.set('projectId', String(args.projectId));
        if (args.status) qs.set('status', String(args.status));
        result = await kliRequest('GET', `/api/tasks?${qs.toString()}`);
        break;
      }
      case 'kli_upsert_task':
        if (args.id) {
          result = await kliRequest('PATCH', `/api/tasks/${encodeURIComponent(args.id)}`, args);
        } else {
          result = await kliRequest('POST', '/api/tasks', args);
        }
        break;
      case 'kli_list_dev_servers':
        result = await kliRequest('GET', '/api/dev-servers');
        break;
      case 'kli_manage_dev_server': {
        const pid = encodeURIComponent(args.projectId);
        if (args.action === 'start') {
          result = await kliRequest('POST', `/api/dev-servers/${pid}/start`, {
            port: args.port,
            command: args.command,
            extraArgs: args.extraArgs,
          });
        } else if (args.action === 'restart') {
          result = await kliRequest('POST', `/api/dev-servers/${pid}/restart`, {
            port: args.port,
            command: args.command,
            extraArgs: args.extraArgs,
          });
        } else if (args.action === 'stop') {
          result = await kliRequest('POST', `/api/dev-servers/${pid}/stop`, {});
        } else if (args.action === 'move') {
          result = await kliRequest('POST', `/api/dev-servers/${pid}/move`, {
            newPort: args.port,
            fromPid: args.fromPid,
            fromTmuxName: args.fromTmuxName,
            command: args.command,
            extraArgs: args.extraArgs,
          });
        } else {
          throw new Error(`Unsupported dev server action: ${args.action}`);
        }
        break;
      }
      default:
        throw new Error(`Unknown tool: ${name}`);
    }

    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    };
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: `Error: ${err.message}` }],
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
