#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ANSI = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  bold: '\x1b[1m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
};

const SEP = ` ${ANSI.dim}·${ANSI.reset} `;

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const totalMins = Math.round(seconds / 60);
  if (totalMins < 60) return `${Math.max(1, totalMins)}m`;
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours < 24) return mins > 0 ? `${hours}h${mins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d${remHours}h` : `${days}d`;
}

export function formatBucketName(bucketId) {
  const lower = String(bucketId || '').toLowerCase();
  if (lower.includes('5h') || lower.includes('five') || lower.includes('hour')) return '5h';
  if (lower.includes('week')) return 'wk';
  if (lower.includes('day') || lower.includes('daily')) return 'day';
  if (lower.includes('month')) return 'mo';
  return lower.replace(/^gemini[-_]?/, '') || 'quota';
}

export function getGitSummary(dir) {
  if (!dir) return null;
  try {
    const out = execFileSync(
      'git',
      ['-C', dir, 'status', '--porcelain=v2', '--branch', '--untracked-files=no'],
      { encoding: 'utf8', timeout: 400, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    let branch = null;
    let dirty = false;
    for (const line of out.split('\n')) {
      if (line.startsWith('# branch.head ')) {
        branch = line.slice('# branch.head '.length).trim();
      } else if (line && !line.startsWith('#')) {
        dirty = true;
      }
    }
    if (!branch || branch === '(detached)') {
      const sha = execFileSync('git', ['-C', dir, 'rev-parse', '--short', 'HEAD'], {
        encoding: 'utf8',
        timeout: 300,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      branch = sha || 'detached';
    }
    return { branch, dirty };
  } catch {
    return null;
  }
}

export function formatStatusLine(payload = {}, { gitSummary } = {}) {
  const parts = [];

  // 1. Model + effort (matches Codex model-with-reasoning)
  const modelName = payload?.model?.display_name || payload?.model?.id || '';
  const effort = payload?.model?.effort || '';
  if (modelName) {
    const hasEffortInName =
      effort && modelName.toLowerCase().includes(effort.toLowerCase());
    const modelLabel =
      effort && !hasEffortInName ? `${modelName} (${effort})` : modelName;
    parts.push(`${ANSI.cyan}${ANSI.bold}${modelLabel}${ANSI.reset}`);
  }

  // 2. Cycle mode badge (plan / accept-edits / auto)
  if (payload?.cycle_mode) {
    const modeColor =
      payload.cycle_mode === 'plan'
        ? ANSI.magenta
        : payload.cycle_mode === 'auto'
          ? ANSI.green
          : ANSI.yellow;
    parts.push(`${modeColor}${payload.cycle_mode}${ANSI.reset}`);
  }

  // 3. Context used % (matches Codex context-used)
  const usedPct = payload?.context_window?.used_percentage;
  if (Number.isFinite(usedPct)) {
    const rounded = Math.round(usedPct);
    const ctxColor =
      rounded >= 80 ? ANSI.red : rounded >= 60 ? ANSI.yellow : ANSI.green;
    parts.push(`${ctxColor}ctx ${rounded}%${ANSI.reset}`);
  }

  // 4. Quota buckets (matches Codex 5h + weekly limits with reset countdown)
  if (payload?.quota && typeof payload.quota === 'object') {
    const entries = Object.entries(payload.quota)
      .filter(([, v]) => v && !v.disabled && Number.isFinite(v.remaining_fraction))
      .sort(([a], [b]) => {
        const order = (k) => {
          const s = formatBucketName(k);
          if (s === '5h') return 0;
          if (s === 'day') return 1;
          if (s === 'wk') return 2;
          return 3;
        };
        return order(a) - order(b);
      });

    for (const [id, info] of entries.slice(0, 2)) {
      const name = formatBucketName(id);
      const remPct = Math.round(info.remaining_fraction * 100);
      const qColor =
        remPct <= 15 ? ANSI.red : remPct <= 35 ? ANSI.yellow : ANSI.blue;
      const resetStr = formatDuration(info.reset_in_seconds);
      const resetSuffix = resetStr ? `${ANSI.dim}(${resetStr})${ANSI.reset}` : '';
      parts.push(`${qColor}${name} ${remPct}%${ANSI.reset}${resetSuffix}`);
    }
  }

  // 5. Git branch + dirty marker (matches Codex git-branch)
  const dir = payload?.workspace?.current_dir || payload?.cwd || '';
  const git = gitSummary !== undefined ? gitSummary : (payload?.vcs?.type === 'git' || dir ? getGitSummary(dir) : null);
  if (git?.branch) {
    const dirtyMark = git.dirty ? `${ANSI.yellow}*${ANSI.reset}` : '';
    parts.push(`${ANSI.magenta}⎇ ${git.branch}${ANSI.reset}${dirtyMark}`);
  }

  // 6. Active subagents / background tasks / pending confirmation
  const runningSubagents = Array.isArray(payload?.subagents)
    ? payload.subagents.filter((s) => s?.status === 'running').length
    : 0;
  if (runningSubagents > 0) {
    parts.push(`${ANSI.cyan}◈ ${runningSubagents} sub${ANSI.reset}`);
  }
  if (Number.isFinite(payload?.task_count) && payload.task_count > 0) {
    parts.push(`${ANSI.yellow}⚙ ${payload.task_count} bg${ANSI.reset}`);
  }
  if (payload?.tool_confirmation_pending) {
    parts.push(`${ANSI.red}${ANSI.bold}! approval${ANSI.reset}`);
  }

  return parts.join(SEP);
}

// CLI entrypoint when executed directly by agy
const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  let raw = '';
  try {
    raw = fs.readFileSync(0, 'utf8');
  } catch {
    raw = '';
  }
  let payload = {};
  if (raw.trim()) {
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = {};
    }
  }
  const line = formatStatusLine(payload);
  if (line) {
    process.stdout.write(line);
  }
}
