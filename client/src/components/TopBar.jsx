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

function CodexCompactionControl({ session, contextWindowTokens, onSave }) {
  const [open, setOpen] = useState(false);
  const [pct, setPct] = useState(80);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const windowTokens =
    Number.isFinite(contextWindowTokens) && contextWindowTokens > 0
      ? contextWindowTokens
      : 200000;
  const savedPct =
    session.codexCompactPct != null
      ? session.codexCompactPct
      : session.codexCompactTokenLimit != null
        ? Math.min(99, Math.max(10, Math.round((session.codexCompactTokenLimit / windowTokens) * 100)))
        : null;
  const computedTokens = Math.max(1000, Math.round((pct / 100) * windowTokens));

  const openModal = () => {
    setPct(savedPct ?? 80);
    setError('');
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const saveValue = async (nextPct) => {
    setSaving(true);
    setError('');
    try {
      await onSave(session.tmuxName, nextPct);
      setOpen(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const submit = async (event) => {
    event.preventDefault();
    await saveValue(pct);
  };

  return (
    <div className="autocompact-group">
      <button
        type="button"
        className="autocompact-toggle"
        onClick={openModal}
        aria-haspopup="dialog"
        title={
          savedPct != null
            ? `Codex auto-compact at ${savedPct}% (~${formatTokens(
                session.codexCompactTokenLimit || Math.round((savedPct / 100) * windowTokens)
              )} tok)`
            : 'Configure Codex auto-compact % threshold for this worker'
        }
      >
        <span className={`ac-dot ${savedPct != null ? 'on' : ''}`} />
        <span>
          Auto-compact {savedPct != null ? `${savedPct}%` : 'Default'}
        </span>
      </button>
      {open && (
        <div className="modal-backdrop" onClick={() => setOpen(false)}>
          <form
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
            onSubmit={submit}
            aria-labelledby="codex-compaction-title"
          >
            <div className="modal-header">
              <span className="modal-title" id="codex-compaction-title">
                Codex Auto-Compact
              </span>
            </div>
            <div className="modal-body">
              <div className="field">
                <label>Threshold: {pct}%</label>
                <input
                  type="range"
                  min="20"
                  max="95"
                  step="1"
                  value={pct}
                  onChange={(event) => setPct(Number(event.target.value))}
                />
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>
                  {pct}% → <strong>{formatTokens(computedTokens)}</strong> / {formatTokens(windowTokens)} tok
                  {!contextWindowTokens ? ' (default 200k window)' : ''}
                </div>
              </div>
              <p style={{ fontSize: 12, color: 'var(--text-secondary)', margin: 0 }}>
                Applies to <strong>{session.label}</strong> on its next restart/launch via{' '}
                <code>model_auto_compact_token_limit</code>.
              </p>
              {error && (
                <div className="drawer-error" role="alert">
                  {error}
                </div>
              )}
            </div>
            <div className="modal-footer">
              {savedPct != null && (
                <button
                  className="btn-ghost"
                  type="button"
                  disabled={saving}
                  onClick={() => saveValue(null)}
                  style={{ marginRight: 'auto' }}
                >
                  Use Default
                </button>
              )}
              <button className="btn-ghost" type="button" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button className="btn-primary" type="submit" disabled={saving}>
                {saving ? 'Saving…' : 'Save'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

export default function TopBar({
  usage,
  activeSession,
  theme,
  showGitDiff,
  showUsageHistory,
  showLocalServers,
  showTasks,
  devErrorCount = 0,
  onToggleMobileSidebar,
  onToggleTheme,
  onToggleAutocompact,
  onSaveCodexCompaction,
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

  const isCodex = activeSession?.kind === 'codex';
  const provider = isCodex ? 'Codex' : 'agy';
  const activeSessUsage = activeSession
    ? usage?.sessions?.[activeSession.tmuxName]
    : usage?.activeSession;
  const codex = activeSessUsage?.codexUsage;
  const codexLimitPct = isCodex
    ? activeSession?.codexCompactPct != null
      ? activeSession.codexCompactPct
      : activeSession?.codexCompactTokenLimit && codex?.contextWindowTokens > 0
        ? Math.min(100, Math.round((activeSession.codexCompactTokenLimit / codex.contextWindowTokens) * 100))
        : null
    : null;
  const threshold = isCodex
    ? codexLimitPct
    : cfg.autocompactEnabled
      ? cfg.autocompactThresholdPct
      : null;
  const fiveHourReset = usage?.fiveHour?.resetText || formatReset(usage?.fiveHour?.resetInMs);
  const trackers = [
    {
      label: 'Context',
      pct: isCodex ? codex?.context : activeSessUsage?.contextPct ?? 0,
      sublabel: isCodex
        ? codex?.contextWindowTokens
          ? `${formatTokens(codex.contextTokens)} / ${formatTokens(codex.contextWindowTokens)}`
          : 'Window used'
        : `${formatTokens(activeSessUsage?.contextTokens)} / ${formatTokens(
            activeSessUsage?.contextWindowTokens || 200000
          )}`,
      thresholdPct: threshold,
    },
    {
      label: '5h Quota',
      pct: isCodex ? codex?.fiveHour : usage?.fiveHour?.pct ?? 0,
      sublabel: isCodex
        ? codex?.fiveHourResetInMs != null
          ? `resets ${formatReset(codex.fiveHourResetInMs)}`
          : '5h window'
        : `resets ${fiveHourReset}`,
    },
    {
      label: 'Weekly',
      pct: isCodex ? codex?.weekly : usage?.weekly?.pct ?? 0,
      sublabel: isCodex
        ? codex?.weeklyResetInMs != null
          ? `resets ${formatReset(codex.weeklyResetInMs)}`
          : '7d window'
        : usage?.weekly?.resetText
          ? `resets ${usage.weekly.resetText}`
          : `${formatTokens(usage?.weekly?.tokens)} tok`,
    },
  ];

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

      <div className="topbar-trackers" role="group" aria-label={provider + ' usage'}>
        {trackers.map(({ label, pct, sublabel, thresholdPct }) => (
          <CircularTracker
            key={label}
            label={label}
            pct={pct ?? null}
            sublabel={pct == null ? 'Unavailable' : sublabel}
            thresholdPct={thresholdPct}
          />
        ))}

        {isCodex ? (
          <CodexCompactionControl
            key={activeSession.tmuxName}
            session={activeSession}
            contextWindowTokens={codex?.contextWindowTokens || activeSessUsage?.contextWindowTokens || null}
            onSave={onSaveCodexCompaction}
          />
        ) : (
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
        )}
        {activeSession && !activeSession.suspended && ['agy', 'codex'].includes(activeSession.kind || 'agy') && (
          <button type="button" className="icon-btn" onClick={onSyncUsage} title={'Refresh ' + provider + ' usage'}>
            <RefreshCw size={13} />
          </button>
        )}
      </div>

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
