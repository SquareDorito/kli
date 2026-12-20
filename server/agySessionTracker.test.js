import test from 'node:test';
import assert from 'node:assert/strict';
import {
  discoverLiveAgyMappings,
  mergeAgyMappingIntoMeta,
  parseLsofPresenceOutput,
  parsePsTreeOutput,
  parseTmuxPanesOutput,
  resolveAgyMappingsFromSnapshots,
} from './agySessionTracker.js';

const CONV_A = '12b63fef-735c-485f-b842-df8fad96d984';
const CONV_B = '6a36ca77-e44d-4283-869d-a63ee893aa2e';
const CONV_C = 'a910e69c-d30d-49a9-b675-6a6b5c9997d0';

test('parseLsofPresenceOutput extracts pid + conversationId from lsof -F pcn', () => {
  const sample = [
    'p32211',
    'cagy',
    'f42',
    'n/Users/knoh/.gemini/antigravity-cli/presence',
    'f98',
    `n/Users/knoh/.gemini/antigravity-cli/presence/${CONV_A}.lock`,
    'p32362',
    'cagy',
    'f89',
    `n/Users/knoh/.gemini/antigravity-cli/presence/${CONV_B}.lock`,
  ].join('\n');

  const records = parseLsofPresenceOutput(sample);
  assert.equal(records.length, 2);
  assert.deepEqual(records[0], { pid: 32211, command: 'agy', conversationId: CONV_A });
  assert.deepEqual(records[1], { pid: 32362, command: 'agy', conversationId: CONV_B });
});

test('resolveAgyMappingsFromSnapshots walks process tree to exact tmux window and pane', () => {
  const psOut = [
    '32193 1 zsh',
    '32211 32193 agy',
    '32350 1 zsh',
    '32362 32350 agy',
    '64359 1 caffeinate',
  ].join('\n');

  const panesOut = [
    'kli_kli_5c9f\t@1\t1\tzsh\t%3\t32193\t1\t1',
    'kli_project_936a\t@2\t1\tzsh\t%32\t32350\t1\t0',
    'kli_project_936a\t@3\t2\tcaffeinate\t%34\t64359\t1\t1',
  ].join('\n');

  const lsofRecords = [
    { pid: 32211, command: 'agy', conversationId: CONV_A },
    { pid: 32362, command: 'agy', conversationId: CONV_B },
  ];

  const { bySession, entries } = resolveAgyMappingsFromSnapshots({
    lsofRecords,
    psMap: parsePsTreeOutput(psOut),
    panes: parseTmuxPanesOutput(panesOut),
  });

  assert.equal(entries.length, 2);

  const kliMap = bySession.get('kli_kli_5c9f');
  assert.equal(kliMap.primary.conversationId, CONV_A);
  assert.equal(kliMap.primary.windowId, '@1');
  assert.equal(kliMap.primary.paneId, '%3');

  // Even though window 2 (caffeinate) is active, window 1 (%32) is mapped accurately as the agy pane
  const projMap = bySession.get('kli_project_936a');
  assert.equal(projMap.primary.conversationId, CONV_B);
  assert.equal(projMap.primary.windowId, '@2');
  assert.equal(projMap.primary.paneId, '%32');
});

test('mergeAgyMappingIntoMeta updates dynamically on /resume or /new and is idempotent when unchanged', () => {
  const initial = { tmuxName: 'kli_kli_5c9f', label: 'fix resume tracking' };

  const first = mergeAgyMappingIntoMeta(initial, {
    conversationId: CONV_A,
    windowId: '@1',
    windowIndex: 1,
    paneId: '%3',
    agyPid: 32211,
    source: 'lsof',
    nowIso: '2026-12-08T03:30:00.000Z',
  });
  assert.equal(first.changed, true);
  assert.equal(first.nextMeta.agyConversationId, CONV_A);
  assert.equal(first.nextMeta.agyPaneId, '%3');
  assert.equal(first.nextMeta.agyWindows['%3'].conversationId, CONV_A);

  // Same mapping -> unchanged (no disk churn)
  const repeat = mergeAgyMappingIntoMeta(first.nextMeta, {
    conversationId: CONV_A,
    windowId: '@1',
    windowIndex: 1,
    paneId: '%3',
    agyPid: 32211,
    source: 'lsof',
    nowIso: '2026-12-08T03:30:15.000Z',
  });
  assert.equal(repeat.changed, false);

  // User runs /resume or /new -> conversationId switches to CONV_C dynamically
  const switched = mergeAgyMappingIntoMeta(first.nextMeta, {
    conversationId: CONV_C,
    windowId: '@1',
    windowIndex: 1,
    paneId: '%3',
    agyPid: 32211,
    source: 'hook',
    nowIso: '2026-12-08T03:31:00.000Z',
  });
  assert.equal(switched.changed, true);
  assert.equal(switched.nextMeta.agyConversationId, CONV_C);
  assert.equal(switched.nextMeta.agyWindows['%3'].conversationId, CONV_C);
  assert.equal(switched.nextMeta.agyMappingSource, 'hook');
});

test('discoverLiveAgyMappings uses targeted lsof -p and skips lsof when no agy pids exist', async () => {
  const calls = [];
  const fakeExec = async (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === 'ps') return { stdout: '32193 1 zsh\n32211 32193 /Users/knoh/.local/bin/agy\n' };
    if (cmd === 'tmux') return { stdout: 'kli_kli_5c9f\t@1\t1\tzsh\t%3\t32193\t1\t1\n' };
    if (cmd === 'lsof') {
      return {
        stdout: `p32211\ncagy\nf98\nn/Users/knoh/.gemini/antigravity-cli/presence/${CONV_A}.lock\n`,
      };
    }
    return { stdout: '' };
  };

  const res = await discoverLiveAgyMappings({ execFileAsync: fakeExec });
  assert.equal(res.entries.length, 1);
  assert.equal(res.bySession.get('kli_kli_5c9f').primary.conversationId, CONV_A);
  const lsofCall = calls.find(([cmd]) => cmd === 'lsof');
  assert.ok(lsofCall);
  assert.ok(lsofCall[1].includes('-p'));
  assert.ok(lsofCall[1].includes('32211'));
  assert.ok(!lsofCall[1].includes('+D'));

  // Zero agy PIDs -> lsof should not be called at all
  const noAgyCalls = [];
  const resEmpty = await discoverLiveAgyMappings({
    execFileAsync: async (cmd, args) => {
      noAgyCalls.push(cmd);
      if (cmd === 'ps') return { stdout: '100 1 zsh\n' };
      if (cmd === 'tmux') return { stdout: 'kli_codex_1\t@1\t1\tzsh\t%1\t100\t1\t1\n' };
      return { stdout: '' };
    },
  });
  assert.equal(resEmpty.entries.length, 0);
  assert.ok(!noAgyCalls.includes('lsof'));
});
