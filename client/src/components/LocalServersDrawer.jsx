import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Server,
  RefreshCw,
  X,
  ExternalLink,
  ArrowUpRight,
  Copy,
  Trash2,
  Square,
  FolderOpen,
  Terminal,
  Download,
  Play,
  RotateCw,
  ArrowRightLeft,
  AlertTriangle,
  Send,
  SlidersHorizontal,
} from 'lucide-react';

function shortPath(p) {
  if (!p) return '';
  return p.replace(/^\/Users\/[^/]+/, '~');
}

export default function LocalServersDrawer({
  open,
  projects = [],
  devMonitor = null,
  onClose,
  onFocusSession,
  onAdoptedSession,
  onToast,
}) {
  const [data, setData] = useState({ servers: [], externalTmux: [], kliPid: null });
  const [projectDevs, setProjectDevs] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState('all'); // 'all' | 'kli' | 'tmux' | 'standalone'
  const [query, setQuery] = useState('');
  const [showSystem, setShowSystem] = useState(false);
  const [busyKey, setBusyKey] = useState(null);
  const [editingDevProjId, setEditingDevProjId] = useState(null);
  const [devExtraArgsDraft, setDevExtraArgsDraft] = useState('');
  const [devCmdDraft, setDevCmdDraft] = useState('');

  const loadServers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [srvRes, devRes] = await Promise.all([
        fetch('/api/servers'),
        fetch('/api/dev-servers'),
      ]);
      const json = await srvRes.json();
      if (!srvRes.ok) throw new Error(json.error || 'Failed to inspect local servers');
      setData({
        servers: json.servers || [],
        externalTmux: json.externalTmux || [],
        kliPid: json.kliPid || null,
      });
      if (devRes.ok) {
        const devJson = await devRes.json();
        setProjectDevs(devJson.projects || []);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    loadServers();
    const timer = setInterval(loadServers, 5000);
    return () => clearInterval(timer);
  }, [open, loadServers]);

  const filteredServers = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data.servers || []).filter((s) => {
      if (!showSystem && s.isSystem) return false;
      if (filter !== 'all' && s.sourceType !== filter) return false;
      if (!q) return true;
      return (
        String(s.port).includes(q) ||
        (s.command || '').toLowerCase().includes(q) ||
        (s.args || '').toLowerCase().includes(q) ||
        (s.cwd || '').toLowerCase().includes(q) ||
        (s.tmuxLabel || '').toLowerCase().includes(q) ||
        (s.tmuxName || '').toLowerCase().includes(q)
      );
    });
  }, [data.servers, filter, query, showSystem]);

  const filteredExternalTmux = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data.externalTmux || []).filter((t) => {
      if (!q) return true;
      return (
        (t.tmuxName || '').toLowerCase().includes(q) ||
        (t.currentPath || '').toLowerCase().includes(q) ||
        (t.currentCommand || '').toLowerCase().includes(q) ||
        (t.ports || []).some((p) => String(p.port).includes(q))
      );
    });
  }, [data.externalTmux, query]);

  const handleStopPid = async (srv) => {
    if (srv.isSelf) return;
    setBusyKey(`kill-${srv.id}`);
    try {
      const res = await fetch('/api/servers/kill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pid: srv.pid, signal: 'SIGTERM' }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to stop process');
      onToast?.(`Stopped ${srv.command} (:${srv.port})`);
      setTimeout(loadServers, 300);
    } catch (err) {
      onToast?.(err.message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleAdoptTmux = async (tmuxName, cwdPath) => {
    setBusyKey(`adopt-${tmuxName}`);
    try {
      const matchedProj = projects.find(
        (p) => cwdPath && (cwdPath === p.path || cwdPath.startsWith(`${p.path}/`))
      );
      const res = await fetch('/api/servers/adopt-tmux', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tmuxName, projectId: matchedProj?.id || null }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to adopt tmux session');
      onToast?.(`Adopted tmux "${tmuxName}" into KLI`);
      await onAdoptedSession?.(json.session?.tmuxName);
      loadServers();
    } catch (err) {
      onToast?.(err.message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleKillExternalTmux = async (tmuxName) => {
    setBusyKey(`killtmux-${tmuxName}`);
    try {
      const res = await fetch('/api/servers/kill-tmux', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tmuxName }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to kill tmux session');
      onToast?.(`Killed tmux session "${tmuxName}"`);
      loadServers();
    } catch (err) {
      onToast?.(err.message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleProjectDevAction = async (proj, action, extra = {}) => {
    setBusyKey(`dev-${action}-${proj.projectId}`);
    try {
      const res = await fetch(
        `/api/dev-servers/${encodeURIComponent(proj.projectId)}/${action}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(extra),
        }
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `Failed to ${action} dev server`);
      if (action === 'start' || action === 'restart' || action === 'move') {
        onToast?.(
          `${proj.projectName}: ${action}ed${json.port ? ` on :${json.port}` : ''}`
        );
        if (json.session?.tmuxName) {
          await onAdoptedSession?.(json.session.tmuxName);
        }
      } else {
        onToast?.(`Stopped ${proj.projectName} dev server`);
      }
      setTimeout(loadServers, 600);
    } catch (err) {
      onToast?.(err.message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleMovePortPrompt = async (proj) => {
    const currentPort = proj.runningServers?.[0]?.port || proj.preferredPort || '';
    const input = window.prompt(
      `Move ${proj.projectName} dev server to a new port (leave blank to auto-allocate next free port):`,
      currentPort ? String(currentPort) : ''
    );
    if (input === null) return;
    const trimmed = input.trim();
    const newPort = trimmed ? Number(trimmed) : null;
    if (trimmed && (!Number.isInteger(newPort) || newPort < 1024 || newPort >= 49152)) {
      onToast?.('Enter a valid port between 1024 and 49151');
      return;
    }
    await handleProjectDevAction(proj, 'move', { newPort });
  };

  const openDevArgsEditor = (proj) => {
    if (editingDevProjId === proj.projectId) {
      setEditingDevProjId(null);
      return;
    }
    setEditingDevProjId(proj.projectId);
    setDevExtraArgsDraft(proj.savedExtraArgs || '');
    setDevCmdDraft(proj.savedCommand || '');
  };

  const saveDevConfig = async (proj, { andAction = null } = {}) => {
    setBusyKey(`dev-cfg-${proj.projectId}`);
    try {
      const res = await fetch(
        `/api/dev-servers/${encodeURIComponent(proj.projectId)}/config`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            extraArgs: devExtraArgsDraft.trim(),
            command: devCmdDraft.trim(),
          }),
        }
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to save dev server args');
      setEditingDevProjId(null);
      if (andAction) {
        await handleProjectDevAction(proj, andAction, {
          extraArgs: devExtraArgsDraft.trim(),
          command: devCmdDraft.trim(),
        });
      } else {
        onToast?.(`Saved dev server config for ${proj.projectName}`);
        await loadServers();
      }
    } catch (err) {
      onToast?.(err.message);
    } finally {
      setBusyKey(null);
    }
  };

  const copyAttachCmd = async (tmuxName) => {
    const cmd = `tmux attach -t ${tmuxName}`;
    try {
      await navigator.clipboard.writeText(cmd);
      onToast?.(`Copied: ${cmd}`);
    } catch {
      onToast?.(cmd);
    }
  };

  const updateMonitorConfig = async (patch) => {
    try {
      const res = await fetch('/api/dev-monitor/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw new Error('Failed to update monitor config');
    } catch (err) {
      onToast?.(err.message);
    }
  };

  const handleForwardDevError = async (errEntry) => {
    setBusyKey(`fwd-${errEntry.id}`);
    try {
      const res = await fetch(`/api/dev-monitor/errors/${encodeURIComponent(errEntry.id)}/forward`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to forward error');
      onToast?.(`Forwarded error to ${json.target?.label || 'worker'}`);
    } catch (err) {
      onToast?.(err.message);
    } finally {
      setBusyKey(null);
    }
  };

  const handleDismissDevError = async (errId) => {
    try {
      await fetch(`/api/dev-monitor/errors/${encodeURIComponent(errId)}`, { method: 'DELETE' });
    } catch {
      // ignore
    }
  };

  const handleClearDevErrors = async () => {
    try {
      await fetch('/api/dev-monitor/errors', { method: 'DELETE' });
    } catch {
      // ignore
    }
  };

  if (!open) return null;

  const counts = {
    all: (data.servers || []).filter((s) => showSystem || !s.isSystem).length,
    kli: (data.servers || []).filter((s) => s.sourceType === 'kli').length,
    tmux: (data.servers || []).filter((s) => s.sourceType === 'tmux').length,
    standalone: (data.servers || []).filter((s) => (showSystem || !s.isSystem) && s.sourceType === 'standalone').length,
  };

  return (
    <aside className="side-drawer servers-drawer">
      <div className="drawer-header">
        <div className="drawer-title">
          <Server size={14} color="var(--accent-primary)" />
          <span>Local Servers &amp; Tmux</span>
          <span className="drawer-badge">{counts.all}</span>
        </div>
        <div className="drawer-actions">
          <button
            type="button"
            className="mini-icon-btn"
            onClick={loadServers}
            title="Refresh ports & tmux sessions"
          >
            <RefreshCw size={13} className={loading ? 'spin' : ''} />
          </button>
          <button type="button" className="mini-icon-btn" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="servers-toolbar">
        <input
          type="text"
          className="servers-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter by port, app, path, tmux..."
        />
        <div className="servers-filter-row">
          <div className="servers-tabs">
            {[
              ['all', `All (${counts.all})`],
              ['kli', `KLI (${counts.kli})`],
              ['tmux', `Ext tmux (${counts.tmux})`],
              ['standalone', `Other (${counts.standalone})`],
            ].map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`servers-tab ${filter === key ? 'active' : ''}`}
                onClick={() => setFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="servers-sys-toggle" title="Include macOS background daemons">
            <input
              type="checkbox"
              checked={showSystem}
              onChange={(e) => setShowSystem(e.target.checked)}
            />
            <span>System</span>
          </label>
        </div>
      </div>

      <div className="drawer-body">
        {error && <div className="drawer-error">{error}</div>}

        {devMonitor && (
          <div className="drawer-section dev-monitor-panel" style={{ marginBottom: 14 }}>
            <div className="dev-monitor-header">
              <div className="drawer-section-title" style={{ marginBottom: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
                <AlertTriangle size={12} color={devMonitor.unreadCount > 0 ? 'var(--accent-danger)' : 'var(--accent-primary)'} />
                <span>Dev Log Monitor</span>
                <span className="drawer-badge">
                  {(devMonitor.monitoredServers || []).length} watched
                </span>
              </div>
              {(devMonitor.errors || []).length > 0 && (
                <button
                  type="button"
                  className="mini-text-btn"
                  onClick={handleClearDevErrors}
                  title="Clear captured dev server errors"
                >
                  Clear
                </button>
              )}
            </div>

            <div className="dev-monitor-toggles">
              <label className="servers-sys-toggle" title="Watch KLI-managed dev server panes for runtime/bundler/500 errors">
                <input
                  type="checkbox"
                  checked={Boolean(devMonitor.config?.enabled)}
                  onChange={(e) => updateMonitorConfig({ enabled: e.target.checked })}
                />
                <span>Watch logs</span>
              </label>
              <label className="servers-sys-toggle" title="Automatically forward new errors to the project's agy worker">
                <input
                  type="checkbox"
                  checked={Boolean(devMonitor.config?.autoForward)}
                  disabled={!devMonitor.config?.enabled}
                  onChange={(e) => updateMonitorConfig({ autoForward: e.target.checked })}
                />
                <span>Auto-forward</span>
              </label>
              <label className="servers-sys-toggle" title="Only auto-forward when the project's agy worker is idle (not mid-turn)">
                <input
                  type="checkbox"
                  checked={Boolean(devMonitor.config?.onlyWhenIdle)}
                  disabled={!devMonitor.config?.enabled || !devMonitor.config?.autoForward}
                  onChange={(e) => updateMonitorConfig({ onlyWhenIdle: e.target.checked })}
                />
                <span>Idle only</span>
              </label>
            </div>

            {(devMonitor.errors || []).length > 0 && (
              <div className="dev-errors-list">
                {devMonitor.errors.slice(0, 12).map((errItem) => (
                  <div key={errItem.id} className="dev-error-card">
                    <div className="dev-error-top">
                      <span className="dev-error-src">{errItem.serverLabel}</span>
                      <span className={`dev-error-pill ${errItem.forwarded ? 'forwarded' : 'new'}`}>
                        {errItem.forwarded
                          ? `Sent → ${errItem.forwardedToLabel || 'worker'}`
                          : errItem.status === 'worker_busy'
                            ? 'Worker busy'
                            : 'New'}
                      </span>
                      <span className="dev-error-time">
                        {new Date(errItem.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                      </span>
                    </div>
                    <pre className="dev-error-snippet">{errItem.snippet}</pre>
                    <div className="dev-error-actions">
                      <button
                        type="button"
                        className="mini-text-btn"
                        disabled={busyKey === `fwd-${errItem.id}`}
                        onClick={() => handleForwardDevError(errItem)}
                        title="Send this error to the project's agy worker"
                      >
                        <Send size={11} />
                        <span>{errItem.forwarded ? 'Resend to Worker' : 'Send to Worker'}</span>
                      </button>
                      <button
                        type="button"
                        className="mini-text-btn"
                        onClick={() => handleDismissDevError(errItem.id)}
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {projectDevs.length > 0 && (
          <div className="drawer-section" style={{ marginBottom: 14 }}>
            <div className="drawer-section-title">
              Project Dev Servers (Auto-Port · npm run dev)
            </div>
            <div className="servers-list">
              {projectDevs
                .filter((p) => {
                  const q = query.trim().toLowerCase();
                  if (!q) return true;
                  return (
                    p.projectName.toLowerCase().includes(q) ||
                    (p.framework || '').toLowerCase().includes(q) ||
                    (p.runningServers || []).some((s) => String(s.port).includes(q))
                  );
                })
                .map((proj) => {
                  const running = proj.runningServers || [];
                  const isRunning = running.length > 0;
                  const firstSrv = running[0] || null;
                  return (
                    <div key={proj.projectId} className="server-card">
                      <div className="server-card-top">
                        <span className="server-cmd">{proj.projectName}</span>
                        {proj.framework && (
                          <span className="server-source-pill standalone">{proj.framework}</span>
                        )}
                        {running.map((r) => (
                          <a
                            key={r.id}
                            href={r.url}
                            target="_blank"
                            rel="noreferrer"
                            className="server-port-link"
                            title={`Open ${r.url} (${r.sourceType})`}
                          >
                            <span>:{r.port}</span>
                            <ExternalLink size={10} />
                          </a>
                        ))}
                        {!isRunning && proj.preferredPort && (
                          <span className="server-pid">pref :{proj.preferredPort}</span>
                        )}
                      </div>
                      <div className="server-card-actions">
                        <span className="server-pid">
                          {isRunning
                            ? `${firstSrv.sourceType}${firstSrv.tmuxLabel ? ` · ${firstSrv.tmuxLabel}` : ''}`
                            : proj.savedCommand
                              ? `cmd: ${proj.savedCommand}${proj.savedExtraArgs ? ` ${proj.savedExtraArgs}` : ''}`
                              : proj.hasDevScript
                                ? `npm run dev${proj.savedExtraArgs ? ` -- ${proj.savedExtraArgs}` : ' ready'}`
                                : 'no dev script'}
                        </span>
                        <div className="server-btn-group">
                          <button
                            type="button"
                            className={`server-action-btn ${editingDevProjId === proj.projectId ? 'primary' : ''}`}
                            onClick={() => openDevArgsEditor(proj)}
                            title="Configure extra npm run dev args or custom command"
                          >
                            <SlidersHorizontal size={10} />
                            <span>Args</span>
                          </button>
                          {!isRunning && (proj.hasDevScript || proj.savedCommand) && (
                            <button
                              type="button"
                              className="server-action-btn primary"
                              disabled={busyKey === `dev-start-${proj.projectId}`}
                              onClick={() => handleProjectDevAction(proj, 'start')}
                              title="Start dev server on an auto-allocated free port in KLI"
                            >
                              <Play size={10} />
                              <span>Start</span>
                            </button>
                          )}
                          {isRunning && (
                            <>
                              {firstSrv?.sourceType === 'kli' && firstSrv.tmuxName && (
                                <button
                                  type="button"
                                  className="server-action-btn"
                                  onClick={() => onFocusSession?.(firstSrv.tmuxName)}
                                  title="Focus server terminal in KLI"
                                >
                                  <ArrowUpRight size={10} />
                                </button>
                              )}
                              <button
                                type="button"
                                className="server-action-btn"
                                disabled={busyKey === `dev-restart-${proj.projectId}`}
                                onClick={() => handleProjectDevAction(proj, 'restart')}
                                title="Restart dev server cleanly in KLI"
                              >
                                <RotateCw size={10} />
                                <span>Restart</span>
                              </button>
                              <button
                                type="button"
                                className="server-action-btn"
                                disabled={busyKey === `dev-move-${proj.projectId}`}
                                onClick={() => handleMovePortPrompt(proj)}
                                title="Move server to a new port or into KLI"
                              >
                                <ArrowRightLeft size={10} />
                                <span>Move</span>
                              </button>
                              <button
                                type="button"
                                className="server-action-btn danger"
                                disabled={busyKey === `dev-stop-${proj.projectId}`}
                                onClick={() => handleProjectDevAction(proj, 'stop')}
                                title="Stop dev server"
                              >
                                <Square size={10} />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                      {editingDevProjId === proj.projectId && (
                        <div className="dev-args-editor">
                          <label className="dev-args-field">
                            <span>Extra args (appended to npm run dev --)</span>
                            <input
                              type="text"
                              placeholder="e.g. --host --open or --turbo"
                              value={devExtraArgsDraft}
                              onChange={(e) => setDevExtraArgsDraft(e.target.value)}
                            />
                          </label>
                          <label className="dev-args-field">
                            <span>Custom command override (optional)</span>
                            <input
                              type="text"
                              placeholder="Leave blank to use npm run dev + auto-port"
                              value={devCmdDraft}
                              onChange={(e) => setDevCmdDraft(e.target.value)}
                            />
                          </label>
                          <div className="dev-args-actions">
                            <button
                              type="button"
                              className="server-action-btn"
                              onClick={() => setEditingDevProjId(null)}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              className="server-action-btn"
                              disabled={busyKey === `dev-cfg-${proj.projectId}`}
                              onClick={() => saveDevConfig(proj)}
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              className="server-action-btn primary"
                              disabled={busyKey === `dev-cfg-${proj.projectId}`}
                              onClick={() =>
                                saveDevConfig(proj, { andAction: isRunning ? 'restart' : 'start' })
                              }
                            >
                              {isRunning ? 'Save & Restart' : 'Save & Start'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>
          </div>
        )}

        <div className="drawer-section">
          <div className="drawer-section-title">
            Listening Ports ({filteredServers.length})
          </div>
          {filteredServers.length === 0 ? (
            <div className="drawer-empty" style={{ padding: '10px 0' }}>
              No matching listening servers found.
            </div>
          ) : (
            <div className="servers-list">
              {filteredServers.map((srv) => (
                <div key={srv.id} className="server-card">
                  <div className="server-card-top">
                    <a
                      href={srv.url}
                      target="_blank"
                      rel="noreferrer"
                      className="server-port-link"
                      title={`Open ${srv.url}`}
                    >
                      <span>:{srv.port}</span>
                      <ExternalLink size={10} />
                    </a>
                    <span className="server-cmd" title={srv.args}>
                      {srv.command}
                    </span>
                    <span className={`server-source-pill ${srv.sourceType}`}>
                      {srv.sourceType === 'kli'
                        ? `kli · ${srv.tmuxLabel}`
                        : srv.sourceType === 'tmux'
                          ? `tmux · ${srv.tmuxName}`
                          : 'standalone'}
                    </span>
                  </div>

                  {srv.args && srv.args !== srv.command && (
                    <div className="server-args" title={srv.args}>
                      {srv.args}
                    </div>
                  )}

                  {srv.cwd && (
                    <div className="server-cwd" title={srv.cwd}>
                      <FolderOpen size={10} />
                      <span>{shortPath(srv.cwd)}</span>
                    </div>
                  )}

                  <div className="server-card-actions">
                    <span className="server-pid">
                      pid {srv.pid}
                      {srv.isSelf ? ' (kli)' : ''}
                    </span>
                    <div className="server-btn-group">
                      {srv.sourceType === 'kli' && srv.tmuxName && (
                        <button
                          type="button"
                          className="server-action-btn primary"
                          onClick={() => onFocusSession?.(srv.tmuxName)}
                          title={`Switch to KLI worker "${srv.tmuxLabel}"`}
                        >
                          <ArrowUpRight size={11} />
                          <span>Focus</span>
                        </button>
                      )}
                      {srv.sourceType === 'tmux' && srv.tmuxName && (
                        <>
                          <button
                            type="button"
                            className="server-action-btn primary"
                            disabled={busyKey === `adopt-${srv.tmuxName}`}
                            onClick={() => handleAdoptTmux(srv.tmuxName, srv.cwd)}
                            title="Move this Mac Terminal tmux session into KLI without stopping it"
                          >
                            <Download size={11} />
                            <span>Adopt to KLI</span>
                          </button>
                          <button
                            type="button"
                            className="server-action-btn"
                            onClick={() => copyAttachCmd(srv.tmuxName)}
                            title={`Copy: tmux attach -t ${srv.tmuxName}`}
                          >
                            <Copy size={11} />
                          </button>
                        </>
                      )}
                      {!srv.isSelf && (
                        <button
                          type="button"
                          className="server-action-btn danger"
                          disabled={busyKey === `kill-${srv.id}`}
                          onClick={() => handleStopPid(srv)}
                          title={`Send SIGTERM to PID ${srv.pid}`}
                        >
                          <Square size={10} />
                          <span>Stop</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {(filter === 'all' || filter === 'tmux') && (
          <div className="drawer-section" style={{ marginTop: 14 }}>
            <div className="drawer-section-title">
              External tmux Sessions ({filteredExternalTmux.length})
            </div>
            {filteredExternalTmux.length === 0 ? (
              <div className="drawer-empty" style={{ padding: '8px 0' }}>
                No non-KLI tmux sessions running.
              </div>
            ) : (
              <div className="servers-list">
                {filteredExternalTmux.map((sess) => (
                  <div key={sess.tmuxName} className="server-card">
                    <div className="server-card-top">
                      <Terminal size={12} color="var(--accent-sky)" />
                      <span className="server-cmd">{sess.tmuxName}</span>
                      {sess.attached && <span className="server-source-pill tmux">attached</span>}
                      {(sess.ports || []).map((p) => (
                        <a
                          key={p.port}
                          href={`http://localhost:${p.port}`}
                          target="_blank"
                          rel="noreferrer"
                          className="server-port-link"
                        >
                          :{p.port}
                        </a>
                      ))}
                    </div>
                    {sess.currentPath && (
                      <div className="server-cwd" title={sess.currentPath}>
                        <FolderOpen size={10} />
                        <span>
                          {shortPath(sess.currentPath)} · {sess.currentCommand || 'shell'}
                        </span>
                      </div>
                    )}
                    <div className="server-card-actions">
                      <span className="server-pid">
                        {sess.windows} win
                      </span>
                      <div className="server-btn-group">
                        <button
                          type="button"
                          className="server-action-btn primary"
                          disabled={busyKey === `adopt-${sess.tmuxName}`}
                          onClick={() => handleAdoptTmux(sess.tmuxName, sess.currentPath)}
                          title="Bring this tmux session into KLI's sidebar & tabs"
                        >
                          <Download size={11} />
                          <span>Adopt to KLI</span>
                        </button>
                        <button
                          type="button"
                          className="server-action-btn"
                          onClick={() => copyAttachCmd(sess.tmuxName)}
                          title={`Copy: tmux attach -t ${sess.tmuxName}`}
                        >
                          <Copy size={11} />
                        </button>
                        <button
                          type="button"
                          className="server-action-btn danger"
                          disabled={busyKey === `killtmux-${sess.tmuxName}`}
                          onClick={() => handleKillExternalTmux(sess.tmuxName)}
                          title={`Kill tmux session ${sess.tmuxName}`}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
