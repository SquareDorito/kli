import fs from 'node:fs';
import path from 'node:path';
import {
  fingerprintSecret,
  parseCliJson,
  redactSecrets,
  runCli as defaultRunCli,
  sanitizeValue,
} from './redact.js';
import { provisionFreeGeminiKeyInternal } from './gcp.js';

const ENV_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const VALID_ENVIRONMENTS = new Set(['production', 'preview', 'development']);

export function normalizeEnvironments(environments) {
  const raw = Array.isArray(environments)
    ? environments
    : typeof environments === 'string'
      ? environments.split(',')
      : ['production', 'preview'];
  const cleaned = [...new Set(raw.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean))];
  if (cleaned.length === 0) {
    throw new Error('At least one Vercel environment (production, preview, development) is required.');
  }
  for (const env of cleaned) {
    if (!VALID_ENVIRONMENTS.has(env)) {
      throw new Error(
        `Invalid Vercel environment "${env}". Allowed values: production, preview, development.`
      );
    }
  }
  return cleaned;
}

export function resolveVercelTarget({ project = null, projectPath = null } = {}) {
  const targetProject = project ? String(project).trim() : null;
  let cwd = undefined;
  let linkedMeta = null;

  if (projectPath) {
    const resolved = path.resolve(String(projectPath));
    if (!fs.existsSync(resolved)) {
      throw new Error(`projectPath does not exist: ${resolved}`);
    }
    cwd = resolved;
    const linkFile = path.join(resolved, '.vercel', 'project.json');
    if (fs.existsSync(linkFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(linkFile, 'utf-8'));
        linkedMeta = {
          projectId: parsed.projectId || null,
          orgId: parsed.orgId || null,
          projectName: parsed.projectName || null,
        };
      } catch {
        linkedMeta = null;
      }
    }
  }

  return {
    project: targetProject,
    cwd,
    linkedMeta,
  };
}

function readEnvValueFromFile(filePath, keyName) {
  const resolved = path.resolve(String(filePath));
  if (!fs.existsSync(resolved)) {
    throw new Error(`Env file does not exist: ${resolved}`);
  }
  const content = fs.readFileSync(resolved, 'utf-8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const k = line.slice(0, eqIdx).trim();
    if (k !== keyName) continue;
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!val) {
      throw new Error(`Key "${keyName}" in ${resolved} is empty.`);
    }
    return val;
  }
  throw new Error(`Key "${keyName}" was not found in ${resolved}.`);
}

function stripEnvSecretFields(envItem) {
  // Explicitly allowlist ONLY non-secret metadata fields. Never return `value` or `decryptedValue`.
  return {
    id: envItem?.id || null,
    key: envItem?.key || envItem?.name || null,
    type: envItem?.type || null,
    visibility: envItem?.visibility || null,
    target: Array.isArray(envItem?.target) ? envItem.target : envItem?.target ? [envItem.target] : [],
    gitBranch: envItem?.gitBranch || null,
    configurationId: envItem?.configurationId || null,
    createdAt: envItem?.createdAt || null,
    updatedAt: envItem?.updatedAt || null,
  };
}

function summarizeDeployment(d) {
  return {
    id: d?.id || d?.uid || null,
    url: d?.url ? (String(d.url).startsWith('http') ? d.url : `https://${d.url}`) : null,
    name: d?.name || null,
    state: d?.state || d?.readyState || null,
    target: d?.target || 'preview',
    createdAt: d?.createdAt || null,
    ready: d?.ready || null,
    gitBranch: d?.meta?.githubCommitRef || d?.meta?.gitlabCommitRef || d?.meta?.bitbucketCommitRef || null,
    gitCommitSha: d?.meta?.githubCommitSha
      ? String(d.meta.githubCommitSha).slice(0, 7)
      : null,
    gitCommitMessage: d?.meta?.githubCommitMessage
      ? String(d.meta.githubCommitMessage).split('\n')[0].slice(0, 120)
      : null,
  };
}

/**
 * Inspect Vercel projects, env var names (NEVER secret values), and recent deployment status.
 */
export async function getVercelStatus(
  {
    project = null,
    projectPath = null,
    environment = null,
    deploymentsLimit = 5,
    listProjects = false,
  } = {},
  deps = {}
) {
  const runCli = deps.runCli || defaultRunCli;

  if (listProjects) {
    const res = await runCli('vercel', ['projects', 'ls', '--json']);
    const parsed = parseCliJson(res.stdout, 'vercel projects ls');
    const projects = (Array.isArray(parsed) ? parsed : parsed?.projects || []).map((p) => ({
      id: p.id || null,
      name: p.name || null,
      latestProductionUrl: p.latestProductionUrl || null,
      updatedAt: p.updatedAt || null,
      nodeVersion: p.nodeVersion || null,
      paused: Boolean(p.paused),
    }));
    return sanitizeValue({
      contextName: parsed?.contextName || null,
      count: projects.length,
      projects,
    });
  }

  const target = resolveVercelTarget({ project, projectPath });
  const envArgs = ['env', 'list', '--json'];
  if (target.project) envArgs.push('--project', target.project);
  if (environment) {
    const [validEnv] = normalizeEnvironments([environment]);
    envArgs.push('--environment', validEnv);
  }

  const clampedLimit = Math.max(1, Math.min(20, Number(deploymentsLimit) || 5));
  const lsArgs = ['ls'];
  if (target.project) lsArgs.push(target.project);
  lsArgs.push('--json', '--limit', String(clampedLimit));
  if (environment) {
    const [validEnv] = normalizeEnvironments([environment]);
    lsArgs.push('--environment', validEnv);
  }

  const [envRes, lsRes] = await Promise.all([
    runCli('vercel', envArgs, { cwd: target.cwd }),
    runCli('vercel', lsArgs, { cwd: target.cwd }).catch((err) => ({
      stdout: JSON.stringify({ deployments: [], error: err.message }),
    })),
  ]);

  const envParsed = parseCliJson(envRes.stdout, 'vercel env list');
  const rawEnvs = Array.isArray(envParsed)
    ? envParsed
    : envParsed?.envs || envParsed?.env || envParsed?.variables || [];
  const envs = rawEnvs.map(stripEnvSecretFields);

  let deployments = [];
  let contextName = null;
  let deploymentsError = null;
  try {
    const lsParsed = parseCliJson(lsRes.stdout, 'vercel ls');
    contextName = lsParsed?.contextName || null;
    if (lsParsed?.error) {
      deploymentsError = lsParsed.error;
    }
    const rawDeps = Array.isArray(lsParsed)
      ? lsParsed
      : lsParsed?.deployments || [];
    deployments = rawDeps.map(summarizeDeployment);
  } catch (err) {
    deploymentsError = err.message;
  }

  return sanitizeValue({
    contextName,
    project: target.project || target.linkedMeta?.projectName || target.linkedMeta?.projectId || null,
    linkedProject: target.linkedMeta,
    envCount: envs.length,
    envVarNames: [...new Set(envs.map((e) => e.key).filter(Boolean))],
    envs,
    deployments,
    ...(deploymentsError ? { deploymentsError } : {}),
  });
}

/**
 * Trigger a Vercel redeploy of the latest deployment for a project/environment.
 */
export async function redeployLatestVercel(
  {
    project = null,
    projectPath = null,
    environment = 'production',
    wait = false,
  } = {},
  deps = {}
) {
  const runCli = deps.runCli || defaultRunCli;
  const target = resolveVercelTarget({ project, projectPath });
  const [validEnv] = normalizeEnvironments([environment || 'production']);

  const lsArgs = ['ls'];
  if (target.project) lsArgs.push(target.project);
  lsArgs.push('--json', '--limit', '5', '--environment', validEnv);

  const lsRes = await runCli('vercel', lsArgs, { cwd: target.cwd });
  const lsParsed = parseCliJson(lsRes.stdout, 'vercel ls');
  const rawDeps = Array.isArray(lsParsed) ? lsParsed : lsParsed?.deployments || [];
  const latest = rawDeps[0];
  if (!latest) {
    throw new Error(
      `No existing "${validEnv}" deployment found to redeploy for project "${target.project || target.linkedMeta?.projectName || 'linked'}".`
    );
  }

  const deploymentRef = latest.url || latest.id || latest.uid;
  const redeployArgs = ['redeploy', deploymentRef, '--environment', validEnv, '--json'];
  if (!wait) redeployArgs.push('--no-wait');

  const redeployRes = await runCli('vercel', redeployArgs, { cwd: target.cwd });
  let parsed = null;
  try {
    parsed = parseCliJson(redeployRes.stdout, 'vercel redeploy');
  } catch {
    parsed = { raw: redeployRes.stdout.trim() };
  }

  const newUrl = parsed?.url
    ? String(parsed.url).startsWith('http')
      ? parsed.url
      : `https://${parsed.url}`
    : null;

  return sanitizeValue({
    triggered: true,
    environment: validEnv,
    sourceDeploymentId: latest.id || latest.uid || null,
    sourceUrl: latest.url
      ? String(latest.url).startsWith('http')
        ? latest.url
        : `https://${latest.url}`
      : null,
    deploymentId: parsed?.id || null,
    deploymentUrl: newUrl,
    state: parsed?.status || parsed?.readyState || (wait ? 'READY' : 'QUEUED'),
    waited: Boolean(wait),
  });
}

/**
 * Set or rotate a Vercel environment variable by piping its value over stdin (never argv),
 * with optional automatic redeploy. Never returns the secret value.
 */
export async function setVercelEnv(
  {
    name,
    value = null,
    valueFromEnvFile = null,
    valueFromEnvKey = null,
    environments = ['production', 'preview'],
    project = null,
    projectPath = null,
    sensitive = true,
    gitBranch = null,
    redeploy = false,
    redeployEnvironment = 'production',
    waitForRedeploy = false,
  } = {},
  deps = {}
) {
  const runCli = deps.runCli || defaultRunCli;
  const varName = String(name || '').trim();
  if (!ENV_VAR_NAME_RE.test(varName)) {
    throw new Error(`Invalid environment variable name "${varName}".`);
  }

  const envList = normalizeEnvironments(environments);
  const target = resolveVercelTarget({ project, projectPath });

  let secretValue = value;
  if (secretValue === null || secretValue === undefined || secretValue === '') {
    if (valueFromEnvFile) {
      secretValue = readEnvValueFromFile(valueFromEnvFile, valueFromEnvKey || varName);
    } else {
      throw new Error(
        `Either "value" or "valueFromEnvFile" must be provided to set Vercel env var "${varName}".`
      );
    }
  }
  secretValue = String(secretValue);

  // Vercel does not allow --sensitive on the `development` environment.
  // If the caller requested sensitive=true and included `development`, apply sensitive
  // to production/preview and non-sensitive to development cleanly.
  const batches = [];
  if (sensitive !== false && envList.includes('development')) {
    const sensEnvs = envList.filter((e) => e !== 'development');
    if (sensEnvs.length > 0) {
      batches.push({ envs: sensEnvs, sensitive: true });
    }
    batches.push({ envs: ['development'], sensitive: false });
  } else {
    batches.push({ envs: envList, sensitive: sensitive !== false });
  }

  const appliedBatches = [];
  for (const batch of batches) {
    const args = [
      'env',
      'add',
      varName,
      '--environment',
      batch.envs.join(','),
      '--force',
      '--yes',
      batch.sensitive ? '--sensitive' : '--no-sensitive',
      '--json',
    ];
    if (target.project) args.push('--project', target.project);
    if (gitBranch && batch.envs.includes('preview')) {
      args.push('--git-branch', String(gitBranch).trim());
    }

    await runCli('vercel', args, {
      cwd: target.cwd,
      stdinData: secretValue,
      knownSecrets: [secretValue],
    });

    appliedBatches.push({
      environments: batch.envs,
      sensitive: batch.sensitive,
    });
  }

  let redeployResult = null;
  if (redeploy) {
    redeployResult = await redeployLatestVercel(
      {
        project: target.project,
        projectPath,
        environment: redeployEnvironment || 'production',
        wait: Boolean(waitForRedeploy),
      },
      deps
    );
  }

  return sanitizeValue(
    {
      ok: true,
      name: varName,
      project: target.project || target.linkedMeta?.projectName || target.linkedMeta?.projectId || null,
      environments: envList,
      batches: appliedBatches,
      fingerprint: fingerprintSecret(secretValue),
      ...(redeployResult ? { redeploy: redeployResult } : {}),
    },
    [secretValue]
  );
}

/**
 * Atomic end-to-end bridge:
 *   1. Provision/reuse strictly unbilled GCP project (`billingEnabled === false`)
 *   2. Enable generativelanguage.googleapis.com + apikeys.googleapis.com
 *   3. Create/reuse API key strictly restricted to generativelanguage.googleapis.com
 *   4. Verify key live against free-tier Gemini Flash model
 *   5. Pipe key in-memory directly into Vercel env var over stdin (never enters LLM context)
 *   6. Optionally redeploy Vercel project
 */
export async function provisionGeminiToVercel(
  {
    // GCP options
    projectId,
    projectDisplayName = null,
    createIfMissing = false,
    keyDisplayName = 'KLI Free Gemini Key',
    reuseExistingKey = false,
    verify = true,
    verifyModel = undefined,
    writeEnvFile = null,
    // Vercel options
    envVarName = 'GEMINI_API_KEY',
    vercelProject = null,
    projectPath = null,
    environments = ['production', 'preview'],
    sensitive = true,
    gitBranch = null,
    redeploy = false,
    redeployEnvironment = 'production',
    waitForRedeploy = false,
  } = {},
  deps = {}
) {
  const { secretKey, result: gcpResult } = await provisionFreeGeminiKeyInternal(
    {
      projectId,
      projectDisplayName,
      createIfMissing,
      keyDisplayName,
      reuseExistingKey,
      verify,
      verifyModel,
      writeEnvFile,
      envVarName,
    },
    deps
  );

  try {
    const vercelResult = await setVercelEnv(
      {
        name: envVarName,
        value: secretKey,
        environments,
        project: vercelProject,
        projectPath,
        sensitive,
        gitBranch,
        redeploy,
        redeployEnvironment,
        waitForRedeploy,
      },
      deps
    );

    return sanitizeValue(
      {
        ok: true,
        envVarName,
        secretNeverExposedToLlm: true,
        gcp: gcpResult,
        vercel: vercelResult,
      },
      [secretKey]
    );
  } catch (err) {
    throw new Error(
      redactSecrets(
        `GCP free-tier Gemini key provisioned & verified (project=${gcpResult.projectId}, keyUid=${gcpResult.key?.uid}), but Vercel sync failed: ${err.message}`,
        [secretKey]
      )
    );
  }
}
