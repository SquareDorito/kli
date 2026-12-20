import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Sparkles } from 'lucide-react';
import TopBar from './components/TopBar.jsx';
import ProjectSidebar from './components/ProjectSidebar.jsx';
import TerminalPane from './components/TerminalPane.jsx';
import NewSessionModal from './components/NewSessionModal.jsx';
import AddProjectModal from './components/AddProjectModal.jsx';
import UsageSettingsModal from './components/UsageSettingsModal.jsx';
import CommandPalette from './components/CommandPalette.jsx';
import GitDiffDrawer from './components/GitDiffDrawer.jsx';
import UsageHistoryDrawer from './components/UsageHistoryDrawer.jsx';
import LocalServersDrawer from './components/LocalServersDrawer.jsx';
import TasksDrawer from './components/TasksDrawer.jsx';
import WorkerMessagingModal from './components/WorkerMessagingModal.jsx';
import FilePreviewModal from './components/FilePreviewModal.jsx';
import AuthGateModal from './components/AuthGateModal.jsx';

export default function App() {
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem('kli-theme') || 'dark';
    } catch {
      return 'dark';
    }
  });
  const [projects, setProjects] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [selectedProjectId, setSelectedProjectId] = useState(() => {
    try {
      return localStorage.getItem('kli-selected-project') || null;
    } catch {
      return null;
    }
  });
  const [activeSessionName, setActiveSessionName] = useState(() => {
    try {
      return localStorage.getItem('kli-active-session') || null;
    } catch {
      return null;
    }
  });
  const [usage, setUsage] = useState(null);
  const [envHealth, setEnvHealth] = useState(null);
  const [ptyBackend, setPtyBackend] = useState(null);

  const [newSessionProjectId, setNewSessionProjectId] = useState(null);
  const [showNewSession, setShowNewSession] = useState(false);
  const [showAddProject, setShowAddProject] = useState(false);
  const [showUsageSettings, setShowUsageSettings] = useState(false);
  const [showPalette, setShowPalette] = useState(false);
  const [showGitDiff, setShowGitDiff] = useState(false);
  const [showUsageHistory, setShowUsageHistory] = useState(false);
  const [showLocalServers, setShowLocalServers] = useState(false);
  const [showTasks, setShowTasks] = useState(false);
  const [tasksRefreshToken, setTasksRefreshToken] = useState(0);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [showMessaging, setShowMessaging] = useState(false);
  const [filePreviewTarget, setFilePreviewTarget] = useState(null);
  const [attentionSessions, setAttentionSessions] = useState({});
  const [portsBySession, setPortsBySession] = useState({});
  const [devMonitor, setDevMonitor] = useState({
    config: { enabled: true, autoForward: true, onlyWhenIdle: true },
    errors: [],
    unreadCount: 0,
    monitoredServers: [],
  });
  const [githubStatus, setGithubStatus] = useState({
    config: { enabled: true, notifyOnCiFail: true, notifyOnCiPass: true, onlyWhenIdle: true },
    ghAvailable: null,
    workers: {},
    events: [],
  });
  const [tabOrder, setTabOrder] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('kli-worker-order') || '[]');
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  });
  const [projectOrder, setProjectOrder] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('kli-project-order') || '[]');
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  });
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    try {
      const n = Number(localStorage.getItem('kli-sidebar-width'));
      return Number.isFinite(n) && n >= 200 && n <= 520 ? n : 276;
    } catch {
      return 276;
    }
  });
  const [authStatus, setAuthStatus] = useState({ enabled: false, authenticated: true });
  const [notificationsEnabled, setNotificationsEnabled] = useState(() => {
    try {
      return localStorage.getItem('kli-notifications') === '1';
    } catch {
      return false;
    }
  });
  const [compacting, setCompacting] = useState(false);
  const [restartingAll, setRestartingAll] = useState(false);
  const [toast, setToast] = useState(null);
  const [preferredBackend, setPreferredBackend] = useState(() => {
    try {
      return localStorage.getItem('kli-preferred-backend') === 'rex' ? 'rex' : 'tmux';
    } catch {
      return 'tmux';
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('kli-preferred-backend', preferredBackend);
    } catch {
      // ignore
    }
  }, [preferredBackend]);

  const effectiveBackend = envHealth?.rex ? preferredBackend : 'tmux';

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('kli-theme', theme);
    } catch {
      // ignore
    }
    fetch('/api/theme', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme }),
    }).catch(() => {});
  }, [theme]);

  useEffect(() => {
    try {
      if (activeSessionName) localStorage.setItem('kli-active-session', activeSessionName);
      else localStorage.removeItem('kli-active-session');
    } catch {
      // ignore
    }
  }, [activeSessionName]);

  useEffect(() => {
    try {
      if (selectedProjectId) localStorage.setItem('kli-selected-project', selectedProjectId);
      else localStorage.removeItem('kli-selected-project');
    } catch {
      // ignore
    }
  }, [selectedProjectId]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const showToast = useCallback((message) => {
    setToast(message);
    setTimeout(() => {
      setToast((prev) => (prev === message ? null : prev));
    }, 3500);
  }, []);

  const checkAuth = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/status');
      const data = await res.json();
      setAuthStatus(data);
      return data.authenticated;
    } catch {
      return true;
    }
  }, []);

  const refreshAll = useCallback(async ({ full = true } = {}) => {
    try {
      if (full) {
        const authed = await checkAuth();
        if (!authed) return;
      }

      const projUrl = full ? '/api/projects' : '/api/projects?reconcile=0';
      const requests = full
        ? [
            fetch(projUrl),
            fetch('/api/health'),
            fetch('/api/usage'),
            fetch('/api/ports'),
            fetch('/api/github/status').catch(() => ({ ok: false })),
          ]
        : [fetch(projUrl), fetch('/api/ports')];

      const responses = await Promise.all(requests);
      const projRes = responses[0];
      if (projRes.status === 401) {
        await checkAuth();
        return;
      }
      const portsRes = full ? responses[3] : responses[1];
      const healthRes = full ? responses[1] : null;
      const usageRes = full ? responses[2] : null;
      const ghRes = full ? responses[4] : null;

      const projData = await projRes.json();
      const portsData = portsRes?.ok ? await portsRes.json() : { ports: {} };
      const healthData = healthRes?.ok ? await healthRes.json() : null;
      const usageData = usageRes?.ok ? await usageRes.json() : null;
      const ghData = ghRes?.ok ? await ghRes.json() : null;

      const nextProjects = projData.projects || [];
      const nextSessions = projData.sessions || [];
      setProjects(nextProjects);
      setSessions(nextSessions);
      if (healthData) setEnvHealth(healthData.env || null);
      if (projData.usage || usageData) setUsage(projData.usage || usageData);
      setPortsBySession(portsData.ports || {});
      if (ghData) setGithubStatus(ghData);

      setSelectedProjectId((prev) => {
        if (prev && nextProjects.some((p) => p.id === prev)) return prev;
        return nextProjects[0]?.id || null;
      });
      setActiveSessionName((prev) => {
        if (prev && nextSessions.some((s) => s.tmuxName === prev)) return prev;
        const firstWorker = nextSessions.find((s) => s.kind !== 'server' && !s.suspended);
        return firstWorker?.tmuxName || nextSessions[0]?.tmuxName || null;
      });
    } catch {
      // backend may still be starting
    }
  }, [checkAuth]);

  const sortByOrder = (items, orderList, getKey) => {
    if (!orderList.length) return items;
    const rank = new Map(orderList.map((id, i) => [id, i]));
    return [...items].sort((a, b) => {
      const ra = rank.has(getKey(a)) ? rank.get(getKey(a)) : 9999;
      const rb = rank.has(getKey(b)) ? rank.get(getKey(b)) : 9999;
      return ra - rb;
    });
  };

  const orderedSessions = useMemo(
    () => sortByOrder(sessions, tabOrder, (s) => s.tmuxName),
    [sessions, tabOrder]
  );

  // Hide KLI-managed dev server sessions from the main sidebar & worker shortcuts
  // (they remain managed under the hood in Local Servers and viewable via "Logs")
  const visibleWorkerSessions = useMemo(
    () => orderedSessions.filter((s) => s.kind !== 'server'),
    [orderedSessions]
  );

  const orderedProjects = useMemo(
    () => sortByOrder(projects, projectOrder, (p) => p.id),
    [projects, projectOrder]
  );

  // Global shortcuts: Esc closes modals/drawers, Cmd+Shift+P palette, Cmd/Option/Ctrl+Shift+Up/Down projects, Option/Ctrl+Up/Down workers
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !showPalette) {
        if (filePreviewTarget) {
          e.preventDefault();
          e.stopPropagation();
          setFilePreviewTarget(null);
          return;
        }
        if (showNewSession) {
          e.preventDefault();
          e.stopPropagation();
          setShowNewSession(false);
          return;
        }
        if (showAddProject) {
          e.preventDefault();
          e.stopPropagation();
          setShowAddProject(false);
          return;
        }
        if (showUsageSettings) {
          e.preventDefault();
          e.stopPropagation();
          setShowUsageSettings(false);
          return;
        }
        if (showMessaging) {
          e.preventDefault();
          e.stopPropagation();
          setShowMessaging(false);
          return;
        }
        if (showGitDiff) {
          e.preventDefault();
          e.stopPropagation();
          setShowGitDiff(false);
          return;
        }
        if (showUsageHistory) {
          e.preventDefault();
          e.stopPropagation();
          setShowUsageHistory(false);
          return;
        }
        if (showLocalServers) {
          e.preventDefault();
          e.stopPropagation();
          setShowLocalServers(false);
          return;
        }
        if (showTasks) {
          e.preventDefault();
          e.stopPropagation();
          setShowTasks(false);
          return;
        }
      }

      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        e.stopPropagation();
        setShowPalette((prev) => !prev);
        return;
      }

      const isNavMod =
        (e.altKey && !e.ctrlKey && !e.metaKey) ||
        (e.ctrlKey && !e.altKey && !e.metaKey) ||
        (e.metaKey && e.shiftKey && !e.altKey && !e.ctrlKey);
      if (isNavMod && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        const delta = e.key === 'ArrowDown' ? 1 : -1;

        if (e.shiftKey) {
          if (!orderedProjects.length) return;
          e.preventDefault();
          e.stopPropagation();
          const curProjId =
            (orderedSessions.find((s) => s.tmuxName === activeSessionName)?.projectId) ||
            selectedProjectId ||
            orderedProjects[0]?.id;
          const idx = orderedProjects.findIndex((p) => p.id === curProjId);
          const nextIdx =
            idx === -1 ? 0 : (idx + delta + orderedProjects.length) % orderedProjects.length;
          const nextProj = orderedProjects[nextIdx];
          setSelectedProjectId(nextProj.id);
          const projSess = visibleWorkerSessions.find(
            (s) => s.projectId === nextProj.id || (!s.projectId && s.projectPath === nextProj.path)
          );
          if (projSess) {
            setActiveSessionName(projSess.tmuxName);
          }
        } else {
          const curProjId =
            (orderedSessions.find((s) => s.tmuxName === activeSessionName)?.projectId) ||
            selectedProjectId ||
            orderedProjects[0]?.id;
          const curProj = orderedProjects.find((p) => p.id === curProjId);
          const projWorkers = curProj
            ? visibleWorkerSessions.filter(
                (s) => s.projectId === curProj.id || (!s.projectId && s.projectPath === curProj.path)
              )
            : visibleWorkerSessions;
          if (projWorkers.length < 2) return;
          e.preventDefault();
          e.stopPropagation();
          const curIdx = projWorkers.findIndex((s) => s.tmuxName === activeSessionName);
          const nextIdx =
            curIdx === -1 ? 0 : (curIdx + delta + projWorkers.length) % projWorkers.length;
          setActiveSessionName(projWorkers[nextIdx].tmuxName);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    orderedProjects,
    orderedSessions,
    visibleWorkerSessions,
    selectedProjectId,
    activeSessionName,
    showPalette,
    filePreviewTarget,
    showNewSession,
    showAddProject,
    showUsageSettings,
    showMessaging,
    showGitDiff,
    showUsageHistory,
    showLocalServers,
    showTasks,
  ]);

  useEffect(() => {
    refreshAll({ full: true });
    const interval = setInterval(() => {
      if (!document.hidden) {
        refreshAll({ full: false });
      }
    }, 12000);
    const onVisibilityChange = () => {
      if (!document.hidden) {
        refreshAll({ full: false });
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [refreshAll]);

  // Live WebSocket for usage & autocompact events
  useEffect(() => {
    let ws;
    let reconnectTimer;

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws/events`);
      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'usage' && msg.snapshot) {
            setUsage(msg.snapshot);
          } else if (msg.type === 'autocompact-fired') {
            if (msg.snapshot) setUsage(msg.snapshot);
            showToast(
              `Auto-compact triggered (${Math.round(msg.contextPct)}% ≥ ${msg.thresholdPct}%) → sent /compact`
            );
          } else if (msg.type === 'compact' && msg.usage) {
            setUsage(msg.usage);
          } else if (msg.type === 'session-attention' && msg.tmuxName) {
            setAttentionSessions((prev) => ({ ...prev, [msg.tmuxName]: true }));
            showToast(`Worker needs attention (${msg.snippet || msg.kind})`);
            if (notificationsEnabled && 'Notification' in window && Notification.permission === 'granted') {
              new Notification('KLI Worker Attention', {
                body: `${msg.tmuxName.replace(/^kli_/, '')}: ${msg.snippet || msg.kind}`,
              });
            }
          } else if (msg.type === 'worker-message' && msg.entry) {
            showToast(`Message: ${msg.entry.fromLabel} → ${msg.entry.toLabel}`);
          } else if (msg.type === 'tasks-updated') {
            setTasksRefreshToken((n) => n + 1);
          } else if (msg.type === 'session-renamed' && msg.tmuxName && msg.label) {
            setSessions((prev) =>
              prev.map((s) => (s.tmuxName === msg.tmuxName ? { ...s, label: msg.label } : s))
            );
          } else if (msg.type === 'sessions-restarted') {
            refreshAll();
          } else if (msg.type === 'sessions-restored' && Array.isArray(msg.resumed) && msg.resumed.length > 0) {
            refreshAll();
            showToast(
              `Resumed ${msg.resumed.length} worker${msg.resumed.length === 1 ? '' : 's'} from previous session`
            );
          } else if (msg.type === 'dev-monitor-updated' && msg.state) {
            setDevMonitor(msg.state);
          } else if (msg.type === 'github-status-updated' && msg.state) {
            setGithubStatus(msg.state);
          } else if (msg.type === 'github-ci-event' && msg.event) {
            if (msg.state) setGithubStatus(msg.state);
            const ev = msg.event;
            const ref = ev.prNumber ? `PR #${ev.prNumber}` : ev.branch;
            const verb = ev.ciState === 'failing' ? 'CI failed' : 'CI passed';
            const note = ev.notified
              ? `→ messaged ${ev.workerLabel}`
              : ev.status === 'queued_busy'
                ? `(queued while ${ev.workerLabel} busy)`
                : '';
            showToast(`${verb} on ${ref} ${note}`.trim());
          } else if (msg.type === 'dev-server-error' && msg.error) {
            if (msg.state) setDevMonitor(msg.state);
            const err = msg.error;
            if (msg.autoForwarded && err.forwardedToLabel) {
              showToast(`Dev error (${err.serverLabel}) → forwarded to ${err.forwardedToLabel}`);
            } else {
              showToast(`Dev error (${err.serverLabel}): ${(err.headline || '').slice(0, 72)}`);
            }
            if (notificationsEnabled && 'Notification' in window && Notification.permission === 'granted') {
              new Notification(`Dev Server Error · ${err.serverLabel}`, {
                body: msg.autoForwarded
                  ? `Forwarded to ${err.forwardedToLabel}: ${err.headline}`
                  : err.headline,
              });
            }
          }
        } catch {
          // ignore
        }
      };
      ws.onclose = () => {
        reconnectTimer = setTimeout(connect, 2500);
      };
    };

    connect();
    return () => {
      clearTimeout(reconnectTimer);
      try {
        ws?.close();
      } catch {
        // ignore
      }
    };
  }, [showToast, refreshAll]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.tmuxName === activeSessionName) || null,
    [sessions, activeSessionName]
  );

  // Keep selectedProjectId in sync with activeSession
  useEffect(() => {
    if (!activeSession) return;
    const match =
      projects.find((p) => p.id === activeSession.projectId) ||
      projects.find((p) => !activeSession.projectId && p.path === activeSession.projectPath);
    if (match && match.id !== selectedProjectId) {
      setSelectedProjectId(match.id);
    }
  }, [activeSession, projects, selectedProjectId]);

  const activeProject = useMemo(() => {
    if (activeSession?.projectId) {
      return projects.find((p) => p.id === activeSession.projectId) || null;
    }
    return projects.find((p) => p.id === selectedProjectId) || projects[0] || null;
  }, [projects, selectedProjectId, activeSession]);

  const handleCreateSession = async (payload) => {
    const reqPayload = {
      ...payload,
      backend: payload.backend || effectiveBackend,
    };
    const res = await fetch('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(reqPayload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to launch session');
    // Optimistically select and mount the new terminal immediately without waiting for refreshAll()
    setSessions((prev) =>
      prev.some((s) => s.tmuxName === data.session.tmuxName) ? prev : [...prev, data.session]
    );
    setActiveSessionName(data.session.tmuxName);
    showToast(`Launched ${data.session.backend || 'tmux'} session ${data.session.label}`);
    void refreshAll({ full: false });
  };

  const handleOpenInRex = async (tmuxName) => {
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(tmuxName)}/open-in-rex`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to focus Rex session');
      showToast('Focused session in Rex.app');
    } catch (err) {
      showToast(err.message);
    }
  };

  const handleQuickLaunch = async (opts) => {
    const proj = activeProject || projects[0];
    try {
      await handleCreateSession({
        projectId: proj?.id,
        projectName: proj?.name,
        projectPath: proj?.path,
        ...opts,
      });
    } catch (err) {
      showToast(`Launch failed: ${err.message}`);
    }
  };

  const handleKillSession = async (tmuxName) => {
    await fetch(`/api/sessions/${encodeURIComponent(tmuxName)}`, { method: 'DELETE' });
    if (activeSessionName === tmuxName) {
      setActiveSessionName(null);
    }
    await refreshAll();
    showToast(`Closed tmux session`);
  };

  const handleSuspendSession = async (tmuxName) => {
    const target = sessions.find((s) => s.tmuxName === tmuxName);
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(tmuxName)}/suspend`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to sleep worker');
      if (activeSessionName === tmuxName) {
        const nextLive = visibleWorkerSessions.find(
          (s) => s.tmuxName !== tmuxName && !s.suspended
        );
        setActiveSessionName(nextLive?.tmuxName || null);
      }
      await refreshAll();
      showToast(`Put ${target?.label || 'worker'} to sleep`);
    } catch (err) {
      showToast(`Sleep failed: ${err.message}`);
    }
  };

  const handleSuspendIdleWorkers = async () => {
    try {
      const res = await fetch('/api/sessions/suspend-idle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ activeSessionName }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to sleep idle workers');
      await refreshAll();
      const n = data.suspended?.length || 0;
      if (n === 0) {
        showToast('No other idle workers to sleep');
      } else {
        showToast(`Put ${n} idle worker${n === 1 ? '' : 's'} to sleep (RAM freed)`);
      }
    } catch (err) {
      showToast(`Sleep failed: ${err.message}`);
    }
  };

  const busyAgyWorkerCount = useMemo(
    () =>
      sessions.filter(
        (s) =>
          ['agy', 'codex'].includes(s.kind || 'agy') &&
          usage?.sessions?.[s.tmuxName]?.status === 'green'
      ).length,
    [sessions, usage]
  );

  const handleRestartAllWorkers = async () => {
    const workerCount = sessions.filter((s) => ['agy', 'codex'].includes(s.kind || 'agy')).length;
    if (workerCount === 0) {
      showToast('No running workers to restart');
      return;
    }
    const busyNote =
      busyAgyWorkerCount > 0
        ? `\n\nNote: ${busyAgyWorkerCount} worker${busyAgyWorkerCount === 1 ? ' is' : 's are'} currently busy (green).`
        : '';
    if (
      !window.confirm(
        `Restart all ${workerCount} agent worker${workerCount === 1 ? '' : 's'} with resume so they pick up updated rules & MCP tools? (Dev servers stay running.)${busyNote}`
      )
    ) {
      return;
    }
    setRestartingAll(true);
    try {
      const res = await fetch('/api/sessions/restart-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skipBusy: false }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to restart workers');
      await refreshAll();
      const n = data.restarted?.length || 0;
      const failNote = data.failed?.length ? ` (${data.failed.length} failed)` : '';
      showToast(`Restarted ${n} worker${n === 1 ? '' : 's'}${failNote}`);
    } catch (err) {
      showToast(`Restart failed: ${err.message}`);
    } finally {
      setRestartingAll(false);
    }
  };

  const handleRestartEverything = async () => {
    const workerCount = sessions.filter((s) => ['agy', 'codex'].includes(s.kind || 'agy')).length;
    const busyNote =
      busyAgyWorkerCount > 0
        ? `\n\nWarning: ${busyAgyWorkerCount} worker${busyAgyWorkerCount === 1 ? ' is' : 's are'} currently busy (green).`
        : '';
    if (
      !window.confirm(
        `Restart KLI server, reload tmux config, and restart all ${workerCount} agent worker${workerCount === 1 ? '' : 's'} (resume) to pick up all code, rule & MCP changes?${busyNote}`
      )
    ) {
      return;
    }
    setRestartingAll(true);
    try {
      const res = await fetch('/api/system/restart', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ restartWorkers: true, skipBusy: false }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to restart KLI');
      if (data.workersScheduledAfterBoot) {
        showToast('Rebooting KLI server · Reloading tmux config & restarting workers…');
      } else {
        const n = data.workers?.restarted?.length || 0;
        showToast(`Restarted ${n} worker${n === 1 ? '' : 's'} · Rebooting KLI server…`);
      }

      // Wait briefly for old server to exit, then poll /api/health until launchd brings it back
      await new Promise((r) => setTimeout(r, 1200));
      const deadline = Date.now() + 25000;
      while (Date.now() < deadline) {
        try {
          const h = await fetch('/api/health', { cache: 'no-store' });
          if (h.ok) {
            window.location.reload();
            return;
          }
        } catch {
          // still restarting
        }
        await new Promise((r) => setTimeout(r, 900));
      }
      showToast('Server took longer than expected — refresh manually');
    } catch (err) {
      showToast(`Restart failed: ${err.message}`);
    } finally {
      setRestartingAll(false);
    }
  };

  const handleRestartSession = async (tmuxName) => {
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(tmuxName)}/restart`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Restart failed');
      const sess = sessions.find((s) => s.tmuxName === tmuxName);
      showToast(`Restarted ${sess?.label || tmuxName}`);
      await refreshAll();
    } catch (err) {
      showToast(`Restart failed: ${err.message}`);
    }
  };

  const handleRenameProject = async (projectId, alias) => {
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ alias }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update project alias');
      await refreshAll();
      showToast(alias ? `Project alias set to "${alias}"` : 'Cleared project alias');
    } catch (err) {
      showToast(`Alias update failed: ${err.message}`);
    }
  };

  const handleAddProject = async (payload) => {
    const res = await fetch('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to add project');
    setSelectedProjectId(data.project.id);
    try {
      await handleCreateSession({
        projectId: data.project.id,
        kind: 'agy',
        mode: 'auto',
        effort: 'medium',
      });
    } catch {
      await refreshAll();
    }
    showToast(`Added project ${data.project.name} & started worker`);
  };

  const handleDeleteProject = async (id) => {
    const res = await fetch(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const data = await res.json().catch(() => ({}));
    const killed = Array.isArray(data.killedSessions) ? data.killedSessions : [];
    if (activeSessionName && killed.includes(activeSessionName)) {
      setActiveSessionName(null);
    }
    await refreshAll();
    if (killed.length > 0) {
      showToast(`Closed project & ${killed.length} worker${killed.length === 1 ? '' : 's'}`);
    } else {
      showToast('Closed project');
    }
  };

  const handleToggleAutocompact = async () => {
    const current = usage?.config?.autocompactEnabled ?? true;
    const res = await fetch('/api/usage/config', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autocompactEnabled: !current }),
    });
    const data = await res.json();
    if (data.snapshot) setUsage(data.snapshot);
    showToast(`Auto-compact ${!current ? 'enabled' : 'disabled'}`);
  };

  const handleSaveUsageConfig = async (patch) => {
    const res = await fetch('/api/usage/config', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (data.snapshot) setUsage(data.snapshot);
    showToast('Saved usage & autocompact settings');
  };

  const handleManualCompact = async () => {
    if (!activeSession) return;
    setCompacting(true);
    try {
      const res = await fetch(
        `/api/sessions/${encodeURIComponent(activeSession.tmuxName)}/compact`,
        { method: 'POST' }
      );
      const data = await res.json();
      if (data.usage) setUsage(data.usage);
      showToast('Sent /compact to active agy session');
    } finally {
      setCompacting(false);
    }
  };

  const handleSendSlashCommand = async (cmd) => {
    if (!activeSession) return;
    if (cmd === '/compact') {
      return handleManualCompact();
    }
    await fetch(`/api/sessions/${encodeURIComponent(activeSession.tmuxName)}/keys`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys: cmd, enter: true, preferAgy: true }),
    });
  };

  const handleSaveCodexCompaction = async (tmuxName, pct) => {
    const res = await fetch(`/api/sessions/${encodeURIComponent(tmuxName)}/codex-compaction`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pct }),
    });
    const result = await res.json();
    if (!res.ok) throw new Error(result.error || 'Could not save the compaction threshold');
    setSessions((current) =>
      current.map((session) =>
        session.tmuxName === tmuxName
          ? {
              ...session,
              codexCompactPct: result.pct ?? null,
              codexCompactTokenLimit: result.tokenLimit ?? null,
            }
          : session
      )
    );
    showToast(
      result.pct != null
        ? `Codex auto-compact set to ${result.pct}% (${Math.round(result.tokenLimit / 1000)}k tok) for next launch`
        : 'Codex auto-compact reset to default for next launch'
    );
  };

  const handleSyncUsage = async () => {
    if (!activeSession) return;
    const res = await fetch(`/api/sessions/${encodeURIComponent(activeSession.tmuxName)}/sync-usage`, { method: 'POST' });
    const result = await res.json();
    showToast(res.ok ? `Synced ${result.command}` : result.error || 'Could not sync usage');
  };

  const handleRenameSession = async (tmuxName, label) => {
    const res = await fetch(`/api/sessions/${encodeURIComponent(tmuxName)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label }),
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || 'Rename failed');
      return;
    }
    await refreshAll();
    showToast(`Renamed worker to ${label}`);
  };

  const handleSelectSession = async (tmuxName) => {
    const targetSess = sessions.find((s) => s.tmuxName === tmuxName);
    if (targetSess?.suspended) {
      showToast(`Waking ${targetSess.label || 'worker'}…`);
      try {
        const res = await fetch(`/api/sessions/${encodeURIComponent(tmuxName)}/wake`, {
          method: 'POST',
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to wake worker');
        setSessions((prev) =>
          prev.map((s) => (s.tmuxName === tmuxName ? { ...s, suspended: false, suspendedAt: null } : s))
        );
        void refreshAll({ full: false });
      } catch (err) {
        showToast(`Wake failed: ${err.message}`);
        return;
      }
    }

    setActiveSessionName(tmuxName);
    if (targetSess) {
      const targetProj =
        projects.find((p) => p.id === targetSess.projectId) ||
        projects.find((p) => !targetSess.projectId && p.path === targetSess.projectPath);
      if (targetProj) {
        setSelectedProjectId(targetProj.id);
      }
    }
    setAttentionSessions((prev) => {
      if (!prev[tmuxName]) return prev;
      const next = { ...prev };
      delete next[tmuxName];
      return next;
    });
    if (usage?.sessions?.[tmuxName]?.status === 'blue') {
      fetch(`/api/sessions/${encodeURIComponent(tmuxName)}/ack`, { method: 'POST' })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data?.usage) setUsage(data.usage);
        })
        .catch(() => {});
    }
  };

  const reorderIds = (keys, fromKey, toKey) => {
    const fromIdx = keys.indexOf(fromKey);
    const toIdx = keys.indexOf(toKey);
    if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return null;
    const next = [...keys];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    return next;
  };

  const handleReorderTabs = (fromName, toName) => {
    const next = reorderIds(
      orderedSessions.map((s) => s.tmuxName),
      fromName,
      toName
    );
    if (!next) return;
    setTabOrder(next);
    try {
      localStorage.setItem('kli-worker-order', JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const handleReorderProjects = (fromId, toId) => {
    const next = reorderIds(
      orderedProjects.map((p) => p.id),
      fromId,
      toId
    );
    if (!next) return;
    setProjectOrder(next);
    try {
      localStorage.setItem('kli-project-order', JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const handleToggleNotifications = async (enabled) => {
    if (enabled && 'Notification' in window && Notification.permission === 'default') {
      await Notification.requestPermission();
    }
    setNotificationsEnabled(enabled);
    try {
      localStorage.setItem('kli-notifications', enabled ? '1' : '0');
    } catch {
      // ignore
    }
  };

  const startSidebarResize = (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = sidebarWidth;
    let latestW = startW;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev) => {
      latestW = Math.max(200, Math.min(520, startW + (ev.clientX - startX)));
      setSidebarWidth(latestW);
    };

    const onUp = () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      try {
        localStorage.setItem('kli-sidebar-width', String(latestW));
      } catch {
        // ignore
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div className="app-shell">
      <TopBar
        usage={usage}
        activeSession={activeSession}
        theme={theme}
        showGitDiff={showGitDiff}
        showUsageHistory={showUsageHistory}
        showLocalServers={showLocalServers}
        showTasks={showTasks}
        devErrorCount={devMonitor.unreadCount || 0}
        onToggleMobileSidebar={() => setMobileSidebarOpen((v) => !v)}
        onToggleTheme={toggleTheme}
        onToggleAutocompact={handleToggleAutocompact}
        onSaveCodexCompaction={handleSaveCodexCompaction}
        onManualCompact={handleManualCompact}
        onSyncUsage={handleSyncUsage}
        onToggleGitDiff={() => {
          setShowGitDiff((v) => !v);
          setShowUsageHistory(false);
          setShowLocalServers(false);
          setShowTasks(false);
        }}
        onToggleUsageHistory={() => {
          setShowUsageHistory((v) => !v);
          setShowGitDiff(false);
          setShowLocalServers(false);
          setShowTasks(false);
        }}
        onToggleLocalServers={() => {
          setShowLocalServers((v) => !v);
          setShowGitDiff(false);
          setShowUsageHistory(false);
          setShowTasks(false);
        }}
        onToggleTasks={() => {
          setShowTasks((v) => !v);
          setShowGitDiff(false);
          setShowUsageHistory(false);
          setShowLocalServers(false);
        }}
        onOpenMessaging={() => setShowMessaging(true)}
        onOpenPalette={() => setShowPalette(true)}
        onOpenSettings={() => setShowUsageSettings(true)}
        onRefresh={refreshAll}
        onRestartAllWorkers={handleRestartAllWorkers}
        onRestartEverything={handleRestartEverything}
        restartingAll={restartingAll}
        busyWorkerCount={busyAgyWorkerCount}
        compacting={compacting}
      />

      <div className="app-body">
        {mobileSidebarOpen && (
          <div
            className="mobile-sidebar-backdrop"
            onClick={() => setMobileSidebarOpen(false)}
          />
        )}
        <ProjectSidebar
          width={sidebarWidth}
          mobileOpen={mobileSidebarOpen}
          projects={orderedProjects}
          sessions={visibleWorkerSessions}
          usage={usage}
          selectedProjectId={selectedProjectId}
          activeSessionName={activeSessionName}
          envHealth={envHealth}
          preferredBackend={effectiveBackend}
          onChangePreferredBackend={setPreferredBackend}
          attentionSessions={attentionSessions}
          portsBySession={portsBySession}
          githubWorkers={githubStatus.workers || {}}
          onSelectProject={setSelectedProjectId}
          onSelectSession={(tmuxName) => {
            handleSelectSession(tmuxName);
            setMobileSidebarOpen(false);
          }}
          onOpenNewSession={(projId) => {
            setNewSessionProjectId(projId || selectedProjectId);
            setShowNewSession(true);
            setMobileSidebarOpen(false);
          }}
          onOpenAddProject={() => {
            setShowAddProject(true);
            setMobileSidebarOpen(false);
          }}
          onOpenMessaging={() => setShowMessaging(true)}
          onDeleteProject={handleDeleteProject}
          onRenameProject={handleRenameProject}
          onKillSession={handleKillSession}
          onSuspendSession={handleSuspendSession}
          onSuspendIdleWorkers={handleSuspendIdleWorkers}
          onRestartSession={handleRestartSession}
          onReorderProjects={handleReorderProjects}
          onReorderWorkers={handleReorderTabs}
        />

        <div
          className="sidebar-resizer"
          onMouseDown={startSidebarResize}
          title="Drag to resize sidebar"
        />

        <TerminalPane
          theme={theme}
          projects={orderedProjects}
          sessions={orderedSessions}
          activeSession={activeSession}
          activeProject={activeProject}
          usage={usage}
          ptyBackend={ptyBackend}
          attentionSessions={attentionSessions}
          githubWorkers={githubStatus.workers || {}}
          onPtyBackendChange={setPtyBackend}
          onSelectSession={handleSelectSession}
          onKillSession={handleKillSession}
          onSuspendSession={handleSuspendSession}
          onSuspendIdleWorkers={handleSuspendIdleWorkers}
          onRestartSession={handleRestartSession}
          onOpenInRex={handleOpenInRex}
          onRenameSession={handleRenameSession}
          onReorderTabs={handleReorderTabs}
          onQuickLaunch={handleQuickLaunch}
          onSendSlashCommand={handleSendSlashCommand}
          onPreviewFile={(filePath, basePath, line) =>
            setFilePreviewTarget({ path: filePath, basePath, line })
          }
          onToast={showToast}
        />

        <GitDiffDrawer
          open={showGitDiff}
          project={activeProject}
          activeSession={activeSession}
          githubStatus={githubStatus}
          onGithubStatusChange={setGithubStatus}
          onFocusSession={handleSelectSession}
          onToast={showToast}
          onClose={() => setShowGitDiff(false)}
          onPreviewFile={(filePath, basePath) =>
            setFilePreviewTarget({ path: filePath, basePath })
          }
        />

        <UsageHistoryDrawer
          open={showUsageHistory}
          usage={usage}
          sessions={orderedSessions}
          projects={projects}
          onClose={() => setShowUsageHistory(false)}
        />

        <LocalServersDrawer
          open={showLocalServers}
          projects={projects}
          devMonitor={devMonitor}
          onClose={() => setShowLocalServers(false)}
          onFocusSession={(tmuxName) => {
            handleSelectSession(tmuxName);
          }}
          onAdoptedSession={async (tmuxName) => {
            await refreshAll();
            if (tmuxName) handleSelectSession(tmuxName);
          }}
          onToast={showToast}
        />

        <TasksDrawer
          open={showTasks}
          projects={projects}
          activeProjectId={selectedProjectId}
          activeSession={activeSession}
          refreshToken={tasksRefreshToken}
          onClose={() => setShowTasks(false)}
          onSendToActiveWorker={(promptText) => {
            handleSendSlashCommand(promptText);
            showToast('Sent task to active worker');
          }}
          onToast={showToast}
        />
      </div>

      {showNewSession && (
        <NewSessionModal
          projects={projects}
          defaultProjectId={newSessionProjectId}
          envHealth={envHealth}
          preferredBackend={effectiveBackend}
          onClose={() => setShowNewSession(false)}
          onCreate={handleCreateSession}
        />
      )}

      {showAddProject && (
        <AddProjectModal
          onClose={() => setShowAddProject(false)}
          onAdd={handleAddProject}
        />
      )}

      {showUsageSettings && (
        <UsageSettingsModal
          config={usage?.config}
          authStatus={authStatus}
          notificationsEnabled={notificationsEnabled}
          onToggleNotifications={handleToggleNotifications}
          onAuthChanged={checkAuth}
          onClose={() => setShowUsageSettings(false)}
          onSave={handleSaveUsageConfig}
        />
      )}

      <CommandPalette
        open={showPalette}
        onClose={() => setShowPalette(false)}
        projects={projects}
        sessions={orderedSessions}
        theme={theme}
        onSelectProject={setSelectedProjectId}
        onSelectSession={handleSelectSession}
        onOpenNewSession={() => {
          setNewSessionProjectId(selectedProjectId);
          setShowNewSession(true);
        }}
        onToggleTheme={toggleTheme}
        onToggleGitDiff={() => {
          setShowGitDiff((v) => !v);
          setShowUsageHistory(false);
          setShowLocalServers(false);
        }}
        onToggleUsageHistory={() => {
          setShowUsageHistory((v) => !v);
          setShowGitDiff(false);
          setShowLocalServers(false);
        }}
        onToggleLocalServers={() => {
          setShowLocalServers((v) => !v);
          setShowGitDiff(false);
          setShowUsageHistory(false);
          setShowTasks(false);
        }}
        onToggleTasks={() => {
          setShowTasks((v) => !v);
          setShowGitDiff(false);
          setShowUsageHistory(false);
          setShowLocalServers(false);
        }}
        onOpenMessaging={() => setShowMessaging(true)}
        onOpenSettings={() => setShowUsageSettings(true)}
        onSendSlashCommand={handleSendSlashCommand}
        onSyncUsage={handleSyncUsage}
        onManualCompact={handleManualCompact}
      />

      <WorkerMessagingModal
        open={showMessaging}
        sessions={orderedSessions}
        projects={projects}
        activeSessionName={activeSessionName}
        onClose={() => setShowMessaging(false)}
        onSent={(entry) => showToast(`Sent message to ${entry.toLabel}`)}
      />

      <FilePreviewModal
        target={filePreviewTarget}
        onClose={() => setFilePreviewTarget(null)}
      />

      {authStatus.enabled && !authStatus.authenticated && (
        <AuthGateModal onAuthenticated={refreshAll} />
      )}

      {toast && (
        <div className="toast">
          <Sparkles size={13} color="var(--accent-primary)" />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
