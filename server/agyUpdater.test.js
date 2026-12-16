import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AgyUpdater,
  computeNextRunAt,
  formatLocalDateKey,
  shouldTriggerScheduledRun,
} from './agyUpdater.js';

test('shouldTriggerScheduledRun fires once at 5:00 AM within 15m grace window and dedupes by day', () => {
  const cfg = { enabled: true, hour: 5, minute: 0 };

  const before = new Date(2026, 11, 16, 4, 59, 0);
  const exact = new Date(2026, 11, 16, 5, 0, 10);
  const grace = new Date(2026, 11, 16, 5, 14, 0);
  const pastGrace = new Date(2026, 11, 16, 5, 16, 0);
  const afternoon = new Date(2026, 11, 16, 15, 0, 0);

  assert.equal(shouldTriggerScheduledRun(cfg, before, null), false);
  assert.equal(shouldTriggerScheduledRun(cfg, exact, null), true);
  assert.equal(shouldTriggerScheduledRun(cfg, grace, null), true);
  assert.equal(shouldTriggerScheduledRun(cfg, pastGrace, null), false);
  assert.equal(shouldTriggerScheduledRun(cfg, afternoon, null), false);

  // Already ran today -> do not re-trigger
  const todayKey = formatLocalDateKey(exact);
  assert.equal(shouldTriggerScheduledRun(cfg, exact, todayKey), false);

  // Disabled -> never triggers
  assert.equal(shouldTriggerScheduledRun({ ...cfg, enabled: false }, exact, null), false);
});

test('computeNextRunAt schedules today if before 5am and tomorrow if after or already ran', () => {
  const cfg = { enabled: true, hour: 5, minute: 0 };

  const at2am = new Date(2026, 11, 16, 2, 0, 0);
  const next1 = new Date(computeNextRunAt(cfg, at2am, null));
  assert.equal(next1.getDate(), 16);
  assert.equal(next1.getHours(), 5);
  assert.equal(next1.getMinutes(), 0);

  const at6am = new Date(2026, 11, 16, 6, 0, 0);
  const next2 = new Date(computeNextRunAt(cfg, at6am, null));
  assert.equal(next2.getDate(), 17);
  assert.equal(next2.getHours(), 5);

  // If already ran today, roll over to tomorrow even at 5:00am
  const at5am = new Date(2026, 11, 16, 5, 0, 0);
  const next3 = new Date(computeNextRunAt(cfg, at5am, formatLocalDateKey(at5am)));
  assert.equal(next3.getDate(), 17);
});

test('AgyUpdater runs agy update, triggers full KLI + tmux + workers restart, and persists state', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kli-agy-updater-'));
  const stateFile = path.join(tmpDir, 'agy-updater.json');
  try {
    let versionCall = 0;
    const execCalls = [];
    const fakeExec = async (bin, args) => {
      execCalls.push({ bin, args });
      if (args[0] === '--version') {
        versionCall += 1;
        return { stdout: versionCall === 1 ? '1.5.31\n' : '1.5.32\n', stderr: '' };
      }
      if (args[0] === 'update') {
        return { stdout: 'Updated agy 1.5.31 -> 1.5.32\n', stderr: '' };
      }
      throw new Error(`unexpected args: ${args.join(' ')}`);
    };

    const restartPayloads = [];
    const updater = new AgyUpdater({
      stateFile,
      execImpl: fakeExec,
      onTriggerRestart: async (payload) => {
        restartPayloads.push(payload);
      },
    });

    const fired = await updater.tick(new Date(2026, 11, 16, 5, 1, 0));
    assert.equal(fired, true);
    assert.equal(execCalls.filter((c) => c.args[0] === 'update').length, 1);
    assert.equal(restartPayloads.length, 1);
    assert.equal(restartPayloads[0].restartKli, true);
    assert.equal(restartPayloads[0].restartAllTmux, true);
    assert.equal(restartPayloads[0].restartWorkers, true);
    assert.equal(restartPayloads[0].versionBefore, '1.5.31');
    assert.equal(restartPayloads[0].versionAfter, '1.5.32');

    // Second tick same day does NOT re-run
    const firedAgain = await updater.tick(new Date(2026, 11, 16, 5, 2, 0));
    assert.equal(firedAgain, false);

    // State persisted cleanly to disk
    const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(saved.lastScheduledDate, '2026-12-16');
    assert.equal(saved.lastRun.upgraded, true);
    assert.equal(saved.lastRun.versionAfter, '1.5.32');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AgyUpdater respects restartOnlyOnUpgrade=true when version did not change', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kli-agy-updater-'));
  const stateFile = path.join(tmpDir, 'agy-updater.json');
  try {
    const fakeExec = async (_bin, args) => {
      if (args[0] === '--version') return { stdout: '1.5.31\n', stderr: '' };
      return { stdout: 'Already up to date\n', stderr: '' };
    };

    let restartCount = 0;
    const updater = new AgyUpdater({
      stateFile,
      execImpl: fakeExec,
      onTriggerRestart: async () => {
        restartCount += 1;
      },
    });

    updater.updateConfig({ restartOnlyOnUpgrade: true });
    const res = await updater.runNow({ trigger: 'manual' });
    assert.equal(res.ok, true);
    assert.equal(res.lastRun.upgraded, false);
    assert.equal(res.lastRun.restartTriggered, false);
    assert.equal(restartCount, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
