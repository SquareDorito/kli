import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyPaneStatus } from './tmuxManager.js';

test('classifyPaneStatus detects working agy with custom statusLine and tip line', () => {
  const pane = [
    '● Ran 2 commands',
    '○ Running (npm test) (ctrl+o to expand)',
    '⣽  Running command...',
    '└ Tip: Use /fork to branch the conversation from an earlier point.',
    '────────────────────────────────────────────────────',
    '>',
    '──────────────────────────────────────── ctx 55% ──',
    'Gemini Neon (High) · auto · ctx 55% · 5h 100% · ⎇ main*',
  ].join('\n');

  const res = classifyPaneStatus(pane, { kind: 'agy' });
  assert.equal(res.state, 'green');
});

test('classifyPaneStatus detects idle agy with custom statusLine (no ? for shortcuts)', () => {
  const pane = [
    'All tests passed.',
    '────────────────────────────────────────────────────',
    '>',
    '──────────────────────────────────────── ctx 13% ──',
    'Gemini Neon (Medium) · auto · ctx 13% · 5h 100% · ⎇ main',
  ].join('\n');

  const res = classifyPaneStatus(pane, { kind: 'agy' });
  assert.equal(res.state, 'idle');
  assert.equal(res.hasBg, false);
});

test('classifyPaneStatus detects blocked agy via ! approval badge', () => {
  const pane = [
    '────────────────────────────────────────────────────',
    '>',
    '──────────────────────────────────────── ctx 20% ──',
    'Gemini Neon (High) · auto · ctx 20% · ⎇ main · ! approval',
  ].join('\n');

  const res = classifyPaneStatus(pane, { kind: 'agy' });
  assert.equal(res.state, 'red');
});

test('classifyPaneStatus detects working Codex even when ? for shortcuts is visible', () => {
  const pane = [
    '• Working (14s • esc to interrupt)',
    '',
    '› Ask Codex to do anything',
    '  GPT-6.3-Astra high · Context 7% used · 5h 90% left · main',
    '  ← for agents · ? for shortcuts · tab to queue message',
  ].join('\n');

  const res = classifyPaneStatus(pane, { kind: 'codex' });
  assert.equal(res.state, 'green');
});

test('classifyPaneStatus detects idle Codex prompt', () => {
  const pane = [
    'I left your checkout untouched so you can implement it yourself.',
    '',
    '› Ask Codex to do anything',
    '  GPT-6.3-Astra high · Context 7% used · 5h 90% left · weekly 83% left · main',
    '  ← for agents · ? for shortcuts',
  ].join('\n');

  const res = classifyPaneStatus(pane, { kind: 'codex' });
  assert.equal(res.state, 'idle');
});

test('classifyPaneStatus detects background tasks from custom statusLine icons', () => {
  const pane = [
    'Waiting for background build.',
    '────────────────────────────────────────────────────',
    '>',
    '──────────────────────────────────────── ctx 20% ──',
    'Gemini Neon (High) · auto · ctx 20% · ⎇ main · ◈ 2 sub · ⚙ 1 bg',
  ].join('\n');

  const res = classifyPaneStatus(pane, { kind: 'agy' });
  assert.equal(res.state, 'idle');
  assert.equal(res.hasBg, true);
});
