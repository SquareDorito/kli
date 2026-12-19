import React, { useEffect, useRef, useState } from 'react';
import {
  Settings,
  RefreshCw,
  Sun,
  Moon,
  GitBranch,
  BarChart3,
  Server,
  Menu,
  CheckSquare,
  RotateCw,
  Power,
} from 'lucide-react';
import CircularTracker from './CircularTracker.jsx';

function formatTokens(n) {
  if (!n || n < 1000) return `${n || 0}`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  return `${(n / 1000).toFixed(1)}k`;
}

function formatReset(ms) {
  if (!ms || ms <= 0) return 'now';
  const totalMin = Math.ceil(ms / 60000);
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export default function TopBar({
  usage,
  activeSession,
  githubWorker,
  theme,
  showGitDiff,
  showUsageHistory,
  showLocalServers,
  showTasks,
  devErrorCount = 0,
  onToggleMobileSidebar,
  onToggleTheme,
  onToggleAutocompact,
  onManualCompact,
  onSyncUsage,
  onToggleGitDiff,
  onToggleUsageHistory,
  onToggleLocalServers,
  onToggleTasks,
  onOpenMessaging,
  onOpenPalette,
  onOpenSettings,
  onRefresh,
  onRestartAllWorkers,
  onRestartEverything,
  restartingAll = false,
  busyWorkerCount = 0,
  compacting,
}) {
  const [refreshMenuOpen, setRefreshMenuOpen] = useState(false);
  const refreshMenuRef = useRef(null);

  useEffect(() => {
    if (!refreshMenuOpen) return;
    const onDocClick = (e) => {
      if (refreshMenuRef.current && !refreshMenuRef.current.contains(e.target)) {
        setRefreshMenuOpen(false);
      }
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setRefreshMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [refreshMenuOpen]);
  const cfg = usage?.config || {
    autocompactEnabled: true,
    autocompactThresholdPct: 80,
  };

  const activeSessUsage =
    (activeSession && usage?.sessions?.[activeSession.tmuxName]) || usage?.activeSession || null;

  const ctxPct = activeSessUsage?.contextPct || 0;
  const ctxTokens = activeSessUsage?.contextTokens || 0;
  const ctxWindow = activeSessUsage?.contextWindowTokens || 200000;

  const fiveHourPct = usage?.fiveHour?.pct || 0;
  const fiveHourReset = usage?.fiveHour?.resetText || formatReset(usage?.fiveHour?.resetInMs);

  const weeklyPct = usage?.weekly?.pct || 0;
  const weeklySub =
    usage?.weekly?.resetText
      ? `resets ${usage.weekly.resetText}`
      : `${formatTokens(usage?.weekly?.tokens || 0)} tok`;

  return (
    <header className="topbar">
      <div className="topbar-brand">
        <button
          type="button"
          className="icon-btn mobile-menu-btn"
          onClick={onToggleMobileSidebar}
          title="Toggle Projects & Workers"
        >
          <Menu size={16} />
        </button>
        <div className="brand-mark">A</div>
        <div className="brand-title">
          <span className="brand-name">Antigravity Web</span>
          <span className="brand-sub">kli · tmux + agy cli</span>
        </div>
      </div>

      {githubWorker?.git?.isGit && (
        <div className="worker-git-info" title="Selected worker Git status">
          <GitBranch size={13} />
          <span>{githubWorker.git.branch}{githubWorker.git.dirtyCount ? ` · ${githubWorker.git.dirtyCount} changed` : ''}</span>
          {githubWorker.github?.pr?.url && <a href={githubWorker.github.pr.url} target="_blank" rel="noreferrer">PR #{githubWorker.github.pr.number} · {githubWorker.github.ciState || 'unknown'}</a>}
        </div>
      )}
      {activeSession?.kind === 'codex' ? (
        <div className="worker-git-info" aria-label="Codex usage">
          <span>Codex</span>
          {['context', 'fiveHour', 'weekly'].map((key) => <span key={key}>{({ context: 'Context', fiveHour: '5h', weekly: 'Weekly' })[key]}: {activeSessUsage?.codexUsage?.[key] == null ? '—' : `${activeSessUsage.codexUsage[key]}%`}</span>)}
          <button type="button" className="icon-btn" onClick={onSyncUsage} title="Refresh Codex usage with /status"><RefreshCw size={13} /></button>
        </div>
      ) : <div className="topbar-trackers">
        <CircularTracker
          label="Context"
          sublabel={`${formatTokens(ctxTokens)} / ${formatTokens(ctxWindow)}`}
          pct={ctxPct}
          thresholdPct={cfg.autocompactEnabled ? cfg.autocompactThresholdPct : null}
          tooltip={`Context window (${activeSessUsage?.source || 'estimated'}). Dot marks autocompact threshold (${cfg.autocompactThresholdPct}%).`}
        />

        <CircularTracker
          label="5h Quota"
          sublabel={`resets ${fiveHourReset}`}
          pct={fiveHourPct}
          tooltip={`Rolling 5-hour quota (${usage?.fiveHour?.source || 'estimated'} — run /usage in agy to sync).`}
        />

        <CircularTracker
          label="Weekly"
          sublabel={weeklySub}
          pct={weeklyPct}
          tooltip={`Weekly quota (${usage?.weekly?.source || 'estimated'} — run /usage in agy to sync).`}
        />

        <div className="autocompact-group">
          <button
            type="button"
            className="autocompact-toggle"
            onClick={onToggleAutocompact}
            title={`Toggle autocompact (auto-runs /compact at ${cfg.autocompactThresholdPct}% context)`}
          >
            <span className={`ac-dot ${cfg.autocompactEnabled ? 'on' : ''}`} />
            <span>
              Auto-compact {cfg.autocompactEnabled ? `${cfg.autocompactThresholdPct}%` : 'OFF'}
            </span>
          </button>
        </div>
        <button type="button" className="icon-btn" onClick={onSyncUsage} title="Refresh agy usage with /usage"><RefreshCw size={13} /></button>
      </div>}

      <div className="topbar-actions">
        <button
          type="button"
          className={`icon-btn ${showTasks ? 'active' : ''}`}
          onClick={onToggleTasks}
          title="Shared Tasks & Plans (MCP Synced)"
        >
          <CheckSquare size={15} />
        </button>
        <button
          type="button"
          className={`icon-btn ${showLocalServers ? 'active' : ''}`}
          style={{ position: 'relative' }}
          onClick={onToggleLocalServers}
          title={
            devErrorCount > 0
              ? `Local Servers & Dev Log Monitor (${devErrorCount} new error${devErrorCount === 1 ? '' : 's'})`
              : 'Local Servers, Ports & External Tmux'
          }
        >
          <Server size={15} />
          {devErrorCount > 0 && (
            <span className="icon-btn-badge">{devErrorCount > 9 ? '9+' : devErrorCount}</span>
          )}
        </button>
        <button
          type="button"
          className={`icon-btn ${showGitDiff ? 'active' : ''}`}
          onClick={onToggleGitDiff}
          title="Toggle Git Diff Drawer"
        >
          <GitBranch size={15} />
        </button>
        <button
          type="button"
          className={`icon-btn ${showUsageHistory ? 'active' : ''}`}
          onClick={onToggleUsageHistory}
          title="Usage History & Cost Breakdown"
        >
          <BarChart3 size={15} />
        </button>
        <button
          type="button"
          className="theme-toggle-btn"
          onClick={onToggleTheme}
          title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
        >
          {theme === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
          <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
        </button>
        <div className="refresh-menu-wrap" ref={refreshMenuRef}>
          <button
            type="button"
            className={`icon-btn ${refreshMenuOpen ? 'active' : ''}`}
            disabled={restartingAll}
            onClick={() => setRefreshMenuOpen((v) => !v)}
            title="Refresh view or restart KLI server & agy workers"
          >
            <RefreshCw size={15} className={restartingAll ? 'spin-icon' : ''} />
          </button>
          {refreshMenuOpen && (
            <div className="refresh-dropdown" role="menu">
              <button
                type="button"
                className="refresh-menu-item"
                role="menuitem"
                onClick={() => {
                  setRefreshMenuOpen(false);
                  onRefresh?.();
                }}
              >
                <RefreshCw size={13} />
                <div className="refresh-menu-text">
                  <span>Refresh View</span>
                  <small>Sync projects, sessions & ports</small>
                </div>
              </button>
              <button
                type="button"
                className="refresh-menu-item"
                role="menuitem"
                onClick={() => {
                  setRefreshMenuOpen(false);
                  onRestartAllWorkers?.();
                }}
              >
                <RotateCw size={13} />
                <div className="refresh-menu-text">
                  <span>Restart All agy Workers</span>
                  <small>
                    Reloads MCP tools & rules (--continue)
                    {busyWorkerCount > 0 ? ` · ${busyWorkerCount} busy` : ''}
                  </small>
                </div>
              </button>
              <button
                type="button"
                className="refresh-menu-item danger"
                role="menuitem"
                onClick={() => {
                  setRefreshMenuOpen(false);
                  onRestartEverything?.();
                }}
              >
                <Power size={13} />
                <div className="refresh-menu-text">
                  <span>Restart Everything</span>
                  <small>
                    Restart KLI server + all agy workers
                    {busyWorkerCount > 0 ? ` · ${busyWorkerCount} busy` : ''}
                  </small>
                </div>
              </button>
            </div>
          )}
        </div>
        <button type="button" className="icon-btn" onClick={onOpenSettings} title="Settings & Remote Auth">
          <Settings size={15} />
        </button>
      </div>
    </header>
  );
}
