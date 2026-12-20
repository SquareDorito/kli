import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  DEFAULT_TRIAGE_MODEL,
  extractResponseText,
  getGeminiApiKey,
} from './geminiTriage.js';
import {
  WORKER_CODENAMES,
  normalizeWorkerLabel,
} from './tmuxManager.js';

const AGY_BRAIN_DIR = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');
const INTERACTIONS_BASE_URL =
  process.env.GEMINI_API_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta';

const CODENAME_SET = new Set(WORKER_CODENAMES.map((n) => n.toLowerCase()));

const FILLER_PREFIX_RE =
  /^(?:(?:hey|hi|hello|please|pls|can you|could you|would you|will you|help me|i want to|i need to|i'd like to|i would like to|let's|lets|we need to|we should|just|quickly|also|actually|basically|so|ok|okay)\b[\s,:-]*)+/i;

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'to', 'for', 'of', 'on', 'in', 'at', 'by', 'with', 'from',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'this', 'that', 'these', 'those',
  'my', 'our', 'your', 'its', 'some', 'any', 'very', 'really', 'just', 'pretty',
  'im', "i'm", 'i', 'me', 'we', 'us', 'you', 'it', 'there', 'here', 'and', 'or', 'but',
]);

/**
 * Returns true if the worker is still using an auto-generated default codename
 * (e.g. "atlas", "kanso atlas", "~ atlas", "worker-1", "atlas-3f") and has not been
 * manually or MCP-renamed.
 */
export function isDefaultWorkerLabel(label, meta = null) {
  if (meta?.labelSource === 'manual' || meta?.labelSource === 'mcp' || meta?.labelSource === 'auto') {
    return false;
  }
  if (meta?.labelSource === 'default') return true;

  const cleaned = String(label || '').trim().toLowerCase();
  if (!cleaned) return true;

  // Strip optional unique hex suffix like "-a1" or " a1"
  const withoutHex = cleaned.replace(/(?:-[0-9a-f]{2}| [0-9a-f]{2})$/, '').trim();
  const tokens = withoutHex.split(/\s+/).filter(Boolean);
  const lastToken = tokens[tokens.length - 1] || '';

  if (CODENAME_SET.has(lastToken)) return true;
  if (/^worker-\d+$/.test(lastToken)) return true;
  return false;
}

function cleanUserPrompt(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  // Skip system/environment wrappers injected by CLIs
  if (/^<(?:environment_context|skills_instructions|AGENTS|INSTRUCTIONS|SYSTEM_MESSAGE|multi_agent)/i.test(s)) {
    return '';
  }
  // Skip bare slash commands like /usage, /compact, /model
  if (/^\/[a-z0-9_-]+(?:\s+\S+)?$/i.test(s) && s.length < 24) {
    return '';
  }
  // Skip automated KLI hook notifications
  if (/^\[(?:GitHub CI|Dev Server Error|Message from)\b/i.test(s)) {
    return '';
  }
  const normalized = s.replace(/\s+/g, ' ').trim();
  return normalized.length >= 4 ? normalized : '';
}

/**
 * Extracts the first real user prompt from an `agy` transcript.jsonl snippet.
 */
export function extractAgyUserPrompt(transcriptText) {
  for (const rawLine of String(transcriptText || '').split('\n')) {
    const line = rawLine.trim();
    if (!line || !line.startsWith('{')) continue;
    try {
      const entry = JSON.parse(line);
      if (entry.type !== 'USER_INPUT') continue;
      if (entry.source && entry.source !== 'USER_EXPLICIT') continue;
      const content = String(entry.content || '');
      const tagMatch = content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
      const candidate = cleanUserPrompt(tagMatch ? tagMatch[1] : content);
      if (candidate) return candidate.slice(0, 600);
    } catch {
      // ignore partial/malformed lines
    }
  }
  return null;
}

/**
 * Extracts the first real user prompt from a Codex `rollout-*.jsonl` snippet.
 */
export function extractCodexUserPrompt(rolloutText) {
  for (const rawLine of String(rolloutText || '').split('\n')) {
    const line = rawLine.trim();
    if (!line || !line.startsWith('{')) continue;
    try {
      const entry = JSON.parse(line);
      const payload = entry.payload;
      if (!payload || typeof payload !== 'object') continue;

      if (
        entry.type === 'event_msg' &&
        payload.type === 'item_completed' &&
        payload.item?.type === 'UserMessage'
      ) {
        const item = payload.item;
        const text =
          typeof item.text === 'string'
            ? item.text
            : Array.isArray(item.content)
              ? item.content.map((c) => c?.text || '').join(' ')
              : '';
        const candidate = cleanUserPrompt(text);
        if (candidate) return candidate.slice(0, 600);
      }

      if (
        entry.type === 'response_item' &&
        payload.type === 'message' &&
        payload.role === 'user' &&
        Array.isArray(payload.content)
      ) {
        const text = payload.content
          .filter((c) => c && (c.type === 'input_text' || c.type === 'text') && typeof c.text === 'string')
          .map((c) => c.text)
          .join(' ');
        const candidate = cleanUserPrompt(text);
        if (candidate) return candidate.slice(0, 600);
      }
    } catch {
      // ignore partial/malformed lines
    }
  }
  return null;
}

/**
 * Deterministic, zero-latency fallback title generator (max 3 concise words).
 */
export function fallbackConciseTitle(promptText) {
  let text = String(promptText || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[`"'()[\]{}<>*_~#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Repeatedly strip conversational lead-ins
  for (let i = 0; i < 3; i += 1) {
    const next = text.replace(FILLER_PREFIX_RE, '').trim();
    if (next === text) break;
    text = next;
  }

  const rawWords = text
    .toLowerCase()
    .split(/[\s,.;:!?/\\]+/)
    .map((w) => w.replace(/^[^a-z0-9-]+|[^a-z0-9-]+$/g, ''))
    .filter((w) => w.length >= 2 && !/^\d+$/.test(w));

  const meaningful = rawWords.filter((w) => !STOP_WORDS.has(w));
  const chosen = (meaningful.length >= 2 ? meaningful : rawWords).slice(0, 3);
  const title = normalizeWorkerLabel(chosen.join(' '), { concise: true, maxWords: 3, maxLen: 28 });
  return title || null;
}

/**
 * Generates a 2-3 word lowercase task label using Gemini Flash Lite (stateless),
 * falling back to `fallbackConciseTitle` if unconfigured or unreachable.
 */
export async function generateConciseTitle(promptText, options = {}) {
  const cleanPrompt = String(promptText || '').trim();
  if (!cleanPrompt) return null;

  const apiKey = options.apiKey !== undefined ? options.apiKey : getGeminiApiKey();
  if (apiKey) {
    try {
      const model = options.model || DEFAULT_TRIAGE_MODEL;
      const fetchImpl = options.fetchImpl || globalThis.fetch;
      const timeoutMs = options.timeoutMs ?? 6000;
      const url = `${INTERACTIONS_BASE_URL.replace(/\/+$/, '')}/interactions`;

      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          model,
          store: false,
          input: [
            'Summarize this coding/terminal task into a very short lowercase title of 2 to 3 words max (like "fix auth redirect", "audit kli perf", "mac storage tips").',
            'Reply with ONLY the 2-3 words, no quotes, no punctuation, no explanation.',
            '',
            `Task: ${cleanPrompt.slice(0, 450)}`,
          ].join('\n'),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (res.ok) {
        const payload = await res.json();
        const raw = extractResponseText(payload)
          .split(/\r?\n/)[0]
          ?.trim()
          .toLowerCase();
        const normalized = normalizeWorkerLabel(raw, { concise: true, maxWords: 3, maxLen: 28 });
        if (normalized && normalized.length >= 3) {
          return normalized;
        }
      }
    } catch {
      // fall through to deterministic local title
    }
  }

  return fallbackConciseTitle(cleanPrompt);
}

async function readHeadText(filePath, maxBytes) {
  let handle = null;
  try {
    handle = await fs.promises.open(filePath, 'r');
    const st = await handle.stat();
    if (!st.isFile() || st.size === 0) return '';
    const len = Math.min(st.size, maxBytes);
    const buf = Buffer.alloc(len);
    const { bytesRead } = await handle.read(buf, 0, len, 0);
    return buf.subarray(0, bytesRead).toString('utf-8');
  } catch {
    return '';
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

const attemptedPromptHashBySession = new Map(); // tmuxName -> sha1(prompt)
const inFlightAutoName = new Set();

export async function autoNameWorkers({
  sessions = [],
  codexRollouts = [],
  getMetaFn,
  renameFn,
  onRenamed,
  generateTitleFn = generateConciseTitle,
  agyBrainDir = AGY_BRAIN_DIR,
} = {}) {
  if (!Array.isArray(sessions) || sessions.length === 0) return [];

  const liveNames = new Set(sessions.map((s) => s.tmuxName));
  for (const key of attemptedPromptHashBySession.keys()) {
    if (!liveNames.has(key)) attemptedPromptHashBySession.delete(key);
  }

  const codexFileBySession = new Map();
  for (const entry of codexRollouts || []) {
    if (entry?.session && entry?.filename && !codexFileBySession.has(entry.session)) {
      codexFileBySession.set(entry.session, entry.filename);
    }
  }

  const renamed = [];

  await Promise.all(
    sessions.map(async (sess) => {
      if (!sess || sess.suspended) return;
      const kind = sess.kind || 'agy';
      if (kind !== 'agy' && kind !== 'codex') return;
      if (inFlightAutoName.has(sess.tmuxName)) return;

      const meta = getMetaFn ? getMetaFn(sess.tmuxName) : null;
      if (!isDefaultWorkerLabel(sess.label, meta)) return;

      let promptText = null;
      if (kind === 'agy') {
        const convId = meta?.agyConversationId || sess.agyConversationId;
        if (!convId) return;
        const transcriptPath = path.join(
          agyBrainDir,
          convId,
          '.system_generated',
          'logs',
          'transcript.jsonl'
        );
        const head = await readHeadText(transcriptPath, 64 * 1024);
        promptText = extractAgyUserPrompt(head);
      } else if (kind === 'codex') {
        const rolloutPath = codexFileBySession.get(sess.tmuxName);
        if (!rolloutPath) return;
        const head = await readHeadText(rolloutPath, 192 * 1024);
        promptText = extractCodexUserPrompt(head);
      }

      if (!promptText) return;

      const hash = crypto.createHash('sha1').update(promptText).digest('hex').slice(0, 12);
      if (attemptedPromptHashBySession.get(sess.tmuxName) === hash) return;
      attemptedPromptHashBySession.set(sess.tmuxName, hash);

      inFlightAutoName.add(sess.tmuxName);
      try {
        const title = await generateTitleFn(promptText);
        if (!title) return;

        // Re-check metadata in case user/MCP renamed while Gemini request was in flight
        const latestMeta = getMetaFn ? getMetaFn(sess.tmuxName) : null;
        if (!isDefaultWorkerLabel(latestMeta?.label || sess.label, latestMeta)) return;

        const updated = await renameFn(sess.tmuxName, title, { concise: true, source: 'auto' });
        const finalLabel = updated?.label || title;
        renamed.push({ tmuxName: sess.tmuxName, label: finalLabel, kind });
        onRenamed?.({ tmuxName: sess.tmuxName, label: finalLabel, kind });
      } catch {
        // ignore transient rename errors
      } finally {
        inFlightAutoName.delete(sess.tmuxName);
      }
    })
  );

  return renamed;
}
