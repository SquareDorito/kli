import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);

export function parseCodexThreadIdFromPath(filename) {
  const m = String(filename || '').match(
    /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i
  );
  return m ? m[1] : null;
}

export async function listCodexSessionRollouts(execImpl = run) {
  const [panes, processes] = await Promise.all([
    execImpl('tmux', ['list-panes', '-a', '-F', '#{session_name}\t#{pane_pid}']),
    execImpl('ps', ['-A', '-o', 'pid=,ppid=,comm=']),
  ]);
  const parents = new Map();
  const codex = [];
  for (const line of processes.stdout.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!m) continue;
    parents.set(m[1], m[2]);
    if (/(?:^|\/)codex$/.test(m[3])) codex.push(m[1]);
  }
  const paneMap = new Map(
    panes.stdout
      .trim()
      .split('\n')
      .map((line) => {
        const [name, pid] = line.split('\t');
        return [pid, name];
      })
  );
  const matched = [];
  for (const pid of codex) {
    let ancestor = pid;
    const seen = new Set();
    while (ancestor && !paneMap.has(ancestor) && !seen.has(ancestor)) {
      seen.add(ancestor);
      ancestor = parents.get(ancestor);
    }
    const session = paneMap.get(ancestor);
    if (!session?.startsWith('kli_')) continue;
    matched.push({ pid, session });
  }
  if (matched.length === 0) return [];

  const sessionByPid = new Map(matched.map((m) => [m.pid, m.session]));
  const results = [];
  try {
    const files = await execImpl(
      'lsof',
      ['-nP', '-p', matched.map((m) => m.pid).join(','), '-F', 'pn'],
      { maxBuffer: 4 * 1024 * 1024 }
    ).catch((err) => ({ stdout: err?.stdout || '' }));

    let currentPid = null;
    const foundPids = new Set();
    for (const line of String(files.stdout || '').split('\n')) {
      if (line.startsWith('p')) {
        currentPid = line.slice(1).trim();
      } else if (
        currentPid &&
        !foundPids.has(currentPid) &&
        /^n.*\/sessions\/.*rollout-.*\.jsonl$/.test(line)
      ) {
        const session = sessionByPid.get(currentPid);
        if (!session) continue;
        const filename = line.slice(1);
        foundPids.add(currentPid);
        results.push({
          session,
          pid: currentPid,
          filename,
          threadId: parseCodexThreadIdFromPath(filename),
        });
      }
    }
  } catch {
    /* Process may have exited. */
  }
  return results;
}

export async function findCodexThreadId(tmuxName, { execImpl = run } = {}) {
  if (!tmuxName) return null;
  const entries = await listCodexSessionRollouts(execImpl);
  const match = entries.find((e) => e.session === tmuxName && e.threadId);
  return match ? match.threadId : null;
}

export function parseCodexUsage(text) {
  for (const line of text.split('\n').reverse()) {
    try {
      const event = JSON.parse(line);
      const payload = event.payload;
      if (payload?.type !== 'token_count') continue;
      const info = payload.info;
      const last = info?.last_token_usage;
      const window = info?.model_context_window;
      const limits = payload.rate_limits;
      const result = {};
      if (last && window > 0 && Number.isFinite(last.total_tokens)) {
        result.context = Math.min(100, Math.round((last.total_tokens / window) * 100));
        result.contextTokens = last.total_tokens;
        result.contextWindowTokens = window;
      }
      const total = info?.total_token_usage;
      if (total && Number.isFinite(total.total_tokens)) {
        result.totalTokens = total.total_tokens;
      }
      for (const limit of [limits?.primary, limits?.secondary]) {
        if (!Number.isFinite(limit?.used_percent)) continue;
        if (limit.window_minutes === 300) {
          result.fiveHour = limit.used_percent;
          if (Number.isFinite(limit.resets_at)) {
            result.fiveHourResetInMs = Math.max(0, limit.resets_at * 1000 - Date.now());
          }
        }
        if (limit.window_minutes === 10080) {
          result.weekly = limit.used_percent;
          if (Number.isFinite(limit.resets_at)) {
            result.weeklyResetInMs = Math.max(0, limit.resets_at * 1000 - Date.now());
          }
        }
      }
      if (Object.keys(result).length) return result;
    } catch { /* Ignore incomplete lines. */ }
  }
  return null;
}

export async function collectCodexUsage(preFetchedEntries = null) {
  const entries = Array.isArray(preFetchedEntries)
    ? preFetchedEntries
    : await listCodexSessionRollouts();
  const result = {};
  await Promise.all(
    entries.map(async ({ session, filename }) => {
      let handle = null;
      try {
        handle = await fs.promises.open(filename, 'r');
        const { size } = await handle.stat();
        const length = Math.min(size, 512 * 1024);
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, Math.max(0, size - length));
        const text = buffer.subarray(0, bytesRead).toString('utf8');
        const usage = parseCodexUsage(text);
        if (usage) result[session] = usage;
      } catch {
        /* Process may have exited. */
      } finally {
        if (handle) await handle.close().catch(() => {});
      }
    })
  );
  return result;
}
