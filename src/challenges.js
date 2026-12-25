/**
 * Motor puro y determinista de Desafíos interactivos para Raft Chaos Lab.
 * Sin dependencias del DOM; todos los mensajes se emiten como { key, params }
 * para mantener paridad 100% ES/EN al cambiar de idioma en vivo.
 */

import { ROLE, computeConnectedComponents } from './raft.js';

export const CHALLENGE_IDS = ['recover_leader', 'split_commit', 'heal_converge'];

export const CHALLENGE_META = {
  recover_leader: {
    id: 'recover_leader',
    tabKey: 'ch1Tab',
    titleKey: 'ch1Title',
    goalKey: 'ch1Goal',
    limitMs: 10000,
    stepKeys: ['ch1Step1', 'ch1Step2'],
  },
  split_commit: {
    id: 'split_commit',
    tabKey: 'ch2Tab',
    titleKey: 'ch2Title',
    goalKey: 'ch2Goal',
    limitMs: 25000,
    stepKeys: ['ch2Step1', 'ch2Step2', 'ch2Step3'],
  },
  heal_converge: {
    id: 'heal_converge',
    tabKey: 'ch3Tab',
    titleKey: 'ch3Title',
    goalKey: 'ch3Goal',
    limitMs: 20000,
    stepKeys: ['ch3Step1', 'ch3Step2'],
  },
};

export function findMajorityLeader(cluster) {
  const comps = computeConnectedComponents(cluster);
  const maj = comps.find((c) => c.length >= cluster.quorum);
  if (!maj) return null;
  const majSet = new Set(maj);
  const leaders = cluster.nodes.filter((n) => n.alive && n.role === ROLE.LEADER && majSet.has(n.id));
  if (!leaders.length) return null;
  leaders.sort((a, b) => b.currentTerm - a.currentTerm || a.id - b.id);
  return leaders[0];
}

export function areAllLogsConverged(cluster) {
  if (!cluster.nodes.length) return false;
  const ref = cluster.nodes[0];
  if (ref.log.length === 0 || ref.commitIndex !== ref.log.length) return false;
  for (let i = 1; i < cluster.nodes.length; i++) {
    const n = cluster.nodes[i];
    if (n.log.length !== ref.log.length || n.commitIndex !== ref.commitIndex) return false;
    for (let k = 0; k < ref.log.length; k++) {
      const a = ref.log[k];
      const b = n.log[k];
      if (a.index !== b.index || a.term !== b.term || a.command !== b.command) return false;
    }
  }
  return true;
}

export function countAlignedNodes(cluster) {
  let ref = cluster.nodes[0];
  for (const n of cluster.nodes) {
    if (n.commitIndex > ref.commitIndex || (n.commitIndex === ref.commitIndex && n.log.length > ref.log.length)) {
      ref = n;
    }
  }
  let aligned = 0;
  for (const n of cluster.nodes) {
    if (!n.alive) continue;
    if (n.log.length !== ref.log.length || n.commitIndex !== ref.commitIndex) continue;
    let same = true;
    for (let k = 0; k < ref.log.length; k++) {
      const a = ref.log[k];
      const b = n.log[k];
      if (a.index !== b.index || a.term !== b.term || a.command !== b.command) {
        same = false;
        break;
      }
    }
    if (same) aligned++;
  }
  return aligned;
}

export class ChallengeManager {
  constructor() {
    this.selectedId = CHALLENGE_IDS[0];
    this.status = 'idle'; // 'idle' | 'running' | 'won' | 'lost'
    this.phase = 'idle';
    this.elapsedMs = 0;
    this.limitMs = CHALLENGE_META[this.selectedId].limitMs;
    this.baselineCommit = 0;
    this.steps = CHALLENGE_META[this.selectedId].stepKeys.map((key) => ({ key, done: false }));
    this.messageKey = 'chIdleHint';
    this.messageParams = {};
    this.completedIds = new Set();
  }

  select(id) {
    if (!CHALLENGE_META[id]) return;
    this.selectedId = id;
    this.stop();
  }

  stop() {
    const meta = CHALLENGE_META[this.selectedId];
    this.status = 'idle';
    this.phase = 'idle';
    this.elapsedMs = 0;
    this.limitMs = meta.limitMs;
    this.steps = meta.stepKeys.map((key) => ({ key, done: false }));
    this.messageKey = 'chIdleHint';
    this.messageParams = {};
  }

  start(cluster, id = this.selectedId) {
    if (CHALLENGE_META[id]) this.selectedId = id;
    const meta = CHALLENGE_META[this.selectedId];
    this.status = 'running';
    this.elapsedMs = 0;
    this.limitMs = meta.limitMs;
    this.steps = meta.stepKeys.map((key) => ({ key, done: false }));

    if (this.selectedId === 'recover_leader') {
      // Asegurar un punto de partida sano con líder activo
      if (!findMajorityLeader(cluster)) {
        cluster.healAll();
        for (let i = 0; i < 250 && !findMajorityLeader(cluster); i++) cluster.tick(20);
      }
      this.phase = 'wait_down';
      this.messageKey = 'ch1StatusWait';
      this.messageParams = {};
    } else if (this.selectedId === 'split_commit') {
      // Partir desde red conectada para que el usuario provoque el split y confirme en mayoría
      const comps = computeConnectedComponents(cluster);
      if (comps.length > 1 || cluster.cutLinks.size > 0 || cluster.nodes.some((n) => !n.alive)) {
        cluster.healAll();
        for (let i = 0; i < 120; i++) cluster.tick(20);
      }
      if (!findMajorityLeader(cluster)) {
        for (let i = 0; i < 200 && !findMajorityLeader(cluster); i++) cluster.tick(20);
      }
      this.baselineCommit = Math.max(0, ...cluster.nodes.map((n) => n.commitIndex));
      this.phase = 'running';
      this.messageKey = 'ch2StatusRun';
      this.messageParams = { s: '0.0', limit: (this.limitMs / 1000).toFixed(0) };
    } else if (this.selectedId === 'heal_converge') {
      // Si el clúster ya está sano y convergido, crear un escenario split divergente listo para sanar
      const comps = computeConnectedComponents(cluster);
      const alreadyBroken =
        comps.length > 1 ||
        cluster.cutLinks.size > 0 ||
        cluster.nodes.some((n) => !n.alive) ||
        !areAllLogsConverged(cluster);

      if (!alreadyBroken) {
        cluster.triggerSplitBrain();
        for (let i = 0; i < 260 && !findMajorityLeader(cluster); i++) cluster.tick(20);
        const majLeader = findMajorityLeader(cluster);
        if (majLeader) {
          cluster.submitClientCommand('SET sync=99', majLeader.id);
          for (let i = 0; i < 65; i++) cluster.tick(20);
        }
      }
      this.phase = 'running';
      this.messageKey = 'ch3StatusRun';
      this.messageParams = {
        s: '0.0',
        limit: (this.limitMs / 1000).toFixed(0),
        synced: countAlignedNodes(cluster),
      };
    }

    return this.getSnapshot();
  }

  update(cluster, dtMs) {
    if (this.status !== 'running') return this.getSnapshot();
    const limitSec = (this.limitMs / 1000).toFixed(0);

    if (this.selectedId === 'recover_leader') {
      const majLeader = findMajorityLeader(cluster);
      if (this.phase === 'wait_down') {
        if (!majLeader) {
          this.phase = 'running';
          this.elapsedMs = 0;
          this.steps[0].done = true;
          this.messageKey = 'ch1StatusRun';
          this.messageParams = { s: '0.0', limit: limitSec };
        }
        return this.getSnapshot();
      }

      this.elapsedMs += dtMs;
      if (majLeader && this.elapsedMs <= this.limitMs) {
        this.status = 'won';
        this.phase = 'done';
        this.steps[0].done = true;
        this.steps[1].done = true;
        this.completedIds.add(this.selectedId);
        this.messageKey = 'ch1StatusWon';
        this.messageParams = { name: majLeader.name, s: (this.elapsedMs / 1000).toFixed(1) };
      } else if (this.elapsedMs > this.limitMs) {
        this.status = 'lost';
        this.phase = 'done';
        this.messageKey = 'ch1StatusLost';
        this.messageParams = { s: (this.elapsedMs / 1000).toFixed(1), limit: limitSec };
      } else {
        this.messageKey = 'ch1StatusRun';
        this.messageParams = { s: (this.elapsedMs / 1000).toFixed(1), limit: limitSec };
      }
      return this.getSnapshot();
    }

    if (this.selectedId === 'split_commit') {
      this.elapsedMs += dtMs;
      const comps = computeConnectedComponents(cluster);
      const majComp = comps.find((c) => c.length >= cluster.quorum) || null;
      const minComps = comps.filter((c) => c.length < cluster.quorum);
      const isSplit = Boolean(majComp && minComps.length > 0);

      if (!isSplit) {
        // Solo cuentan escrituras confirmadas mientras la partición está activa
        const maxCommit = Math.max(0, ...cluster.nodes.map((n) => n.commitIndex));
        if (maxCommit > this.baselineCommit) this.baselineCommit = maxCommit;
      }

      const majCommit = majComp
        ? Math.max(0, ...majComp.map((id) => cluster.nodes[id].commitIndex))
        : 0;
      const minCommit = minComps.length
        ? Math.max(0, ...minComps.flat().map((id) => cluster.nodes[id].commitIndex))
        : 0;

      const majCommittedNew = isSplit && majCommit > this.baselineCommit;
      const minStalled = isSplit && minCommit <= this.baselineCommit && minCommit < majCommit;

      this.steps[0].done = isSplit;
      this.steps[1].done = majCommittedNew;
      this.steps[2].done = majCommittedNew && minStalled;

      if (isSplit && majCommittedNew && minStalled && cluster.verifyInvariants().allSafe) {
        this.status = 'won';
        this.phase = 'done';
        this.completedIds.add(this.selectedId);
        this.messageKey = 'ch2StatusWon';
        this.messageParams = {
          maj: majCommit,
          min: minCommit,
          s: (this.elapsedMs / 1000).toFixed(1),
        };
      } else if (this.elapsedMs > this.limitMs) {
        this.status = 'lost';
        this.phase = 'done';
        this.messageKey = 'ch2StatusLost';
        this.messageParams = { limit: limitSec };
      } else {
        this.messageKey = isSplit ? 'ch2StatusSplit' : 'ch2StatusRun';
        this.messageParams = { s: (this.elapsedMs / 1000).toFixed(1), limit: limitSec };
      }
      return this.getSnapshot();
    }

    if (this.selectedId === 'heal_converge') {
      this.elapsedMs += dtMs;
      const comps = computeConnectedComponents(cluster);
      const allAliveConnected =
        cluster.nodes.every((n) => n.alive) &&
        comps.length === 1 &&
        comps[0].length === cluster.nodeCount;
      const converged = allAliveConnected && areAllLogsConverged(cluster) && cluster.verifyInvariants().allSafe;

      this.steps[0].done = allAliveConnected;
      this.steps[1].done = converged;

      if (converged) {
        this.status = 'won';
        this.phase = 'done';
        this.completedIds.add(this.selectedId);
        this.messageKey = 'ch3StatusWon';
        this.messageParams = {
          len: cluster.nodes[0].log.length,
          s: (this.elapsedMs / 1000).toFixed(1),
        };
      } else if (this.elapsedMs > this.limitMs) {
        this.status = 'lost';
        this.phase = 'done';
        this.messageKey = 'ch3StatusLost';
        this.messageParams = { limit: limitSec };
      } else {
        this.messageKey = 'ch3StatusRun';
        this.messageParams = {
          s: (this.elapsedMs / 1000).toFixed(1),
          limit: limitSec,
          synced: countAlignedNodes(cluster),
        };
      }
      return this.getSnapshot();
    }

    return this.getSnapshot();
  }

  getSnapshot() {
    const meta = CHALLENGE_META[this.selectedId];
    const progress = this.limitMs > 0 ? Math.max(0, Math.min(1, this.elapsedMs / this.limitMs)) : 0;
    return {
      id: this.selectedId,
      meta,
      status: this.status,
      phase: this.phase,
      elapsedMs: this.elapsedMs,
      limitMs: this.limitMs,
      progress,
      steps: this.steps.map((s) => ({ ...s })),
      messageKey: this.messageKey,
      messageParams: { ...this.messageParams },
      completedIds: new Set(this.completedIds),
    };
  }
}
