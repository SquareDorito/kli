import React, { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebglAddon } from '@xterm/addon-webgl';
import {
  Terminal,
  Sparkles,
  Compass,
  RotateCcw,
  SquareTerminal,
  X,
  Search,
  ChevronUp,
  ChevronDown,
  Download,
  Copy,
  BookmarkPlus,
  RotateCw,
  ExternalLink,
} from 'lucide-react';
import ClaudeStatusBar from './ClaudeStatusBar.jsx';

const DARK_TMUX_THEME = {
  background: '#262626',
  foreground: '#eeeeee',
  cursor: '#00ffff',
  cursorAccent: '#000000',
  selectionBackground: 'rgba(0, 255, 255, 0.22)',
  black: '#1c1c1c',
  red: '#ff5f5f',
  green: '#5fd787',
  yellow: '#ffd75f',
  blue: '#0087af',
  magenta: '#afafff',
  cyan: '#00ffff',
  white: '#bcbcbc',
  brightBlack: '#808080',
  brightRed: '#ff8787',
  brightGreen: '#87ffaf',
  brightYellow: '#ffff87',
  brightBlue: '#5fd7ff',
  brightMagenta: '#d7afff',
  brightCyan: '#87ffff',
  brightWhite: '#eeeeee',
};

const LIGHT_TMUX_THEME = {
  background: '#ffffff',
  foreground: '#172128',
  cursor: '#005f87',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(0, 95, 135, 0.18)',
  black: '#172128',
  red: '#c93644',
  green: '#1b8a4b',
  yellow: '#b87a00',
  blue: '#005f87',
  magenta: '#6c4ec4',
  cyan: '#007ea7',
  white: '#d3dfe8',
  brightBlack: '#708291',
  brightRed: '#df4b59',
  brightGreen: '#28a35d',
  brightYellow: '#d49000',
  brightBlue: '#0077b6',
  brightMagenta: '#8465de',
  brightCyan: '#0096c7',
  brightWhite: '#f6f9fb',
};

export default function TerminalPane({
  theme = 'dark',
  projects = [],
  sessions,
  activeSession,
  activeProject,
  usage,
  ptyBackend,
  attentionSessions = {},
  githubWorkers = {},
  onPtyBackendChange,
  onSelectSession,
  onKillSession,
  onRestartSession,
  onOpenInRex,
  onRenameSession,
  onReorderTabs,
  onQuickLaunch,
  onSendSlashCommand,
  onPreviewFile,
  onToast,
}) {
  const hostRef = useRef(null);
  const xtermRef = useRef(null);
  const wsRef = useRef(null);
  const fitRef = useRef(null);
  const searchRef = useRef(null);
  const searchInputRef = useRef(null);
  const poolRef = useRef(new Map()); // tmuxName -> warm terminal entry
  const activeTmuxRef = useRef(null);
  const themeRef = useRef(theme);
  const fontSizeRef = useRef(12);
  const onPreviewFileRef = useRef(onPreviewFile);
  const onPtyBackendChangeRef = useRef(onPtyBackendChange);

  const MAX_WARM_TERMINALS = 8;

  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [editingTab, setEditingTab] = useState(null);
  const [editingLabel, setEditingLabel] = useState('');
  const [showSnippets, setShowSnippets] = useState(false);
  const [fontSize, setFontSize] = useState(() => {
    try {
      const saved = Number(localStorage.getItem('kli-term-font-size'));
      return saved >= 9 && saved <= 24 ? saved : 12;
    } catch {
      return 12;
    }
  });
  const [snippets, setSnippets] = useState(() => {
    try {
      const raw = localStorage.getItem('kli-snippets');
      return raw ? JSON.parse(raw) : ['/plan', '/model', 'Summarize git status and next steps'];
    } catch {
      return ['/plan', '/model', 'Summarize git status and next steps'];
    }
  });

  themeRef.current = theme;
  fontSizeRef.current = fontSize;
  onPreviewFileRef.current = onPreviewFile;
  onPtyBackendChangeRef.current = onPtyBackendChange;

  // Dispose any pooled terminals whose tmux session no longer exists
  useEffect(() => {
    if (!Array.isArray(sessions)) return;
    const liveNames = new Set(sessions.map((s) => s.tmuxName));
    for (const [name, entry] of poolRef.current.entries()) {
      if (!liveNames.has(name)) {
        entry.dispose();
        poolRef.current.delete(name);
      }
    }
  }, [sessions]);

  // Dispose entire terminal pool on unmount
  useEffect(() => {
    return () => {
      for (const entry of poolRef.current.values()) {
        entry.dispose();
      }
      poolRef.current.clear();
      xtermRef.current = null;
      wsRef.current = null;
      fitRef.current = null;
      searchRef.current = null;
      activeTmuxRef.current = null;
    };
  }, []);

  // Shared ResizeObserver for the currently visible terminal
  useEffect(() => {
    const hostEl = hostRef.current;
    if (!activeSession || !hostEl) return;
    const resizeObserver = new ResizeObserver(() => {
      const curName = activeTmuxRef.current;
      const entry = curName ? poolRef.current.get(curName) : null;
      if (!entry) return;
      entry.syncSize?.(false);
    });
    resizeObserver.observe(hostEl);
    return () => resizeObserver.disconnect();
  }, [Boolean(activeSession)]);

  // Activate or create a warm terminal entry when activeSession changes
  useEffect(() => {
    const hostEl = hostRef.current;
    const tmuxName = activeSession?.tmuxName || null;
    activeTmuxRef.current = tmuxName;

    if (!tmuxName || !hostEl) {
      // Empty stage rendered — clean up any detached slots
      for (const entry of poolRef.current.values()) {
        entry.dispose();
      }
      poolRef.current.clear();
      xtermRef.current = null;
      wsRef.current = null;
      fitRef.current = null;
      searchRef.current = null;
      return;
    }

    const pool = poolRef.current;

    // Hide all other warm slots and release their WebGL context so only 1 GPU context is active
    for (const [name, entry] of pool.entries()) {
      if (name !== tmuxName) {
        entry.detachWebgl?.();
        entry.el.style.display = 'none';
      }
    }

    let entry = pool.get(tmuxName);
    if (entry && entry.el.parentElement !== hostEl) {
      hostEl.appendChild(entry.el);
    }

    if (!entry) {
      // Evict least-recently-used inactive terminal if pool is at capacity
      if (pool.size >= MAX_WARM_TERMINALS) {
        let lruName = null;
        let lruTs = Infinity;
        for (const [name, item] of pool.entries()) {
          if (name !== tmuxName && item.lastUsedAt < lruTs) {
            lruTs = item.lastUsedAt;
            lruName = name;
          }
        }
        if (lruName) {
          pool.get(lruName)?.dispose();
          pool.delete(lruName);
        }
      }

      const slotEl = document.createElement('div');
      slotEl.className = 'terminal-xterm-slot';
      hostEl.appendChild(slotEl);

      const term = new XTerm({
        fontFamily:
          "'Iosevka Nerd Font Mono', 'IosevkaNFM', 'Iosevka Nerd Font', 'MesloLGS NF', 'JetBrains Mono', 'SF Mono', Menlo, Monaco, monospace",
        fontSize: fontSizeRef.current,
        lineHeight: 1.24,
        letterSpacing: 0,
        cursorBlink: true,
        cursorStyle: 'bar',
        scrollback: 10000,
        allowProposedApi: true,
        theme: themeRef.current === 'light' ? LIGHT_TMUX_THEME : DARK_TMUX_THEME,
      });

      const fitAddon = new FitAddon();
      const linksAddon = new WebLinksAddon((event, uri) => {
        if (event?.metaKey || event?.ctrlKey) {
          window.open(uri, '_blank', 'noopener,noreferrer');
        }
      });
      const searchAddon = new SearchAddon();
      const unicode11Addon = new Unicode11Addon();
      term.loadAddon(fitAddon);
      term.loadAddon(linksAddon);
      term.loadAddon(searchAddon);
      term.loadAddon(unicode11Addon);
      term.unicode.activeVersion = '11';

      const sessionProjectPath = activeSession.projectPath || activeProject?.path;
      const fileLinkDisposable = term.registerLinkProvider({
        provideLinks(bufferLineNumber, callback) {
          const line = term.buffer.active.getLine(bufferLineNumber - 1);
          if (!line) return callback(undefined);
          const text = line.translateToString(true);
          const regex = /(?:^|[\s(`'"[])((\.{0,2}\/|\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\.[A-Za-z0-9]{1,8}(?::(\d+))?)/g;
          const links = [];
          let m;
          while ((m = regex.exec(text)) !== null) {
            const fullMatch = m[1];
            const colonIdx = fullMatch.lastIndexOf(':');
            const filePath = colonIdx > -1 ? fullMatch.slice(0, colonIdx) : fullMatch;
            const lineNum = m[3] ? Number(m[3]) : null;
            const startX = m.index + m[0].indexOf(fullMatch) + 1;
            links.push({
              range: {
                start: { x: startX, y: bufferLineNumber },
                end: { x: startX + fullMatch.length, y: bufferLineNumber },
              },
              text: fullMatch,
              activate: (event) => {
                if (event?.metaKey || event?.ctrlKey) {
                  onPreviewFileRef.current?.(filePath, sessionProjectPath, lineNum);
                }
              },
            });
          }
          callback(links);
        },
      });

      let webglAddon = null;
      let webglFailed = false;
      const attachWebgl = () => {
        if (disposed || webglAddon || webglFailed) return;
        try {
          const addon = new WebglAddon();
          addon.onContextLoss(() => {
            try {
              addon.dispose();
            } catch {
              // ignore
            }
            if (webglAddon === addon) webglAddon = null;
          });
          term.loadAddon(addon);
          webglAddon = addon;
        } catch {
          webglFailed = true;
        }
      };
      const detachWebgl = () => {
        if (!webglAddon) return;
        const addon = webglAddon;
        webglAddon = null;
        try {
          addon.dispose();
        } catch {
          // ignore
        }
      };

      let disposed = false;
      let reconnectTimer = null;
      let settleTimer = null;
      let currentWs = null;
      let lastSentCols = 0;
      let lastSentRows = 0;
      let writeQueue = '';
      let writeRaf = null;

      term.open(slotEl);
      // Attach WebGL BEFORE the first fitAddon.fit() + connectWs() so initial cols/rows
      // use the real WebGL cell metrics instead of DOM fallback metrics.
      attachWebgl();
      fitAddon.fit();

      const syncSize = (forceSend = false) => {
        if (disposed) return;
        if (slotEl.offsetWidth === 0 || slotEl.offsetHeight === 0) return;
        try {
          fitAddon.fit();
          const cols = term.cols;
          const rows = term.rows;
          if (cols < 2 || rows < 2) return;
          const sock = currentWs;
          if (
            sock &&
            sock.readyState === WebSocket.OPEN &&
            (forceSend || cols !== lastSentCols || rows !== lastSentRows)
          ) {
            lastSentCols = cols;
            lastSentRows = rows;
            sock.send(JSON.stringify({ type: 'resize', cols, rows }));
          }
        } catch {
          // ignore fit race
        }
      };

      const flushWriteQueue = () => {
        writeRaf = null;
        if (disposed || !writeQueue) return;
        const batch = writeQueue;
        writeQueue = '';
        term.write(batch);
      };

      const enqueueWrite = (chunk) => {
        writeQueue += chunk;
        if (writeQueue.length >= 65536) {
          if (writeRaf !== null) {
            cancelAnimationFrame(writeRaf);
            writeRaf = null;
          }
          flushWriteQueue();
        } else if (writeRaf === null) {
          writeRaf = requestAnimationFrame(flushWriteQueue);
        }
      };

      term.attachCustomKeyEventHandler((e) => {
        if (e.type !== 'keydown') return true;
        if (e.metaKey && !e.shiftKey && !e.altKey && !e.ctrlKey && e.key.toLowerCase() === 'c') {
          if (term.hasSelection()) {
            navigator.clipboard?.writeText(term.getSelection()).catch(() => {});
            return false;
          }
          return true;
        }
        if (e.metaKey && !e.shiftKey && !e.altKey && !e.ctrlKey && e.key.toLowerCase() === 'v') {
          term.focus();
          return false;
        }
        if (e.key === 'Enter' && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          if (currentWs && currentWs.readyState === WebSocket.OPEN) {
            currentWs.send(JSON.stringify({ type: 'input', data: '\x1b\r' }));
          }
          return false;
        }
        // Explicitly pipe bare Escape to tmux/agy and prevent browser from stealing/blurring focus
        if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
          e.preventDefault();
          if (currentWs && currentWs.readyState === WebSocket.OPEN) {
            currentWs.send(JSON.stringify({ type: 'input', data: '\x1b' }));
          }
          return false;
        }
        return true;
      });

      const connectWs = () => {
        if (disposed) return;
        try {
          if (slotEl.offsetWidth > 0 && slotEl.offsetHeight > 0) {
            fitAddon.fit();
          }
        } catch {
          // ignore
        }
        const initCols = term.cols;
        const initRows = term.rows;
        lastSentCols = initCols;
        lastSentRows = initRows;
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${proto}//${window.location.host}/ws/terminal?session=${encodeURIComponent(
          tmuxName
        )}&cols=${initCols}&rows=${initRows}`;

        const ws = new WebSocket(wsUrl);
        currentWs = ws;
        if (activeTmuxRef.current === tmuxName) {
          wsRef.current = ws;
        }

        ws.onmessage = (event) => {
          try {
            const msg = JSON.parse(event.data);
            if (msg.type === 'output') {
              enqueueWrite(msg.data);
            } else if (msg.type === 'ready') {
              onPtyBackendChangeRef.current?.(msg.backend || 'pty');
              // Re-fit & sync once the backend PTY is ready (catches layout/WebGL/font settle on first load)
              syncSize(true);
              requestAnimationFrame(() => syncSize(false));
              clearTimeout(settleTimer);
              settleTimer = setTimeout(() => syncSize(false), 180);
              document.fonts?.ready?.then(() => syncSize(false)).catch(() => {});
            } else if (msg.type === 'error') {
              term.writeln(`\r\n\x1b[31m[KLI Error] ${msg.message}\x1b[0m`);
            } else if (msg.type === 'exit') {
              term.writeln(`\r\n\x1b[33m[Session detached / exited (${msg.exitCode})]\x1b[0m`);
            }
          } catch {
            // ignore
          }
        };

        ws.onerror = () => {
          if (!disposed) {
            term.writeln('\r\n\x1b[31m[WebSocket connection error — reconnecting…]\x1b[0m');
          }
        };

        ws.onclose = () => {
          if (!disposed) {
            reconnectTimer = setTimeout(connectWs, 1200);
          }
        };
      };

      connectWs();

      const dataDisposable = term.onData((data) => {
        if (currentWs && currentWs.readyState === WebSocket.OPEN) {
          currentWs.send(JSON.stringify({ type: 'input', data }));
        }
      });

      const osc52Disposable = term.parser.registerOscHandler(52, (data) => {
        try {
          const semi = data.indexOf(';');
          if (semi === -1) return false;
          const b64 = data.slice(semi + 1).trim();
          if (!b64 || b64 === '?') return true;
          const binary = atob(b64);
          const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
          const decoded = new TextDecoder().decode(bytes);
          if (decoded) {
            navigator.clipboard?.writeText(decoded).catch(() => {});
          }
          return true;
        } catch {
          return false;
        }
      });

      const handleMouseUpCopy = () => {
        if (term.hasSelection()) {
          const sel = term.getSelection();
          if (sel) {
            navigator.clipboard?.writeText(sel).catch(() => {});
          }
        }
      };
      slotEl.addEventListener('mouseup', handleMouseUpCopy);

      entry = {
        el: slotEl,
        term,
        fitAddon,
        searchAddon,
        attachWebgl,
        detachWebgl,
        syncSize,
        getWs: () => currentWs,
        lastUsedAt: Date.now(),
        dispose: () => {
          disposed = true;
          clearTimeout(reconnectTimer);
          clearTimeout(settleTimer);
          if (writeRaf !== null) {
            cancelAnimationFrame(writeRaf);
            writeRaf = null;
          }
          writeQueue = '';
          detachWebgl();
          slotEl.removeEventListener('mouseup', handleMouseUpCopy);
          osc52Disposable.dispose();
          fileLinkDisposable.dispose();
          dataDisposable.dispose();
          try {
            currentWs?.close();
          } catch {
            // ignore
          }
          term.dispose();
          slotEl.remove();
        },
      };

      pool.set(tmuxName, entry);
    }

    // Show the active slot immediately
    entry.el.style.display = 'block';
    entry.attachWebgl?.();
    entry.lastUsedAt = Date.now();
    xtermRef.current = entry.term;
    wsRef.current = entry.getWs();
    fitRef.current = entry.fitAddon;
    searchRef.current = entry.searchAddon;

    entry.syncSize?.(false);
    requestAnimationFrame(() => {
      entry.syncSize?.(false);
      entry.term.focus();
    });
    entry.term.focus();
  }, [activeSession?.tmuxName]);

  // Live-update xterm.js colors across all warm terminals when user toggles light/dark mode
  useEffect(() => {
    const nextTheme = theme === 'light' ? LIGHT_TMUX_THEME : DARK_TMUX_THEME;
    for (const entry of poolRef.current.values()) {
      entry.term.options.theme = nextTheme;
    }
  }, [theme]);

  // Live-update xterm.js font size across all warm terminals and refit active PTY without reconnecting
  useEffect(() => {
    try {
      localStorage.setItem('kli-term-font-size', String(fontSize));
    } catch {
      // ignore
    }
    for (const entry of poolRef.current.values()) {
      entry.term.options.fontSize = fontSize;
    }
    if (xtermRef.current && fitRef.current) {
      fitRef.current.fit();
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'resize',
            cols: xtermRef.current.cols,
            rows: xtermRef.current.rows,
          })
        );
      }
    }
  }, [fontSize]);

  const adjustFontSize = (delta) => {
    setFontSize((prev) => Math.min(24, Math.max(9, prev + delta)));
  };

  // Cmd+F / Ctrl+F in-terminal search shortcut + reliable Escape passthrough when no modal/input is active
  useEffect(() => {
    const onKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'f') {
        if (!activeSession) return;
        e.preventDefault();
        setShowSearch(true);
        setTimeout(() => searchInputRef.current?.focus(), 10);
      } else if (e.key === 'Escape' && showSearch) {
        e.preventDefault();
        setShowSearch(false);
        xtermRef.current?.focus();
      } else if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.shiftKey &&
        activeSession &&
        !editingTab
      ) {
        const ae = document.activeElement;
        const isXtermHelper = ae?.classList?.contains('xterm-helper-textarea');
        const isFormInput =
          !isXtermHelper &&
          (ae?.tagName === 'INPUT' ||
            ae?.tagName === 'TEXTAREA' ||
            ae?.tagName === 'SELECT' ||
            ae?.isContentEditable);
        // If focus drifted onto a sidebar/toolbar button or body, still pipe Escape to the active tmux session
        if (!isFormInput && !isXtermHelper) {
          const sock = wsRef.current;
          if (sock && sock.readyState === WebSocket.OPEN) {
            e.preventDefault();
            sock.send(JSON.stringify({ type: 'input', data: '\x1b' }));
            xtermRef.current?.focus();
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeSession, showSearch, editingTab]);

  const getScrollbackText = () => {
    const term = xtermRef.current;
    if (!term) return '';
    const lines = [];
    const buf = term.buffer.active;
    for (let i = 0; i < buf.length; i += 1) {
      const line = buf.getLine(i);
      if (line) lines.push(line.translateToString(true));
    }
    return lines.join('\n').trimEnd();
  };

  const handleCopyScrollback = async () => {
    const text = getScrollbackText();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      onToast?.('Copied terminal scrollback to clipboard');
    } catch {
      onToast?.('Failed to copy scrollback');
    }
  };

  const handleDownloadScrollback = () => {
    const text = getScrollbackText();
    if (!text || !activeSession) return;
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeSession.label || activeSession.tmuxName}.log`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleAddSnippet = () => {
    const val = window.prompt('Save prompt or /slash snippet:');
    if (!val || !val.trim()) return;
    const next = [...snippets, val.trim()];
    setSnippets(next);
    try {
      localStorage.setItem('kli-snippets', JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const handleRemoveSnippet = (idx) => {
    const next = snippets.filter((_, i) => i !== idx);
    setSnippets(next);
    try {
      localStorage.setItem('kli-snippets', JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  if (!activeSession) {
    return (
      <main className="main-stage">
        <div className="empty-stage">
          <div className="empty-badge">
            <Terminal size={13} />
            <span>tmux-backed agy CLI workspace</span>
          </div>
          <h1 className="empty-title">
            {activeProject ? `Ready in ${activeProject.name}` : 'Start an agy CLI session'}
          </h1>
          <p className="empty-desc">
            Every session runs inside a persistent <code>tmux</code> session styled with a Claude
            Code-inspired status bar, live context &amp; quota rings, and automatic{' '}
            <code>/compact</code> protection.
          </p>

          <div className="quick-launch-grid">
            <button
              type="button"
              className="quick-card"
              onClick={() => onQuickLaunch({ kind: 'agy', mode: 'auto' })}
            >
              <span className="quick-card-title">
                <Sparkles size={14} color="var(--accent-primary)" />
                agy · Auto Mode
              </span>
              <span className="quick-card-sub">agy --mode auto</span>
            </button>

            <button
              type="button"
              className="quick-card"
              onClick={() => onQuickLaunch({ kind: 'agy', mode: 'plan' })}
            >
              <span className="quick-card-title">
                <Compass size={14} color="var(--accent-lavender)" />
                agy · Plan Mode
              </span>
              <span className="quick-card-sub">agy --mode plan</span>
            </button>

            <button
              type="button"
              className="quick-card"
              onClick={() => onQuickLaunch({ kind: 'agy', mode: 'auto', continueLast: true })}
            >
              <span className="quick-card-title">
                <RotateCcw size={14} color="var(--accent-sage)" />
                Continue Last Chat
              </span>
              <span className="quick-card-sub">agy --continue</span>
            </button>

            <button
              type="button"
              className="quick-card"
              onClick={() => onQuickLaunch({ kind: 'shell', mode: 'auto' })}
            >
              <span className="quick-card-title">
                <SquareTerminal size={14} color="var(--accent-sky)" />
                Interactive Shell
              </span>
              <span className="quick-card-sub">tmux · zsh</span>
            </button>
          </div>
        </div>

        <ClaudeStatusBar
          session={null}
          project={activeProject}
          usage={usage}
          ptyBackend={ptyBackend}
        />
      </main>
    );
  }

  return (
    <main className="main-stage">
      <div className="terminal-tabbar">
        {(() => {
          const isEditing = editingTab === activeSession.tmuxName;
          const trackedStatus = usage?.sessions?.[activeSession.tmuxName]?.status;
          const workerStatus =
            trackedStatus === 'red' || attentionSessions[activeSession.tmuxName]
              ? 'red'
              : trackedStatus === 'blue'
              ? 'blue'
              : trackedStatus === 'green'
              ? 'green'
              : trackedStatus === 'bg'
              ? 'bg'
              : 'grey';
          const proj = projects.find(
            (p) =>
              p.id === activeSession.projectId ||
              (!activeSession.projectId && p.path === activeSession.projectPath)
          );
          const displayLabel = (() => {
            if (!proj) return activeSession.label;
            const displayProj = proj.alias || proj.name;
            if (activeSession.label.startsWith(`${proj.name} `)) {
              return `${displayProj} ${activeSession.label.slice(proj.name.length + 1)}`;
            }
            if (proj.alias && activeSession.label.startsWith(`${proj.alias} `)) {
              return activeSession.label;
            }
            return `${displayProj} ${activeSession.label}`;
          })();

          return (
            <div
              className="terminal-active-title"
              onDoubleClick={() => {
                setEditingTab(activeSession.tmuxName);
                setEditingLabel(activeSession.label);
              }}
              title="Double-click to rename active worker"
            >
              <span className={`session-live-dot status-${workerStatus}`} />
              {isEditing ? (
                <input
                  type="text"
                  className="tab-rename-input"
                  autoFocus
                  value={editingLabel}
                  onChange={(e) => setEditingLabel(e.target.value)}
                  onBlur={() => {
                    if (editingLabel.trim() && editingLabel.trim() !== activeSession.label) {
                      onRenameSession?.(activeSession.tmuxName, editingLabel.trim());
                    }
                    setEditingTab(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      if (editingLabel.trim() && editingLabel.trim() !== activeSession.label) {
                        onRenameSession?.(activeSession.tmuxName, editingLabel.trim());
                      }
                      setEditingTab(null);
                    } else if (e.key === 'Escape') {
                      setEditingTab(null);
                    }
                  }}
                />
              ) : (
                <span className="terminal-active-label">{displayLabel}</span>
              )}
            </div>
          );
        })()}

        {activeSession && githubWorkers[activeSession.tmuxName]?.git?.isGit && (() => {
          const { git, github } = githubWorkers[activeSession.tmuxName];
          return <div className="worker-git-info"><span title="Worker branch">{git.branch}{git.dirtyCount ? ` · ${git.dirtyCount} changed` : ''}</span>{github?.pr?.url && <a href={github.pr.url} target="_blank" rel="noreferrer">PR #{github.pr.number} · {github.ciState || 'unknown'}</a>}</div>;
        })()}

        <div className="terminal-quick-actions">
          {activeSession.backend === 'rex' && (
            <button
              type="button"
              className="open-rex-btn"
              onClick={() => onOpenInRex?.(activeSession.tmuxName)}
              title="Focus this session in Rex.app on your MacBook"
            >
              <ExternalLink size={11} />
              <span>Open in Rex</span>
            </button>
          )}
          <button
            type="button"
            className="mini-icon-btn"
            onClick={() => onRestartSession?.(activeSession.tmuxName)}
            title="Restart active worker"
          >
            <RotateCw size={12} />
          </button>
          <button
            type="button"
            className={`mini-icon-btn ${showSnippets ? 'active' : ''}`}
            onClick={() => setShowSnippets((v) => !v)}
            title="Toggle Saved Snippets Bar"
          >
            <BookmarkPlus size={12} />
          </button>
          <button
            type="button"
            className={`mini-icon-btn ${showSearch ? 'active' : ''}`}
            onClick={() => {
              setShowSearch((v) => !v);
              setTimeout(() => searchInputRef.current?.focus(), 10);
            }}
            title="Search scrollback (Cmd+F)"
          >
            <Search size={12} />
          </button>
          <button
            type="button"
            className="mini-icon-btn"
            onClick={handleCopyScrollback}
            title="Copy scrollback to clipboard"
          >
            <Copy size={12} />
          </button>
          <button
            type="button"
            className="mini-icon-btn"
            onClick={handleDownloadScrollback}
            title="Download scrollback log"
          >
            <Download size={12} />
          </button>

          <div className="term-font-ctrl" title="Terminal font size">
            <button
              type="button"
              className="term-font-btn"
              onClick={() => adjustFontSize(-1)}
              title="Decrease terminal font size"
            >
              A-
            </button>
            <span className="term-font-val" onClick={() => setFontSize(12)} title="Reset to 12px">
              {fontSize}px
            </span>
            <button
              type="button"
              className="term-font-btn"
              onClick={() => adjustFontSize(1)}
              title="Increase terminal font size"
            >
              A+
            </button>
          </div>
        </div>
      </div>

      {showSnippets && (
        <div className="snippet-bar">
          {snippets.map((snip, idx) => (
            <span key={`${snip}-${idx}`} className="snippet-chip">
              <button type="button" onClick={() => onSendSlashCommand(snip)}>
                {snip}
              </button>
              <button
                type="button"
                className="snippet-del"
                onClick={() => handleRemoveSnippet(idx)}
                title="Remove snippet"
              >
                ×
              </button>
            </span>
          ))}
          <button type="button" className="slash-pill" onClick={handleAddSnippet}>
            + Snippet
          </button>
        </div>
      )}

      {showSearch && (
        <div className="term-search-bar">
          <Search size={12} color="var(--accent-primary)" />
          <input
            ref={searchInputRef}
            type="text"
            placeholder="Find in terminal…"
            value={searchQuery}
            onChange={(e) => {
              const q = e.target.value;
              setSearchQuery(q);
              if (q) searchRef.current?.findNext(q);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                if (e.shiftKey) searchRef.current?.findPrevious(searchQuery);
                else searchRef.current?.findNext(searchQuery);
              } else if (e.key === 'Escape') {
                setShowSearch(false);
                xtermRef.current?.focus();
              }
            }}
          />
          <button
            type="button"
            className="mini-icon-btn"
            onClick={() => searchRef.current?.findPrevious(searchQuery)}
            title="Previous match"
          >
            <ChevronUp size={13} />
          </button>
          <button
            type="button"
            className="mini-icon-btn"
            onClick={() => searchRef.current?.findNext(searchQuery)}
            title="Next match"
          >
            <ChevronDown size={13} />
          </button>
          <button
            type="button"
            className="mini-icon-btn"
            onClick={() => {
              setShowSearch(false);
              xtermRef.current?.focus();
            }}
          >
            <X size={13} />
          </button>
        </div>
      )}

      <div className="terminal-canvas-wrap" onClick={() => xtermRef.current?.focus()}>
        <div className="terminal-xterm-host" ref={hostRef} />
      </div>

      <div className="mobile-key-bar" role="toolbar" aria-label="Mobile terminal keys">
        {[
          { label: 'Esc', data: '\x1b' },
          { label: 'Tab', data: '\t' },
          { label: '⇧Tab', data: '\x1b[Z' },
          { label: 'Ctrl+C', data: '\x03' },
          { label: 'Ctrl+D', data: '\x04' },
          { label: '↑', data: '\x1b[A' },
          { label: '↓', data: '\x1b[B' },
          { label: '←', data: '\x1b[D' },
          { label: '→', data: '\x1b[C' },
          { label: '↵', data: '\r' },
        ].map((k) => (
          <button
            key={k.label}
            type="button"
            className="mobile-key-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              const sock = wsRef.current;
              if (sock && sock.readyState === WebSocket.OPEN) {
                sock.send(JSON.stringify({ type: 'input', data: k.data }));
              }
              xtermRef.current?.focus();
            }}
          >
            {k.label}
          </button>
        ))}
        <button
          type="button"
          className="mobile-key-btn"
          onMouseDown={(e) => e.preventDefault()}
          onClick={async () => {
            try {
              const text = await navigator.clipboard.readText();
              if (text && wsRef.current?.readyState === WebSocket.OPEN) {
                wsRef.current.send(JSON.stringify({ type: 'input', data: text }));
              }
            } catch {
              onToast?.('Tap terminal & use iOS Paste');
            }
            xtermRef.current?.focus();
          }}
        >
          Paste
        </button>
      </div>

      <ClaudeStatusBar
        session={activeSession}
        project={activeProject}
        usage={usage}
        ptyBackend={ptyBackend}
        workerGitHub={activeSession ? githubWorkers[activeSession.tmuxName] || null : null}
      />
    </main>
  );
}
