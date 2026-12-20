import React, { useCallback, useEffect, useState } from 'react';
import {
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  RefreshCw,
  X,
  FileCode,
  ExternalLink,
  CheckCircle2,
  XCircle,
  Clock,
  Send,
  Bell,
} from 'lucide-react';

export default function GitDiffDrawer({
  open,
  project,
  activeSession = null,
  githubStatus = null,
  onGithubStatusChange,
  onFocusSession,
  onToast,
  onClose,
  onPreviewFile,
}) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [refreshingGh, setRefreshingGh] = useState(false);
  const [error, setError] = useState(null);

  const workerInfo = activeSession ? githubStatus?.workers?.[activeSession.tmuxName] : null;
  const wGit = workerInfo?.git?.isGit ? workerInfo.git : null;
  const workerCwd = wGit?.cwd || '';

  const loadDiff = useCallback(async () => {
    if (!project?.id) return;
    setLoading(true);
    setError(null);
    try {
      const qs = workerCwd ? `?cwd=${encodeURIComponent(workerCwd)}` : '';
      const res = await fetch(`/api/projects/${encodeURIComponent(project.id)}/git-diff${qs}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load git diff');
      setData(json);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [project?.id, workerCwd]);

  useEffect(() => {
    if (open && project?.id) {
      loadDiff();
    }
  }, [open, project?.id, activeSession?.tmuxName, loadDiff]);

  const handleRefreshAll = async () => {
    setRefreshingGh(true);
    try {
      await loadDiff();
      const res = await fetch('/api/github/refresh', { method: 'POST' });
      const json = await res.json();
      if (res.ok && json.state) {
        onGithubStatusChange?.(json.state);
      }
    } catch {
      // ignore transient error
    } finally {
      setRefreshingGh(false);
    }
  };

  const handlePatchConfig = async (patch) => {
    try {
      const res = await fetch('/api/github/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const json = await res.json();
      if (res.ok && json.state) {
        onGithubStatusChange?.(json.state);
      }
    } catch (err) {
      onToast?.(`Failed to update CI hooks: ${err.message}`);
    }
  };

  const handleNotifyEvent = async (eventId) => {
    try {
      const res = await fetch(`/api/github/events/${encodeURIComponent(eventId)}/notify`, {
        method: 'POST',
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to notify worker');
      if (json.state) onGithubStatusChange?.(json.state);
      onToast?.(json.ok ? 'Messaged worker with CI details' : 'Failed to message worker');
    } catch (err) {
      onToast?.(`Notify failed: ${err.message}`);
    }
  };

  if (!open) return null;

  const wGh = workerInfo?.github || null;
  const ghCfg = githubStatus?.config || {
    enabled: true,
    notifyOnCiFail: true,
    notifyOnCiPass: true,
    onlyWhenIdle: true,
  };
  const ciEvents = githubStatus?.events || [];
  const diffLines = (data?.diff || '').split('\n');
  const totalAdditions = data?.additions || 0;
  const totalDeletions = data?.deletions || 0;
  const recentCommits = data?.recentCommits || [];

  const renderCheckIcon = (state) => {
    if (state === 'passing') return <CheckCircle2 size={12} color="var(--accent-sage)" />;
    if (state === 'failing') return <XCircle size={12} color="var(--accent-coral)" />;
    return <Clock size={12} color="var(--accent-amber)" />;
  };

  return (
    <aside className="side-drawer">
      <div className="drawer-header">
        <div className="drawer-title">
          <GitBranch size={14} color="var(--accent-primary)" />
          <span>Git &amp; GitHub</span>
          {(wGit?.branch || data?.branch) && (
            <span className="drawer-badge">{wGit?.branch || data?.branch}</span>
          )}
        </div>
        <div className="drawer-actions">
          <button
            type="button"
            className="mini-icon-btn"
            onClick={handleRefreshAll}
            title="Refresh git diff, worktrees & GitHub PR/CI status"
          >
            <RefreshCw size={13} className={loading || refreshingGh ? 'spin' : ''} />
          </button>
          <button type="button" className="mini-icon-btn" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="drawer-body">
        {/* Active Worker Worktree + PR & CI Status */}
        {wGit && (
          <div className="drawer-section">
            <div className="drawer-section-title">
              Active Worker {wGit.isWorktree ? 'Worktree' : 'Branch'}
            </div>
            <div className="gh-card">
              <div className="gh-card-row">
                <span className={`git-pill ${wGit.isWorktree ? 'worktree' : ''}`}>
                  <GitBranch size={10} />
                  <span>{wGit.branch}</span>
                </span>
                {wGit.headSha && <code className="gh-sha">{wGit.headSha}</code>}
                {(wGit.ahead > 0 || wGit.behind > 0) && (
                  <span className="gh-ab">
                    {wGit.ahead > 0 && <span className="git-pill-ahead">+{wGit.ahead}</span>}
                    {wGit.behind > 0 && <span className="git-pill-behind">-{wGit.behind}</span>}
                    {wGit.compareRef && <span className="gh-muted"> vs {wGit.compareRef}</span>}
                  </span>
                )}
              </div>
              <div className="gh-card-sub gh-summary-row">
                <span>
                  {wGit.dirtyCount === 0
                    ? 'Working tree clean'
                    : `${wGit.dirtyCount} dirty (${wGit.stagedCount} staged · ${wGit.unstagedCount} modified · ${wGit.untrackedCount} untracked)`}
                </span>
                {(totalAdditions > 0 || totalDeletions > 0) && (
                  <span className="git-diffstat-pill" title="Uncommitted line additions / deletions">
                    <span className="git-stat-add">+{totalAdditions}</span>
                    <span className="git-stat-del">-{totalDeletions}</span>
                  </span>
                )}
              </div>

              {wGh?.pr && (
                <div className="gh-pr-box">
                  <div className="gh-card-row">
                    <GitPullRequest size={12} color="var(--accent-primary)" />
                    <a
                      href={wGh.pr.url}
                      target="_blank"
                      rel="noreferrer"
                      className="gh-pr-link"
                    >
                      #{wGh.pr.number} {wGh.pr.title}
                      <ExternalLink size={10} />
                    </a>
                  </div>
                  <div className="gh-pr-meta">
                    {wGh.pr.isDraft && <span className="gh-tag">draft</span>}
                    {wGh.pr.reviewDecision && (
                      <span className="gh-tag">{wGh.pr.reviewDecision.toLowerCase()}</span>
                    )}
                    {wGh.pr.mergeable && (
                      <span className="gh-tag">{wGh.pr.mergeable.toLowerCase()}</span>
                    )}
                    <span className={`pr-pill ci-${wGh.ciState || 'none'}`}>
                      CI: {wGh.ciState}
                      {wGh.totalChecks > 0 ? ` (${wGh.passingCount}/${wGh.totalChecks})` : ''}
                    </span>
                  </div>
                </div>
              )}

              {!wGh?.pr && wGh?.latestRun && (
                <div className="gh-pr-box">
                  <div className="gh-card-row">
                    <a
                      href={wGh.latestRun.url || '#'}
                      target="_blank"
                      rel="noreferrer"
                      className="gh-pr-link"
                    >
                      {wGh.latestRun.name}
                      {wGh.latestRun.url && <ExternalLink size={10} />}
                    </a>
                    <span className={`pr-pill ci-${wGh.ciState || 'none'}`}>
                      {wGh.ciState}
                    </span>
                  </div>
                </div>
              )}

              {wGh?.checks?.length > 0 && (
                <div className="gh-checks-list">
                  {wGh.checks.map((chk, idx) => (
                    <div key={`${chk.name}-${idx}`} className="gh-check-row">
                      {renderCheckIcon(chk.state)}
                      <span className="gh-check-name">{chk.name}</span>
                      {chk.url && (
                        <a
                          href={chk.url}
                          target="_blank"
                          rel="noreferrer"
                          className="gh-check-link"
                          title="Open check logs on GitHub"
                        >
                          <ExternalLink size={10} />
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* CI Auto-Notify Worker Hooks */}
        <div className="drawer-section">
          <div className="drawer-section-title" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <Bell size={11} color="var(--accent-primary)" />
            <span>CI Worker Hooks</span>
            {githubStatus?.ghAvailable === false && (
              <span className="gh-tag" style={{ color: 'var(--accent-coral)' }}>
                gh cli offline
              </span>
            )}
          </div>
          <div className="gh-hook-toggles">
            <label className="checkbox-row" style={{ fontSize: 11.5 }}>
              <input
                type="checkbox"
                checked={Boolean(ghCfg.notifyOnCiFail)}
                onChange={(e) => handlePatchConfig({ notifyOnCiFail: e.target.checked })}
              />
              <span>Auto-message worker on CI failure</span>
            </label>
            <label className="checkbox-row" style={{ fontSize: 11.5 }}>
              <input
                type="checkbox"
                checked={Boolean(ghCfg.notifyOnCiPass)}
                onChange={(e) => handlePatchConfig({ notifyOnCiPass: e.target.checked })}
              />
              <span>Auto-message worker on CI pass</span>
            </label>
            <label className="checkbox-row" style={{ fontSize: 11.5 }}>
              <input
                type="checkbox"
                checked={Boolean(ghCfg.onlyWhenIdle)}
                onChange={(e) => handlePatchConfig({ onlyWhenIdle: e.target.checked })}
              />
              <span>Queue until worker is idle</span>
            </label>
          </div>

          {ciEvents.length > 0 && (
            <div className="gh-events-list">
              {ciEvents.slice(0, 6).map((ev) => (
                <div key={ev.id} className="gh-event-row">
                  {renderCheckIcon(ev.ciState)}
                  <div className="gh-event-body">
                    <div className="gh-event-title">
                      <button
                        type="button"
                        className="gh-worker-btn"
                        onClick={() => onFocusSession?.(ev.tmuxName)}
                        title="Jump to worker"
                      >
                        {ev.workerLabel}
                      </button>
                      <span className="gh-muted">
                        {' '}
                        · {ev.prNumber ? `PR #${ev.prNumber}` : ev.branch}
                      </span>
                    </div>
                    <div className="gh-event-sub">
                      CI {ev.ciState} · {ev.status}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="mini-icon-btn"
                    title="Send CI status message to worker now"
                    onClick={() => handleNotifyEvent(ev.id)}
                  >
                    <Send size={11} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Project Modified Files & Unified Diff */}
        {!project ? (
          <div className="drawer-empty">Select a project to inspect git changes.</div>
        ) : error ? (
          <div className="drawer-error">{error}</div>
        ) : !data?.isGit ? (
          <div className="drawer-empty">Not a git repository.</div>
        ) : (
          <>
            {recentCommits.length > 0 && (
              <div className="drawer-section">
                <div className="drawer-section-title" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <GitCommitHorizontal size={12} color="var(--accent-primary)" />
                  <span>Latest Commits</span>
                </div>
                <div className="git-commits-list">
                  {recentCommits.map((c) => (
                    <div key={c.sha} className="git-commit-row" title={`${c.sha} · ${c.subject} (${c.author})`}>
                      <code className="git-commit-sha">{c.sha}</code>
                      <span className="git-commit-subject">{c.subject}</span>
                      {c.relativeTime && <span className="git-commit-time">{c.relativeTime}</span>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="drawer-section">
              <div className="drawer-section-title" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span>Modified Files ({data.files?.length || 0})</span>
                {(totalAdditions > 0 || totalDeletions > 0) && (
                  <span className="git-diffstat-pill">
                    <span className="git-stat-add">+{totalAdditions}</span>
                    <span className="git-stat-del">-{totalDeletions}</span>
                  </span>
                )}
              </div>
              {data.files?.length === 0 ? (
                <div className="drawer-empty" style={{ padding: '8px 0' }}>
                  Working tree clean
                </div>
              ) : (
                <div className="git-file-list">
                  {data.files.map((f) => (
                    <button
                      key={`${f.status}-${f.path}`}
                      type="button"
                      className="git-file-row"
                      onClick={() => onPreviewFile?.(f.path, workerCwd || project.path)}
                      title="Click to preview file"
                    >
                      <span className={`git-status-badge status-${f.status[0] === '?' ? 'U' : (f.status[0] || 'M')}`}>
                        {f.status}
                      </span>
                      <FileCode size={12} style={{ flexShrink: 0, opacity: 0.7 }} />
                      <span className="git-file-path">{f.path}</span>
                      {(f.additions > 0 || f.deletions > 0) && (
                        <span className="git-file-stat">
                          {f.additions > 0 && <span className="git-stat-add">+{f.additions}</span>}
                          {f.deletions > 0 && <span className="git-stat-del">-{f.deletions}</span>}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {data.diff && (
              <div className="drawer-section">
                <div className="drawer-section-title">Unified Diff</div>
                <pre className="git-diff-pre">
                  {diffLines.map((line, i) => {
                    let cls = 'diff-ctx';
                    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ')) {
                      cls = 'diff-meta';
                    } else if (line.startsWith('@@')) {
                      cls = 'diff-hunk';
                    } else if (line.startsWith('+')) {
                      cls = 'diff-add';
                    } else if (line.startsWith('-')) {
                      cls = 'diff-del';
                    }
                    return (
                      <div key={i} className={cls}>
                        {line || ' '}
                      </div>
                    );
                  })}
                </pre>
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
