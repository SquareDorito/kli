import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckSquare,
  Plus,
  RefreshCw,
  X,
  Trash2,
  Send,
  Circle,
  Clock,
  AlertTriangle,
  CheckCircle2,
} from 'lucide-react';

const STATUS_CYCLE = {
  todo: 'in_progress',
  in_progress: 'done',
  blocked: 'in_progress',
  done: 'todo',
};

function StatusIcon({ status }) {
  if (status === 'done') return <CheckCircle2 size={13} color="var(--accent-sage)" />;
  if (status === 'in_progress') return <Clock size={13} color="var(--accent-primary)" />;
  if (status === 'blocked') return <AlertTriangle size={13} color="var(--accent-coral)" />;
  return <Circle size={13} color="var(--text-muted)" />;
}

export default function TasksDrawer({
  open,
  projects = [],
  activeProjectId = null,
  activeSession = null,
  refreshToken = 0,
  onClose,
  onSendToActiveWorker,
  onToast,
}) {
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState('open'); // 'open' | 'all' | 'done'
  const [projectFilter, setProjectFilter] = useState('all');
  const [title, setTitle] = useState('');
  const [newProjectId, setNewProjectId] = useState(activeProjectId || '');
  const [priority, setPriority] = useState('medium');

  useEffect(() => {
    if (activeProjectId && !newProjectId) {
      setNewProjectId(activeProjectId);
    }
  }, [activeProjectId, newProjectId]);

  const loadTasks = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/tasks');
      const json = await res.json();
      if (res.ok) setTasks(json.tasks || []);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) loadTasks();
  }, [open, refreshToken, loadTasks]);

  const visibleTasks = useMemo(() => {
    return tasks.filter((t) => {
      if (filter === 'open' && t.status === 'done') return false;
      if (filter === 'done' && t.status !== 'done') return false;
      if (projectFilter !== 'all' && t.projectId !== projectFilter) return false;
      return true;
    });
  }, [tasks, filter, projectFilter]);

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!title.trim()) return;
    try {
      const res = await fetch('/api/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim(),
          projectId: newProjectId || null,
          priority,
        }),
      });
      if (!res.ok) throw new Error('Failed to create task');
      setTitle('');
      loadTasks();
    } catch (err) {
      onToast?.(err.message);
    }
  };

  const handleCycleStatus = async (task) => {
    const nextStatus = STATUS_CYCLE[task.status] || 'todo';
    try {
      await fetch(`/api/tasks/${encodeURIComponent(task.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      loadTasks();
    } catch {
      // ignore
    }
  };

  const handleDelete = async (taskId) => {
    try {
      await fetch(`/api/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' });
      loadTasks();
    } catch {
      // ignore
    }
  };

  if (!open) return null;

  return (
    <aside className="side-drawer servers-drawer">
      <div className="drawer-header">
        <div className="drawer-title">
          <CheckSquare size={14} color="var(--accent-primary)" />
          <span>Shared Tasks &amp; Plans</span>
          <span className="drawer-badge">{tasks.filter((t) => t.status !== 'done').length}</span>
        </div>
        <div className="drawer-actions">
          <button type="button" className="mini-icon-btn" onClick={loadTasks} title="Refresh tasks">
            <RefreshCw size={13} className={loading ? 'spin' : ''} />
          </button>
          <button type="button" className="mini-icon-btn" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
      </div>

      <form className="servers-toolbar" onSubmit={handleCreate}>
        <div style={{ display: 'flex', gap: 5 }}>
          <input
            type="text"
            className="servers-search"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Add shared task or plan item..."
          />
          <button type="submit" className="server-action-btn primary" title="Add task">
            <Plus size={12} />
          </button>
        </div>
        <div className="servers-filter-row">
          <select
            className="task-select"
            value={newProjectId}
            onChange={(e) => setNewProjectId(e.target.value)}
          >
            <option value="">Any project</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.alias || p.name}
              </option>
            ))}
          </select>
          <select
            className="task-select"
            value={priority}
            onChange={(e) => setPriority(e.target.value)}
          >
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
          </select>
        </div>
        <div className="servers-filter-row">
          <div className="servers-tabs">
            {[
              ['open', 'Open'],
              ['all', 'All'],
              ['done', 'Done'],
            ].map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                className={`servers-tab ${filter === k ? 'active' : ''}`}
                onClick={() => setFilter(k)}
              >
                {lbl}
              </button>
            ))}
          </div>
          <select
            className="task-select"
            value={projectFilter}
            onChange={(e) => setProjectFilter(e.target.value)}
          >
            <option value="all">All projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.alias || p.name}
              </option>
            ))}
          </select>
        </div>
      </form>

      <div className="drawer-body">
        {visibleTasks.length === 0 ? (
          <div className="drawer-empty" style={{ padding: '14px 0' }}>
            No tasks here yet. Create one above or let agy add tasks via MCP (`kli_upsert_task`).
          </div>
        ) : (
          <div className="servers-list">
            {visibleTasks.map((task) => {
              const proj = projects.find((p) => p.id === task.projectId);
              return (
                <div key={task.id} className={`server-card ${task.status === 'done' ? 'task-done' : ''}`}>
                  <div className="server-card-top">
                    <button
                      type="button"
                      className="mini-icon-btn"
                      onClick={() => handleCycleStatus(task)}
                      title={`Status: ${task.status} (click to cycle)`}
                    >
                      <StatusIcon status={task.status} />
                    </button>
                    <span className="server-cmd" style={{ flex: 1 }}>
                      {task.title}
                    </span>
                    <span className={`server-source-pill ${task.priority === 'high' ? 'tmux' : 'standalone'}`}>
                      {task.priority}
                    </span>
                  </div>
                  {(task.description || task.planNotes) && (
                    <div className="server-args" style={{ whiteSpace: 'normal' }}>
                      {task.description || task.planNotes}
                    </div>
                  )}
                  <div className="server-card-actions">
                    <span className="server-pid">
                      {proj ? proj.alias || proj.name : 'general'}
                      {task.assignee ? ` · ${task.assignee}` : ''}
                    </span>
                    <div className="server-btn-group">
                      {activeSession && task.status !== 'done' && (
                        <button
                          type="button"
                          className="server-action-btn primary"
                          onClick={() =>
                            onSendToActiveWorker?.(
                              `Work on task [${task.id}]: ${task.title}${task.planNotes ? ` — ${task.planNotes}` : ''}`
                            )
                          }
                          title={`Send to active worker (${activeSession.label})`}
                        >
                          <Send size={10} />
                          <span>Send</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="server-action-btn danger"
                        onClick={() => handleDelete(task.id)}
                        title="Delete task"
                      >
                        <Trash2 size={10} />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
