import React from 'react';
import { GitBranch, GitPullRequest, Folder, Cpu, Shield, Sparkles } from 'lucide-react';

function formatTokens(n) {
  if (!n || n < 1000) return `${n || 0}`;
  return `${(n / 1000).toFixed(1)}k`;
}

export default function ClaudeStatusBar({ session, project, usage, ptyBackend, workerGitHub = null }) {
  const cfg = usage?.config || { autocompactEnabled: true, autocompactThresholdPct: 80 };
  const sessUsage = session ? usage?.sessions?.[session.tmuxName] : null;
  const isCodex = session?.kind === 'codex';
  const ctxPct = isCodex ? sessUsage?.codexUsage?.context : sessUsage?.contextPct || 0;
  const totalTokens = sessUsage?.totalTokens || sessUsage?.codexUsage?.totalTokens || sessUsage?.codexUsage?.contextTokens || 0;
  const costUsd = sessUsage?.costUsd || 0;

  const mode = isCodex ? 'codex' : session?.mode || 'auto';
  const model = sessUsage?.model || session?.model || 'default';
  const wGit = workerGitHub?.git?.isGit ? workerGitHub.git : null;
  const wGh = workerGitHub?.github || null;
  const branch = wGit?.branch || project?.branch || null;
  const dirty = wGit ? wGit.dirtyCount : project?.dirtyCount || 0;
  const ahead = wGit?.ahead || 0;
  const behind = wGit?.behind || 0;
  const displayPath = project?.displayPath || session?.currentPath || '~';

  const ciColor =
    wGh?.ciState === 'passing'
      ? 'var(--accent-sage)'
      : wGh?.ciState === 'failing'
        ? 'var(--accent-coral)'
        : wGh?.ciState === 'pending'
          ? 'var(--accent-amber)'
          : 'var(--text-secondary)';
  const ciIcon =
    wGh?.ciState === 'passing'
      ? '✓'
      : wGh?.ciState === 'failing'
        ? '✕'
        : wGh?.ciState === 'pending'
          ? '◷'
          : '';

  const ctxColor =
    ctxPct >= cfg.autocompactThresholdPct
      ? 'var(--accent-coral)'
      : ctxPct >= 65
        ? 'var(--accent-amber)'
        : 'var(--accent-primary)';

  return (
    <footer className="claude-statusbar">
      <div className="csb-left">
        <span className={`csb-mode ${mode}`}>▸ {mode}</span>

        <span className="csb-item" title="Active model">
          <Cpu size={11} color="var(--accent-primary)" />
          <span>{model}</span>
        </span>

        {session?.sandbox && (
          <span className="csb-item" style={{ color: 'var(--accent-sage)' }}>
            <Shield size={11} />
            <span>sandbox</span>
          </span>
        )}

        <span className="csb-sep">│</span>

        {branch && (
          <span
            className="csb-item"
            style={{ color: wGit?.isWorktree ? 'var(--accent-amber)' : 'var(--accent-sky)' }}
            title={`${wGit?.isWorktree ? 'Worktree branch' : 'Branch'}: ${branch}${
              wGit?.compareRef ? ` (vs ${wGit.compareRef})` : ''
            }`}
          >
            <GitBranch size={11} />
            <span>
              {branch}
              {dirty > 0 ? ` •${dirty}` : ''}
              {ahead > 0 ? ` +${ahead}` : ''}
              {behind > 0 ? ` -${behind}` : ''}
            </span>
          </span>
        )}

        {wGh && (wGh.pr || (wGh.ciState && wGh.ciState !== 'none')) && (
          <a
            href={wGh.pr?.url || wGh.latestRun?.url || '#'}
            target="_blank"
            rel="noreferrer"
            className="csb-item"
            style={{ color: ciColor, textDecoration: 'none' }}
            title={
              wGh.pr
                ? `PR #${wGh.pr.number}: ${wGh.pr.title} · CI ${wGh.ciState} (${wGh.passingCount}/${wGh.totalChecks})`
                : `CI ${wGh.ciState}: ${wGh.latestRun?.name || 'GitHub Actions'}`
            }
          >
            <GitPullRequest size={11} />
            <span>
              {wGh.pr ? `#${wGh.pr.number}` : 'CI'}
              {ciIcon ? ` ${ciIcon}` : ''}
            </span>
          </a>
        )}

        <span className="csb-item" style={{ color: 'var(--text-secondary)' }} title={displayPath}>
          <Folder size={11} />
          <span>{displayPath}</span>
        </span>
      </div>

      <div className="csb-right">
        <span className="csb-item" title="Context window usage">
          <span>ctx {ctxPct == null ? '—' : `${Math.round(ctxPct)}%`}</span>
          <span className="csb-ctx-bar">
            <span
              className="csb-ctx-fill"
              style={{ width: `${Math.min(100, ctxPct || 0)}%`, background: ctxColor }}
            />
          </span>
        </span>

        <span className="csb-sep">│</span>

        <span
          className="csb-item"
          style={{
            color:
              isCodex
                ? session?.codexCompactPct != null || session?.codexCompactTokenLimit != null
                  ? 'var(--accent-primary)'
                  : 'var(--text-muted)'
                : cfg.autocompactEnabled
                  ? 'var(--accent-primary)'
                  : 'var(--text-muted)',
          }}
        >
          <Sparkles size={11} />
          <span>
            auto-compact:{' '}
            {isCodex
              ? session?.codexCompactPct != null
                ? `${session.codexCompactPct}%`
                : session?.codexCompactTokenLimit
                  ? `${formatTokens(session.codexCompactTokenLimit)} tok`
                  : 'default'
              : cfg.autocompactEnabled
                ? `${cfg.autocompactThresholdPct}%`
                : 'off'}
          </span>
        </span>

        <span className="csb-sep">│</span>

        <span className="csb-item">
          <span>{formatTokens(totalTokens)} tok</span>
          {costUsd > 0 && <span>· ${costUsd.toFixed(2)}</span>}
        </span>

        {ptyBackend && (
          <>
            <span className="csb-sep">│</span>
            <span className="csb-hint">
              {session?.backend || 'tmux'} · {ptyBackend}
            </span>
          </>
        )}
      </div>
    </footer>
  );
}
