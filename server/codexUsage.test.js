import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { parseCodexUsage, parseCodexThreadIdFromPath } from './codexUsage.js';
import { computeCodexCompactTokenLimit } from './tmuxManager.js';

test('reads latest Codex context and quota values, ignoring partial output', () => {
  const event = {
    payload: {
      type: 'token_count',
      info: {
        model_context_window: 200000,
        last_token_usage: { total_tokens: 50000 },
        total_token_usage: { total_tokens: 120000 },
      },
      rate_limits: {
        primary: { used_percent: 38, window_minutes: 300 },
        secondary: { used_percent: 6, window_minutes: 10080 },
      },
    },
  };
  assert.deepEqual(parseCodexUsage(`${JSON.stringify(event)}\n{`), {
    context: 25,
    contextTokens: 50000,
    contextWindowTokens: 200000,
    totalTokens: 120000,
    fiveHour: 38,
    weekly: 6,
  });
  assert.equal(parseCodexUsage('{}\n'), null);
});

test('computes Codex compaction token limit from percentage and context window', () => {
  assert.equal(computeCodexCompactTokenLimit(80, 200000), 160000);
  assert.equal(computeCodexCompactTokenLimit(75, 258400), 193800);
  assert.equal(computeCodexCompactTokenLimit(80, null), 160000);
});

test('extracts Codex thread UUID from rollout jsonl path', () => {
  assert.equal(
    parseCodexThreadIdFromPath(
      '/Users/knoh/.codex/sessions/2026/12/19/rollout-2026-12-19T09-50-48-01a28ec8-b5db-7771-bff1-c13f41faf869.jsonl'
    ),
    '01a28ec8-b5db-7771-bff1-c13f41faf869'
  );
  assert.equal(parseCodexThreadIdFromPath('/tmp/not-a-session.jsonl'), null);
});
