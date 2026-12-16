import React, { useEffect, useState } from 'react';
import { Sliders, X, Lock, Bell, RefreshCw } from 'lucide-react';

export default function UsageSettingsModal({
  config,
  authStatus,
  notificationsEnabled,
  onToggleNotifications,
  onAuthChanged,
  onClose,
  onSave,
}) {
  const [autocompactEnabled, setAutocompactEnabled] = useState(
    config?.autocompactEnabled ?? true
  );
  const [autocompactThresholdPct, setAutocompactThresholdPct] = useState(
    config?.autocompactThresholdPct || 80
  );
  const [authEnabled, setAuthEnabled] = useState(Boolean(authStatus?.enabled));
  const [authToken, setAuthToken] = useState('');
  const [authError, setAuthError] = useState(null);
  const [saving, setSaving] = useState(false);

  const [updaterState, setUpdaterState] = useState(null);
  const [updaterEnabled, setUpdaterEnabled] = useState(true);
  const [updaterTime, setUpdaterTime] = useState('05:00');
  const [updaterOnlyOnUpgrade, setUpdaterOnlyOnUpgrade] = useState(false);
  const [updaterRunning, setUpdaterRunning] = useState(false);
  const [updaterNotice, setUpdaterNotice] = useState(null);

  useEffect(() => {
    let active = true;
    fetch('/api/system/agy-updater')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setUpdaterState(data);
        setUpdaterEnabled(data.config?.enabled ?? true);
        const hh = String(data.config?.hour ?? 5).padStart(2, '0');
        const mm = String(data.config?.minute ?? 0).padStart(2, '0');
        setUpdaterTime(`${hh}:${mm}`);
        setUpdaterOnlyOnUpgrade(Boolean(data.config?.restartOnlyOnUpgrade));
        setUpdaterRunning(Boolean(data.running));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const handleRunUpdateNow = async () => {
    if (
      !window.confirm(
        'Run `agy update` now and restart KLI, all KLI tmux sessions, and all workers (--resume)?'
      )
    ) {
      return;
    }
    setUpdaterRunning(true);
    setUpdaterNotice('Running `agy update`…');
    try {
      const res = await fetch('/api/system/agy-updater/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Update failed');
      setUpdaterState(data.state || updaterState);
      if (data.lastRun?.restartTriggered) {
        setUpdaterNotice('Updated! Restarting KLI, tmux & workers…');
        setTimeout(() => window.location.reload(), 4500);
      } else {
        setUpdaterNotice(
          `agy ${data.lastRun?.versionAfter || ''} checked (${
            data.lastRun?.upgraded ? 'upgraded' : 'already up to date'
          }).`
        );
      }
    } catch (err) {
      setUpdaterNotice(`Error: ${err.message}`);
    } finally {
      setUpdaterRunning(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setAuthError(null);
    try {
      await onSave({
        autocompactEnabled,
        autocompactThresholdPct: Number(autocompactThresholdPct),
      });
      if (updaterState) {
        const [hStr, mStr] = String(updaterTime || '05:00').split(':');
        await fetch('/api/system/agy-updater/config', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            enabled: updaterEnabled,
            hour: Number(hStr),
            minute: Number(mStr),
            restartOnlyOnUpgrade: updaterOnlyOnUpgrade,
          }),
        });
      }
      if (!authStatus?.fromEnv && (authEnabled !== Boolean(authStatus?.enabled) || authToken.trim())) {
        const res = await fetch('/api/auth/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            enabled: authEnabled,
            token: authToken.trim() || undefined,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to update auth config');
        onAuthChanged?.();
      }
      onClose();
    } catch (err) {
      setAuthError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="modal-card" onClick={(e) => e.stopPropagation()} onSubmit={handleSubmit}>
        <div className="modal-header">
          <span className="modal-title">
            <Sliders size={15} color="var(--accent-primary)" />
            Autocompact Settings
          </span>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
            Context window, 5-hour quota, and daily quota are deduced automatically from{' '}
            <code>agy</code> output and <code>/usage</code>.
          </p>

          <label className="checkbox-row" style={{ marginTop: 2 }}>
            <input
              type="checkbox"
              checked={autocompactEnabled}
              onChange={(e) => setAutocompactEnabled(e.target.checked)}
            />
            <span>Automatically send /compact when context crosses threshold</span>
          </label>

          <div className="field">
            <label>Autocompact Threshold: {autocompactThresholdPct}%</label>
            <input
              type="range"
              min="20"
              max="95"
              value={autocompactThresholdPct}
              onChange={(e) => setAutocompactThresholdPct(Number(e.target.value))}
              disabled={!autocompactEnabled}
            />
          </div>

          <hr style={{ border: 'none', borderTop: '1px solid var(--border-subtle)', margin: '4px 0' }} />

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={Boolean(notificationsEnabled)}
              onChange={(e) => onToggleNotifications?.(e.target.checked)}
            />
            <Bell size={13} color="var(--accent-primary)" />
            <span>Browser notifications on worker approval / autocompact</span>
          </label>

          <div className="field">
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={authEnabled}
                disabled={Boolean(authStatus?.fromEnv)}
                onChange={(e) => setAuthEnabled(e.target.checked)}
              />
              <Lock size={13} color="var(--accent-amber)" />
              <span>
                Require PIN / Token for remote access
                {authStatus?.fromEnv ? ' (set via KLI_AUTH_TOKEN)' : ''}
              </span>
            </label>
            {authEnabled && !authStatus?.fromEnv && (
              <input
                type="password"
                placeholder={
                  authStatus?.enabled ? 'Enter new PIN/token to change (min 4 chars)' : 'Set PIN or token (min 4 chars)'
                }
                value={authToken}
                onChange={(e) => setAuthToken(e.target.value)}
              />
            )}
          </div>
          {authError && <div className="drawer-error">{authError}</div>}

          <hr style={{ border: 'none', borderTop: '1px solid var(--border-subtle)', margin: '6px 0' }} />

          <div className="field">
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={updaterEnabled}
                onChange={(e) => setUpdaterEnabled(e.target.checked)}
              />
              <RefreshCw size={13} color="var(--accent-primary)" />
              <span>Nightly agy auto-update + restart KLI, tmux & workers</span>
            </label>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6, flexWrap: 'wrap' }}>
              <input
                type="time"
                value={updaterTime}
                disabled={!updaterEnabled}
                onChange={(e) => setUpdaterTime(e.target.value)}
                style={{ width: 115, fontFamily: 'var(--font-mono)', fontSize: 12 }}
              />
              <label className="checkbox-row" style={{ fontSize: 11.5, margin: 0 }}>
                <input
                  type="checkbox"
                  checked={updaterOnlyOnUpgrade}
                  disabled={!updaterEnabled}
                  onChange={(e) => setUpdaterOnlyOnUpgrade(e.target.checked)}
                />
                <span>Restart only if version changed</span>
              </label>
              <button
                type="button"
                className="btn-ghost"
                disabled={updaterRunning}
                onClick={handleRunUpdateNow}
                style={{ marginLeft: 'auto', fontSize: 11.5, whiteSpace: 'nowrap' }}
              >
                {updaterRunning ? 'Updating…' : 'Update & Restart Now'}
              </button>
            </div>
            {updaterState && (
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 5 }}>
                Current: <code>{updaterState.currentVersion || 'unknown'}</code>
                {updaterState.nextRunAt && updaterEnabled
                  ? ` · Next: ${new Date(updaterState.nextRunAt).toLocaleString([], {
                      month: 'short',
                      day: 'numeric',
                      hour: 'numeric',
                      minute: '2-digit',
                    })}`
                  : ''}
                {updaterState.lastRun?.finishedAt
                  ? ` · Last: ${updaterState.lastRun.ok ? 'OK' : 'Failed'} (${
                      updaterState.lastRun.versionAfter || 'n/a'
                    })`
                  : ''}
              </div>
            )}
            {updaterNotice && (
              <div style={{ fontSize: 11.5, color: 'var(--accent-primary)', marginTop: 4 }}>
                {updaterNotice}
              </div>
            )}
          </div>

          <div className="form-field" style={{ marginTop: 10 }}>
            <label>KLI MCP Server (for agy / MCP clients)</label>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input
                type="text"
                readOnly
                value="node /Users/knoh/data/kli/server/mcp.js"
                style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}
              />
              <button
                type="button"
                className="btn-ghost"
                style={{ whiteSpace: 'nowrap', fontSize: 11 }}
                onClick={async () => {
                  const snippet = JSON.stringify(
                    {
                      mcpServers: {
                        kli: {
                          command: 'node',
                          args: ['/Users/knoh/data/kli/server/mcp.js'],
                        },
                      },
                    },
                    null,
                    2
                  );
                  try {
                    await navigator.clipboard.writeText(snippet);
                  } catch {
                    // ignore
                  }
                }}
              >
                Copy JSON
              </button>
            </div>
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}
