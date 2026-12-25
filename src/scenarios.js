/**
 * Grabación, validación, exportación/importación JSON y reproducción determinista
 * de escenarios de caos Raft + serialización/restauración de estado en la URL.
 * Módulo puro sin dependencias del DOM.
 */

import { RaftCluster } from './raft.js';
import { CHALLENGE_IDS } from './challenges.js';

export const SIM_STEP_MS = 20;
export const DEFAULT_SEED = 2026;

export const ALLOWED_ACTIONS = new Set([
  'write',
  'killLeader',
  'splitBrain',
  'isolateLeader',
  'healAll',
  'toggleNode',
  'toggleLink',
  'setLatency',
  'setDropRate',
]);

/**
 * Pre-calienta determinísticamente un clúster con pasos fijos de SIM_STEP_MS
 * para garantizar líder activo + 2 entradas confirmadas desde t=0.
 */
export function warmupCluster(cluster) {
  for (let i = 0; i < 165; i++) cluster.tick(SIM_STEP_MS);
  for (let i = 0; i < 80 && !cluster.getLeader(); i++) cluster.tick(SIM_STEP_MS);
  cluster.submitClientCommand('SET x=10');
  for (let i = 0; i < 65; i++) cluster.tick(SIM_STEP_MS);
  cluster.submitClientCommand('SET y=20');
  for (let i = 0; i < 65; i++) cluster.tick(SIM_STEP_MS);
  return cluster.timeMs;
}

export function createSampleScenario(seed = DEFAULT_SEED) {
  return {
    version: 1,
    app: 'raft-chaos-lab',
    seed,
    initial: {
      latencyMs: 260,
      dropRate: 0,
      speed: 1.0,
    },
    durationMs: 7200,
    events: [
      { atMs: 400, action: 'splitBrain' },
      { atMs: 2600, action: 'write', command: 'SET split=1' },
      { atMs: 4600, action: 'healAll' },
      { atMs: 6200, action: 'write', command: 'SET healed=2' },
    ],
  };
}

export class ScenarioRecorder {
  constructor({ seed = DEFAULT_SEED, latencyMs = 260, dropRate = 0, speed = 1.0, baseTimeMs = 0 } = {}) {
    this.reset({ seed, latencyMs, dropRate, speed, baseTimeMs });
  }

  reset({ seed = DEFAULT_SEED, latencyMs = 260, dropRate = 0, speed = 1.0, baseTimeMs = 0 } = {}) {
    this.seed = seed;
    this.initial = { latencyMs, dropRate, speed };
    this.baseTimeMs = baseTimeMs;
    this.events = [];
  }

  record(clusterTimeMs, action, extra = {}) {
    if (!ALLOWED_ACTIONS.has(action)) return;
    const rawAt = Math.max(0, Math.round(clusterTimeMs - this.baseTimeMs));
    const atMs = Math.round(rawAt / SIM_STEP_MS) * SIM_STEP_MS;
    const entry = { atMs, action };
    if (action === 'write' && typeof extra.command === 'string' && extra.command.trim()) {
      entry.command = extra.command.trim();
    } else if (action === 'toggleNode' && Number.isInteger(extra.nodeId)) {
      entry.nodeId = extra.nodeId;
    } else if (action === 'toggleLink' && Number.isInteger(extra.a) && Number.isInteger(extra.b)) {
      entry.a = extra.a;
      entry.b = extra.b;
    } else if (action === 'setLatency' && Number.isFinite(extra.value)) {
      entry.value = Math.round(extra.value);
    } else if (action === 'setDropRate' && Number.isFinite(extra.value)) {
      entry.value = Number(extra.value.toFixed(3));
    }
    this.events.push(entry);
  }

  getElapsedMs(clusterTimeMs) {
    return Math.max(0, Math.round(clusterTimeMs - this.baseTimeMs));
  }

  toJSON(clusterTimeMs = this.baseTimeMs) {
    const lastEvMs = this.events.length ? this.events[this.events.length - 1].atMs + 1000 : 0;
    const durationMs = Math.max(lastEvMs, this.getElapsedMs(clusterTimeMs));
    return {
      version: 1,
      app: 'raft-chaos-lab',
      seed: this.seed,
      initial: { ...this.initial },
      durationMs,
      events: this.events.map((e) => ({ ...e })),
    };
  }

  toJsonString(clusterTimeMs = this.baseTimeMs) {
    return JSON.stringify(this.toJSON(clusterTimeMs), null, 2);
  }
}

export function validateScenario(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, errorKey: 'scErrSchema', errorParams: { detail: 'root' }, detailKey: null };
  }

  const seed = Number(obj.seed);
  if (!Number.isInteger(seed) || seed <= 0 || seed > 2147483647) {
    return { ok: false, errorKey: 'scErrSchema', detailKey: 'scErrSeed', errorParams: {} };
  }

  if (!Array.isArray(obj.events)) {
    return { ok: false, errorKey: 'scErrSchema', detailKey: 'scErrEvents', errorParams: {} };
  }

  const initial = {
    latencyMs: clampNum(obj.initial?.latencyMs, 120, 850, 260),
    dropRate: clampNum(obj.initial?.dropRate, 0, 0.45, 0),
    speed: clampNum(obj.initial?.speed, 0.2, 2.5, 1.0),
  };

  const events = [];
  for (let i = 0; i < obj.events.length; i++) {
    const raw = obj.events[i];
    if (!raw || typeof raw !== 'object') {
      return { ok: false, errorKey: 'scErrSchema', detailKey: 'scErrAction', errorParams: { idx: i + 1 } };
    }
    const atMs = Number(raw.atMs);
    if (!Number.isFinite(atMs) || atMs < 0 || atMs > 600000) {
      return { ok: false, errorKey: 'scErrSchema', detailKey: 'scErrTime', errorParams: { idx: i + 1 } };
    }
    if (!ALLOWED_ACTIONS.has(raw.action)) {
      return { ok: false, errorKey: 'scErrSchema', detailKey: 'scErrAction', errorParams: { idx: i + 1 } };
    }

    const ev = {
      atMs: Math.round(atMs / SIM_STEP_MS) * SIM_STEP_MS,
      action: raw.action,
    };

    if (raw.action === 'write' && typeof raw.command === 'string' && raw.command.trim()) {
      ev.command = raw.command.trim().slice(0, 48);
    } else if (raw.action === 'toggleNode') {
      const nodeId = Number(raw.nodeId);
      if (!Number.isInteger(nodeId) || nodeId < 0 || nodeId > 4) {
        return { ok: false, errorKey: 'scErrSchema', detailKey: 'scErrAction', errorParams: { idx: i + 1 } };
      }
      ev.nodeId = nodeId;
    } else if (raw.action === 'toggleLink') {
      const a = Number(raw.a);
      const b = Number(raw.b);
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || a > 4 || b < 0 || b > 4 || a === b) {
        return { ok: false, errorKey: 'scErrSchema', detailKey: 'scErrAction', errorParams: { idx: i + 1 } };
      }
      ev.a = a;
      ev.b = b;
    } else if (raw.action === 'setLatency') {
      ev.value = Math.round(clampNum(raw.value, 120, 850, 260));
    } else if (raw.action === 'setDropRate') {
      ev.value = Number(clampNum(raw.value, 0, 0.45, 0).toFixed(3));
    }
    events.push(ev);
  }

  events.sort((a, b) => a.atMs - b.atMs);
  const lastAt = events.length ? events[events.length - 1].atMs + 1000 : 0;
  const durationMs = Number.isFinite(Number(obj.durationMs)) && Number(obj.durationMs) >= lastAt
    ? Math.min(600000, Math.round(Number(obj.durationMs)))
    : lastAt;

  return {
    ok: true,
    scenario: {
      version: 1,
      app: 'raft-chaos-lab',
      seed,
      initial,
      durationMs,
      events,
    },
  };
}

export function parseScenarioJson(text) {
  let parsed;
  try {
    parsed = JSON.parse(String(text));
  } catch (err) {
    return {
      ok: false,
      errorKey: 'scErrJson',
      detailKey: null,
      errorParams: { detail: err?.message || 'parse error' },
    };
  }
  return validateScenario(parsed);
}

export function applyScenarioAction(cluster, ev, onNetworkChange = null) {
  switch (ev.action) {
    case 'write':
      cluster.submitClientCommand(ev.command || null);
      break;
    case 'killLeader':
      cluster.killLeader();
      break;
    case 'splitBrain':
      cluster.triggerSplitBrain();
      break;
    case 'isolateLeader':
      cluster.isolateLeader();
      break;
    case 'healAll':
      cluster.healAll();
      if (onNetworkChange) onNetworkChange();
      break;
    case 'toggleNode':
      cluster.toggleNodeAlive(ev.nodeId);
      break;
    case 'toggleLink':
      cluster.toggleLink(ev.a, ev.b);
      break;
    case 'setLatency':
      cluster.latencyMs = ev.value;
      if (onNetworkChange) onNetworkChange();
      break;
    case 'setDropRate':
      cluster.dropRate = ev.value;
      if (onNetworkChange) onNetworkChange();
      break;
    default:
      break;
  }
}

export class ScenarioPlayer {
  constructor() {
    this.scenario = null;
    this.baseTimeMs = 0;
    this.cursor = 0;
    this.status = 'idle'; // 'idle' | 'running' | 'done' | 'stopped'
  }

  start(scenario, baseTimeMs) {
    this.scenario = scenario;
    this.baseTimeMs = baseTimeMs;
    this.cursor = 0;
    this.status = scenario.events.length === 0 ? 'done' : 'running';
  }

  stop() {
    if (this.status === 'running') this.status = 'stopped';
  }

  reset() {
    this.scenario = null;
    this.cursor = 0;
    this.status = 'idle';
  }

  /** Ejecuta las acciones vencidas en el paso actual del clúster. */
  step(cluster, onNetworkChange = null) {
    if (this.status !== 'running' || !this.scenario) return false;
    const elapsed = Math.round(cluster.timeMs - this.baseTimeMs);
    let fired = false;
    while (this.cursor < this.scenario.events.length && this.scenario.events[this.cursor].atMs <= elapsed) {
      applyScenarioAction(cluster, this.scenario.events[this.cursor], onNetworkChange);
      this.cursor += 1;
      fired = true;
    }
    if (this.cursor >= this.scenario.events.length) {
      this.status = 'done';
    }
    return fired;
  }

  getSnapshot(clusterTimeMs = 0) {
    if (!this.scenario) {
      return { status: 'idle', done: 0, total: 0, elapsedMs: 0, seed: DEFAULT_SEED };
    }
    return {
      status: this.status,
      done: this.cursor,
      total: this.scenario.events.length,
      elapsedMs: Math.max(0, Math.round(clusterTimeMs - this.baseTimeMs)),
      seed: this.scenario.seed,
    };
  }
}

/**
 * Reproduce un guion validado de forma síncrona y 100% determinista
 * (útil para tests automatizados y verificación de reproducibilidad).
 */
export function replayScenarioSync(scenario) {
  const cluster = new RaftCluster({
    nodeCount: 5,
    seed: scenario.seed,
    latencyMs: scenario.initial.latencyMs,
    dropRate: scenario.initial.dropRate,
  });
  const baseTimeMs = warmupCluster(cluster);
  const player = new ScenarioPlayer();
  player.start(scenario, baseTimeMs);

  const totalSteps = Math.ceil(Math.max(scenario.durationMs, 0) / SIM_STEP_MS);
  player.step(cluster);
  for (let i = 0; i < totalSteps; i++) {
    cluster.tick(SIM_STEP_MS);
    player.step(cluster);
  }
  return { cluster, player, baseTimeMs };
}

/**
 * Parsea el estado compartible desde URLSearchParams o hash (`?view=...` o `#view=...`).
 */
export function parseUrlState(search = '', hash = '') {
  const cleanSearch = search && search.startsWith('?') ? search.slice(1) : search || '';
  const cleanHash = hash && hash.startsWith('#') ? hash.slice(1) : hash || '';
  const merged = new URLSearchParams(cleanHash.includes('=') ? cleanHash : '');
  const queryParams = new URLSearchParams(cleanSearch);
  for (const [k, v] of queryParams.entries()) merged.set(k, v);

  const state = {};
  const view = merged.get('view');
  if (view === 'guided' || view === 'lab') state.view = view;

  const lang = merged.get('lang');
  if (lang === 'es' || lang === 'en') state.lang = lang;

  const theme = merged.get('theme');
  if (theme === 'light' || theme === 'dark') state.theme = theme;

  const lessonRaw = merged.get('lesson');
  if (lessonRaw !== null && lessonRaw !== '') {
    const n = Number(lessonRaw);
    if (Number.isInteger(n)) {
      // Acepta 1..5 (canónico, legible) y 0 como alias del primero
      state.lesson = n === 0 ? 0 : Math.max(0, Math.min(4, n - 1));
    }
  }

  const seedRaw = merged.get('seed');
  if (seedRaw !== null && seedRaw !== '') {
    const s = Number(seedRaw);
    if (Number.isInteger(s) && s > 0 && s <= 2147483647) state.seed = s;
  }

  const challenge = merged.get('challenge');
  if (challenge && CHALLENGE_IDS.includes(challenge)) {
    state.challenge = challenge;
  }

  return state;
}

/**
 * Construye una cadena query canónica (`?view=...&lang=...&lesson=...&seed=...`)
 * preservando parámetros ajenos si existieran.
 */
export function buildUrlSearch({ view, lang, lesson, seed, challenge = null, theme = 'light' }, existingSearch = '') {
  const params = new URLSearchParams(existingSearch);
  params.set('view', view === 'lab' ? 'lab' : 'guided');
  params.set('lang', lang === 'en' ? 'en' : 'es');
  params.set('lesson', String(Math.max(0, Math.min(4, Number(lesson) || 0)) + 1));
  params.set('seed', String(Number.isInteger(seed) && seed > 0 ? seed : DEFAULT_SEED));
  if (challenge && CHALLENGE_IDS.includes(challenge)) {
    params.set('challenge', challenge);
  } else {
    params.delete('challenge');
  }
  if (theme === 'dark') {
    params.set('theme', 'dark');
  } else {
    params.delete('theme');
  }
  return `?${params.toString()}`;
}

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}
