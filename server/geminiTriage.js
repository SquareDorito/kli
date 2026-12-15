import fs from 'node:fs';
import path from 'node:path';

const INTERACTIONS_BASE_URL =
  process.env.GEMINI_API_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta';

export const DEFAULT_TRIAGE_MODEL = process.env.KLI_TRIAGE_MODEL || 'gemini-3.5-flash-lite';

function readEnvFileKey(filePath, keyName) {
  try {
    if (!fs.existsSync(filePath)) return '';
    const content = fs.readFileSync(filePath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const k = line.slice(0, eq).trim();
      if (k !== keyName) continue;
      let val = line.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (val) return val;
    }
  } catch {
    // ignore unreadable env file
  }
  return '';
}

export function getGeminiApiKey() {
  const fromEnv = String(process.env.GEMINI_API_KEY || '').trim();
  if (fromEnv) return fromEnv;
  const cwd = process.cwd();
  return (
    readEnvFileKey(path.join(cwd, '.env.local'), 'GEMINI_API_KEY') ||
    readEnvFileKey(path.join(cwd, '.env'), 'GEMINI_API_KEY') ||
    ''
  );
}

export function isGeminiTriageConfigured() {
  return Boolean(getGeminiApiKey());
}

/**
 * Extracts plain text from either a Gemini Interactions API response (`outputs`)
 * or a generateContent response (`candidates`).
 */
export function extractResponseText(payload) {
  if (!payload || typeof payload !== 'object') return '';

  if (Array.isArray(payload.outputs)) {
    const parts = payload.outputs
      .filter((o) => o && typeof o.text === 'string' && o.text.trim())
      .map((o) => o.text.trim());
    if (parts.length > 0) return parts.join('\n').trim();
  }

  if (typeof payload.output_text === 'string' && payload.output_text.trim()) {
    return payload.output_text.trim();
  }

  const candText = payload?.candidates?.[0]?.content?.parts
    ?.filter((p) => p && typeof p.text === 'string')
    ?.map((p) => p.text)
    ?.join('\n')
    ?.trim();
  return candText || '';
}

/**
 * Parses a JSON triage object from model output, tolerating fenced markdown code blocks.
 */
export function parseTriageJson(rawText) {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  if (!cleaned) {
    throw new Error('Empty triage response from Gemini API');
  }

  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  const jsonSlice = start !== -1 && end > start ? cleaned.slice(start, end + 1) : cleaned;
  const parsed = JSON.parse(jsonSlice);

  const severityRaw = String(parsed.severity || 'medium').toLowerCase();
  const severity = ['low', 'medium', 'high'].includes(severityRaw) ? severityRaw : 'medium';

  return {
    summary: String(parsed.summary || '').trim().slice(0, 300),
    likelyFile: parsed.likelyFile ? String(parsed.likelyFile).trim().slice(0, 200) : null,
    severity,
    suggestedFix: String(parsed.suggestedFix || '').trim().slice(0, 400),
  };
}

/**
 * Runs stateless dev-server error triage via the Gemini Interactions API.
 * Never persists server-side state (`store: false`) so it stays fast and cheap.
 */
export async function triageDevError(entry, options = {}) {
  const apiKey = options.apiKey ?? getGeminiApiKey();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured for KLI log triage.');
  }

  const model = options.model || DEFAULT_TRIAGE_MODEL;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 12_000;

  const prompt = [
    'Triage this local dev-server error for a coding agent. Respond ONLY with a compact JSON object matching:',
    '{"summary":"1-sentence root cause","likelyFile":"file:line or null","severity":"low|medium|high","suggestedFix":"1-2 sentence actionable fix"}',
    '',
    `Server: ${entry.serverLabel || entry.serverTmuxName || 'dev server'}`,
    `Project path: ${entry.projectPath || 'unknown'}`,
    `Headline: ${entry.headline || ''}`,
    'Log snippet:',
    String(entry.snippet || '').slice(0, 1800),
  ].join('\n');

  const url = `${INTERACTIONS_BASE_URL.replace(/\/+$/, '')}/interactions`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      model,
      input: prompt,
      store: false,
      response_mime_type: 'application/json',
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const bodyText = await res.text();
  if (!res.ok) {
    throw new Error(`Gemini Interactions API failed (${res.status}): ${bodyText.slice(0, 240)}`);
  }

  let payload;
  try {
    payload = JSON.parse(bodyText);
  } catch {
    throw new Error('Gemini Interactions API returned non-JSON body');
  }

  const rawText = extractResponseText(payload);
  const parsed = parseTriageJson(rawText);

  return {
    ...parsed,
    model,
    interactionId: payload.id || null,
    triagedAt: Date.now(),
  };
}
