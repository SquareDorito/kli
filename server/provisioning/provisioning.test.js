import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  fingerprintSecret,
  redactSecrets,
  sanitizeValue,
} from './redact.js';
import {
  DEFAULT_VERIFY_MODEL,
  GEMINI_SERVICE,
  assertProjectUnbilled,
  provisionFreeGeminiKey,
  verifyGeminiApiKey,
} from './gcp.js';
import {
  getVercelStatus,
  provisionGeminiToVercel,
  setVercelEnv,
} from './vercel.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..', '..');
const FAKE_GEMINI_KEY = 'AIzaSyFakeSecretKeyValueDoNotLeak1234567890';

test('redactSecrets scrubs Google API keys, Bearer tokens, and known secrets', () => {
  const input = `Error calling ?key=${FAKE_GEMINI_KEY} with Bearer supersecrettoken12345678 and raw ${FAKE_GEMINI_KEY}`;
  const out = redactSecrets(input, [FAKE_GEMINI_KEY]);
  assert.equal(out.includes(FAKE_GEMINI_KEY), false);
  assert.equal(out.includes('supersecrettoken12345678'), false);
  assert.match(out, /\[REDACTED\]/);
});

test('sanitizeValue drops keyString/apiKey/decryptedValue and scrubs nested strings', () => {
  const sanitized = sanitizeValue(
    {
      ok: true,
      keyString: FAKE_GEMINI_KEY,
      apiKey: FAKE_GEMINI_KEY,
      decryptedValue: 'top-secret',
      nested: { msg: `leaked ${FAKE_GEMINI_KEY}` },
    },
    [FAKE_GEMINI_KEY]
  );
  assert.equal('keyString' in sanitized, false);
  assert.equal('apiKey' in sanitized, false);
  assert.equal('decryptedValue' in sanitized, false);
  assert.equal(JSON.stringify(sanitized).includes(FAKE_GEMINI_KEY), false);
  assert.match(fingerprintSecret(FAKE_GEMINI_KEY), /^sha256:[0-9a-f]{12}$/);
});

test('assertProjectUnbilled enforces strict --no-billing guardrail', async () => {
  // Billed project -> MUST reject
  await assert.rejects(
    () =>
      assertProjectUnbilled('my-billed-proj', {
        runCli: async () => ({
          stdout: JSON.stringify({
            projectId: 'my-billed-proj',
            billingEnabled: true,
            billingAccountName: 'billingAccounts/012345-6789AB-CDEF01',
          }),
          stderr: '',
        }),
      }),
    /GUARDRAIL BLOCKED \(--no-billing\)/
  );

  // billingAccountName present even if billingEnabled=false -> MUST reject
  await assert.rejects(
    () =>
      assertProjectUnbilled('my-linked-proj', {
        runCli: async () => ({
          stdout: JSON.stringify({
            projectId: 'my-linked-proj',
            billingEnabled: false,
            billingAccountName: 'billingAccounts/012345-6789AB-CDEF01',
          }),
          stderr: '',
        }),
      }),
    /GUARDRAIL BLOCKED \(--no-billing\)/
  );

  // Unbilled project -> MUST pass
  const res = await assertProjectUnbilled('my-free-proj', {
    runCli: async () => ({
      stdout: JSON.stringify({
        projectId: 'my-free-proj',
        billingEnabled: false,
        billingAccountName: '',
      }),
      stderr: '',
    }),
  });
  assert.equal(res.billingEnabled, false);
  assert.equal(res.freeTierEligible, true);
});

test('provisionFreeGeminiKey provisions unbilled project, verifies key, and never leaks secret', async () => {
  const calls = [];
  let projectCreated = false;

  const mockRunCli = async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === 'gcloud' && args[0] === 'projects' && args[1] === 'describe') {
      if (!projectCreated) throw new Error('NOT_FOUND');
      return { stdout: JSON.stringify({ projectId: 'free-demo-123' }), stderr: '' };
    }
    if (cmd === 'gcloud' && args[0] === 'projects' && args[1] === 'create') {
      projectCreated = true;
      return { stdout: JSON.stringify({ projectId: 'free-demo-123' }), stderr: '' };
    }
    if (cmd === 'gcloud' && args[0] === 'billing') {
      return {
        stdout: JSON.stringify({
          projectId: 'free-demo-123',
          billingEnabled: false,
          billingAccountName: '',
        }),
        stderr: '',
      };
    }
    if (cmd === 'gcloud' && args[0] === 'services' && args[1] === 'enable') {
      return { stdout: JSON.stringify({ done: true }), stderr: '' };
    }
    if (cmd === 'gcloud' && args[0] === 'services' && args[1] === 'api-keys' && args[2] === 'create') {
      assert.ok(args.includes(`--api-target=service=${GEMINI_SERVICE}`));
      return {
        stdout: JSON.stringify({
          response: {
            uid: 'key-uid-123',
            name: 'projects/123/locations/global/keys/key-uid-123',
            displayName: 'Demo Free Key',
            keyString: FAKE_GEMINI_KEY,
            restrictions: {
              apiTargets: [{ service: GEMINI_SERVICE }],
            },
          },
        }),
        stderr: '',
      };
    }
    throw new Error(`Unexpected CLI call: ${cmd} ${args.join(' ')}`);
  };

  let fetchedUrl = null;
  let fetchedHeaders = null;
  const mockFetch = async (url, init) => {
    fetchedUrl = url;
    fetchedHeaders = init.headers;
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'OK' }] } }],
        }),
    };
  };

  const result = await provisionFreeGeminiKey(
    {
      projectId: 'free-demo-123',
      createIfMissing: true,
      keyDisplayName: 'Demo Free Key',
    },
    { runCli: mockRunCli, fetchImpl: mockFetch, sleep: async () => {} }
  );

  assert.equal(result.ok, true);
  assert.equal(result.projectCreated, true);
  assert.equal(result.billingEnabled, false);
  assert.equal(result.freeTierGuardrailPassed, true);
  assert.equal(result.key.strictlyGeminiScoped, true);
  assert.equal(result.verification.ok, true);
  assert.equal(result.verification.model, DEFAULT_VERIFY_MODEL);

  // Key must be sent in header, NEVER in URL query string
  assert.equal(fetchedUrl.includes(FAKE_GEMINI_KEY), false);
  assert.equal(fetchedHeaders['x-goog-api-key'], FAKE_GEMINI_KEY);

  // Raw secret must NEVER appear anywhere in returned metadata
  assert.equal(JSON.stringify(result).includes(FAKE_GEMINI_KEY), false);
});

test('verifyGeminiApiKey warns when deprecated gemini-2.5-flash is requested', async () => {
  const res = await verifyGeminiApiKey(
    FAKE_GEMINI_KEY,
    { model: 'gemini-2.5-flash', maxAttempts: 1 },
    {
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }),
      }),
    }
  );
  assert.equal(res.ok, true);
  assert.match(res.warning, /deprecated/i);
});

test('getVercelStatus strips env var secret values and summarizes deployments', async () => {
  const mockRunCli = async (cmd, args) => {
    assert.equal(cmd, 'vercel');
    if (args[0] === 'env' && args[1] === 'list') {
      return {
        stdout: JSON.stringify({
          envs: [
            {
              id: 'env_1',
              key: 'GEMINI_API_KEY',
              value: FAKE_GEMINI_KEY,
              decryptedValue: FAKE_GEMINI_KEY,
              type: 'sensitive',
              visibility: 'secret',
              target: ['production', 'preview'],
            },
          ],
        }),
        stderr: '',
      };
    }
    if (args[0] === 'ls') {
      return {
        stdout: JSON.stringify({
          contextName: 'demo-team',
          deployments: [
            {
              id: 'dpl_1',
              url: 'demo-app.vercel.app',
              name: 'demo-app',
              state: 'READY',
              target: 'production',
              meta: { githubCommitRef: 'main', githubCommitSha: 'abcdef123456' },
            },
          ],
        }),
        stderr: '',
      };
    }
    throw new Error(`Unexpected vercel call: ${args.join(' ')}`);
  };

  const status = await getVercelStatus({ project: 'demo-app' }, { runCli: mockRunCli });
  assert.deepEqual(status.envVarNames, ['GEMINI_API_KEY']);
  assert.equal('value' in status.envs[0], false);
  assert.equal('decryptedValue' in status.envs[0], false);
  assert.equal(JSON.stringify(status).includes(FAKE_GEMINI_KEY), false);
  assert.equal(status.deployments[0].url, 'https://demo-app.vercel.app');
});

test('provisionGeminiToVercel pipes key via stdin (never argv) and optionally redeploys', async () => {
  const vercelCalls = [];

  const mockRunCli = async (cmd, args, opts = {}) => {
    if (cmd === 'gcloud') {
      if (args[0] === 'projects' && args[1] === 'describe') {
        return { stdout: JSON.stringify({ projectId: 'unbilled-proj-1' }), stderr: '' };
      }
      if (args[0] === 'billing') {
        return {
          stdout: JSON.stringify({
            projectId: 'unbilled-proj-1',
            billingEnabled: false,
            billingAccountName: '',
          }),
          stderr: '',
        };
      }
      if (args[0] === 'services' && args[1] === 'enable') {
        return { stdout: '{}', stderr: '' };
      }
      if (args[0] === 'services' && args[1] === 'api-keys' && args[2] === 'create') {
        return {
          stdout: JSON.stringify({
            response: {
              uid: 'uid-999',
              name: 'projects/999/locations/global/keys/uid-999',
              displayName: 'Bridge Key',
              keyString: FAKE_GEMINI_KEY,
              restrictions: { apiTargets: [{ service: GEMINI_SERVICE }] },
            },
          }),
          stderr: '',
        };
      }
    }

    if (cmd === 'vercel') {
      vercelCalls.push({ args, stdinData: opts.stdinData });
      // Secret must NEVER appear in argv!
      assert.equal(args.join(' ').includes(FAKE_GEMINI_KEY), false);

      if (args[0] === 'env' && args[1] === 'add') {
        assert.equal(opts.stdinData, FAKE_GEMINI_KEY);
        return { stdout: JSON.stringify({ created: true }), stderr: '' };
      }
      if (args[0] === 'ls') {
        return {
          stdout: JSON.stringify({
            deployments: [{ id: 'dpl_prev', url: 'app.vercel.app', state: 'READY' }],
          }),
          stderr: '',
        };
      }
      if (args[0] === 'redeploy') {
        return {
          stdout: JSON.stringify({ id: 'dpl_new', url: 'app-new.vercel.app', status: 'QUEUED' }),
          stderr: '',
        };
      }
    }

    throw new Error(`Unexpected call: ${cmd} ${args.join(' ')}`);
  };

  const mockFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }),
  });

  const out = await provisionGeminiToVercel(
    {
      projectId: 'unbilled-proj-1',
      keyDisplayName: 'Bridge Key',
      vercelProject: 'my-vercel-app',
      environments: ['production', 'preview', 'development'],
      redeploy: true,
    },
    { runCli: mockRunCli, fetchImpl: mockFetch, sleep: async () => {} }
  );

  assert.equal(out.ok, true);
  assert.equal(out.secretNeverExposedToLlm, true);
  assert.equal(out.gcp.billingEnabled, false);
  assert.equal(out.vercel.batches.length, 2); // production,preview (--sensitive) + development (--no-sensitive)
  assert.equal(out.vercel.redeploy.triggered, true);
  assert.equal(out.vercel.redeploy.deploymentUrl, 'https://app-new.vercel.app');
  assert.equal(JSON.stringify(out).includes(FAKE_GEMINI_KEY), false);
  assert.ok(vercelCalls.some((c) => c.args[0] === 'env' && c.args.includes('--sensitive')));
  assert.ok(vercelCalls.some((c) => c.args[0] === 'env' && c.args.includes('--no-sensitive')));
});

test('setVercelEnv rejects missing value and valueFromEnvFile', async () => {
  await assert.rejects(
    () => setVercelEnv({ name: 'MY_SECRET', project: 'demo' }),
    /Either "value" or "valueFromEnvFile" must be provided/
  );
});

test('MCP server registers all 5 new GCP + Vercel provisioning tools over stdio', async () => {
  const mcpPath = path.join(ROOT_DIR, 'server', 'mcp.js');
  const child = spawn(process.execPath, [mcpPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stdoutBuf = '';
  const messages = [];

  child.stdout.on('data', (chunk) => {
    stdoutBuf += chunk.toString('utf-8');
    const lines = stdoutBuf.split('\n');
    stdoutBuf = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        messages.push(JSON.parse(line));
      } catch {
        // ignore non-json
      }
    }
  });

  const send = (obj) => {
    child.stdin.write(`${JSON.stringify(obj)}\n`);
  };

  send({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' },
    },
  });

  send({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
    params: {},
  });

  const toolsResp = await new Promise((resolve, reject) => {
    const deadline = setTimeout(() => {
      reject(new Error('Timed out waiting for MCP tools/list response'));
    }, 5000);
    const interval = setInterval(() => {
      const found = messages.find((m) => m.id === 2);
      if (found) {
        clearTimeout(deadline);
        clearInterval(interval);
        resolve(found);
      }
    }, 50);
  });

  child.kill('SIGTERM');

  const toolNames = (toolsResp.result?.tools || []).map((t) => t.name);
  for (const expected of [
    'kli_gcp_list_projects',
    'kli_gcp_provision_gemini_free_key',
    'kli_vercel_status',
    'kli_vercel_set_env',
    'kli_provision_gemini_to_vercel',
  ]) {
    assert.ok(toolNames.includes(expected), `Missing registered MCP tool: ${expected}`);
  }
});
