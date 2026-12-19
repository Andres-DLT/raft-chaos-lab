/**
 * Controlador principal de Raft Chaos Lab:
 * Arranca pre-calentando el clúster (para abrir ya con un líder elegido y 2 comandos
 * replicados listos para experimentar caos al instante), anima paquetes RPC en vivo
 * y verifica en cada fotograma los 3 invariantes de seguridad de Raft.
 */

import { RaftCluster } from './raft.js';
import { renderTopology, renderLogMatrix } from './visuals.js';
import { createTranslator } from './i18n.js';

function escapeHtml(s) {
  return String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

class RaftChaosApp {
  constructor() {
    this.i18n = createTranslator('es');
    this.theme = 'light';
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
    this._renderAll();
    this._startLoop();
  }

  _cacheDom() {
    const id = (x) => document.getElementById(x);
    this.el = {
      btnLang: id('btn-lang'),
      btnTheme: id('btn-theme'),
      mTerm: id('metric-term'),
      mLeader: id('metric-leader'),
      mCommitted: id('metric-committed'),
      mPackets: id('metric-packets'),
      mSafety: id('metric-safety'),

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

      topoSvg: id('raft-topology-svg'),
      logMatrix: id('raft-log-matrix'),
      eventList: id('raft-event-list'),
    };
  }

  _bindEvents() {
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
      this.el.dropSlider.value = '0';
      this.el.dropValue.textContent = '0%';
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
  }

  setTheme(theme) {
    this.theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', this.theme);
    this.el.btnTheme.textContent = this.theme === 'light' ? this.i18n.t('themeDark') : this.i18n.t('themeLight');
    this._renderAll();
  }

  _renderAll() {
    const maxTerm = Math.max(...this.cluster.nodes.map((n) => n.currentTerm));
    const leaders = this.cluster.nodes.filter((n) => n.alive && n.role === 'leader');
    const maxCommit = Math.max(...this.cluster.nodes.map((n) => n.commitIndex));
    const inv = this.cluster.verifyInvariants();

    this.el.mTerm.textContent = `T${maxTerm}`;
    this.el.mLeader.textContent = leaders.length ? leaders.map((l) => `${l.name} (T${l.currentTerm})`).join(', ') : 'Sin líder';
    this.el.mCommitted.textContent = String(maxCommit);
    this.el.mPackets.textContent = String(this.cluster.inFlight.length);
    this.el.mSafety.textContent = inv.allSafe ? '3/3 OK (Seguros)' : '¡Violación!';
    this.el.mSafety.style.color = inv.allSafe ? 'var(--teal)' : 'var(--vermilion)';

    renderTopology(this.el.topoSvg, this.cluster, {
      dark: this.theme === 'dark',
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
