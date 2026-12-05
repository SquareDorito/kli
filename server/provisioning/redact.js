import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const SECRET_PATTERNS = [
  /AIza[0-9A-Za-z_-]{20,}/g,
  /([?&]key=)[^&\s"']+/gi,
  /(x-goog-api-key["']?\s*[:=]\s*["']?)[^\s"',}]+/gi,
  /(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi,
];

/**
 * Scrub any known secret values and well-known API key / bearer patterns from text.
 */
export function redactSecrets(text, knownSecrets = []) {
  if (text == null) return '';
  let out = String(text);
  for (const secret of knownSecrets) {
    if (typeof secret === 'string' && secret.length >= 6) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (match, prefix) => (prefix ? `${prefix}[REDACTED]` : '[REDACTED]'));
  }
  return out;
}

/**
 * Return a non-reversible fingerprint (short SHA-256 prefix) for audit/rotation tracking.
 */
export function fingerprintSecret(secret) {
  if (!secret || typeof secret !== 'string') return null;
  const digest = crypto.createHash('sha256').update(secret).digest('hex');
  return `sha256:${digest.slice(0, 12)}`;
}

/**
 * Recursively sanitize an object/array/string so no known secrets or API key patterns can leak.
 */
export function sanitizeValue(value, knownSecrets = []) {
  if (typeof value === 'string') {
    return redactSecrets(value, knownSecrets);
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, knownSecrets));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === 'keyString' || k === 'apiKey' || k === 'decryptedValue') {
        continue;
      }
      out[k] = sanitizeValue(v, knownSecrets);
    }
    return out;
  }
  return value;
}

/**
 * Execute a CLI binary safely using spawn (no shell interpolation), supporting stdin piping
 * for secrets so sensitive values never appear in argv / `ps`.
 */
export function runCli(
  command,
  args = [],
  {
    cwd,
    env,
    stdinData = null,
    timeoutMs = 120_000,
    knownSecrets = [],
  } = {}
) {
  return new Promise((resolve, reject) => {
    const secrets = [...knownSecrets];
    if (typeof stdinData === 'string' && stdinData.length >= 6) {
      secrets.push(stdinData.trim());
    }

    const child = spawn(command, args, {
      cwd,
      env: env ? { ...process.env, ...env } : process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      reject(
        new Error(
          `${command} ${args.slice(0, 3).join(' ')} timed out after ${Math.round(timeoutMs / 1000)}s`
        )
      );
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf-8');
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf-8');
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(redactSecrets(`Failed to execute ${command}: ${err.message}`, secrets)));
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        const detail = redactSecrets((stderr || stdout || `exit code ${code}`).trim(), secrets);
        const err = new Error(`${command} failed (exit ${code}): ${detail}`);
        err.code = code;
        err.stdout = redactSecrets(stdout, secrets);
        err.stderr = redactSecrets(stderr, secrets);
        reject(err);
        return;
      }
      resolve({ stdout, stderr });
    });

    if (stdinData !== null && stdinData !== undefined) {
      child.stdin.write(String(stdinData));
    }
    child.stdin.end();
  });
}

/**
 * Parse JSON from CLI stdout, gracefully handling leading/trailing CLI warning lines.
 */
export function parseCliJson(stdout, contextLabel = 'CLI') {
  const trimmed = String(stdout || '').trim();
  if (!trimmed) {
    throw new Error(`${contextLabel} returned empty output where JSON was expected`);
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    // Some CLIs print a banner line before JSON; try extracting the first JSON object/array.
    const firstObj = trimmed.indexOf('{');
    const firstArr = trimmed.indexOf('[');
    let start = -1;
    if (firstObj !== -1 && firstArr !== -1) start = Math.min(firstObj, firstArr);
    else start = Math.max(firstObj, firstArr);
    if (start >= 0) {
      const candidate = trimmed.slice(start);
      try {
        return JSON.parse(candidate);
      } catch {
        // fall through
      }
    }
    throw new Error(`${contextLabel} did not return valid JSON`);
  }
}
