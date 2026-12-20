/**
 * Controlador principal de Raft Chaos Lab:
 * Arranca en modo Guiado con líder + 2 comandos replicados listos desde t=0,
 * incluye 5 micro-experimentos en 1 clic, narrador en vivo, envolventes de quórum
 * Mayoría/Minoría, verificación de invariantes Raft y modo Laboratorio completo.
 */

import { RaftCluster } from './raft.js';
import { renderTopology, renderLogMatrix, computeConnectedComponents } from './visuals.js';
import { createTranslator } from './i18n.js';

function escapeHtml(s) {
  return String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

class RaftChaosApp {
  constructor() {
    this.i18n = createTranslator('es');
    this.theme = 'light';
    this.viewMode = 'guided';
    this.activeLesson = 0;
    this.lessonsDone = new Set();
    this.lessonsVisible = true;

    this.speed = 1.0;
    this.isPaused = false;
    this.cluster = new RaftCluster({ nodeCount: 5, seed: 2026, latencyMs: 260, dropRate: 0 });

    // Pre-calentar determinísticamente para tener líder + 2 entradas comprometidas desde el segundo 0
    for (let i = 0; i < 65; i++) this.cluster.tick(50);
    this.cluster.submitClientCommand('SET x=10');
    for (let i = 0; i < 24; i++) this.cluster.tick(50);
    this.cluster.submitClientCommand('SET y=20');
    for (let i = 0; i < 24; i++) this.cluster.tick(50);

    this._lastTime = performance.now();
    this._cacheDom();
    this._bindEvents();
    this.setLanguage('es');
    this.setView('guided');
    this._selectLesson(0);
    this._renderAll();
    this._startLoop();
  }

  _cacheDom() {
    const id = (x) => document.getElementById(x);
    this.el = {
      btnViewGuided: id('btn-view-guided'),
      btnViewLab: id('btn-view-lab'),
      btnOpenLab: id('btn-open-lab'),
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
    };
  }

  setView(mode) {
    this.viewMode = mode === 'lab' ? 'lab' : 'guided';
    document.body.setAttribute('data-view', this.viewMode);
    this.el.btnViewGuided.classList.toggle('is-active', this.viewMode === 'guided');
    this.el.btnViewLab.classList.toggle('is-active', this.viewMode === 'lab');
    this._renderAll();
  }

  _selectLesson(idx) {
    this.activeLesson = Math.max(0, Math.min(4, idx));
    const n = this.activeLesson + 1;
    this.el.lessonTitle.textContent = this.i18n.t(`l${n}Title`);
    this.el.lessonDesc.textContent = this.i18n.t(`l${n}Body`);
    this.el.btnLessonTry.textContent = this.i18n.t(`l${n}Action`);
    document.querySelectorAll('.lesson-tab').forEach((tab) => {
      const ti = Number(tab.dataset.lesson);
      tab.classList.toggle('is-active', ti === this.activeLesson);
      tab.classList.toggle('is-done', this.lessonsDone.has(ti));
    });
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

    if (idx === 0) {
      this.cluster.healAll();
      this.cluster.dropRate = 0;
      this.cluster.latencyMs = 340;
      this.speed = 0.7;
      this._syncSliders();
      this.cluster.submitClientCommand('SET saldo=100');
    } else if (idx === 1) {
      this.cluster.healAll();
      this.cluster.dropRate = 0;
      this.speed = 0.9;
      this._syncSliders();
      this.cluster.killLeader();
    } else if (idx === 2) {
      this.cluster.healAll();
      this.cluster.dropRate = 0;
      this.speed = 1.0;
      this._syncSliders();
      this.cluster.triggerSplitBrain();
      this.cluster.submitClientCommand('SET split=1');
    } else if (idx === 3) {
      this.cluster.healAll();
      this.cluster.dropRate = 0;
      this.cluster.latencyMs = 260;
      this.speed = 1.0;
      this._syncSliders();
    } else if (idx === 4) {
      this.cluster.healAll();
      this.cluster.latencyMs = 560;
      this.cluster.dropRate = 0.25;
      this.speed = 1.1;
      this._syncSliders();
    }
    this._selectLesson(idx);
    this._renderAll();
  }

  _bindEvents() {
    this.el.btnViewGuided.addEventListener('click', () => this.setView('guided'));
    this.el.btnViewLab.addEventListener('click', () => this.setView('lab'));
    this.el.btnOpenLab.addEventListener('click', () => this.setView('lab'));

    this.el.btnToggleLessons.addEventListener('click', () => {
      this.lessonsVisible = !this.lessonsVisible;
      this.el.lessonBody.hidden = !this.lessonsVisible;
      this.el.btnToggleLessons.textContent = this.lessonsVisible
        ? this.i18n.t('btnHideLessons')
        : this.i18n.t('btnShowLessons');
    });

    document.querySelectorAll('.lesson-tab').forEach((tab) => {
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
      this.cluster.submitClientCommand();
      this._renderAll();
    });
    this.el.btnKillLeader.addEventListener('click', () => {
      this.cluster.killLeader();
      this._renderAll();
    });
    this.el.btnSplitBrain.addEventListener('click', () => {
      this.cluster.triggerSplitBrain();
      this._renderAll();
    });
    this.el.btnIsolateLeader.addEventListener('click', () => {
      this.cluster.isolateLeader();
      this._renderAll();
    });
    this.el.btnHealAll.addEventListener('click', () => {
      this.cluster.healAll();
      this.cluster.dropRate = 0;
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
    });
    this.el.dropSlider.addEventListener('input', () => {
      this.cluster.dropRate = Number(this.el.dropSlider.value) / 100;
      this.el.dropValue.textContent = `${this.el.dropSlider.value}%`;
    });
  }

  setLanguage(lang) {
    this.i18n.setLang(lang);
    document.documentElement.lang = lang;
    this.el.btnLang.textContent = lang === 'es' ? 'ES / en' : 'es / EN';
    document.querySelectorAll('[data-i18n]').forEach((n) => {
      const k = n.getAttribute('data-i18n');
      if (k === 'themeDark' || k === 'themeLight') return;
      n.textContent = this.i18n.t(k);
    });
    this.el.btnTheme.textContent = this.theme === 'light' ? this.i18n.t('themeDark') : this.i18n.t('themeLight');
    this.el.btnPause.textContent = this.isPaused ? this.i18n.t('btnResume') : this.i18n.t('btnPause');
    this.el.btnToggleLessons.textContent = this.lessonsVisible
      ? this.i18n.t('btnHideLessons')
      : this.i18n.t('btnShowLessons');
    this._selectLesson(this.activeLesson);
    this._renderAll();
  }

  setTheme(theme) {
    this.theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', this.theme);
    this.el.btnTheme.textContent = this.theme === 'light' ? this.i18n.t('themeDark') : this.i18n.t('themeLight');
    this._renderAll();
  }

  _buildNarratorText() {
    const lang = this.i18n.lang;
    const comps = computeConnectedComponents(this.cluster);
    const hasMaj = comps.some((c) => c.length >= this.cluster.quorum);
    const latest = this.cluster.events[0]?.text || '';
    const dropPct = Math.round(this.cluster.dropRate * 100);

    if (comps.length > 1) {
      const sizes = comps.map((c) => `${c.length}/${this.cluster.nodeCount}`).join(' vs ');
      return lang === 'en'
        ? `Split network (${sizes}): ${hasMaj ? 'only the majority side can commit new data.' : 'no majority available — cluster paused safely.'}`
        : `Red partida (${sizes}): ${hasMaj ? 'solo el grupo con mayoría puede guardar datos.' : 'sin mayoría disponible: el clúster se protege en pausa.'}`;
    }
    if (dropPct > 0) {
      return lang === 'en'
        ? `Unstable network (${dropPct}% packet loss): ${latest || 'Raft keeps safety invariants intact.'}`
        : `Red inestable (${dropPct}% pérdida): ${latest || 'Raft mantiene intactas sus reglas de seguridad.'}`;
    }
    if (latest) return latest;
    return lang === 'en'
      ? 'Cluster healthy: 5/5 servers connected and agreeing on the same history.'
      : 'Clúster sano: 5/5 servidores conectados y coincidiendo en el mismo historial.';
  }

  _renderAll() {
    const lang = this.i18n.lang;
    const maxTerm = Math.max(...this.cluster.nodes.map((n) => n.currentTerm));
    const leaders = this.cluster.nodes.filter((n) => n.alive && n.role === 'leader');
    const maxCommit = Math.max(...this.cluster.nodes.map((n) => n.commitIndex));
    const inv = this.cluster.verifyInvariants();

    this.el.mTerm.textContent = `T${maxTerm}`;
    this.el.mLeader.textContent = leaders.length
      ? leaders.map((l) => `${l.name} (T${l.currentTerm})`).join(', ')
      : lang === 'en' ? 'No leader' : 'Sin líder';
    this.el.mCommitted.textContent = String(maxCommit);
    this.el.mPackets.textContent = String(this.cluster.inFlight.length);
    this.el.mSafety.textContent = inv.allSafe
      ? lang === 'en' ? '3/3 Safe ✓' : '3/3 Seguros ✓'
      : lang === 'en' ? 'Violation!' : '¡Violación!';
    this.el.mSafety.style.color = inv.allSafe ? 'var(--teal)' : 'var(--vermilion)';
    this.el.narrator.textContent = this._buildNarratorText();

    renderTopology(this.el.topoSvg, this.cluster, {
      dark: this.theme === 'dark',
      guided: this.viewMode === 'guided',
      lang,
      onToggleLink: (a, b) => {
        this.cluster.toggleLink(a, b);
        this._renderAll();
      },
      onToggleNode: (id) => {
        this.cluster.toggleNodeAlive(id);
        this._renderAll();
      },
    });

    renderLogMatrix(this.el.logMatrix, this.cluster);

    this.el.eventList.innerHTML = this.cluster.events
      .slice(0, 14)
      .map(
        (ev) =>
          `<div class="event-row mono ev-${ev.kind}"><span>${(ev.timeMs / 1000).toFixed(1)}s</span><span>${escapeHtml(ev.text)}</span></div>`
      )
      .join('');
  }

  _startLoop() {
    const tick = (now) => {
      const dt = Math.min(60, now - this._lastTime);
      this._lastTime = now;
      if (!this.isPaused) {
        this.cluster.tick(dt * this.speed);
        this._renderAll();
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__raftChaos = new RaftChaosApp();
});
