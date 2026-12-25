/**
 * Implementación real y determinista del protocolo de consenso Raft
 * (Ongaro & Ousterhout, 2014 — Figura 2 completa) + red virtual con ingeniería
 * de caos: corte de enlaces individuales, split-brain, caída/reinicio de nodos,
 * latencia variable, pérdida de paquetes y verificación continua de invariantes.
 */

export const ROLE = {
  FOLLOWER: 'follower',
  CANDIDATE: 'candidate',
  LEADER: 'leader',
};

class PRNG {
  constructor(seed = 2026) {
    this.state = (seed >>> 0) || 1;
  }
  next() {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
}

export function linkKey(a, b) {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

export class RaftCluster {
  /**
   * @param {{ nodeCount?: number, seed?: number, latencyMs?: number, dropRate?: number }} [options]
   */
  constructor({ nodeCount = 5, seed = 2026, latencyMs = 260, dropRate = 0 } = {}) {
    this.nodeCount = nodeCount;
    this.seed = seed;
    this.rng = new PRNG(seed);
    this.timeMs = 0;
    this.latencyMs = latencyMs;
    this.dropRate = dropRate;
    this.heartbeatIntervalMs = 460;

    this._msgSeq = 1;
    this._cmdSeq = 1;

    /** @type {Set<string>} Enlaces cortados (cables seccionados) */
    this.cutLinks = new Set();

    /** @type {Array<any>} Paquetes RPC volando por la red */
    this.inFlight = [];

    /** @type {Array<{ timeMs: number, kind: string, key: string, params: object }>} */
    this.events = [];

    /** Registro histórico de líderes elegidos por término (para Election Safety) */
    this.leadersByTerm = new Map();

    /** Entradas comprometidas observadas por índice (para State Machine Safety) */
    this.committedHistory = new Map();

    this.nodes = [];
    for (let i = 0; i < nodeCount; i++) {
      const timeout = this._randomElectionTimeout(i);
      this.nodes.push({
        id: i,
        name: `N${i + 1}`,
        alive: true,
        role: ROLE.FOLLOWER,
        currentTerm: 0,
        votedFor: null,
        votesReceived: new Set(),
        // Índice lógico Raft 1-based (log[k] corresponde a índice k+1)
        log: [],
        commitIndex: 0,
        lastApplied: 0,
        stateMachine: {},
        nextIndex: new Array(nodeCount).fill(1),
        matchIndex: new Array(nodeCount).fill(0),
        electionTimerMs: 0,
        electionTimeoutMs: timeout,
        heartbeatTimerMs: 0,
        lastConflictMs: -9999,
      });
    }
  }

  get quorum() {
    return Math.floor(this.nodeCount / 2) + 1;
  }

  _randomElectionTimeout(biasIndex = null) {
    // Dispersión limpia para minimizar empates iniciales pero mantener elecciones reales
    const base = biasIndex !== null ? 1350 + biasIndex * 240 : 1450;
    return Math.round(base + this.rng.next() * 1150);
  }

  /** Registra un evento como clave i18n + parámetros (se traduce al renderizar, no al guardar). */
  _logEvent(kind, key, params = {}) {
    this.events.unshift({ timeMs: Math.round(this.timeMs), kind, key, params });
    if (this.events.length > 48) this.events.length = 48;
  }

  getLastLogInfo(node) {
    if (!node.log.length) return { index: 0, term: 0 };
    const last = node.log[node.log.length - 1];
    return { index: last.index, term: last.term };
  }

  getLeader() {
    const leaders = this.nodes.filter((n) => n.alive && n.role === ROLE.LEADER);
    if (!leaders.length) return null;
    if (leaders.length === 1) return leaders[0];
    const comps = computeConnectedComponents(this);
    const compSizeOf = (id) => comps.find((c) => c.includes(id))?.length ?? 1;
    return leaders.slice().sort((a, b) => {
      if (b.currentTerm !== a.currentTerm) return b.currentTerm - a.currentTerm;
      return compSizeOf(b.id) - compSizeOf(a.id) || a.id - b.id;
    })[0];
  }

  isLinkCut(a, b) {
    return this.cutLinks.has(linkKey(a, b));
  }

  toggleLink(a, b) {
    const k = linkKey(a, b);
    if (this.cutLinks.has(k)) {
      this.cutLinks.delete(k);
      this._logEvent('net', 'evLinkUp', { a: a + 1, b: b + 1 });
    } else {
      this.cutLinks.add(k);
      this._logEvent('chaos', 'evLinkCut', { a: a + 1, b: b + 1 });
    }
  }

  toggleNodeAlive(id) {
    const n = this.nodes[id];
    if (!n) return;
    if (n.alive) {
      n.alive = false;
      n.role = ROLE.FOLLOWER;
      n.votesReceived.clear();
      this._logEvent('chaos', 'evNodeCrash', { name: n.name });
    } else {
      n.alive = true;
      n.role = ROLE.FOLLOWER;
      n.electionTimerMs = 0;
      n.electionTimeoutMs = this._randomElectionTimeout();
      this._logEvent('net', 'evNodeReboot', { name: n.name });
    }
  }

  /** Escenario de caos: derriba el líder actual (o el primero vivo). */
  killLeader() {
    const leader = this.getLeader();
    if (!leader) return false;
    this.toggleNodeAlive(leader.id);
    return true;
  }

  /** Escenario de caos: partición Split-Brain {N1, N2} vs {N3, N4, N5}. */
  triggerSplitBrain() {
    this.cutLinks.clear();
    const minority = [0, 1];
    const majority = [];
    for (let i = 2; i < this.nodeCount; i++) majority.push(i);
    for (const a of minority) {
      for (const b of majority) this.cutLinks.add(linkKey(a, b));
    }
    this._logEvent('chaos', 'evSplit');
  }

  /** Escenario de caos: aísla todos los enlaces del líder actual. */
  isolateLeader() {
    const leader = this.getLeader();
    if (!leader) return false;
    for (let i = 0; i < this.nodeCount; i++) {
      if (i !== leader.id) this.cutLinks.add(linkKey(leader.id, i));
    }
    this._logEvent('chaos', 'evIsolate', { name: leader.name });
    return true;
  }

  /** Restaura todos los cables, revive nodos caídos y pone pérdida de paquetes en 0. */
  healAll() {
    this.cutLinks.clear();
    this.dropRate = 0;
    for (const n of this.nodes) {
      if (!n.alive) {
        n.alive = true;
        n.role = ROLE.FOLLOWER;
        n.electionTimerMs = 0;
        n.electionTimeoutMs = this._randomElectionTimeout();
      }
    }
    this._logEvent('net', 'evHeal');
  }

  /**
   * Envía un comando de cliente al líder (o a un nodo específico, p. ej. líder aislado
   * en partición minoritaria para demostrar que los datos NO se confirman sin quórum).
   */
  submitClientCommand(command = null, targetNodeId = null) {
    let target = targetNodeId !== null ? this.nodes[targetNodeId] : this.getLeader();
    if (!target || !target.alive || target.role !== ROLE.LEADER) {
      // Buscar cualquier líder vivo (incluso uno obsoleto en partición minoritaria)
      target = this.nodes.find((n) => n.alive && n.role === ROLE.LEADER) || null;
    }
    if (!target) {
      this._logEvent('warn', 'evNoLeader');
      return null;
    }

    const keys = ['x', 'y', 'z', 'k', 'v'];
    const cmd = command || `SET ${keys[(this._cmdSeq - 1) % keys.length]}=${this._cmdSeq * 10}`;
    this._cmdSeq += 1;

    const entry = {
      term: target.currentTerm,
      index: target.log.length + 1,
      command: cmd,
    };
    target.log.push(entry);
    target.matchIndex[target.id] = entry.index;
    target.nextIndex[target.id] = entry.index + 1;
    this._logEvent('client', 'evClient', { name: target.name, term: entry.term, index: entry.index, cmd });
    this._broadcastAppendEntries(target);
    return { leaderId: target.id, entry };
  }

  _sendRpc(from, to, type, payload) {
    const cut = this.isLinkCut(from, to);
    const dropped = cut || this.rng.next() < this.dropRate;
    const jitter = 0.78 + this.rng.next() * 0.44;
    this.inFlight.push({
      id: this._msgSeq++,
      from,
      to,
      type,
      term: payload.term,
      payload,
      progress: 0,
      durationMs: Math.max(80, this.latencyMs * jitter),
      dropped,
      dropPoint: cut ? 0.48 : 0.35 + this.rng.next() * 0.35,
    });
  }

  _becomeFollower(node, term) {
    node.currentTerm = term;
    node.role = ROLE.FOLLOWER;
    node.votedFor = null;
    node.votesReceived.clear();
  }

  _startElection(node) {
    node.currentTerm += 1;
    node.role = ROLE.CANDIDATE;
    node.votedFor = node.id;
    node.votesReceived = new Set([node.id]);
    node.electionTimerMs = 0;
    node.electionTimeoutMs = this._randomElectionTimeout();

    const last = this.getLastLogInfo(node);
    this._logEvent('election', 'evElection', { name: node.name, term: node.currentTerm });

    for (let peer = 0; peer < this.nodeCount; peer++) {
      if (peer === node.id) continue;
      this._sendRpc(node.id, peer, 'RV', {
        term: node.currentTerm,
        candidateId: node.id,
        lastLogIndex: last.index,
        lastLogTerm: last.term,
      });
    }
  }

  _becomeLeader(node) {
    node.role = ROLE.LEADER;
    node.heartbeatTimerMs = 0;
    const nextIdx = node.log.length + 1;
    for (let i = 0; i < this.nodeCount; i++) {
      node.nextIndex[i] = nextIdx;
      node.matchIndex[i] = i === node.id ? node.log.length : 0;
    }

    if (!this.leadersByTerm.has(node.currentTerm)) {
      this.leadersByTerm.set(node.currentTerm, new Set());
    }
    this.leadersByTerm.get(node.currentTerm).add(node.id);
    this._logEvent('leader', 'evLeader', { name: node.name, term: node.currentTerm });
    this._broadcastAppendEntries(node);
  }

  _sendAppendEntriesTo(leader, peerId) {
    const nextIdx = Math.max(1, leader.nextIndex[peerId]);
    const prevLogIndex = nextIdx - 1;
    const prevLogTerm = prevLogIndex > 0 ? leader.log[prevLogIndex - 1]?.term ?? 0 : 0;
    const entries = leader.log.slice(prevLogIndex).map((e) => ({ ...e }));

    this._sendRpc(leader.id, peerId, 'AE', {
      term: leader.currentTerm,
      leaderId: leader.id,
      prevLogIndex,
      prevLogTerm,
      entries,
      leaderCommit: leader.commitIndex,
    });
  }

  _broadcastAppendEntries(leader) {
    for (let peer = 0; peer < this.nodeCount; peer++) {
      if (peer === leader.id) continue;
      this._sendAppendEntriesTo(leader, peer);
    }
  }

  _applyCommitted(node) {
    while (node.lastApplied < node.commitIndex && node.lastApplied < node.log.length) {
      node.lastApplied += 1;
      const entry = node.log[node.lastApplied - 1];
      const m = /^SET\s+([A-Za-z0-9_]+)\s*=\s*(.+)$/.exec(entry.command);
      if (m) node.stateMachine[m[1]] = m[2];

      if (!this.committedHistory.has(entry.index)) {
        this.committedHistory.set(entry.index, { term: entry.term, command: entry.command });
      }
    }
  }

  _handleMessage(msg) {
    const node = this.nodes[msg.to];
    if (!node || !node.alive) return;
    const p = msg.payload;

    // Regla universal de Raft: cualquier RPC con term > currentTerm convierte en Follower
    if (p.term > node.currentTerm) {
      this._becomeFollower(node, p.term);
    }

    if (msg.type === 'RV') {
      const myLast = this.getLastLogInfo(node);
      const upToDate =
        p.lastLogTerm > myLast.term ||
        (p.lastLogTerm === myLast.term && p.lastLogIndex >= myLast.index);
      const canVote =
        p.term === node.currentTerm &&
        (node.votedFor === null || node.votedFor === p.candidateId) &&
        upToDate;

      if (canVote) {
        node.votedFor = p.candidateId;
        node.electionTimerMs = 0;
      }
      this._sendRpc(node.id, msg.from, 'RV-RES', {
        term: node.currentTerm,
        voteGranted: canVote,
      });
    } else if (msg.type === 'RV-RES') {
      if (node.role !== ROLE.CANDIDATE || p.term !== node.currentTerm) return;
      if (p.voteGranted) {
        node.votesReceived.add(msg.from);
        if (node.votesReceived.size >= this.quorum) {
          this._becomeLeader(node);
        }
      }
    } else if (msg.type === 'AE') {
      if (p.term < node.currentTerm) {
        this._sendRpc(node.id, msg.from, 'AE-RES', {
          term: node.currentTerm,
          success: false,
          matchIndex: 0,
        });
        return;
      }

      // Reconocer al líder válido del término actual
      node.role = ROLE.FOLLOWER;
      node.electionTimerMs = 0;

      // Comprobación de consistencia prevLogIndex / prevLogTerm
      if (p.prevLogIndex > 0) {
        const prev = node.log[p.prevLogIndex - 1];
        if (!prev || prev.term !== p.prevLogTerm) {
          this._sendRpc(node.id, msg.from, 'AE-RES', {
            term: node.currentTerm,
            success: false,
            matchIndex: 0,
          });
          return;
        }
      }

      // Truncar entradas en conflicto y añadir nuevas
      let idx = p.prevLogIndex;
      for (const entry of p.entries) {
        const existing = node.log[idx];
        if (existing && existing.term !== entry.term) {
          node.log.length = idx;
          node.lastConflictMs = this.timeMs;
          this._logEvent('recover', 'evTruncate', { name: node.name, index: idx + 1 });
        }
        if (!node.log[idx]) {
          node.log.push({ ...entry });
        }
        idx++;
      }

      if (p.leaderCommit > node.commitIndex) {
        node.commitIndex = Math.min(p.leaderCommit, node.log.length);
        this._applyCommitted(node);
      }

      this._sendRpc(node.id, msg.from, 'AE-RES', {
        term: node.currentTerm,
        success: true,
        matchIndex: node.log.length,
      });
    } else if (msg.type === 'AE-RES') {
      if (node.role !== ROLE.LEADER || p.term !== node.currentTerm) return;
      if (p.success) {
        node.matchIndex[msg.from] = Math.max(node.matchIndex[msg.from], p.matchIndex);
        node.nextIndex[msg.from] = node.matchIndex[msg.from] + 1;

        // Avanzar commitIndex solo para entradas del término ACTUAL con mayoría (Figura 2)
        for (let N = node.log.length; N > node.commitIndex; N--) {
          if (node.log[N - 1].term !== node.currentTerm) continue;
          let count = 1;
          for (let peer = 0; peer < this.nodeCount; peer++) {
            if (peer !== node.id && node.matchIndex[peer] >= N) count++;
          }
          if (count >= this.quorum) {
            node.commitIndex = N;
            this._applyCommitted(node);
            this._logEvent('commit', 'evCommit', { count, total: this.nodeCount, index: N, cmd: node.log[N - 1].command });
            break;
          }
        }
      } else {
        // Retroceder nextIndex para reparar log divergente
        node.nextIndex[msg.from] = Math.max(1, node.nextIndex[msg.from] - 1);
      }
    }
  }

  /** Avanza la simulación de todo el clúster `dtMs` milisegundos. */
  tick(dtMs) {
    this.timeMs += dtMs;

    // 1. Avanzar temporizadores de nodos vivos
    for (const node of this.nodes) {
      if (!node.alive) continue;
      if (node.role === ROLE.LEADER) {
        node.heartbeatTimerMs += dtMs;
        if (node.heartbeatTimerMs >= this.heartbeatIntervalMs) {
          node.heartbeatTimerMs = 0;
          this._broadcastAppendEntries(node);
        }
      } else {
        node.electionTimerMs += dtMs;
        if (node.electionTimerMs >= node.electionTimeoutMs) {
          this._startElection(node);
        }
      }
    }

    // 2. Avanzar paquetes en vuelo
    const remaining = [];
    const toDeliver = [];
    for (const msg of this.inFlight) {
      msg.progress += dtMs / msg.durationMs;
      if (msg.dropped && msg.progress >= msg.dropPoint) {
        continue; // Paquete perdido en el cable cortado o por dropRate
      }
      if (msg.progress >= 1) {
        toDeliver.push(msg);
      } else {
        remaining.push(msg);
      }
    }
    this.inFlight = remaining;

    for (const msg of toDeliver) {
      this._handleMessage(msg);
    }
  }

  /**
   * Verificador continuo de los 3 invariantes fundamentales de seguridad de Raft:
   * - Election Safety: a lo sumo 1 líder elegido por término.
   * - Log Matching: misma (index, term) implica prefijos idénticos.
   * - State Machine Safety: ningún par de nodos aplica comandos distintos en el mismo índice.
   */
  verifyInvariants() {
    let electionSafety = true;
    for (const leaders of this.leadersByTerm.values()) {
      if (leaders.size > 1) electionSafety = false;
    }

    let logMatching = true;
    for (let i = 0; i < this.nodes.length; i++) {
      for (let j = i + 1; j < this.nodes.length; j++) {
        const a = this.nodes[i].log;
        const b = this.nodes[j].log;
        const minL = Math.min(a.length, b.length);
        let matched = false;
        for (let k = minL - 1; k >= 0; k--) {
          if (a[k].term === b[k].term && a[k].index === b[k].index) {
            matched = true;
          } else if (matched) {
            logMatching = false;
          }
        }
      }
    }

    let stateMachineSafety = true;
    for (const node of this.nodes) {
      for (let idx = 1; idx <= node.commitIndex; idx++) {
        const e = node.log[idx - 1];
        const ref = this.committedHistory.get(idx);
        if (e && ref && (e.command !== ref.command || e.term !== ref.term)) {
          stateMachineSafety = false;
        }
      }
    }

    return {
      electionSafety,
      logMatching,
      stateMachineSafety,
      allSafe: electionSafety && logMatching && stateMachineSafety,
    };
  }
}

/** Calcula las componentes conexas de nodos vivos según los enlaces no cortados. */
export function computeConnectedComponents(cluster) {
  const visited = new Set();
  const comps = [];
  for (const n of cluster.nodes) {
    if (!n.alive || visited.has(n.id)) continue;
    const comp = [];
    const stack = [n.id];
    visited.add(n.id);
    while (stack.length) {
      const cur = stack.pop();
      comp.push(cur);
      for (const other of cluster.nodes) {
        if (!other.alive || visited.has(other.id)) continue;
        if (!cluster.isLinkCut(cur, other.id)) {
          visited.add(other.id);
          stack.push(other.id);
        }
      }
    }
    comp.sort((a, b) => a - b);
    comps.push(comp);
  }
  return comps;
}

