/**
 * Controlador principal de Raft Chaos Lab:
 * Arranca en modo Guiado con líder + 2 comandos replicados listos desde t=0,
 * incluye 5 micro-experimentos en 1 clic, narrador en vivo, envolventes de quórum
 * Mayoría/Minoría, verificación de invariantes Raft, 3 desafíos interactivos,
 * grabación/exportación/importación de guiones JSON deterministas, estado
 * compartible en URL, tour de bienvenida de 3 pasos y modo Laboratorio completo.
 */

import { RaftCluster, computeConnectedComponents } from './raft.js';
import { renderTopology, renderLogMatrix } from './visuals.js';
import { createTranslator } from './i18n.js';
import { CHALLENGE_IDS, ChallengeManager } from './challenges.js';
import {
  SIM_STEP_MS,
  DEFAULT_SEED,
  warmupCluster,
  createSampleScenario,
  ScenarioRecorder,
  ScenarioPlayer,
  parseScenarioJson,
  parseUrlState,
  buildUrlSearch,
} from './scenarios.js';

const TOUR_STORAGE_KEY = 'raft_chaos_tour_v1';
const TOUR_TOTAL_STEPS = 3;

function escapeHtml(s) {
  return String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function readStorage(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Modo privado o almacenamiento bloqueado
  }
}

async function copyTextToClipboard(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Continuar al fallback DOM
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

class RaftChaosApp {
  constructor() {
    const urlState = parseUrlState(window.location.search, window.location.hash);

    this.i18n = createTranslator(urlState.lang || 'es');
    this.theme = urlState.theme || 'light';
    this.viewMode = urlState.view || 'guided';
    this.activeLesson = urlState.lesson ?? 0;
    this.lessonsDone = new Set();
    this.lessonsVisible = true;
    this.activeScTab = 'challenges'; // 'challenges' | 'scenarios'

    this.seed = urlState.seed || DEFAULT_SEED;
    this.speed = 1.0;
    this.isPaused = false;
    this._simAccumMs = 0;

    this.challenges = new ChallengeManager();
    if (urlState.challenge) {
      this.challenges.select(urlState.challenge);
    }

    this.recorder = new ScenarioRecorder({ seed: this.seed });
    this.player = new ScenarioPlayer();
    this._scenarioNotice = null; // { kind: 'info'|'ok'|'error', key, params, detailKey }
    this._jsonDirty = false;

    this._toastState = null; // { key, params }
    this._toastTimer = null;
    this._copyLinkResetTimer = null;
    this._linkCopiedActive = false;

    this.tourOpen = false;
    this.tourStep = 0;
    this._tourPrevFocus = null;

    this._initCluster(this.seed, 260, 0);

    this._lastTime = performance.now();
    this._cacheDom();
    this._bindEvents();

    // Aplicar estado inicial restaurado de la URL
    this.el.inputSeed.value = String(this.seed);
    document.documentElement.setAttribute('data-theme', this.theme);
    this.setLanguage(this.i18n.lang, { syncUrl: false });
    this.setView(this.viewMode, { syncUrl: false });
    this._selectLesson(this.activeLesson, { syncUrl: false });
    this._syncSliders();
    this._syncScenarioTextarea(true);
    this._syncUrl();
    this._renderAll();

    // Mostrar tour de 3 pasos una única vez si aún no se ha completado/descartado
    if (!readStorage(TOUR_STORAGE_KEY)) {
      this.openTour(0);
    }

    this._startLoop();
  }

  _initCluster(seed, latencyMs = 260, dropRate = 0) {
    this.seed = seed;
    this.cluster = new RaftCluster({ nodeCount: 5, seed, latencyMs, dropRate });
    this._baseTimeMs = warmupCluster(this.cluster);
    this._simAccumMs = 0;
    this.recorder.reset({
      seed,
      latencyMs,
      dropRate,
      speed: this.speed,
      baseTimeMs: this._baseTimeMs,
    });
  }

  _cacheDom() {
    const id = (x) => document.getElementById(x);
    this.el = {
      btnViewGuided: id('btn-view-guided'),
      btnViewLab: id('btn-view-lab'),
      btnOpenLab: id('btn-open-lab'),
      btnCopyLink: id('btn-copy-link'),
      btnTour: id('btn-tour'),
      btnLang: id('btn-lang'),
      btnTheme: id('btn-theme'),

      mTerm: id('metric-term'),
      mLeader: id('metric-leader'),
      mCommitted: id('metric-committed'),
      mPackets: id('metric-packets'),
      mSafety: id('metric-safety'),

      lessonStrip: id('lesson-strip'),
      lessonBody: id('lesson-body'),
      btnToggleLessons: id('btn-toggle-lessons'),
      lessonTitle: id('lesson-title'),
      lessonDesc: id('lesson-desc'),
      btnLessonTry: id('btn-lesson-try'),
      btnLessonNext: id('btn-lesson-next'),

      btnPause: id('btn-pause'),
      btnWrite: id('btn-write'),
      btnKillLeader: id('btn-kill-leader'),
      btnSplitBrain: id('btn-split-brain'),
      btnIsolateLeader: id('btn-isolate-leader'),
      btnHealAll: id('btn-heal-all'),

      speedSlider: id('speed-slider'),
      speedValue: id('speed-value'),
      latencySlider: id('latency-slider'),
      latencyValue: id('latency-value'),
      dropSlider: id('drop-slider'),
      dropValue: id('drop-value'),

      narrator: id('raft-narrator'),
      topoSvg: id('raft-topology-svg'),
      logMatrix: id('raft-log-matrix'),
      eventList: id('raft-event-list'),

      // Desafíos y Escenarios JSON
      btnTabChallenges: id('btn-tab-challenges'),
      btnTabScenarios: id('btn-tab-scenarios'),
      panelChallenges: id('panel-challenges'),
      panelScenarios: id('panel-scenarios'),
      challengeTitle: id('challenge-title'),
      challengeBadge: id('challenge-badge'),
      challengeGoal: id('challenge-goal'),
      challengeSteps: id('challenge-steps'),
      challengeProgressBar: id('challenge-progress-bar'),
      challengeStatus: id('challenge-status'),
      btnChallengeStart: id('btn-challenge-start'),
      btnChallengeStop: id('btn-challenge-stop'),
      btnChallengeNext: id('btn-challenge-next'),

      inputSeed: id('input-seed'),
      btnApplySeed: id('btn-apply-seed'),
      scenarioRecorded: id('scenario-recorded'),
      btnExportJson: id('btn-export-json'),
      btnCopyJson: id('btn-copy-json'),
      btnLoadSample: id('btn-load-sample'),
      inputImportFile: id('input-import-file'),
      scenarioJsonInput: id('scenario-json-input'),
      scenarioFeedback: id('scenario-feedback'),
      btnReplayJson: id('btn-replay-json'),
      btnStopReplay: id('btn-stop-replay'),

      // Tour de bienvenida y toast
      tourOverlay: id('tour-overlay'),
      tourStepLabel: id('tour-step-label'),
      tourTitle: id('tour-title'),
      tourBody: id('tour-body'),
      btnTourSkip: id('btn-tour-skip'),
      btnTourPrev: id('btn-tour-prev'),
      btnTourNext: id('btn-tour-next'),
      appToast: id('app-toast'),
    };
  }

  _syncUrl() {
    if (typeof window === 'undefined' || !window.history?.replaceState) return;
    const challengeParam =
      this.challenges.status !== 'idle' || this.challenges.selectedId !== CHALLENGE_IDS[0]
        ? this.challenges.selectedId
        : null;
    const nextSearch = buildUrlSearch(
      {
        view: this.viewMode,
        lang: this.i18n.lang,
        lesson: this.activeLesson,
        seed: this.seed,
        challenge: challengeParam,
        theme: this.theme,
      },
      window.location.search
    );
    const nextUrl = `${window.location.pathname}${nextSearch}`;
    window.history.replaceState(null, '', nextUrl);
  }

  _showToast(key, params = {}) {
    this._toastState = { key, params };
    this.el.appToast.textContent = this.i18n.t(key, params);
    this.el.appToast.hidden = false;
    if (this._toastTimer) clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      this._toastState = null;
      this.el.appToast.hidden = true;
    }, 2800);
  }

  _recordAction(action, extra = {}) {
    if (this.player.status === 'running') return;
    this.recorder.record(this.cluster.timeMs, action, extra);
    if (!this._jsonDirty) this._syncScenarioTextarea(false);
  }

  _syncScenarioTextarea(force = false) {
    if (!force && this._jsonDirty) return;
    if (this.el?.scenarioJsonInput) {
      this.el.scenarioJsonInput.value = this.recorder.toJsonString(this.cluster.timeMs);
    }
  }

  setView(mode, { syncUrl = true } = {}) {
    this.viewMode = mode === 'lab' ? 'lab' : 'guided';
    document.body.setAttribute('data-view', this.viewMode);
    this.el.btnViewGuided.classList.toggle('is-active', this.viewMode === 'guided');
    this.el.btnViewLab.classList.toggle('is-active', this.viewMode === 'lab');
    if (syncUrl) this._syncUrl();
    this._renderAll();
  }

  _setScTab(tab) {
    this.activeScTab = tab === 'scenarios' ? 'scenarios' : 'challenges';
    const isCh = this.activeScTab === 'challenges';
    this.el.btnTabChallenges.classList.toggle('is-active', isCh);
    this.el.btnTabChallenges.setAttribute('aria-selected', isCh ? 'true' : 'false');
    this.el.btnTabScenarios.classList.toggle('is-active', !isCh);
    this.el.btnTabScenarios.setAttribute('aria-selected', !isCh ? 'true' : 'false');
    this.el.panelChallenges.hidden = !isCh;
    this.el.panelScenarios.hidden = isCh;
    if (!isCh) this._syncScenarioTextarea(false);
  }

  _selectLesson(idx, { syncUrl = true } = {}) {
    this.activeLesson = Math.max(0, Math.min(4, idx));
    const n = this.activeLesson + 1;
    this.el.lessonTitle.textContent = this.i18n.t(`l${n}Title`);
    this.el.lessonDesc.textContent = this.i18n.t(`l${n}Body`);
    this.el.btnLessonTry.textContent = this.i18n.t(`l${n}Action`);
    document.querySelectorAll('.lesson-tab[data-lesson]').forEach((tab) => {
      const ti = Number(tab.dataset.lesson);
      tab.classList.toggle('is-active', ti === this.activeLesson);
      tab.setAttribute('aria-pressed', String(ti === this.activeLesson));
      tab.classList.toggle('is-done', this.lessonsDone.has(ti));
    });
    if (syncUrl) this._syncUrl();
  }

  _syncSliders() {
    this.el.speedSlider.value = String(this.speed);
    this.el.speedValue.textContent = `${this.speed.toFixed(1)}×`;
    this.el.latencySlider.value = String(this.cluster.latencyMs);
    this.el.latencyValue.textContent = `${this.cluster.latencyMs} ms`;
    const pct = Math.round(this.cluster.dropRate * 100);
    this.el.dropSlider.value = String(pct);
    this.el.dropValue.textContent = `${pct}%`;
  }

  _runLesson(idx) {
    this.lessonsDone.add(idx);
    this.isPaused = false;
    this.el.btnPause.textContent = this.i18n.t('btnPause');
    this.player.stop();

    if (idx === 0) {
      this.cluster.healAll();
      this._recordAction('healAll');
      this.cluster.dropRate = 0;
      this.cluster.latencyMs = 340;
      this._recordAction('setLatency', { value: 340 });
      this.speed = 0.7;
      this._syncSliders();
      this.cluster.submitClientCommand('SET z=100');
      this._recordAction('write', { command: 'SET z=100' });
    } else if (idx === 1) {
      this.cluster.healAll();
      this._recordAction('healAll');
      this.cluster.dropRate = 0;
      this.speed = 0.9;
      this._syncSliders();
      this.cluster.killLeader();
      this._recordAction('killLeader');
    } else if (idx === 2) {
      this.cluster.healAll();
      this._recordAction('healAll');
      this.cluster.dropRate = 0;
      this.speed = 1.0;
      this._syncSliders();
      this.cluster.triggerSplitBrain();
      this._recordAction('splitBrain');
      this.cluster.submitClientCommand('SET split=1');
      this._recordAction('write', { command: 'SET split=1' });
    } else if (idx === 3) {
      this.cluster.healAll();
      this._recordAction('healAll');
      this.cluster.dropRate = 0;
      this.cluster.latencyMs = 260;
      this._recordAction('setLatency', { value: 260 });
      this.speed = 1.0;
      this._syncSliders();
    } else if (idx === 4) {
      this.cluster.healAll();
      this._recordAction('healAll');
      this.cluster.latencyMs = 560;
      this._recordAction('setLatency', { value: 560 });
      this.cluster.dropRate = 0.25;
      this._recordAction('setDropRate', { value: 0.25 });
      this.speed = 1.1;
      this._syncSliders();
    }
    this._selectLesson(idx);
    this._renderAll();
  }

  // ---- Tour de bienvenida de 3 pasos ----
  openTour(step = 0) {
    this._tourPrevFocus = document.activeElement;
    this.tourStep = Math.max(0, Math.min(TOUR_TOTAL_STEPS - 1, step));
    this.tourOpen = true;
    this.el.tourOverlay.hidden = false;
    this._renderTour();
    this.el.btnTourNext.focus();
  }

  dismissTour() {
    if (!this.tourOpen) return;
    this.tourOpen = false;
    this.el.tourOverlay.hidden = true;
    writeStorage(TOUR_STORAGE_KEY, '1');
    if (this._tourPrevFocus && typeof this._tourPrevFocus.focus === 'function') {
      this._tourPrevFocus.focus();
    }
  }

  _renderTour() {
    if (!this.tourOpen) return;
    const n = this.tourStep + 1;
    this.el.tourStepLabel.textContent = this.i18n.t('tourStep', { n, total: TOUR_TOTAL_STEPS });
    this.el.tourTitle.textContent = this.i18n.t(`tour${n}Title`);
    this.el.tourBody.textContent = this.i18n.t(`tour${n}Body`);
    this.el.btnTourPrev.hidden = this.tourStep === 0;
    this.el.btnTourNext.textContent =
      this.tourStep === TOUR_TOTAL_STEPS - 1 ? this.i18n.t('tourDone') : this.i18n.t('tourNext');
    document.querySelectorAll('.tour-dot').forEach((dot) => {
      dot.classList.toggle('is-active', Number(dot.dataset.tourDot) === this.tourStep);
    });
  }

  // ---- Exportar / Importar / Reproducir escenarios JSON ----
  _resetWithSeed(nextSeed, { latencyMs = 260, dropRate = 0, speed = 1.0 } = {}) {
    const cleanSeed = Math.max(1, Math.min(2147483647, Math.floor(Number(nextSeed) || DEFAULT_SEED)));
    this.player.reset();
    this.challenges.stop();
    this.speed = speed;
    this._initCluster(cleanSeed, latencyMs, dropRate);
    this.el.inputSeed.value = String(cleanSeed);
    this._syncSliders();
    this._jsonDirty = false;
    this._scenarioNotice = null;
    this._syncScenarioTextarea(true);
    this._syncUrl();
    this._renderAll();
  }

  _exportScenarioFile() {
    const json = this.recorder.toJsonString(this.cluster.timeMs);
    this.el.scenarioJsonInput.value = json;
    this._jsonDirty = false;
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `raft-scenario-seed-${this.seed}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    this._showToast('toastJsonExported', { n: this.recorder.events.length });
  }

  async _copyScenarioJson() {
    const json = this._jsonDirty
      ? this.el.scenarioJsonInput.value
      : this.recorder.toJsonString(this.cluster.timeMs);
    if (!this._jsonDirty) this.el.scenarioJsonInput.value = json;
    const ok = await copyTextToClipboard(json);
    this._showToast(ok ? 'toastJsonCopied' : 'toastCopyFailed');
  }

  _replayScenarioFromText(text) {
    const res = parseScenarioJson(text);
    if (!res.ok) {
      this._scenarioNotice = {
        kind: 'error',
        key: res.errorKey,
        detailKey: res.detailKey,
        params: res.errorParams,
      };
      this._renderScenarioPanel();
      return false;
    }

    const sc = res.scenario;
    this.challenges.stop();
    this.isPaused = false;
    this.el.btnPause.textContent = this.i18n.t('btnPause');
    this.speed = sc.initial.speed;
    this._initCluster(sc.seed, sc.initial.latencyMs, sc.initial.dropRate);
    this.el.inputSeed.value = String(sc.seed);
    this._syncSliders();

    // Conservar el guion reproducido en el grabador y el editor para inspección/re-exportación
    this.recorder.events = sc.events.map((e) => ({ ...e }));
    this.el.scenarioJsonInput.value = JSON.stringify(sc, null, 2);
    this._jsonDirty = false;

    this.player.start(sc, this._baseTimeMs);
    this.player.step(this.cluster, () => this._syncSliders());
    this._scenarioNotice = null;
    this._syncUrl();
    this._renderAll();
    return true;
  }

  _bindEvents() {
    this.el.btnViewGuided.addEventListener('click', () => this.setView('guided'));
    this.el.btnViewLab.addEventListener('click', () => this.setView('lab'));
    this.el.btnOpenLab.addEventListener('click', () => this.setView('lab'));

    this.el.btnCopyLink.addEventListener('click', async () => {
      this._syncUrl();
      const ok = await copyTextToClipboard(window.location.href);
      if (ok) {
        this._linkCopiedActive = true;
        this.el.btnCopyLink.classList.add('is-copied');
        this.el.btnCopyLink.textContent = this.i18n.t('linkCopied');
        if (this._copyLinkResetTimer) clearTimeout(this._copyLinkResetTimer);
        this._copyLinkResetTimer = setTimeout(() => {
          this._linkCopiedActive = false;
          this.el.btnCopyLink.classList.remove('is-copied');
          this.el.btnCopyLink.textContent = this.i18n.t('btnCopyLink');
        }, 2200);
        this._showToast('toastLinkCopied');
      } else {
        this._showToast('toastCopyFailed');
      }
    });

    this.el.btnTour.addEventListener('click', () => this.openTour(0));
    this.el.btnTourSkip.addEventListener('click', () => this.dismissTour());
    this.el.btnTourPrev.addEventListener('click', () => {
      if (this.tourStep > 0) {
        this.tourStep -= 1;
        this._renderTour();
      }
    });
    this.el.btnTourNext.addEventListener('click', () => {
      if (this.tourStep < TOUR_TOTAL_STEPS - 1) {
        this.tourStep += 1;
        this._renderTour();
      } else {
        this.dismissTour();
      }
    });
    this.el.tourOverlay.addEventListener('click', (e) => {
      if (e.target === this.el.tourOverlay) this.dismissTour();
    });
    window.addEventListener('keydown', (e) => {
      if (!this.tourOpen) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        this.dismissTour();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (this.tourStep < TOUR_TOTAL_STEPS - 1) {
          this.tourStep += 1;
          this._renderTour();
        }
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (this.tourStep > 0) {
          this.tourStep -= 1;
          this._renderTour();
        }
      }
    });

    this.el.btnToggleLessons.addEventListener('click', () => {
      this.lessonsVisible = !this.lessonsVisible;
      this.el.lessonBody.hidden = !this.lessonsVisible;
      this.el.btnToggleLessons.textContent = this.lessonsVisible
        ? this.i18n.t('btnHideLessons')
        : this.i18n.t('btnShowLessons');
    });

    document.querySelectorAll('.lesson-tab[data-lesson]').forEach((tab) => {
      tab.addEventListener('click', () => this._selectLesson(Number(tab.dataset.lesson)));
    });
    this.el.btnLessonTry.addEventListener('click', () => this._runLesson(this.activeLesson));
    this.el.btnLessonNext.addEventListener('click', () => this._selectLesson((this.activeLesson + 1) % 5));

    document.querySelectorAll('.btn-help[data-help]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = document.getElementById(btn.dataset.help);
        if (!target) return;
        const open = target.hidden;
        target.hidden = !open;
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
    });

    this.el.btnLang.addEventListener('click', () => this.setLanguage(this.i18n.lang === 'es' ? 'en' : 'es'));
    this.el.btnTheme.addEventListener('click', () => this.setTheme(this.theme === 'light' ? 'dark' : 'light'));

    this.el.btnPause.addEventListener('click', () => {
      this.isPaused = !this.isPaused;
      this.el.btnPause.textContent = this.isPaused ? this.i18n.t('btnResume') : this.i18n.t('btnPause');
    });
    this.el.btnWrite.addEventListener('click', () => {
      const res = this.cluster.submitClientCommand();
      this._recordAction('write', res?.entry ? { command: res.entry.command } : {});
      this._renderAll();
    });
    this.el.btnKillLeader.addEventListener('click', () => {
      this.cluster.killLeader();
      this._recordAction('killLeader');
      this._renderAll();
    });
    this.el.btnSplitBrain.addEventListener('click', () => {
      this.cluster.triggerSplitBrain();
      this._recordAction('splitBrain');
      this._renderAll();
    });
    this.el.btnIsolateLeader.addEventListener('click', () => {
      this.cluster.isolateLeader();
      this._recordAction('isolateLeader');
      this._renderAll();
    });
    this.el.btnHealAll.addEventListener('click', () => {
      this.cluster.healAll();
      this.cluster.dropRate = 0;
      this._recordAction('healAll');
      this._syncSliders();
      this._renderAll();
    });

    this.el.speedSlider.addEventListener('input', () => {
      this.speed = Number(this.el.speedSlider.value);
      this.el.speedValue.textContent = `${this.speed.toFixed(1)}×`;
    });
    this.el.latencySlider.addEventListener('input', () => {
      this.cluster.latencyMs = Number(this.el.latencySlider.value);
      this.el.latencyValue.textContent = `${this.cluster.latencyMs} ms`;
      this._recordAction('setLatency', { value: this.cluster.latencyMs });
    });
    this.el.dropSlider.addEventListener('input', () => {
      this.cluster.dropRate = Number(this.el.dropSlider.value) / 100;
      this.el.dropValue.textContent = `${this.el.dropSlider.value}%`;
      this._recordAction('setDropRate', { value: this.cluster.dropRate });
    });

    // Pestañas de Desafíos vs. Guion JSON
    this.el.btnTabChallenges.addEventListener('click', () => this._setScTab('challenges'));
    this.el.btnTabScenarios.addEventListener('click', () => this._setScTab('scenarios'));

    document.querySelectorAll('.lesson-tab[data-challenge]').forEach((tab) => {
      tab.addEventListener('click', () => {
        this.challenges.select(tab.dataset.challenge);
        this._syncUrl();
        this._renderChallengePanel();
      });
    });

    this.el.btnChallengeStart.addEventListener('click', () => {
      this.player.stop();
      this.isPaused = false;
      this.el.btnPause.textContent = this.i18n.t('btnPause');
      this.challenges.start(this.cluster, this.challenges.selectedId);
      this._syncSliders();
      this._syncUrl();
      this._renderAll();
    });

    this.el.btnChallengeStop.addEventListener('click', () => {
      this.challenges.stop();
      this._syncUrl();
      this._renderChallengePanel();
    });

    this.el.btnChallengeNext.addEventListener('click', () => {
      const idx = CHALLENGE_IDS.indexOf(this.challenges.selectedId);
      const nextId = CHALLENGE_IDS[(idx + 1) % CHALLENGE_IDS.length];
      this.challenges.select(nextId);
      this._syncUrl();
      this._renderChallengePanel();
    });

    // Escenarios JSON
    this.el.btnApplySeed.addEventListener('click', () => {
      this._resetWithSeed(this.el.inputSeed.value);
    });
    this.el.btnExportJson.addEventListener('click', () => this._exportScenarioFile());
    this.el.btnCopyJson.addEventListener('click', () => this._copyScenarioJson());
    this.el.btnLoadSample.addEventListener('click', () => {
      const sample = createSampleScenario(this.seed);
      this.el.scenarioJsonInput.value = JSON.stringify(sample, null, 2);
      this._jsonDirty = true;
      this._scenarioNotice = { kind: 'info', key: 'scSampleLoaded', detailKey: null, params: {} };
      this._renderScenarioPanel();
    });
    this.el.scenarioJsonInput.addEventListener('input', () => {
      this._jsonDirty = true;
    });
    this.el.inputImportFile.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        this.el.scenarioJsonInput.value = text;
        this._jsonDirty = true;
        this._replayScenarioFromText(text);
      } finally {
        e.target.value = '';
      }
    });
    this.el.btnReplayJson.addEventListener('click', () => {
      this._replayScenarioFromText(this.el.scenarioJsonInput.value);
    });
    this.el.btnStopReplay.addEventListener('click', () => {
      this.player.stop();
      this._renderScenarioPanel();
    });
  }

  setLanguage(lang, { syncUrl = true } = {}) {
    this.i18n.setLang(lang);
    document.documentElement.lang = this.i18n.lang;
    document.title = this.i18n.t('docTitle');
    this.el.btnLang.textContent = this.i18n.lang === 'es' ? 'ES / en' : 'es / EN';

    document.querySelectorAll('[data-i18n]').forEach((n) => {
      const k = n.getAttribute('data-i18n');
      if (k === 'themeDark' || k === 'themeLight') return;
      n.textContent = this.i18n.t(k);
    });
    document.querySelectorAll('[data-i18n-aria]').forEach((n) => {
      const k = n.getAttribute('data-i18n-aria');
      n.setAttribute('aria-label', this.i18n.t(k));
    });

    this.el.btnTheme.textContent = this.theme === 'light' ? this.i18n.t('themeDark') : this.i18n.t('themeLight');
    this.el.btnPause.textContent = this.isPaused ? this.i18n.t('btnResume') : this.i18n.t('btnPause');
    this.el.btnToggleLessons.textContent = this.lessonsVisible
      ? this.i18n.t('btnHideLessons')
      : this.i18n.t('btnShowLessons');
    this.el.btnCopyLink.textContent = this._linkCopiedActive
      ? this.i18n.t('linkCopied')
      : this.i18n.t('btnCopyLink');

    if (this._toastState) {
      this.el.appToast.textContent = this.i18n.t(this._toastState.key, this._toastState.params);
    }

    this._selectLesson(this.activeLesson, { syncUrl: false });
    this._renderTour();
    if (syncUrl) this._syncUrl();
    this._renderAll();
  }

  setTheme(theme, { syncUrl = true } = {}) {
    this.theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', this.theme);
    this.el.btnTheme.textContent = this.theme === 'light' ? this.i18n.t('themeDark') : this.i18n.t('themeLight');
    if (syncUrl) this._syncUrl();
    this._renderAll();
  }

  _buildNarratorText() {
    const comps = computeConnectedComponents(this.cluster);
    const hasMaj = comps.some((c) => c.length >= this.cluster.quorum);
    const latest = this.cluster.events[0] ? this.i18n.event(this.cluster.events[0]) : '';
    const dropPct = Math.round(this.cluster.dropRate * 100);

    if (comps.length > 1) {
      const sizes = comps.map((c) => `${c.length}/${this.cluster.nodeCount}`).join(' vs ');
      return this.i18n.t('nSplit', {
        sizes,
        detail: this.i18n.t(hasMaj ? 'nSplitMaj' : 'nSplitNoMaj'),
      });
    }
    if (dropPct > 0) {
      return this.i18n.t('nUnstable', {
        pct: dropPct,
        detail: latest || this.i18n.t('nUnstableDefault'),
      });
    }
    if (latest) return latest;
    return this.i18n.t('nHealthy');
  }

  _renderChallengePanel() {
    const snap = this.challenges.getSnapshot();
    const { meta, status } = snap;

    document.querySelectorAll('.lesson-tab[data-challenge]').forEach((tab) => {
      const cid = tab.dataset.challenge;
      tab.classList.toggle('is-active', cid === snap.id);
      tab.setAttribute('aria-pressed', String(cid === snap.id));
      tab.classList.toggle('is-done', snap.completedIds.has(cid));
    });

    this.el.challengeTitle.textContent = this.i18n.t(meta.titleKey);
    this.el.challengeGoal.textContent = this.i18n.t(meta.goalKey);

    const badgeMap = {
      idle: 'chBadgeIdle',
      running: 'chBadgeRunning',
      won: 'chBadgeWon',
      lost: 'chBadgeLost',
    };
    this.el.challengeBadge.textContent = this.i18n.t(badgeMap[status] || 'chBadgeIdle');
    this.el.challengeBadge.className = `status-badge is-${status} mono`;

    this.el.challengeSteps.innerHTML = snap.steps
      .map(
        (s) =>
          `<li class="challenge-step${s.done ? ' is-done' : ''}"><span>${s.done ? '✓' : '○'}</span><span>${escapeHtml(
            this.i18n.t(s.key)
          )}</span></li>`
      )
      .join('');

    const pct = status === 'won' ? 100 : Math.round(snap.progress * 100);
    this.el.challengeProgressBar.style.width = `${pct}%`;
    this.el.challengeProgressBar.className = `progress-fill${status === 'won' ? ' is-won' : status === 'lost' ? ' is-lost' : ''}`;

    this.el.challengeStatus.textContent = this.i18n.t(snap.messageKey, snap.messageParams);
    this.el.challengeStatus.className = `challenge-status is-${status}`;

    const isRunning = status === 'running';
    this.el.btnChallengeStart.textContent =
      status === 'won' || status === 'lost' ? this.i18n.t('chRetry') : this.i18n.t('chStart');
    this.el.btnChallengeStart.hidden = isRunning;
    this.el.btnChallengeStop.hidden = !isRunning;
  }

  _renderScenarioPanel() {
    const elapsedSec = (this.recorder.getElapsedMs(this.cluster.timeMs) / 1000).toFixed(1);
    this.el.scenarioRecorded.textContent = this.i18n.t('scRecorded', {
      n: this.recorder.events.length,
      s: elapsedSec,
    });

    const ps = this.player.getSnapshot(this.cluster.timeMs);
    this.el.btnStopReplay.hidden = ps.status !== 'running';

    if (this._scenarioNotice) {
      const n = this._scenarioNotice;
      const params = n.detailKey
        ? { ...n.params, detail: this.i18n.t(n.detailKey, n.params) }
        : n.params;
      this.el.scenarioFeedback.textContent = this.i18n.t(n.key, params);
      this.el.scenarioFeedback.className = `scenario-feedback${
        n.kind === 'error' ? ' is-error' : n.kind === 'ok' ? ' is-ok' : ''
      }`;
      this.el.scenarioFeedback.hidden = false;
    } else if (ps.status === 'running') {
      this.el.scenarioFeedback.textContent = this.i18n.t('scReplayRunning', {
        done: ps.done,
        total: ps.total,
        s: (ps.elapsedMs / 1000).toFixed(1),
        seed: ps.seed,
      });
      this.el.scenarioFeedback.className = 'scenario-feedback';
      this.el.scenarioFeedback.hidden = false;
    } else if (ps.status === 'done') {
      this.el.scenarioFeedback.textContent = this.i18n.t('scReplayDone', {
        total: ps.total,
        seed: ps.seed,
      });
      this.el.scenarioFeedback.className = 'scenario-feedback is-ok';
      this.el.scenarioFeedback.hidden = false;
    } else if (ps.status === 'stopped') {
      this.el.scenarioFeedback.textContent = this.i18n.t('scReplayStopped', {
        done: ps.done,
        total: ps.total,
      });
      this.el.scenarioFeedback.className = 'scenario-feedback';
      this.el.scenarioFeedback.hidden = false;
    } else {
      this.el.scenarioFeedback.hidden = true;
    }
  }

  _renderAll() {
    const maxTerm = Math.max(...this.cluster.nodes.map((n) => n.currentTerm));
    const leaders = this.cluster.nodes.filter((n) => n.alive && n.role === 'leader');
    const maxCommit = Math.max(...this.cluster.nodes.map((n) => n.commitIndex));
    const inv = this.cluster.verifyInvariants();

    this.el.mTerm.textContent = `T${maxTerm}`;
    this.el.mLeader.textContent = leaders.length
      ? leaders.map((l) => `${l.name} (T${l.currentTerm})`).join(', ')
      : this.i18n.t('noLeader');
    this.el.mCommitted.textContent = String(maxCommit);
    this.el.mPackets.textContent = String(this.cluster.inFlight.length);
    this.el.mSafety.textContent = inv.allSafe ? this.i18n.t('safeOk') : this.i18n.t('violation');
    this.el.mSafety.style.color = inv.allSafe ? 'var(--teal)' : 'var(--vermilion)';
    this.el.narrator.textContent = this._buildNarratorText();

    renderTopology(this.el.topoSvg, this.cluster, {
      dark: this.theme === 'dark',
      guided: this.viewMode === 'guided',
      lang: this.i18n.lang,
      i18n: this.i18n,
      onToggleLink: (a, b) => {
        this.cluster.toggleLink(a, b);
        this._recordAction('toggleLink', { a, b });
        this._renderAll();
      },
      onToggleNode: (id) => {
        this.cluster.toggleNodeAlive(id);
        this._recordAction('toggleNode', { nodeId: id });
        this._renderAll();
      },
    });

    renderLogMatrix(this.el.logMatrix, this.cluster, this.i18n);

    this.el.eventList.innerHTML = this.cluster.events
      .slice(0, 14)
      .map(
        (ev) =>
          `<div class="event-row mono ev-${ev.kind}"><span>${(ev.timeMs / 1000).toFixed(1)}s</span><span>${escapeHtml(
            this.i18n.event(ev)
          )}</span></div>`
      )
      .join('');

    this._renderChallengePanel();
    this._renderScenarioPanel();
  }

  _startLoop() {
    const tick = (now) => {
      const dt = Math.min(60, now - this._lastTime);
      this._lastTime = now;
      if (!this.isPaused) {
        this._simAccumMs += dt * this.speed;
        let stepped = false;
        while (this._simAccumMs >= SIM_STEP_MS) {
          this._simAccumMs -= SIM_STEP_MS;
          this.cluster.tick(SIM_STEP_MS);
          this.player.step(this.cluster, () => this._syncSliders());
          this.challenges.update(this.cluster, SIM_STEP_MS);
          stepped = true;
        }
        if (stepped) this._renderAll();
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__raftChaos = new RaftChaosApp();
});
