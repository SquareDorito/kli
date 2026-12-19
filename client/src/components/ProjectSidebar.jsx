import React, { useState } from 'react';
import {
  Plus,
  FolderPlus,
  ChevronDown,
  ChevronRight,
  GitBranch,
  Terminal,
  Trash2,
  X,
  CheckCircle2,
  AlertCircle,
  RotateCw,
  Pencil,
  Moon,
} from 'lucide-react';

export default function ProjectSidebar({
  width,
  mobileOpen = false,
  projects,
  sessions,
  usage,
  selectedProjectId,
  activeSessionName,
  envHealth,
  preferredBackend = 'tmux',
  onChangePreferredBackend,
  attentionSessions = {},
  portsBySession = {},
  githubWorkers = {},
  onSelectProject,
  onSelectSession,
  onOpenNewSession,
  onOpenAddProject,
  onOpenMessaging,
  onDeleteProject,
  onRenameProject,
  onKillSession,
  onSuspendSession,
  onSuspendIdleWorkers,
  onRestartSession,
  onReorderProjects,
  onReorderWorkers,
}) {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('kli-collapsed-projects') || '{}');
      return saved && typeof saved === 'object' ? saved : {};
    } catch {
      return {};
    }
  });
  const [editingProjId, setEditingProjId] = useState(null);
  const [editingAlias, setEditingAlias] = useState('');
  const [draggedProjId, setDraggedProjId] = useState(null);
  const [dragOverProjId, setDragOverProjId] = useState(null);
  const [draggedWorker, setDraggedWorker] = useState(null);
  const [dragOverWorker, setDragOverWorker] = useState(null);

  const toggleCollapse = (id) => {
    setCollapsed((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        localStorage.setItem('kli-collapsed-projects', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  // Group sessions by projectId (or match by path)
  const sessionsForProject = (project) =>
    sessions.filter(
      (s) => s.projectId === project.id || (!s.projectId && s.projectPath === project.path)
    );

  const orphanSessions = sessions.filter(
    (s) => !projects.some((p) => p.id === s.projectId || (!s.projectId && p.path === s.projectPath))
  );

  // Worker status: 'red' (action/failure) > 'blue' (turn completed) > 'green' (working) > 'bg' (background tasks) > 'grey' (idle/acknowledged)
  const getWorkerStatus = (sess) => {
    const tracked = usage?.sessions?.[sess.tmuxName]?.status;
    if (tracked === 'red' || attentionSessions[sess.tmuxName]) return 'red';
    if (tracked === 'blue') return 'blue';
    if (tracked === 'green') return 'green';
    if (tracked === 'bg') return 'bg';
    return 'grey';
  };

  // Project dot uses highest priority across its workers: red > blue > green > bg > grey
  const getProjectStatus = (projSessions) => {
    if (!projSessions.length) return null;
    const statuses = projSessions.map(getWorkerStatus);
    if (statuses.includes('red')) return 'red';
    if (statuses.includes('blue')) return 'blue';
    if (statuses.includes('green')) return 'green';
    if (statuses.includes('bg')) return 'bg';
    return 'grey';
  };

  return (
    <aside className={`sidebar ${mobileOpen ? 'mobile-open' : ''}`} style={width ? { width } : undefined}>
      <div className="sidebar-top">
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="primary-cta"
            style={{ flex: 1, padding: '8px 10px' }}
            onClick={() => onOpenNewSession(selectedProjectId)}
            title="Launch new agy session"
          >
            <span>+ agy</span>
          </button>
          <button
            type="button"
            className="secondary-btn"
            style={{ flex: 1, padding: '8px 10px' }}
            onClick={onOpenAddProject}
            title="Add project directory"
          >
            <FolderPlus size={14} />
            <span>Add Project</span>
          </button>
        </div>
      </div>

      <div className="sidebar-section-header">
        <span>Projects</span>
        <span className="sidebar-section-meta">
          <span>{sessions.filter((s) => !s.suspended).length} live</span>
          {sessions.filter((s) => !s.suspended && (s.kind || 'agy') === 'agy').length >= 2 && (
            <button
              type="button"
              className="sidebar-sleep-btn"
              title="Sleep idle workers to free RAM (click any sleeping worker to wake with --continue)"
              onClick={() => onSuspendIdleWorkers?.()}
            >
              <Moon size={10} />
              <span>Sleep idle</span>
            </button>
          )}
        </span>
      </div>

      <div className="sidebar-scroll">
        {projects.map((project) => {
          const projSessions = sessionsForProject(project);
          const isCollapsed = Boolean(collapsed[project.id]);
          const hasActiveWorker = projSessions.some((s) => s.tmuxName === activeSessionName);
          const isProjectActive = activeSessionName ? hasActiveWorker : selectedProjectId === project.id;
          const displayProjName = project.alias || project.name;
          const isEditingProj = editingProjId === project.id;

          const commitProjAlias = () => {
            const next = editingAlias.trim();
            if (next !== (project.alias || '')) {
              onRenameProject?.(project.id, next);
            }
            setEditingProjId(null);
          };

          return (
            <div
              className={`project-group ${isProjectActive ? 'active-group' : ''}`}
              key={project.id}
            >
              <div
                draggable={!isEditingProj}
                onDragStart={(e) => {
                  setDraggedProjId(project.id);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', project.id);
                }}
                onDragOver={(e) => {
                  if (!draggedProjId || draggedProjId === project.id) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dragOverProjId !== project.id) setDragOverProjId(project.id);
                }}
                onDragLeave={() => {
                  if (dragOverProjId === project.id) setDragOverProjId(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (draggedProjId && draggedProjId !== project.id) {
                    onReorderProjects?.(draggedProjId, project.id);
                  }
                  setDraggedProjId(null);
                  setDragOverProjId(null);
                }}
                onDragEnd={() => {
                  setDraggedProjId(null);
                  setDragOverProjId(null);
                }}
                className={`project-row ${dragOverProjId === project.id ? 'drag-over' : ''}`}
                onClick={() => {
                  onSelectProject(project.id);
                  toggleCollapse(project.id);
                }}
              >
                {isCollapsed ? (
                  <ChevronRight size={13} color="var(--text-muted)" />
                ) : (
                  <ChevronDown size={13} color="var(--text-muted)" />
                )}
                <span
                  className={`project-dot ${
                    getProjectStatus(projSessions) ? `status-${getProjectStatus(projSessions)}` : ''
                  }`}
                  style={
                    getProjectStatus(projSessions)
                      ? undefined
                      : { background: project.color || 'var(--accent-primary)' }
                  }
                  title={
                    getProjectStatus(projSessions) === 'red'
                      ? 'Action required or failure'
                      : getProjectStatus(projSessions) === 'blue'
                      ? 'Turn completed'
                      : getProjectStatus(projSessions) === 'green'
                      ? 'Working'
                      : getProjectStatus(projSessions) === 'bg'
                      ? 'Background task running'
                      : getProjectStatus(projSessions) === 'grey'
                      ? 'Idle / acknowledged'
                      : undefined
                  }
                />
                <div className="project-name-wrap">
                  {isEditingProj ? (
                    <input
                      type="text"
                      className="tab-rename-input"
                      style={{ width: '100%', fontSize: 12 }}
                      autoFocus
                      placeholder={project.name}
                      value={editingAlias}
                      onChange={(e) => setEditingAlias(e.target.value)}
                      onClick={(e) => e.stopPropagation()}
                      onBlur={commitProjAlias}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitProjAlias();
                        } else if (e.key === 'Escape') {
                          setEditingProjId(null);
                        }
                      }}
                    />
                  ) : (
                    <span
                      className="project-name"
                      title={`${project.alias ? `${project.alias} (${project.name})` : project.name}${
                        project.branch
                          ? ` · ${project.branch}${project.dirtyCount > 0 ? `*${project.dirtyCount}` : ''}`
                          : ` · ${project.displayPath}`
                      } · Double-click to set alias`}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        setEditingProjId(project.id);
                        setEditingAlias(project.alias || '');
                      }}
                    >
                      {displayProjName}
                    </span>
                  )}
                </div>
                <div
                  className="project-row-actions"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className="mini-icon-btn"
                    title="Set project alias"
                    onClick={() => {
                      setEditingProjId(project.id);
                      setEditingAlias(project.alias || '');
                    }}
                  >
                    <Pencil size={11} />
                  </button>
                  <button
                    type="button"
                    className="mini-icon-btn"
                    title={`Launch agy in ${displayProjName}`}
                    onClick={() => onOpenNewSession(project.id)}
                  >
                    <Plus size={13} />
                  </button>
                  <button
                    type="button"
                    className="mini-icon-btn danger"
                    title="Close project and its workers"
                    onClick={() => onDeleteProject(project.id)}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>

              {!isCollapsed && projSessions.length > 0 && (
                <div className="session-list">
                  {projSessions.map((sess) => {
                    const isActive = sess.tmuxName === activeSessionName;
                    const workerStatus = getWorkerStatus(sess);
                    const ports = portsBySession[sess.tmuxName] || [];
                    const ghWorker = githubWorkers[sess.tmuxName] || null;
                    const wGit = ghWorker?.git?.isGit ? ghWorker.git : null;
                    const wGh = ghWorker?.github || null;
                    const showGitMeta = Boolean(
                      wGit &&
                        (wGit.isWorktree ||
                          wGit.dirtyCount > 0 ||
                          wGit.ahead > 0 ||
                          wGit.behind > 0 ||
                          (project.branch && wGit.branch !== project.branch))
                    );
                    const showPrMeta = Boolean(wGh && (wGh.pr || (wGh.ciState && wGh.ciState !== 'none')));
                    const ciIcon =
                      wGh?.ciState === 'passing'
                        ? '✓'
                        : wGh?.ciState === 'failing'
                          ? '✕'
                          : wGh?.ciState === 'pending'
                            ? '◷'
                            : '';
                    // Prefix worker name with project alias (or project name)
                    let workerSuffix = sess.label;
                    if (workerSuffix.startsWith(`${project.name} `)) {
                      workerSuffix = workerSuffix.slice(project.name.length + 1);
                    } else if (project.alias && workerSuffix.startsWith(`${project.alias} `)) {
                      workerSuffix = workerSuffix.slice(project.alias.length + 1);
                    }
                    const displayLabel = `${displayProjName} ${workerSuffix}`;
                    return (
                      <div key={sess.tmuxName} className="session-item-wrap">
                        <div
                          draggable
                          onDragStart={(e) => {
                            e.stopPropagation();
                            setDraggedWorker(sess.tmuxName);
                            e.dataTransfer.effectAllowed = 'move';
                            e.dataTransfer.setData('text/plain', sess.tmuxName);
                          }}
                          onDragOver={(e) => {
                            if (!draggedWorker || draggedWorker === sess.tmuxName) return;
                            e.preventDefault();
                            e.dataTransfer.dropEffect = 'move';
                            if (dragOverWorker !== sess.tmuxName) setDragOverWorker(sess.tmuxName);
                          }}
                          onDragLeave={() => {
                            if (dragOverWorker === sess.tmuxName) setDragOverWorker(null);
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            if (draggedWorker && draggedWorker !== sess.tmuxName) {
                              onReorderWorkers?.(draggedWorker, sess.tmuxName);
                            }
                            setDraggedWorker(null);
                            setDragOverWorker(null);
                          }}
                          onDragEnd={() => {
                            setDraggedWorker(null);
                            setDragOverWorker(null);
                          }}
                          className={`session-item compact ${isActive ? 'active' : ''} ${
                            sess.suspended ? 'suspended' : ''
                          } ${dragOverWorker === sess.tmuxName ? 'drag-over' : ''}`}
                          onClick={() => onSelectSession(sess.tmuxName)}
                        >
                          {sess.suspended ? (
                            <Moon
                              size={11}
                              style={{ flexShrink: 0, opacity: 0.7, color: 'var(--accent-sky)' }}
                              title="Sleeping (click to wake with --continue)"
                            />
                          ) : (
                            <>
                              <span
                                className={`session-live-dot status-${workerStatus}`}
                                title={
                                  workerStatus === 'red'
                                    ? 'Action required or failure'
                                    : workerStatus === 'blue'
                                    ? 'Turn completed (click to acknowledge)'
                                    : workerStatus === 'green'
                                    ? 'Working'
                                    : workerStatus === 'bg'
                                    ? 'Background task running (main worker idle)'
                                    : 'Idle / acknowledged'
                                }
                              />
                              <Terminal size={11} style={{ flexShrink: 0, opacity: 0.75 }} />
                            </>
                          )}
                          <span className="session-label" title={sess.tmuxName}>
                            {displayLabel}
                          </span>
                          {sess.backend === 'rex' && (
                            <span className="session-backend-tag rex" title="Running in Rex (synced to Rex.app & phone)">
                              rex
                            </span>
                          )}
                          {sess.paneCount > 1 && !sess.suspended && (
                            <span
                              className="session-pane-tag"
                              title={`${sess.paneCount} tmux panes (${sess.agyPaneCount || 0} running agy)`}
                            >
                              {sess.agyPaneCount > 0 ? `${sess.agyPaneCount}agy/` : ''}
                              {sess.paneCount}p
                            </span>
                          )}
                          {sess.suspended ? (
                            <span className="session-sleep-tag" title="Click to wake">
                              sleep
                            </span>
                          ) : (
                            <span className="session-mode-tag">{sess.mode || 'auto'}</span>
                          )}
                          {!sess.suspended && (sess.kind || 'agy') === 'agy' && (
                            <button
                              type="button"
                              className="mini-icon-btn"
                              title={`Sleep worker ${displayLabel} (free RAM)`}
                              onClick={(e) => {
                                e.stopPropagation();
                                onSuspendSession?.(sess.tmuxName);
                              }}
                            >
                              <Moon size={10} />
                            </button>
                          )}
                          {!sess.suspended && (
                            <button
                              type="button"
                              className="mini-icon-btn"
                              title={`Restart worker ${displayLabel}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                onRestartSession?.(sess.tmuxName);
                              }}
                            >
                              <RotateCw size={10} />
                            </button>
                          )}
                          <button
                            type="button"
                            className="mini-icon-btn danger"
                            title={`Kill worker ${displayLabel}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onKillSession(sess.tmuxName);
                            }}
                          >
                            <X size={10} />
                          </button>
                        </div>
                        {(ports.length > 0 || showGitMeta || showPrMeta) && (
                          <div className="session-ports-row">
                            {showGitMeta && (
                              <span
                                className={`git-pill ${wGit.isWorktree ? 'worktree' : ''} ${
                                  wGit.dirtyCount > 0 ? 'dirty' : ''
                                }`}
                                title={`${wGit.isWorktree ? 'Worktree' : 'Branch'}: ${wGit.branch}${
                                  wGit.dirtyCount > 0
                                    ? ` · ${wGit.dirtyCount} dirty (${wGit.stagedCount} staged, ${wGit.unstagedCount} unstaged, ${wGit.untrackedCount} untracked)`
                                    : ' · clean'
                                }${wGit.ahead ? ` · +${wGit.ahead} ahead` : ''}${
                                  wGit.behind ? ` · -${wGit.behind} behind` : ''
                                }${wGit.compareRef ? ` vs ${wGit.compareRef}` : ''}`}
                              >
                                <GitBranch size={9} />
                                <span className="git-pill-branch">{wGit.branch}</span>
                                {wGit.dirtyCount > 0 && (
                                  <span className="git-pill-dirty">•{wGit.dirtyCount}</span>
                                )}
                                {wGit.ahead > 0 && (
                                  <span className="git-pill-ahead">+{wGit.ahead}</span>
                                )}
                                {wGit.behind > 0 && (
                                  <span className="git-pill-behind">-{wGit.behind}</span>
                                )}
                              </span>
                            )}
                            {showPrMeta && (
                              <a
                                href={wGh.pr?.url || wGh.latestRun?.url || '#'}
                                target="_blank"
                                rel="noreferrer"
                                className={`pr-pill ci-${wGh.ciState || 'none'}`}
                                title={
                                  wGh.pr
                                    ? `PR #${wGh.pr.number}: ${wGh.pr.title} · CI: ${wGh.ciState} (${wGh.passingCount}/${wGh.totalChecks})`
                                    : `CI ${wGh.ciState}: ${wGh.latestRun?.name || 'GitHub Actions'}`
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (!wGh.pr?.url && !wGh.latestRun?.url) e.preventDefault();
                                }}
                              >
                                {wGh.pr ? `#${wGh.pr.number}` : 'CI'}
                                {wGh.pr?.isDraft ? ' draft' : ''}
                                {ciIcon ? ` ${ciIcon}` : ''}
                              </a>
                            )}
                            {ports.map((p) => (
                              <a
                                key={p.port}
                                href={`http://localhost:${p.port}`}
                                target="_blank"
                                rel="noreferrer"
                                className="port-badge"
                                title={`${p.command} listening on :${p.port}`}
                                onClick={(e) => e.stopPropagation()}
                              >
                                :{p.port}
                              </a>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}

        {orphanSessions.length > 0 && (
          <div className="project-group" style={{ marginTop: 12 }}>
            <div className="sidebar-section-header" style={{ padding: '4px 6px' }}>
              <span>Other tmux sessions</span>
            </div>
            <div className="session-list" style={{ paddingLeft: 4 }}>
              {orphanSessions.map((sess) => {
                const workerStatus = getWorkerStatus(sess);
                return (
                  <div
                    key={sess.tmuxName}
                    className={`session-item ${sess.tmuxName === activeSessionName ? 'active' : ''}`}
                    onClick={() => onSelectSession(sess.tmuxName)}
                  >
                    <span className={`session-live-dot status-${workerStatus}`} />
                    <Terminal size={12} />
                    <span className="session-label">{sess.label}</span>
                    {sess.backend === 'rex' && (
                      <span className="session-backend-tag rex" title="Running in Rex">
                        rex
                      </span>
                    )}
                  <button
                    type="button"
                    className="mini-icon-btn danger"
                    onClick={(e) => {
                      e.stopPropagation();
                      onKillSession(sess.tmuxName);
                    }}
                  >
                    <X size={11} />
                  </button>
                </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <div className="sidebar-footer">
        {envHealth?.rex && (
          <div className="backend-toggle-row" title="Choose backend for new worker sessions">
            <span className="backend-toggle-label">New workers</span>
            <div className="backend-toggle" role="group" aria-label="Session backend">
              <button
                type="button"
                className={`backend-toggle-btn ${preferredBackend === 'tmux' ? 'active' : ''}`}
                onClick={() => onChangePreferredBackend?.('tmux')}
              >
                tmux
              </button>
              <button
                type="button"
                className={`backend-toggle-btn rex ${preferredBackend === 'rex' ? 'active' : ''}`}
                onClick={() => onChangePreferredBackend?.('rex')}
                title={`${envHealth.rex} — syncs to Rex.app & linked phone`}
              >
                rex
              </button>
            </div>
          </div>
        )}
        <div className="env-pills">
          <span className="env-pill">
            {envHealth?.tmux ? (
              <CheckCircle2 size={11} className="env-ok" />
            ) : (
              <AlertCircle size={11} color="var(--accent-coral)" />
            )}
            <span>{envHealth?.tmux || 'tmux missing'}</span>
          </span>
          <span className="env-pill">
            {envHealth?.agy ? (
              <CheckCircle2 size={11} className="env-ok" />
            ) : (
              <AlertCircle size={11} color="var(--accent-coral)" />
            )}
            <span>{envHealth?.agy ? 'agy ready' : 'agy missing'}</span>
          </span>
        </div>
      </div>
    </aside>
  );
}
