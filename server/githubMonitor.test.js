import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  formatCiHookPrompt,
  GitHubMonitor,
  isCodexPaneBusy,
  parseGitHubRepoSlug,
  parsePorcelainV2,
  summarizeChecks,
} from './githubMonitor.js';

test('parsePorcelainV2 parses branch, ahead/behind, and staged/unstaged/untracked counts', () => {
  const sample = [
    '# branch.oid 1a2b3c4d5e6f7a8b9c0d',
    '# branch.head feat/ci-hooks',
    '# branch.upstream origin/feat/ci-hooks',
    '# branch.ab +3 -1',
    '1 M. N... 100644 100644 100644 abc def src/a.js',
    '1 .M N... 100644 100644 100644 abc def src/b.js',
    '1 MM N... 100644 100644 100644 abc def src/c.js',
    '? src/new.js',
  ].join('\n');

  const parsed = parsePorcelainV2(sample);
  assert.equal(parsed.branch, 'feat/ci-hooks');
  assert.equal(parsed.detached, false);
  assert.equal(parsed.headSha, '1a2b3c4');
  assert.equal(parsed.upstream, 'origin/feat/ci-hooks');
  assert.equal(parsed.ahead, 3);
  assert.equal(parsed.behind, 1);
  assert.equal(parsed.stagedCount, 2);
  assert.equal(parsed.unstagedCount, 2);
  assert.equal(parsed.untrackedCount, 1);
  assert.equal(parsed.dirtyCount, 5);
});

test('parseGitHubRepoSlug extracts owner/repo from HTTPS and SSH remotes', () => {
  assert.equal(parseGitHubRepoSlug('https://github.com/SquareDorito/kli.git'), 'SquareDorito/kli');
  assert.equal(parseGitHubRepoSlug('git@github.com:SquareDorito/relay.git'), 'SquareDorito/relay');
  assert.equal(parseGitHubRepoSlug('https://github.com/SquareDorito/gaze'), 'SquareDorito/gaze');
  assert.equal(parseGitHubRepoSlug('https://gitlab.com/foo/bar.git'), null);
});

test('summarizeChecks computes failing > pending > passing > none', () => {
  const failing = summarizeChecks([
    { name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' },
    { name: 'test', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://gh/1' },
    { name: 'build', status: 'IN_PROGRESS', conclusion: '' },
  ]);
  assert.equal(failing.ciState, 'failing');
  assert.equal(failing.failingCount, 1);
  assert.equal(failing.passingCount, 1);
  assert.equal(failing.pendingCount, 1);
  assert.equal(failing.failedChecks[0].name, 'test');

  const pending = summarizeChecks([
    { name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' },
    { name: 'test', status: 'IN_PROGRESS', conclusion: '' },
  ]);
  assert.equal(pending.ciState, 'pending');

  const passing = summarizeChecks([
    { context: 'vercel', state: 'SUCCESS', targetUrl: 'https://vercel/1' },
  ]);
  assert.equal(passing.ciState, 'passing');
  assert.equal(passing.totalChecks, 1);
});

test('formatCiHookPrompt builds clear actionable messages for fail and pass', () => {
  const failMsg = formatCiHookPrompt({
    ciState: 'failing',
    prNumber: 42,
    branch: 'feat/ci',
    headSha: 'abc1234',
    prUrl: 'https://github.com/SquareDorito/kli/pull/42',
    failedChecks: [{ name: 'unit-tests', url: 'https://github.com/run/1' }],
  });
  assert.match(failMsg, /\[GitHub CI Failed on PR #42 \(feat\/ci @ abc1234\)\]/);
  assert.match(failMsg, /unit-tests/);

  const passMsg = formatCiHookPrompt({
    ciState: 'passing',
    prNumber: 42,
    branch: 'feat/ci',
    headSha: 'abc1234',
    prUrl: 'https://github.com/SquareDorito/kli/pull/42',
    passingCount: 3,
    totalChecks: 3,
  });
  assert.match(passMsg, /\[GitHub CI Passed on PR #42/);
  assert.match(passMsg, /all 3\/3 checks passed/);
});

test('GitHubMonitor auto-messages worker on CI fail/pass transitions and queues while busy', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kli-gh-mon-'));
  const configFile = path.join(tmpDir, 'github-monitor.json');

  try {
    let workerBusy = false;
    let currentPrRollup = [{ name: 'tests', status: 'IN_PROGRESS', conclusion: '' }];
    const sentMessages = [];

    const fakeExec = async (cmd, args) => {
      if (cmd === 'gh' && args[0] === 'auth') {
        return { stdout: 'Logged in', stderr: '' };
      }
      if (cmd === 'git' && args.includes('--porcelain=v2')) {
        return {
          stdout: [
            '# branch.oid 11111112222222',
            '# branch.head feat/test',
            '# branch.upstream origin/feat/test',
            '# branch.ab +1 -0',
          ].join('\n'),
          stderr: '',
        };
      }
      if (cmd === 'git' && args.includes('--git-common-dir')) {
        return { stdout: '.git/worktrees/wt1\n/tmp/repo/.git\n', stderr: '' };
      }
      if (cmd === 'git' && args.includes('get-url')) {
        return { stdout: 'https://github.com/SquareDorito/kli.git\n', stderr: '' };
      }
      if (cmd === 'gh' && args[0] === 'pr') {
        return {
          stdout: JSON.stringify([
            {
              number: 19,
              title: 'Add CI hooks',
              url: 'https://github.com/SquareDorito/kli/pull/19',
              state: 'OPEN',
              isDraft: false,
              mergeable: 'MERGEABLE',
              reviewDecision: '',
              headRefOid: '11111112222222',
              statusCheckRollup: currentPrRollup,
            },
          ]),
          stderr: '',
        };
      }
      return { stdout: '[]', stderr: '' };
    };

    const monitor = new GitHubMonitor({
      configFile,
      execImpl: fakeExec,
      listSessionsImpl: async () => [
        {
          tmuxName: 'kli_test_1234',
          label: 'kli ci worker',
          projectId: 'proj_kli',
          projectPath: tmpDir,
          currentPath: tmpDir,
          kind: 'agy',
          suspended: false,
        },
      ],
      sendKeysImpl: async (tmuxName, text) => {
        sentMessages.push({ tmuxName, text });
      },
      usageTrackerImpl: {
        getSnapshot: () => ({
          sessions: { kli_test_1234: { status: workerBusy ? 'green' : 'grey' } },
        }),
      },
    });

    // 1. Baseline poll (pending) -> should NOT notify
    await monitor.pollGitOnce();
    await monitor.pollGitHubOnce();
    assert.equal(sentMessages.length, 0);
    assert.equal(monitor.workers.kli_test_1234.git.isWorktree, true);
    assert.equal(monitor.workers.kli_test_1234.github.pr.number, 19);

    // 2. CI transitions pending -> failing while worker is BUSY -> should queue, not interrupt
    workerBusy = true;
    currentPrRollup = [
      { name: 'tests', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://gh/fail' },
    ];
    await monitor.pollGitHubOnce();
    assert.equal(sentMessages.length, 0);
    assert.equal(monitor.events[0].status, 'queued_busy');

    // 3. Worker becomes idle -> next git poll flushes the queued CI failure message
    workerBusy = false;
    await monitor.pollGitOnce();
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].tmuxName, 'kli_test_1234');
    assert.match(sentMessages[0].text, /GitHub CI Failed on PR #19/);

    // 4. CI transitions failing -> passing while idle -> notifies immediately
    currentPrRollup = [{ name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS' }];
    await monitor.pollGitHubOnce();
    assert.equal(sentMessages.length, 2);
    assert.match(sentMessages[1].text, /GitHub CI Passed on PR #19/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GitHubMonitor queues CI hooks natively via Tab for busy Codex workers and Enter when idle', async () => {
  assert.equal(isCodexPaneBusy('Working (12s • esc to interrupt)\ntab to queue · enter to steer'), true);
  assert.equal(isCodexPaneBusy('› ready for next task'), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kli-gh-codex-'));
  const configFile = path.join(tmpDir, 'github-monitor.json');
  try {
    let codexPaneText = 'Working (8s • esc to interrupt)\ntab to queue';
    let currentPrRollup = [{ name: 'ci', status: 'IN_PROGRESS', conclusion: '' }];
    const sent = [];

    const fakeExec = async (cmd, args) => {
      if (cmd === 'gh' && args[0] === 'auth') return { stdout: 'ok', stderr: '' };
      if (cmd === 'git' && args.includes('--porcelain=v2')) {
        return { stdout: '# branch.oid aaa1111\n# branch.head feat/cdx\n', stderr: '' };
      }
      if (cmd === 'git' && args.includes('--git-common-dir')) {
        return { stdout: '.git\n.git\n', stderr: '' };
      }
      if (cmd === 'git' && args.includes('get-url') && args.includes('origin')) {
        return { stdout: 'https://github.com/SquareDorito/kli.git\n', stderr: '' };
      }
      if (cmd === 'gh' && args[0] === 'pr') {
        return {
          stdout: JSON.stringify([
            {
              number: 7,
              title: 'Codex PR',
              url: 'https://github.com/SquareDorito/kli/pull/7',
              state: 'OPEN',
              headRefOid: 'aaa1111',
              statusCheckRollup: currentPrRollup,
            },
          ]),
          stderr: '',
        };
      }
      throw new Error('no upstream');
    };

    const monitor = new GitHubMonitor({
      configFile,
      execImpl: fakeExec,
      listSessionsImpl: async () => [
        {
          tmuxName: 'kli_codex_9999',
          label: 'kli codex',
          projectId: 'proj_kli',
          projectPath: tmpDir,
          currentPath: tmpDir,
          kind: 'codex',
          suspended: false,
        },
      ],
      capturePaneImpl: async () => ({ output: codexPaneText }),
      findCodexThreadIdImpl: async () => null,
      sendKeysImpl: async (tmuxName, text, pressEnter, opts) => {
        sent.push({ tmuxName, text, pressEnter, submitKey: opts?.submitKey });
      },
      usageTrackerImpl: { getSnapshot: () => ({ sessions: {} }) },
    });

    // Baseline
    await monitor.pollGitOnce();
    await monitor.pollGitHubOnce();
    assert.equal(sent.length, 0);

    // CI fails while Codex pane is busy -> queues via native Tab!
    currentPrRollup = [{ name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }];
    await monitor.pollGitHubOnce();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].submitKey, 'Tab');
    assert.equal(monitor.events[0].status, 'queued_codex');

    // CI passes while Codex pane is idle -> submits immediately via Enter!
    codexPaneText = '› ';
    currentPrRollup = [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }];
    await monitor.pollGitHubOnce();
    assert.equal(sent.length, 2);
    assert.equal(sent[1].submitKey, 'Enter');
    assert.equal(monitor.events[0].status, 'notified');
    assert.equal(monitor.events[0].deliveryMethod, 'tui_enter');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GitHubMonitor prefers `codex queue --thread --message --resume` when thread ID is available', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kli-gh-codex-queue-'));
  const configFile = path.join(tmpDir, 'github-monitor.json');
  try {
    let currentPrRollup = [{ name: 'ci', status: 'IN_PROGRESS', conclusion: '' }];
    const queueCalls = [];
    const sent = [];

    const fakeExec = async (cmd, args) => {
      if (cmd === 'codex' && args[0] === 'queue') {
        queueCalls.push(args);
        return { stdout: 'queued', stderr: '' };
      }
      if (cmd === 'gh' && args[0] === 'auth') return { stdout: 'ok', stderr: '' };
      if (cmd === 'git' && args.includes('--porcelain=v2')) {
        return { stdout: '# branch.oid bbb2222\n# branch.head feat/q\n', stderr: '' };
      }
      if (cmd === 'git' && args.includes('--git-common-dir')) {
        return { stdout: '.git\n.git\n', stderr: '' };
      }
      if (cmd === 'git' && args.includes('get-url') && args.includes('origin')) {
        return { stdout: 'https://github.com/SquareDorito/kli.git\n', stderr: '' };
      }
      if (cmd === 'gh' && args[0] === 'pr') {
        return {
          stdout: JSON.stringify([
            {
              number: 12,
              title: 'Queue PR',
              url: 'https://github.com/SquareDorito/kli/pull/12',
              state: 'OPEN',
              headRefOid: 'bbb2222',
              statusCheckRollup: currentPrRollup,
            },
          ]),
          stderr: '',
        };
      }
      throw new Error('no upstream');
    };

    const monitor = new GitHubMonitor({
      configFile,
      execImpl: fakeExec,
      listSessionsImpl: async () => [
        {
          tmuxName: 'kli_codex_queue_test',
          label: 'kli codex',
          projectId: 'proj_kli',
          projectPath: tmpDir,
          currentPath: tmpDir,
          kind: 'codex',
          suspended: false,
        },
      ],
      findCodexThreadIdImpl: async () => '01a28ec8-b5db-7771-bff1-c13f41faf869',
      sendKeysImpl: async (tmuxName, text) => {
        sent.push({ tmuxName, text });
      },
      usageTrackerImpl: { getSnapshot: () => ({ sessions: {} }) },
    });

    // Baseline
    await monitor.pollGitOnce();
    await monitor.pollGitHubOnce();
    assert.equal(queueCalls.length, 0);

    // CI fails -> uses codex queue directly without touching the TUI prompt box
    currentPrRollup = [{ name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }];
    await monitor.pollGitHubOnce();
    assert.equal(queueCalls.length, 1);
    assert.equal(sent.length, 0);
    assert.equal(queueCalls[0][0], 'queue');
    assert.equal(queueCalls[0][1], '--thread');
    assert.equal(queueCalls[0][2], '01a28ec8-b5db-7771-bff1-c13f41faf869');
    assert.equal(queueCalls[0][3], '--message');
    assert.match(queueCalls[0][4], /GitHub CI Failed on PR #12/);
    assert.equal(queueCalls[0][5], '--resume');
    assert.equal(monitor.events[0].status, 'queued_codex');
    assert.equal(monitor.events[0].deliveryMethod, 'codex_queue');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
