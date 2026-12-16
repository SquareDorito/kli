import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { EventEmitter } from 'node:events';

const execFileAsync = promisify(execFile);

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STATE_FILE = path.join(DATA_DIR, 'agy-updater.json');

export const DEFAULT_UPDATER_CONFIG = {
  enabled: true,
  hour: 5,
  minute: 0,
  restartKli: true,
  restartAllTmux: true,
  restartWorkers: true,
  restartOnlyOnUpgrade: false,
};

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function resolveAgyBin(explicit = process.env.AGY_BIN) {
  if (explicit && String(explicit).trim()) return String(explicit).trim();
  const candidates = [
    path.join(os.homedir(), '.local', 'bin', 'agy'),
    path.join(os.homedir(), '.gemini', 'antigravity-cli', 'bin', 'agy'),
    '/opt/homebrew/bin/agy',
    '/usr/local/bin/agy',
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'agy';
}

export function formatLocalDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Computes the next scheduled local run timestamp for (hour, minute).
 * If today's run already happened (`lastScheduledDate === today`) or the
 * scheduled minute has passed, schedules for tomorrow at hour:minute.
 */
export function computeNextRunAt(config, now = new Date(), lastScheduledDate = null) {
  if (!config?.enabled) return null;
  const hour = Math.min(23, Math.max(0, Number(config.hour ?? 5) || 0));
  const minute = Math.min(59, Math.max(0, Number(config.minute ?? 0) || 0));

  const target = new Date(now.getTime());
  target.setHours(hour, minute, 0, 0);

  const todayKey = formatLocalDateKey(now);
  if (lastScheduledDate === todayKey || target.getTime() <= now.getTime()) {
    target.setDate(target.getDate() + 1);
  }
  return target.toISOString();
}

/**
 * Pure check for whether the nightly schedule should fire at `now`.
 * Fires once per local calendar day once the clock reaches (hour, minute)
 * within a 15-minute grace window (so brief sleep/throttle doesn't miss 5:00 AM,
 * while starting the server at 3:00 PM won't unexpectedly fire 5:00 AM's job).
 */
export function shouldTriggerScheduledRun(config, now = new Date(), lastScheduledDate = null) {
  if (!config?.enabled) return false;
  const todayKey = formatLocalDateKey(now);
  if (lastScheduledDate === todayKey) return false;

  const hour = Math.min(23, Math.max(0, Number(config.hour ?? 5) || 0));
  const minute = Math.min(59, Math.max(0, Number(config.minute ?? 0) || 0));

  const scheduled = new Date(now.getTime());
  scheduled.setHours(hour, minute, 0, 0);
  const deltaMs = now.getTime() - scheduled.getTime();
  return deltaMs >= 0 && deltaMs < 15 * 60 * 1000;
}

export async function getAgyVersion(agyBin = resolveAgyBin(), execImpl = execFileAsync) {
  try {
    const { stdout } = await execImpl(agyBin, ['--version'], {
      timeout: 10_000,
      env: { ...process.env, NO_COLOR: '1' },
    });
    return String(stdout || '').trim().split(/\r?\n/)[0]?.trim() || null;
  } catch {
    return null;
  }
}

export async function runAgyCliUpdate(agyBin = resolveAgyBin(), execImpl = execFileAsync) {
  const versionBefore = await getAgyVersion(agyBin, execImpl);
  const startedAt = Date.now();
  const { stdout, stderr } = await execImpl(agyBin, ['update'], {
    timeout: 5 * 60 * 1000,
    maxBuffer: 2 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: '1', CI: '1' },
  });
  const versionAfter = await getAgyVersion(agyBin, execImpl);
  const output = [stdout, stderr]
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, 2000);

  return {
    ok: true,
    agyBin,
    versionBefore,
    versionAfter,
    upgraded: Boolean(versionBefore && versionAfter && versionBefore !== versionAfter),
    output,
    durationMs: Date.now() - startedAt,
  };
}

function loadPersistedState(stateFile = STATE_FILE) {
  try {
    if (!fs.existsSync(stateFile)) {
      return {
        config: { ...DEFAULT_UPDATER_CONFIG },
        lastScheduledDate: null,
        lastRun: null,
      };
    }
    const raw = JSON.parse(fs.readFileSync(stateFile, 'utf-8'));
    return {
      config: { ...DEFAULT_UPDATER_CONFIG, ...(raw?.config || {}) },
      lastScheduledDate: raw?.lastScheduledDate || null,
      lastRun: raw?.lastRun || null,
    };
  } catch {
    return {
      config: { ...DEFAULT_UPDATER_CONFIG },
      lastScheduledDate: null,
      lastRun: null,
    };
  }
}

function savePersistedState(state, stateFile = STATE_FILE) {
  ensureDataDir();
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
}

export class AgyUpdater extends EventEmitter {
  constructor(options = {}) {
    super();
    this.stateFile = options.stateFile || STATE_FILE;
    this.execImpl = options.execImpl || execFileAsync;
    this.onTriggerRestart = options.onTriggerRestart || null;

    const loaded = loadPersistedState(this.stateFile);
    this.config = loaded.config;
    this.lastScheduledDate = loaded.lastScheduledDate;
    this.lastRun = loaded.lastRun;
    this.currentVersion = null;
    this.running = false;
    this._timer = null;
  }

  setRestartHandler(fn) {
    this.onTriggerRestart = fn;
  }

  _persist() {
    savePersistedState(
      {
        config: this.config,
        lastScheduledDate: this.lastScheduledDate,
        lastRun: this.lastRun,
      },
      this.stateFile
    );
  }

  getState(now = new Date()) {
    return {
      config: { ...this.config },
      running: this.running,
      currentVersion: this.currentVersion,
      lastScheduledDate: this.lastScheduledDate,
      lastRun: this.lastRun,
      nextRunAt: computeNextRunAt(this.config, now, this.lastScheduledDate),
    };
  }

  updateConfig(patch = {}) {
    if (typeof patch.enabled === 'boolean') this.config.enabled = patch.enabled;
    if (patch.hour !== undefined) {
      const h = Number(patch.hour);
      if (Number.isInteger(h) && h >= 0 && h <= 23) this.config.hour = h;
    }
    if (patch.minute !== undefined) {
      const m = Number(patch.minute);
      if (Number.isInteger(m) && m >= 0 && m <= 59) this.config.minute = m;
    }
    if (typeof patch.restartKli === 'boolean') this.config.restartKli = patch.restartKli;
    if (typeof patch.restartAllTmux === 'boolean') {
      this.config.restartAllTmux = patch.restartAllTmux;
    }
    if (typeof patch.restartWorkers === 'boolean') {
      this.config.restartWorkers = patch.restartWorkers;
    }
    if (typeof patch.restartOnlyOnUpgrade === 'boolean') {
      this.config.restartOnlyOnUpgrade = patch.restartOnlyOnUpgrade;
    }

    this._persist();
    const state = this.getState();
    this.emit('updated', state);
    return state;
  }

  recordPostBootResult(summary = {}) {
    if (!this.lastRun) return;
    this.lastRun = {
      ...this.lastRun,
      postBootCompletedAt: new Date().toISOString(),
      postBootSummary: summary,
    };
    this._persist();
    this.emit('updated', this.getState());
  }

  async refreshVersion() {
    this.currentVersion = await getAgyVersion(resolveAgyBin(), this.execImpl);
    return this.currentVersion;
  }

  start() {
    if (this._timer) return;
    const pollMs = Number(process.env.KLI_AGY_UPDATER_POLL_MS || 30_000);
    this.refreshVersion().catch(() => {});

    if (!Number.isFinite(pollMs) || pollMs <= 0) return;
    this._timer = setInterval(() => {
      this.tick().catch((err) => {
        console.warn('[KLI] agy-updater tick error:', err.message);
      });
    }, pollMs);
    this._timer.unref?.();
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  async tick(now = new Date()) {
    if (this.running) return false;
    if (!shouldTriggerScheduledRun(this.config, now, this.lastScheduledDate)) {
      return false;
    }

    this.lastScheduledDate = formatLocalDateKey(now);
    this._persist();
    console.log(
      `[KLI] Nightly agy auto-update triggered at ${now.toLocaleTimeString()} (${this.lastScheduledDate})`
    );
    await this.runNow({ trigger: 'scheduled' });
    return true;
  }

  async runNow({ trigger = 'manual', skipRestart = false, dryRun = false } = {}) {
    if (this.running) {
      throw new Error('An agy update is already in progress');
    }
    this.running = true;
    this.emit('updated', this.getState());

    const startedAt = new Date().toISOString();
    const agyBin = resolveAgyBin();

    try {
      const updateResult = dryRun
        ? {
            ok: true,
            agyBin,
            versionBefore: await getAgyVersion(agyBin, this.execImpl),
            versionAfter: await getAgyVersion(agyBin, this.execImpl),
            upgraded: false,
            output: '[dry-run] skipped agy update execution',
            durationMs: 0,
          }
        : await runAgyCliUpdate(agyBin, this.execImpl);

      this.currentVersion = updateResult.versionAfter || this.currentVersion;

      const shouldRestart =
        !skipRestart &&
        !dryRun &&
        (this.config.restartKli || this.config.restartAllTmux || this.config.restartWorkers) &&
        (!this.config.restartOnlyOnUpgrade || updateResult.upgraded);

      this.lastRun = {
        trigger,
        startedAt,
        finishedAt: new Date().toISOString(),
        ok: true,
        versionBefore: updateResult.versionBefore,
        versionAfter: updateResult.versionAfter,
        upgraded: updateResult.upgraded,
        output: updateResult.output,
        durationMs: updateResult.durationMs,
        restartTriggered: shouldRestart,
        error: null,
      };
      this._persist();
      this.emit('updated', this.getState());

      if (shouldRestart && this.onTriggerRestart) {
        await this.onTriggerRestart({
          reason: trigger === 'scheduled' ? 'nightly-agy-update' : 'manual-agy-update',
          restartKli: this.config.restartKli,
          restartAllTmux: this.config.restartAllTmux,
          restartWorkers: this.config.restartWorkers,
          skipBusy: false,
          versionBefore: updateResult.versionBefore,
          versionAfter: updateResult.versionAfter,
        });
      }

      return { ok: true, lastRun: this.lastRun, state: this.getState() };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.lastRun = {
        trigger,
        startedAt,
        finishedAt: new Date().toISOString(),
        ok: false,
        versionBefore: this.currentVersion,
        versionAfter: this.currentVersion,
        upgraded: false,
        output: '',
        durationMs: 0,
        restartTriggered: false,
        error: message,
      };
      this._persist();
      this.emit('updated', this.getState());
      throw err;
    } finally {
      this.running = false;
      this.emit('updated', this.getState());
    }
  }
}

export const agyUpdater = new AgyUpdater();
