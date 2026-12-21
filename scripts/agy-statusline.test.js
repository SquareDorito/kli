import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { formatDuration, formatStatusLine } from './agy-statusline.mjs';

// eslint-disable-next-line no-control-regex
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

test('formatDuration produces compact human-readable reset times', () => {
  assert.equal(formatDuration(900), '15m');
  assert.equal(formatDuration(3 * 3600 + 15 * 60), '3h15m');
  assert.equal(formatDuration(4 * 86400 + 2 * 3600), '4d2h');
  assert.equal(formatDuration(0), '');
});

test('formatStatusLine renders model, mode, ctx, quota, git branch, and active tasks', () => {
  const payload = {
    model: { display_name: 'Gemini Neon (High)', effort: 'high' },
    cycle_mode: 'auto',
    context_window: { used_percentage: 42.4 },
    quota: {
      'gemini-weekly': { remaining_fraction: 0.94, reset_in_seconds: 345600 },
      'gemini-5h': { remaining_fraction: 0.82, reset_in_seconds: 8100 },
    },
    subagents: [
      { name: 'research', status: 'running' },
      { name: 'old', status: 'completed' },
    ],
    task_count: 1,
  };

  const rendered = stripAnsi(
    formatStatusLine(payload, { gitSummary: { branch: 'main', dirty: true } })
  );
  assert.equal(
    rendered,
    'Gemini Neon (High) · auto · ctx 42% · 5h 82%(2h15m) · wk 94%(4d) · ⎇ main* · ◈ 1 sub · ⚙ 1 bg'
  );
});

test('formatStatusLine handles empty payload safely without throwing', () => {
  assert.equal(formatStatusLine({}, { gitSummary: null }), '');
});
