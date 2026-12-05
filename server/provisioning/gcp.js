import fs from 'node:fs';
import path from 'node:path';
import {
  fingerprintSecret,
  parseCliJson,
  redactSecrets,
  runCli as defaultRunCli,
  sanitizeValue,
} from './redact.js';

export const GEMINI_SERVICE = 'generativelanguage.googleapis.com';
export const APIKEYS_SERVICE = 'apikeys.googleapis.com';
export const REQUIRED_SERVICES = [GEMINI_SERVICE, APIKEYS_SERVICE];
export const DEFAULT_VERIFY_MODEL = 'gemini-3.5-flash-lite';
export const DEPRECATED_GEMINI_MODELS = new Set([
  'gemini-2.5-flash',
  'gemini-2.0-flash',
  'gemini-2.0-flash-lite',
  'gemini-1.5-flash',
  'gemini-1.5-pro',
]);

const PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const ENV_VAR_NAME_RE = /^[A-Z][A-Z0-9_]*$/;

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function validateGcpProjectId(projectId) {
  const id = String(projectId || '').trim();
  if (!PROJECT_ID_RE.test(id)) {
    throw new Error(
      `Invalid GCP projectId "${id}". Must be 6-30 lowercase letters, digits, or hyphens, starting with a letter and ending with a letter or digit.`
    );
  }
  return id;
}

function summarizeApiKeyMetadata(keyObj) {
  const targets = (keyObj?.restrictions?.apiTargets || [])
    .map((t) => t?.service)
    .filter(Boolean);
  const strictlyGeminiScoped =
    targets.length === 1 && targets[0] === GEMINI_SERVICE;
  return {
    uid: keyObj?.uid || null,
    name: keyObj?.name || null,
    displayName: keyObj?.displayName || null,
    createTime: keyObj?.createTime || null,
    updateTime: keyObj?.updateTime || null,
    apiTargets: targets,
    strictlyGeminiScoped,
  };
}

async function mapWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length);
  let nextIdx = 0;
  async function worker() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await fn(items[idx], idx);
    }
  }
  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    () => worker()
  );
  await Promise.all(workers);
  return results;
}

/**
 * Fetch billing metadata for a single GCP project.
 */
export async function describeProjectBilling(projectId, deps = {}) {
  const runCli = deps.runCli || defaultRunCli;
  const id = validateGcpProjectId(projectId);
  const { stdout } = await runCli('gcloud', [
    'billing',
    'projects',
    'describe',
    id,
    '--format=json',
  ]);
  const info = parseCliJson(stdout, 'gcloud billing projects describe');
  const billingEnabled = info?.billingEnabled === true;
  const billingAccountName = String(info?.billingAccountName || '');
  return {
    projectId: info?.projectId || id,
    billingEnabled: info?.billingEnabled === false ? false : billingEnabled,
    billingAccountName,
    rawBillingEnabled: info?.billingEnabled,
    freeTierEligible: info?.billingEnabled === false && !billingAccountName,
  };
}

/**
 * Strict --no-billing guardrail: asserts billingEnabled === false and no billingAccountName.
 * Hard-refuses to proceed on billed or indeterminate projects.
 */
export async function assertProjectUnbilled(projectId, deps = {}) {
  const id = validateGcpProjectId(projectId);
  let billing;
  try {
    billing = await describeProjectBilling(id, deps);
  } catch (err) {
    throw new Error(
      `GUARDRAIL BLOCKED (--no-billing): Could not verify billing status for GCP project "${id}" (${err.message}). Refusing to mint a free-tier Gemini key without confirmed billingEnabled === false.`
    );
  }

  if (billing.rawBillingEnabled !== false || billing.billingAccountName) {
    throw new Error(
      `GUARDRAIL BLOCKED (--no-billing): GCP project "${id}" is NOT unbilled (billingEnabled=${String(billing.rawBillingEnabled)}, billingAccountName="${billing.billingAccountName}"). Refusing to mint a free-tier Gemini key on a billed project.`
    );
  }

  return billing;
}

/**
 * List GCP projects (or inspect a single project) along with billingEnabled status.
 */
export async function listGcpProjects(
  { projectId = null, limit = 25, includeKeys = false } = {},
  deps = {}
) {
  const runCli = deps.runCli || defaultRunCli;

  // Check active gcloud account
  let activeAccount = null;
  try {
    const authRes = await runCli('gcloud', [
      'auth',
      'list',
      '--filter=status:ACTIVE',
      '--format=json',
    ]);
    const accounts = parseCliJson(authRes.stdout, 'gcloud auth list');
    activeAccount = Array.isArray(accounts) && accounts[0]?.account ? accounts[0].account : null;
  } catch {
    activeAccount = null;
  }

  if (projectId) {
    const id = validateGcpProjectId(projectId);
    const projRes = await runCli('gcloud', [
      'projects',
      'describe',
      id,
      '--format=json',
    ]);
    const proj = parseCliJson(projRes.stdout, 'gcloud projects describe');
    const billing = await describeProjectBilling(id, deps).catch((err) => ({
      projectId: id,
      billingEnabled: null,
      billingAccountName: '',
      freeTierEligible: false,
      error: err.message,
    }));

    let enabledServices = [];
    try {
      const svcRes = await runCli('gcloud', [
        'services',
        'list',
        '--enabled',
        `--project=${id}`,
        '--format=json',
      ]);
      const svcs = parseCliJson(svcRes.stdout, 'gcloud services list');
      enabledServices = (Array.isArray(svcs) ? svcs : [])
        .map((s) => s?.config?.name || s?.name)
        .filter(Boolean);
    } catch {
      enabledServices = [];
    }

    let apiKeys = [];
    if (enabledServices.some((s) => s.includes(APIKEYS_SERVICE))) {
      try {
        const keysRes = await runCli('gcloud', [
          'services',
          'api-keys',
          'list',
          `--project=${id}`,
          '--format=json',
        ]);
        const keys = parseCliJson(keysRes.stdout, 'gcloud services api-keys list');
        apiKeys = (Array.isArray(keys) ? keys : []).map(summarizeApiKeyMetadata);
      } catch {
        apiKeys = [];
      }
    }

    return sanitizeValue({
      activeAccount,
      project: {
        projectId: proj.projectId,
        name: proj.name,
        projectNumber: proj.projectNumber,
        lifecycleState: proj.lifecycleState,
        createTime: proj.createTime,
        billingEnabled: billing.billingEnabled,
        billingAccountName: billing.billingAccountName,
        freeTierEligible: billing.freeTierEligible,
        geminiApiEnabled: enabledServices.some((s) => s.includes(GEMINI_SERVICE)),
        apiKeysApiEnabled: enabledServices.some((s) => s.includes(APIKEYS_SERVICE)),
        apiKeys,
      },
    });
  }

  const clampedLimit = Math.max(1, Math.min(100, Number(limit) || 25));
  const listRes = await runCli('gcloud', [
    'projects',
    'list',
    `--limit=${clampedLimit}`,
    '--format=json',
  ]);
  const rawProjects = parseCliJson(listRes.stdout, 'gcloud projects list');
  const projectsList = Array.isArray(rawProjects) ? rawProjects : [];

  const enriched = await mapWithConcurrency(projectsList, 5, async (proj) => {
    let billing;
    try {
      billing = await describeProjectBilling(proj.projectId, deps);
    } catch (err) {
      billing = {
        billingEnabled: null,
        billingAccountName: '',
        freeTierEligible: false,
        billingCheckError: err.message,
      };
    }

    let apiKeys;
    if (includeKeys) {
      try {
        const keysRes = await runCli('gcloud', [
          'services',
          'api-keys',
          'list',
          `--project=${proj.projectId}`,
          '--format=json',
        ]);
        const keys = parseCliJson(keysRes.stdout, 'gcloud services api-keys list');
        apiKeys = (Array.isArray(keys) ? keys : []).map(summarizeApiKeyMetadata);
      } catch {
        apiKeys = [];
      }
    }

    return {
      projectId: proj.projectId,
      name: proj.name,
      projectNumber: proj.projectNumber,
      lifecycleState: proj.lifecycleState,
      createTime: proj.createTime,
      billingEnabled: billing.billingEnabled,
      billingAccountName: billing.billingAccountName,
      freeTierEligible: billing.freeTierEligible,
      ...(billing.billingCheckError ? { billingCheckError: billing.billingCheckError } : {}),
      ...(includeKeys ? { apiKeys } : {}),
    };
  });

  return sanitizeValue({
    activeAccount,
    count: enriched.length,
    unbilledCount: enriched.filter((p) => p.freeTierEligible).length,
    projects: enriched,
  });
}

/**
 * Verify a Gemini API key live against a free-tier Flash model using x-goog-api-key header.
 */
export async function verifyGeminiApiKey(
  apiKey,
  {
    model = DEFAULT_VERIFY_MODEL,
    maxAttempts = 3,
    retryDelayMs = 1500,
  } = {},
  deps = {}
) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const sleep = deps.sleep || defaultSleep;

  if (!apiKey || typeof apiKey !== 'string') {
    throw new Error('Cannot verify empty Gemini API key');
  }

  const chosenModel = String(model || DEFAULT_VERIFY_MODEL).trim();
  const deprecatedModelWarning = DEPRECATED_GEMINI_MODELS.has(chosenModel)
    ? `Model "${chosenModel}" is deprecated for new projects; prefer "${DEFAULT_VERIFY_MODEL}".`
    : null;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(chosenModel)}:generateContent`;
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: 'Reply with OK' }] }],
          generationConfig: { maxOutputTokens: 8, temperature: 0 },
        }),
      });

      const rawText = await res.text();
      const safeText = redactSecrets(rawText, [apiKey]);
      let parsed = null;
      try {
        parsed = safeText ? JSON.parse(safeText) : null;
      } catch {
        parsed = null;
      }

      if (res.ok) {
        const sampleText =
          parsed?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || 'OK';
        return {
          ok: true,
          model: chosenModel,
          status: res.status,
          attempts: attempt,
          sampleText: redactSecrets(sampleText, [apiKey]).slice(0, 60),
          ...(deprecatedModelWarning ? { warning: deprecatedModelWarning } : {}),
        };
      }

      const errMsg = parsed?.error?.message || safeText.slice(0, 300) || `HTTP ${res.status}`;
      const retryable =
        res.status === 400 ||
        res.status === 403 ||
        res.status === 429 ||
        res.status >= 500;

      lastError = `Gemini API verification failed on ${chosenModel} (HTTP ${res.status}): ${errMsg}`;
      if (retryable && attempt < maxAttempts) {
        await sleep(retryDelayMs * attempt);
        continue;
      }
      return {
        ok: false,
        model: chosenModel,
        status: res.status,
        attempts: attempt,
        error: redactSecrets(lastError, [apiKey]),
        ...(deprecatedModelWarning ? { warning: deprecatedModelWarning } : {}),
      };
    } catch (err) {
      lastError = redactSecrets(`Gemini API verification network error: ${err.message}`, [apiKey]);
      if (attempt < maxAttempts) {
        await sleep(retryDelayMs * attempt);
        continue;
      }
      return {
        ok: false,
        model: chosenModel,
        status: 0,
        attempts: attempt,
        error: lastError,
        ...(deprecatedModelWarning ? { warning: deprecatedModelWarning } : {}),
      };
    }
  }

  return {
    ok: false,
    model: chosenModel,
    status: 0,
    attempts: maxAttempts,
    error: redactSecrets(lastError || 'Verification failed', [apiKey]),
    ...(deprecatedModelWarning ? { warning: deprecatedModelWarning } : {}),
  };
}

/**
 * Safely write/update a key=value line in a local gitignored env file (mode 0600).
 * Refuses to write into any file tracked by git.
 */
async function writeSecretToLocalEnvFile(filePath, envVarName, secretValue, deps = {}) {
  const runCli = deps.runCli || defaultRunCli;
  const resolved = path.resolve(String(filePath));
  const varName = String(envVarName || 'GEMINI_API_KEY').trim();
  if (!ENV_VAR_NAME_RE.test(varName)) {
    throw new Error(`Invalid envVarName "${varName}". Must match ${ENV_VAR_NAME_RE}`);
  }

  // Refuse if the target file is tracked by git
  const dir = path.dirname(resolved);
  if (fs.existsSync(dir)) {
    try {
      await runCli('git', ['ls-files', '--error-unmatch', resolved], { cwd: dir });
      // Exit 0 means file IS tracked by git -> refuse!
      throw new Error(
        `Refusing to write secret into git-tracked file "${resolved}". Use a gitignored file like .env.local.`
      );
    } catch (err) {
      if (err.message.includes('Refusing to write secret')) {
        throw err;
      }
      // Non-zero exit means not tracked (or not a git repo), which is safe
    }
  }

  fs.mkdirSync(dir, { recursive: true });
  let lines = [];
  if (fs.existsSync(resolved)) {
    lines = fs.readFileSync(resolved, 'utf-8').split(/\r?\n/);
  }

  const keyPrefix = `${varName}=`;
  let replaced = false;
  const updated = lines.map((line) => {
    if (line.startsWith(keyPrefix)) {
      replaced = true;
      return `${varName}=${secretValue}`;
    }
    return line;
  });

  if (!replaced) {
    if (updated.length > 0 && updated[updated.length - 1] !== '') {
      updated.push(`${varName}=${secretValue}`);
    } else if (updated.length > 0) {
      updated[updated.length - 1] = `${varName}=${secretValue}`;
      updated.push('');
    } else {
      updated.push(`${varName}=${secretValue}`, '');
    }
  }

  fs.writeFileSync(resolved, updated.join('\n'), { mode: 0o600 });
  return {
    path: resolved,
    envVarName: varName,
    updated: replaced,
    created: !replaced,
  };
}

/**
 * Internal helper that provisions (or reuses) a strictly unbilled GCP project and
 * Gemini-scoped API key, returning both the in-memory secretKey (for atomic piping to Vercel)
 * and the fully sanitized metadata result.
 *
 * NEVER expose `secretKey` to MCP output or logs.
 */
export async function provisionFreeGeminiKeyInternal(
  {
    projectId,
    projectDisplayName = null,
    createIfMissing = false,
    keyDisplayName = 'KLI Free Gemini Key',
    reuseExistingKey = false,
    verify = true,
    verifyModel = DEFAULT_VERIFY_MODEL,
    writeEnvFile = null,
    envVarName = 'GEMINI_API_KEY',
  } = {},
  deps = {}
) {
  const runCli = deps.runCli || defaultRunCli;
  const id = validateGcpProjectId(projectId);

  // 1. Check whether the project already exists
  let projectExists = false;
  let projectCreated = false;
  try {
    await runCli('gcloud', ['projects', 'describe', id, '--format=json']);
    projectExists = true;
  } catch {
    projectExists = false;
  }

  if (!projectExists) {
    if (!createIfMissing) {
      throw new Error(
        `GCP project "${id}" does not exist. Pass createIfMissing: true to create a new unbilled project, or inspect existing projects with kli_gcp_list_projects.`
      );
    }
    const createArgs = ['projects', 'create', id, '--format=json'];
    if (projectDisplayName) {
      createArgs.push(`--name=${String(projectDisplayName).trim()}`);
    }
    await runCli('gcloud', createArgs);
    projectCreated = true;
  }

  // 2. STRICT --no-billing GUARDRAIL: assert billingEnabled === false BEFORE any API/key changes
  const billing = await assertProjectUnbilled(id, deps);

  // 3. Enable required services (generativelanguage + apikeys)
  await runCli('gcloud', [
    'services',
    'enable',
    GEMINI_SERVICE,
    APIKEYS_SERVICE,
    `--project=${id}`,
    '--format=json',
  ]);

  // 4. Create or reuse an API key restricted strictly to generativelanguage.googleapis.com
  let keyMeta = null;
  let secretKey = null;
  let keyReused = false;

  if (reuseExistingKey) {
    const keysRes = await runCli('gcloud', [
      'services',
      'api-keys',
      'list',
      `--project=${id}`,
      '--format=json',
    ]);
    const keys = parseCliJson(keysRes.stdout, 'gcloud services api-keys list');
    const candidates = (Array.isArray(keys) ? keys : [])
      .map((k) => ({ raw: k, meta: summarizeApiKeyMetadata(k) }))
      .filter((item) => item.meta.strictlyGeminiScoped);

    const matched =
      (keyDisplayName
        ? candidates.find((c) => c.meta.displayName === keyDisplayName)
        : null) || candidates[0];

    if (matched) {
      const keyStrRes = await runCli('gcloud', [
        'services',
        'api-keys',
        'get-key-string',
        matched.meta.name,
        `--project=${id}`,
        '--format=json',
      ]);
      const parsedStr = parseCliJson(keyStrRes.stdout, 'gcloud services api-keys get-key-string');
      if (parsedStr?.keyString) {
        secretKey = String(parsedStr.keyString);
        keyMeta = matched.meta;
        keyReused = true;
      }
    }
  }

  if (!secretKey) {
    const createKeyRes = await runCli('gcloud', [
      'services',
      'api-keys',
      'create',
      `--project=${id}`,
      `--display-name=${String(keyDisplayName || 'KLI Free Gemini Key').trim()}`,
      `--api-target=service=${GEMINI_SERVICE}`,
      '--format=json',
    ]);
    const op = parseCliJson(createKeyRes.stdout, 'gcloud services api-keys create');
    const createdObj = op?.response || op;
    keyMeta = summarizeApiKeyMetadata(createdObj);

    if (createdObj?.keyString) {
      secretKey = String(createdObj.keyString);
    } else if (keyMeta?.name) {
      const keyStrRes = await runCli('gcloud', [
        'services',
        'api-keys',
        'get-key-string',
        keyMeta.name,
        `--project=${id}`,
        '--format=json',
      ]);
      const parsedStr = parseCliJson(keyStrRes.stdout, 'gcloud services api-keys get-key-string');
      secretKey = parsedStr?.keyString ? String(parsedStr.keyString) : null;
    }

    if (!secretKey) {
      throw new Error(
        `API key was created in project "${id}" (uid=${keyMeta?.uid || 'unknown'}), but keyString could not be retrieved.`
      );
    }

    if (!keyMeta.strictlyGeminiScoped) {
      throw new Error(
        `GUARDRAIL BLOCKED: Created API key "${keyMeta.uid}" is not strictly restricted to ${GEMINI_SERVICE} (targets=${JSON.stringify(keyMeta.apiTargets)}).`
      );
    }
  }

  // 5. Verify key live against free-tier Gemini Flash model
  let verification = null;
  if (verify !== false) {
    verification = await verifyGeminiApiKey(
      secretKey,
      { model: verifyModel || DEFAULT_VERIFY_MODEL },
      deps
    );
    if (!verification.ok) {
      throw new Error(
        redactSecrets(
          `Provisioned Gemini API key (uid=${keyMeta.uid}, fingerprint=${fingerprintSecret(secretKey)}) failed live verification: ${verification.error}`,
          [secretKey]
        )
      );
    }
  }

  // 6. Optional safe write to local gitignored .env file
  let localEnvFile = null;
  if (writeEnvFile) {
    localEnvFile = await writeSecretToLocalEnvFile(
      writeEnvFile,
      envVarName,
      secretKey,
      deps
    );
  }

  const sanitizedResult = sanitizeValue(
    {
      ok: true,
      projectId: id,
      projectCreated,
      billingEnabled: billing.billingEnabled,
      freeTierGuardrailPassed: true,
      enabledServices: REQUIRED_SERVICES,
      key: {
        uid: keyMeta.uid,
        name: keyMeta.name,
        displayName: keyMeta.displayName,
        reused: keyReused,
        apiTargets: keyMeta.apiTargets,
        strictlyGeminiScoped: keyMeta.strictlyGeminiScoped,
        fingerprint: fingerprintSecret(secretKey),
      },
      verification,
      ...(localEnvFile ? { localEnvFile } : {}),
    },
    [secretKey]
  );

  return { secretKey, result: sanitizedResult };
}

/**
 * Public MCP-safe wrapper: provisions a free-tier Gemini key and NEVER returns the raw key string.
 */
export async function provisionFreeGeminiKey(options = {}, deps = {}) {
  const { result } = await provisionFreeGeminiKeyInternal(options, deps);
  return result;
}
