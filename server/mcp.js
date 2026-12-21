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
import {
  DEFAULT_VERIFY_MODEL,
  listGcpProjects,
  provisionFreeGeminiKey,
} from './provisioning/gcp.js';
import {
  getVercelStatus,
  provisionGeminiToVercel,
  setVercelEnv,
} from './provisioning/vercel.js';
import { redactSecrets } from './provisioning/redact.js';
import { applyToneDesign, getToneStatus } from './tone.js';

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

async function resolveKliProjectPath(kliProjectId, explicitPath) {
  if (explicitPath) return explicitPath;
  if (!kliProjectId) return null;
  const data = await kliRequest('GET', '/api/projects');
  const match = (data.projects || []).find((p) => p.id === kliProjectId);
  if (!match?.path) {
    throw new Error(`KLI project "${kliProjectId}" not found via /api/projects`);
  }
  return match.path;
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
        kind: { type: 'string', enum: ['agy', 'codex', 'shell'], default: 'agy' },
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
  {
    name: 'kli_gcp_list_projects',
    description:
      'List GCP projects visible to the authenticated gcloud CLI along with each project\'s billingEnabled status and free-tier eligibility (billingEnabled === false). Pass projectId to inspect one project in detail (enabled Gemini/API-keys services and redacted API key metadata). Never returns raw key strings.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: {
          type: 'string',
          description: 'Optional GCP project ID to inspect in detail (services + API key metadata)',
        },
        limit: {
          type: 'number',
          description: 'Maximum projects to list when projectId is omitted (1-100, default 25)',
        },
        includeKeys: {
          type: 'boolean',
          description: 'Include API key metadata (never key strings) for each listed project (default false)',
        },
      },
    },
  },
  {
    name: 'kli_gcp_provision_gemini_free_key',
    description:
      'Provision or reuse a strictly UNBILLED GCP project (--no-billing guardrail: asserts billingEnabled === false, refusing billed projects), enable generativelanguage.googleapis.com and apikeys.googleapis.com, create/reuse an API key restricted strictly to generativelanguage.googleapis.com, and verify it live against a free-tier Gemini Flash model (default gemini-3.5-flash-lite). Never echoes the raw API key; optionally writes it to a gitignored local .env file.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: {
          type: 'string',
          description: 'Target GCP project ID (6-30 lowercase letters/digits/hyphens)',
        },
        projectDisplayName: {
          type: 'string',
          description: 'Optional display name when creating a new unbilled project',
        },
        createIfMissing: {
          type: 'boolean',
          description: 'Create the GCP project without billing if it does not exist yet (default false)',
        },
        keyDisplayName: {
          type: 'string',
          description: 'Display name for the scoped API key (default "KLI Free Gemini Key")',
        },
        reuseExistingKey: {
          type: 'boolean',
          description: 'Reuse an existing key strictly restricted to generativelanguage.googleapis.com if found (default false)',
        },
        verify: {
          type: 'boolean',
          description: 'Verify the key live against the Gemini API before succeeding (default true)',
        },
        verifyModel: {
          type: 'string',
          description: `Free-tier Gemini model to verify against (default "${DEFAULT_VERIFY_MODEL}"; note gemini-2.5-flash is deprecated for new projects)`,
        },
        writeEnvFile: {
          type: 'string',
          description: 'Optional absolute path to a gitignored local env file (e.g. /path/to/repo/.env.local) to write the key into safely (refuses git-tracked files)',
        },
        envVarName: {
          type: 'string',
          description: 'Environment variable name when writeEnvFile is set (default "GEMINI_API_KEY")',
        },
      },
      required: ['projectId'],
    },
  },
  {
    name: 'kli_vercel_status',
    description:
      'Inspect Vercel projects, environment variable names/metadata (NEVER secret values), and recent deployment status via the authenticated vercel CLI.',
    inputSchema: {
      type: 'object',
      properties: {
        project: {
          type: 'string',
          description: 'Vercel project name or ID (optional if projectPath/kliProjectId is linked via .vercel/project.json)',
        },
        projectPath: {
          type: 'string',
          description: 'Optional absolute path to a local Vercel-linked repository',
        },
        kliProjectId: {
          type: 'string',
          description: 'Optional KLI project ID (resolved to its local projectPath)',
        },
        environment: {
          type: 'string',
          enum: ['production', 'preview', 'development'],
          description: 'Optional environment filter for env vars and deployments',
        },
        deploymentsLimit: {
          type: 'number',
          description: 'Number of recent deployments to return (1-20, default 5)',
        },
        listProjects: {
          type: 'boolean',
          description: 'List all Vercel projects in the active scope instead of inspecting a single project',
        },
      },
    },
  },
  {
    name: 'kli_vercel_set_env',
    description:
      'Set or rotate a Vercel environment variable across production/preview/development by piping the value over stdin (never argv or logs), with optional automatic redeploy. Never returns secret values.',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Environment variable name (e.g. GEMINI_API_KEY)',
        },
        value: {
          type: 'string',
          description: 'Value to set (omit when using valueFromEnvFile so secrets stay out of LLM context)',
        },
        valueFromEnvFile: {
          type: 'string',
          description: 'Optional local .env file path to read the value from directly without passing the secret in LLM context',
        },
        valueFromEnvKey: {
          type: 'string',
          description: 'Optional key name inside valueFromEnvFile (defaults to name)',
        },
        environments: {
          type: 'array',
          items: { type: 'string', enum: ['production', 'preview', 'development'] },
          description: 'Target Vercel environments (default ["production", "preview"])',
        },
        project: {
          type: 'string',
          description: 'Vercel project name or ID (optional if linked via projectPath/kliProjectId)',
        },
        projectPath: {
          type: 'string',
          description: 'Optional absolute path to a local Vercel-linked repository',
        },
        kliProjectId: {
          type: 'string',
          description: 'Optional KLI project ID (resolved to its local projectPath)',
        },
        sensitive: {
          type: 'boolean',
          description: 'Store as a Vercel Secret on production/preview (default true)',
        },
        gitBranch: {
          type: 'string',
          description: 'Optional Git branch when targeting preview environment',
        },
        redeploy: {
          type: 'boolean',
          description: 'Trigger a redeploy of the latest deployment after updating the env var (default false)',
        },
        redeployEnvironment: {
          type: 'string',
          enum: ['production', 'preview'],
          description: 'Environment to redeploy when redeploy=true (default "production")',
        },
        waitForRedeploy: {
          type: 'boolean',
          description: 'Wait for redeploy to finish instead of returning immediately with --no-wait (default false)',
        },
      },
      required: ['name'],
    },
  },
  {
    name: 'kli_provision_gemini_to_vercel',
    description:
      'Atomic zero-leak flow: provision/reuse a strictly UNBILLED GCP project (billingEnabled === false), enable Gemini + API Keys APIs, mint/reuse a key restricted strictly to generativelanguage.googleapis.com, verify it live against a free-tier Gemini Flash model (default gemini-3.5-flash-lite), pipe it directly into Vercel env var (default GEMINI_API_KEY on production & preview) via stdin, and optionally redeploy. The raw API key never enters LLM context.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: {
          type: 'string',
          description: 'Target GCP project ID (must be unbilled: billingEnabled === false)',
        },
        projectDisplayName: {
          type: 'string',
          description: 'Optional display name if creating a new unbilled GCP project',
        },
        createIfMissing: {
          type: 'boolean',
          description: 'Create the unbilled GCP project if it does not exist yet (default false)',
        },
        keyDisplayName: {
          type: 'string',
          description: 'Display name for the scoped API key (default "KLI Free Gemini Key")',
        },
        reuseExistingKey: {
          type: 'boolean',
          description: 'Reuse an existing Gemini-restricted key in the unbilled project if found (default false)',
        },
        verify: {
          type: 'boolean',
          description: 'Verify the key live against the Gemini API before pushing to Vercel (default true)',
        },
        verifyModel: {
          type: 'string',
          description: `Free-tier Gemini model to verify against (default "${DEFAULT_VERIFY_MODEL}")`,
        },
        writeEnvFile: {
          type: 'string',
          description: 'Optional gitignored local .env file path to also update safely',
        },
        envVarName: {
          type: 'string',
          description: 'Vercel environment variable name (default "GEMINI_API_KEY")',
        },
        vercelProject: {
          type: 'string',
          description: 'Vercel project name or ID (optional if linked via projectPath/kliProjectId)',
        },
        projectPath: {
          type: 'string',
          description: 'Optional absolute path to a local Vercel-linked repository',
        },
        kliProjectId: {
          type: 'string',
          description: 'Optional KLI project ID (resolved to its local projectPath)',
        },
        environments: {
          type: 'array',
          items: { type: 'string', enum: ['production', 'preview', 'development'] },
          description: 'Target Vercel environments (default ["production", "preview"])',
        },
        sensitive: {
          type: 'boolean',
          description: 'Store as a Vercel Secret on production/preview (default true)',
        },
        gitBranch: {
          type: 'string',
          description: 'Optional Git branch for preview env vars',
        },
        redeploy: {
          type: 'boolean',
          description: 'Trigger a Vercel redeploy after setting the env var (default false)',
        },
        redeployEnvironment: {
          type: 'string',
          enum: ['production', 'preview'],
          description: 'Environment to redeploy when redeploy=true (default "production")',
        },
        waitForRedeploy: {
          type: 'boolean',
          description: 'Wait for redeploy completion (default false)',
        },
      },
      required: ['projectId'],
    },
  },
  {
    name: 'kli_tone_status',
    description:
      'Inspect a KLI project’s Tone design system status (DESIGN.md, design/tokens.css, design/tone.json), list available built-in and AI-generated Tone archetypes, and return a deep-link URL to Tone’s interactive picker (optionally starting the Tone dev server).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: {
          type: 'string',
          description: 'KLI project ID or name (from kli_list_projects)',
        },
        projectPath: {
          type: 'string',
          description: 'Optional absolute path to the project directory',
        },
        ensureServer: {
          type: 'boolean',
          description: 'If true and Tone is not running, start the Tone dev server via KLI (default false)',
        },
      },
    },
  },
  {
    name: 'kli_tone_apply',
    description:
      'Install a Tone design system (DESIGN.md, paired Light+Dark design/tokens.css, and design/tone.json) into a KLI project using your global ~/.tone default, a named archetype, or explicit token overrides.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: {
          type: 'string',
          description: 'KLI project ID or name (from kli_list_projects)',
        },
        projectPath: {
          type: 'string',
          description: 'Optional absolute path to the project directory',
        },
        archetype: {
          type: 'string',
          description: 'Tone archetype ID (e.g. editorial, wabi-kanso, instrument, studio, nordic, nocturne, or a custom AI archetype)',
        },
        colorMode: {
          type: 'string',
          enum: ['light', 'dark'],
          description: 'Optional default color mode (both Light and Dark CSS variables are always exported)',
        },
        useGlobalDefault: {
          type: 'boolean',
          description: 'Apply your saved ~/.tone global default (default true when archetype/config are omitted)',
        },
        config: {
          type: 'object',
          description: 'Optional fine-grained Tone config overrides (surface, typography, palette, geometry, elevation, density, chartStyle, colorMode)',
        },
      },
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
          { label: args.label, concise: true, source: 'mcp' }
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
        result = await kliRequest('POST', '/api/workers/message', {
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
      case 'kli_gcp_list_projects':
        result = await listGcpProjects({
          projectId: args.projectId,
          limit: args.limit,
          includeKeys: Boolean(args.includeKeys),
        });
        break;
      case 'kli_gcp_provision_gemini_free_key':
        result = await provisionFreeGeminiKey({
          projectId: args.projectId,
          projectDisplayName: args.projectDisplayName,
          createIfMissing: Boolean(args.createIfMissing),
          keyDisplayName: args.keyDisplayName,
          reuseExistingKey: Boolean(args.reuseExistingKey),
          verify: args.verify !== false,
          verifyModel: args.verifyModel,
          writeEnvFile: args.writeEnvFile,
          envVarName: args.envVarName,
        });
        break;
      case 'kli_vercel_status': {
        const resolvedPath = await resolveKliProjectPath(args.kliProjectId, args.projectPath);
        result = await getVercelStatus({
          project: args.project,
          projectPath: resolvedPath,
          environment: args.environment,
          deploymentsLimit: args.deploymentsLimit,
          listProjects: Boolean(args.listProjects),
        });
        break;
      }
      case 'kli_vercel_set_env': {
        const resolvedPath = await resolveKliProjectPath(args.kliProjectId, args.projectPath);
        result = await setVercelEnv({
          name: args.name,
          value: args.value,
          valueFromEnvFile: args.valueFromEnvFile,
          valueFromEnvKey: args.valueFromEnvKey,
          environments: args.environments,
          project: args.project,
          projectPath: resolvedPath,
          sensitive: args.sensitive !== false,
          gitBranch: args.gitBranch,
          redeploy: Boolean(args.redeploy),
          redeployEnvironment: args.redeployEnvironment,
          waitForRedeploy: Boolean(args.waitForRedeploy),
        });
        break;
      }
      case 'kli_provision_gemini_to_vercel': {
        const resolvedPath = await resolveKliProjectPath(args.kliProjectId, args.projectPath);
        result = await provisionGeminiToVercel({
          projectId: args.projectId,
          projectDisplayName: args.projectDisplayName,
          createIfMissing: Boolean(args.createIfMissing),
          keyDisplayName: args.keyDisplayName,
          reuseExistingKey: Boolean(args.reuseExistingKey),
          verify: args.verify !== false,
          verifyModel: args.verifyModel,
          writeEnvFile: args.writeEnvFile,
          envVarName: args.envVarName || 'GEMINI_API_KEY',
          vercelProject: args.vercelProject,
          projectPath: resolvedPath,
          environments: args.environments,
          sensitive: args.sensitive !== false,
          gitBranch: args.gitBranch,
          redeploy: Boolean(args.redeploy),
          redeployEnvironment: args.redeployEnvironment,
          waitForRedeploy: Boolean(args.waitForRedeploy),
        });
        break;
      }
      case 'kli_tone_status':
        result = await getToneStatus({
          projectId: args.projectId,
          projectPath: args.projectPath,
          ensureServer: Boolean(args.ensureServer),
          kliRequest,
        });
        break;
      case 'kli_tone_apply':
        result = await applyToneDesign({
          projectId: args.projectId,
          projectPath: args.projectPath,
          archetype: args.archetype,
          colorMode: args.colorMode,
          config: args.config,
          useGlobalDefault: Boolean(args.useGlobalDefault),
          kliRequest,
        });
        break;
      default:
        throw new Error(`Unknown tool: ${name}`);
    }

    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    };
  } catch (err) {
    return {
      isError: true,
      content: [{ type: 'text', text: `Error: ${redactSecrets(err.message)}` }],
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
