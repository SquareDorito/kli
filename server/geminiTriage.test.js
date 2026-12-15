import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractResponseText,
  parseTriageJson,
  triageDevError,
} from './geminiTriage.js';
import { formatForwardPrompt } from './devLogMonitor.js';

test('extractResponseText reads Interactions API outputs and generateContent fallback', () => {
  assert.equal(
    extractResponseText({ outputs: [{ type: 'text', text: '{"summary":"ok"}' }] }),
    '{"summary":"ok"}'
  );
  assert.equal(
    extractResponseText({
      candidates: [{ content: { parts: [{ text: '{"summary":"cand"}' }] } }],
    }),
    '{"summary":"cand"}'
  );
  assert.equal(extractResponseText(null), '');
});

test('parseTriageJson strips code fences and normalizes severity', () => {
  const parsed = parseTriageJson(
    '```json\n{"summary":"Missing import","likelyFile":"src/app.ts:12","severity":"HIGH","suggestedFix":"Install foo"}\n```'
  );
  assert.deepEqual(parsed, {
    summary: 'Missing import',
    likelyFile: 'src/app.ts:12',
    severity: 'high',
    suggestedFix: 'Install foo',
  });
});

test('triageDevError calls Gemini Interactions API statelessly (store: false) and parses triage', async () => {
  let capturedUrl = '';
  let capturedInit = null;

  const fakeFetch = async (url, init) => {
    capturedUrl = String(url);
    capturedInit = init;
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          id: 'int_triage_1',
          outputs: [
            {
              type: 'text',
              text: JSON.stringify({
                summary: 'Port 3100 is already in use.',
                likelyFile: 'server/index.js:42',
                severity: 'high',
                suggestedFix: 'Stop the conflicting process or pick another port.',
              }),
            },
          ],
        }),
    };
  };

  const result = await triageDevError(
    {
      serverLabel: 'vite',
      projectPath: '/tmp/demo',
      headline: 'Error: listen EADDRINUSE: address already in use :::3100',
      snippet: 'Error: listen EADDRINUSE: address already in use :::3100\n    at Server.setupListenHandle',
    },
    { apiKey: 'test-key', model: 'gemini-2.5-flash', fetchImpl: fakeFetch }
  );

  assert.match(capturedUrl, /\/interactions$/);
  assert.equal(capturedInit.headers['x-goog-api-key'], 'test-key');
  const sentBody = JSON.parse(capturedInit.body);
  assert.equal(sentBody.store, false);
  assert.equal(sentBody.model, 'gemini-2.5-flash');

  assert.equal(result.summary, 'Port 3100 is already in use.');
  assert.equal(result.likelyFile, 'server/index.js:42');
  assert.equal(result.severity, 'high');
  assert.equal(result.interactionId, 'int_triage_1');
});

test('formatForwardPrompt appends Gemini triage hint when available', () => {
  const prompt = formatForwardPrompt({
    serverLabel: 'api',
    snippet: 'TypeError: Cannot read properties of undefined',
    triage: {
      severity: 'high',
      summary: 'User object is undefined before guard.',
      likelyFile: 'server/auth.js:18',
      suggestedFix: 'Add null check before accessing user.id.',
    },
  });

  assert.match(prompt, /\[Gemini Triage \(high\): User object is undefined before guard\./);
  assert.match(prompt, /File: server\/auth\.js:18/);
  assert.match(prompt, /Hint: Add null check before accessing user\.id\./);
});
