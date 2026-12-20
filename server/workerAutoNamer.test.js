import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  autoNameWorkers,
  extractAgyUserPrompt,
  extractCodexUserPrompt,
  fallbackConciseTitle,
  generateConciseTitle,
  isDefaultWorkerLabel,
} from './workerAutoNamer.js';

test('isDefaultWorkerLabel detects default codenames and respects manual/mcp/auto sources', () => {
  assert.equal(isDefaultWorkerLabel('kanso atlas'), true);
  assert.equal(isDefaultWorkerLabel('~ atlas'), true);
  assert.equal(isDefaultWorkerLabel('atlas-3f'), true);
  assert.equal(isDefaultWorkerLabel('worker-2'), true);
  assert.equal(isDefaultWorkerLabel('custom label', { labelSource: 'default' }), true);

  assert.equal(isDefaultWorkerLabel('audit kli perf'), false);
  assert.equal(isDefaultWorkerLabel('kanso atlas', { labelSource: 'manual' }), false);
  assert.equal(isDefaultWorkerLabel('kanso atlas', { labelSource: 'mcp' }), false);
  assert.equal(isDefaultWorkerLabel('kanso atlas', { labelSource: 'auto' }), false);
});

test('extractAgyUserPrompt extracts first explicit USER_REQUEST and skips slash commands', () => {
  const transcript = [
    JSON.stringify({
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      content: '<USER_REQUEST>\n/usage\n</USER_REQUEST>',
    }),
    JSON.stringify({
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      content: '<USER_REQUEST>\nFix login redirect loop on Safari\n</USER_REQUEST>\n<ADDITIONAL_METADATA>',
    }),
  ].join('\n');

  assert.equal(extractAgyUserPrompt(transcript), 'Fix login redirect loop on Safari');
});

test('extractCodexUserPrompt skips environment_context and extracts real user prompt', () => {
  const rollout = [
    JSON.stringify({
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: '<environment_context><cwd>/Users/knoh</cwd></environment_context>' }],
      },
    }),
    JSON.stringify({
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'Can you optimize storage and RAM on my MacBook Air?' }],
      },
    }),
  ].join('\n');

  assert.equal(
    extractCodexUserPrompt(rollout),
    'Can you optimize storage and RAM on my MacBook Air?'
  );
});

test('fallbackConciseTitle strips filler phrases and limits to 3 words', () => {
  assert.equal(
    fallbackConciseTitle('Hey, can you please help me fix the auth redirect bug?'),
    'fix auth redirect'
  );
  assert.equal(
    fallbackConciseTitle('I want to upgrade vite build pipeline'),
    'upgrade vite build'
  );
});

test('generateConciseTitle uses Gemini Interactions API when key is provided and falls back on error', async () => {
  const title = await generateConciseTitle('Debug slow codex worker startup', {
    apiKey: 'test-key',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ outputs: [{ text: '"speed up codex"' }] }),
    }),
  });
  assert.equal(title, 'speed up codex');

  const fallback = await generateConciseTitle('Please debug slow codex worker startup', {
    apiKey: 'test-key',
    fetchImpl: async () => {
      throw new Error('network down');
    },
  });
  assert.equal(fallback, 'debug slow codex');
});

test('autoNameWorkers renames default agy and codex workers from transcripts/rollouts', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kli-autoname-'));
  try {
    // Set up fake agy transcript
    const convId = '11111111-1111-1111-1111-111111111111';
    const agyLogDir = path.join(tmpDir, convId, '.system_generated', 'logs');
    fs.mkdirSync(agyLogDir, { recursive: true });
    fs.writeFileSync(
      path.join(agyLogDir, 'transcript.jsonl'),
      JSON.stringify({
        type: 'USER_INPUT',
        source: 'USER_EXPLICIT',
        content: '<USER_REQUEST>\nBuild dark mode toggle\n</USER_REQUEST>',
      }) + '\n'
    );

    // Set up fake codex rollout
    const rolloutFile = path.join(tmpDir, 'rollout-2026-12-20-22222222-2222-2222-2222-222222222222.jsonl');
    fs.writeFileSync(
      rolloutFile,
      JSON.stringify({
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'Audit SQLite query latency' }],
        },
      }) + '\n'
    );

    const metas = {
      kli_agy_1: { tmuxName: 'kli_agy_1', label: 'kanso atlas', labelSource: 'default', agyConversationId: convId },
      kli_cdx_1: { tmuxName: 'kli_cdx_1', label: '~ atlas', labelSource: 'default' },
      kli_manual_1: { tmuxName: 'kli_manual_1', label: 'keep this name', labelSource: 'manual', agyConversationId: convId },
    };

    const renames = [];
    const broadcasts = [];
    const results = await autoNameWorkers({
      sessions: [
        { tmuxName: 'kli_agy_1', kind: 'agy', label: 'kanso atlas', suspended: false },
        { tmuxName: 'kli_cdx_1', kind: 'codex', label: '~ atlas', suspended: false },
        { tmuxName: 'kli_manual_1', kind: 'agy', label: 'keep this name', suspended: false },
      ],
      codexRollouts: [{ session: 'kli_cdx_1', filename: rolloutFile }],
      agyBrainDir: tmpDir,
      getMetaFn: (name) => metas[name],
      generateTitleFn: async (prompt) => fallbackConciseTitle(prompt),
      renameFn: async (tmuxName, label, opts) => {
        renames.push({ tmuxName, label, opts });
        metas[tmuxName] = { ...metas[tmuxName], label, labelSource: opts.source };
        return metas[tmuxName];
      },
      onRenamed: (ev) => broadcasts.push(ev),
    });

    assert.equal(results.length, 2);
    assert.equal(renames.length, 2);
    assert.equal(broadcasts.length, 2);
    assert.equal(metas.kli_agy_1.label, 'build dark mode');
    assert.equal(metas.kli_agy_1.labelSource, 'auto');
    assert.equal(metas.kli_cdx_1.label, 'audit sqlite query');
    assert.equal(metas.kli_manual_1.label, 'keep this name');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
