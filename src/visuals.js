/**
 * Visualizador SVG de topología Raft interactiva (cables clicables, medidor
 * radial de timeout de elección, paquetes RPC animados) y matriz de logs replicados.
 */

import { ROLE } from './raft.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const TERM_COLORS = ['#1b4d89', '#176962', '#a6690d', '#c2451f', '#5c4d7d', '#396b54'];

function nodePositions(count, cx, cy, r) {
  return Array.from({ length: count }, (_, i) => {
    const ang = -Math.PI / 2 + (i * Math.PI * 2) / count;
    return { x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r };
  });
}

function packetColor(type, dark) {
  if (type === 'RV' || type === 'RV-RES') return dark ? '#d89b3c' : '#a6690d';
  if (type === 'AE') return dark ? '#5c98dc' : '#1b4d89';
  return dark ? '#49b3a9' : '#176962';
}

export function renderTopology(svg, cluster, { dark = false, onToggleLink, onToggleNode }) {
  while (svg.firstChild) svg.removeChild(svg.firstChild);
  const W = 620;
  const H = 400;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);

  const pos = nodePositions(cluster.nodeCount, W / 2, H / 2 + 6, 146);
  const ink = dark ? '#ece7dc' : '#171511';
  const faint = dark ? '#877f72' : '#8a8275';
  const surface = dark ? '#23201c' : '#ffffff';
  const vermilion = dark ? '#e06d49' : '#c2451f';
  const cobalt = dark ? '#5c98dc' : '#1b4d89';
  const ochre = dark ? '#d89b3c' : '#a6690d';

  // 1. Enlaces clicables entre todos los pares de nodos
  const linksG = document.createElementNS(SVG_NS, 'g');
  for (let a = 0; a < cluster.nodeCount; a++) {
    for (let b = a + 1; b < cluster.nodeCount; b++) {
      const cut = cluster.isLinkCut(a, b);
      const hitLine = document.createElementNS(SVG_NS, 'line');
      hitLine.setAttribute('x1', pos[a].x.toFixed(1));
      hitLine.setAttribute('y1', pos[a].y.toFixed(1));
      hitLine.setAttribute('x2', pos[b].x.toFixed(1));
      hitLine.setAttribute('y2', pos[b].y.toFixed(1));
      hitLine.setAttribute('stroke', 'transparent');
      hitLine.setAttribute('stroke-width', '14');
      hitLine.style.cursor = 'pointer';
      hitLine.addEventListener('click', () => onToggleLink(a, b));

      const line = document.createElementNS(SVG_NS, 'line');
      line.setAttribute('x1', pos[a].x.toFixed(1));
      line.setAttribute('y1', pos[a].y.toFixed(1));
      line.setAttribute('x2', pos[b].x.toFixed(1));
      line.setAttribute('y2', pos[b].y.toFixed(1));
      line.setAttribute('stroke', cut ? vermilion : dark ? 'rgba(236,231,220,0.22)' : 'rgba(23,21,17,0.18)');
      line.setAttribute('stroke-width', cut ? '2.2' : '1.6');
      if (cut) line.setAttribute('stroke-dasharray', '6 6');
      line.style.pointerEvents = 'none';

      linksG.appendChild(line);
      linksG.appendChild(hitLine);

      if (cut) {
        const mx = (pos[a].x + pos[b].x) / 2;
        const my = (pos[a].y + pos[b].y) / 2;
        const xMark = document.createElementNS(SVG_NS, 'text');
        xMark.setAttribute('x', mx.toFixed(1));
        xMark.setAttribute('y', (my + 4).toFixed(1));
        xMark.setAttribute('text-anchor', 'middle');
        xMark.setAttribute('font-family', 'IBM Plex Mono, monospace');
        xMark.setAttribute('font-size', '12');
        xMark.setAttribute('font-weight', '700');
        xMark.setAttribute('fill', vermilion);
        xMark.style.pointerEvents = 'none';
        xMark.textContent = '✕';
        linksG.appendChild(xMark);
      }
    }
  }
  svg.appendChild(linksG);

  // 2. Paquetes RPC en vuelo
  const pktG = document.createElementNS(SVG_NS, 'g');
  for (const msg of cluster.inFlight) {
    const p1 = pos[msg.from];
    const p2 = pos[msg.to];
    const t = Math.max(0, Math.min(1, msg.progress));
    const px = p1.x + (p2.x - p1.x) * t;
    const py = p1.y + (p2.y - p1.y) * t;
    const col = msg.dropped ? vermilion : packetColor(msg.type, dark);

    const pill = document.createElementNS(SVG_NS, 'rect');
    pill.setAttribute('x', (px - 15).toFixed(1));
    pill.setAttribute('y', (py - 8).toFixed(1));
    pill.setAttribute('width', '30');
    pill.setAttribute('height', '16');
    pill.setAttribute('rx', '4');
    pill.setAttribute('fill', col);
    pktG.appendChild(pill);

    const lbl = document.createElementNS(SVG_NS, 'text');
    lbl.setAttribute('x', px.toFixed(1));
    lbl.setAttribute('y', (py + 3.5).toFixed(1));
    lbl.setAttribute('text-anchor', 'middle');
    lbl.setAttribute('font-family', 'IBM Plex Mono, monospace');
    lbl.setAttribute('font-size', '8.5');
    lbl.setAttribute('font-weight', '600');
    lbl.setAttribute('fill', '#ffffff');
    lbl.textContent = msg.type === 'RV-RES' ? 'V✓' : msg.type === 'AE-RES' ? 'OK' : msg.type;
    pktG.appendChild(lbl);
  }
  svg.appendChild(pktG);

  // 3. Nodos Raft con arco radial de temporizador de elección
  const nodesG = document.createElementNS(SVG_NS, 'g');
  const R = 33;
  const circ = 2 * Math.PI * (R + 5);

  cluster.nodes.forEach((node, idx) => {
    const { x, y } = pos[idx];
    const g = document.createElementNS(SVG_NS, 'g');
    g.style.cursor = 'pointer';
    g.addEventListener('click', () => onToggleNode(node.id));

    // Arco de timeout para seguidores y candidatos
    if (node.alive && node.role !== ROLE.LEADER) {
      const frac = Math.min(1, node.electionTimerMs / Math.max(1, node.electionTimeoutMs));
      const arc = document.createElementNS(SVG_NS, 'circle');
      arc.setAttribute('cx', x.toFixed(1));
      arc.setAttribute('cy', y.toFixed(1));
      arc.setAttribute('r', String(R + 5));
      arc.setAttribute('fill', 'none');
      arc.setAttribute('stroke', node.role === ROLE.CANDIDATE ? ochre : faint);
      arc.setAttribute('stroke-width', '3');
      arc.setAttribute('stroke-dasharray', `${(frac * circ).toFixed(1)} ${circ.toFixed(1)}`);
      arc.setAttribute('transform', `rotate(-90 ${x} ${y})`);
      g.appendChild(arc);
    }

    const strokeCol = !node.alive
      ? vermilion
      : node.role === ROLE.LEADER
        ? cobalt
        : node.role === ROLE.CANDIDATE
          ? ochre
          : faint;

    const circle = document.createElementNS(SVG_NS, 'circle');
    circle.setAttribute('cx', x.toFixed(1));
    circle.setAttribute('cy', y.toFixed(1));
    circle.setAttribute('r', String(R));
    circle.setAttribute('fill', !node.alive ? (dark ? '#2b1a16' : '#fae4dc') : surface);
    circle.setAttribute('stroke', strokeCol);
    circle.setAttribute('stroke-width', node.role === ROLE.LEADER ? '3.5' : '2');
    if (!node.alive) circle.setAttribute('stroke-dasharray', '4 3');
    g.appendChild(circle);

    const tName = document.createElementNS(SVG_NS, 'text');
    tName.setAttribute('x', x.toFixed(1));
    tName.setAttribute('y', (y - 6).toFixed(1));
    tName.setAttribute('text-anchor', 'middle');
    tName.setAttribute('font-family', 'IBM Plex Mono, monospace');
    tName.setAttribute('font-size', '13.5');
    tName.setAttribute('font-weight', '700');
    tName.setAttribute('fill', !node.alive ? vermilion : ink);
    tName.textContent = node.name;
    g.appendChild(tName);

    const roleTag = !node.alive
      ? 'CAÍDO'
      : node.role === ROLE.LEADER
        ? 'LÍDER'
        : node.role === ROLE.CANDIDATE
          ? 'CAND'
          : 'SEG';
    const tRole = document.createElementNS(SVG_NS, 'text');
    tRole.setAttribute('x', x.toFixed(1));
    tRole.setAttribute('y', (y + 8).toFixed(1));
    tRole.setAttribute('text-anchor', 'middle');
    tRole.setAttribute('font-family', 'IBM Plex Mono, monospace');
    tRole.setAttribute('font-size', '9');
    tRole.setAttribute('font-weight', '600');
    tRole.setAttribute('fill', strokeCol);
    tRole.textContent = roleTag;
    g.appendChild(tRole);

    const tTerm = document.createElementNS(SVG_NS, 'text');
    tTerm.setAttribute('x', x.toFixed(1));
    tTerm.setAttribute('y', (y + 21).toFixed(1));
    tTerm.setAttribute('text-anchor', 'middle');
    tTerm.setAttribute('font-family', 'IBM Plex Mono, monospace');
    tTerm.setAttribute('font-size', '9');
    tTerm.setAttribute('fill', faint);
    tTerm.textContent = `T${node.currentTerm} · c${node.commitIndex}`;
    g.appendChild(tTerm);

    nodesG.appendChild(g);
  });

  svg.appendChild(nodesG);
}

export function renderLogMatrix(container, cluster) {
  const maxLen = Math.max(6, ...cluster.nodes.map((n) => n.log.length));
  container.innerHTML = '';

  for (const node of cluster.nodes) {
    const row = document.createElement('div');
    row.className = `log-row${!node.alive ? ' is-dead' : node.role === ROLE.LEADER ? ' is-leader' : ''}`;

    const kvPairs = Object.entries(node.stateMachine)
      .slice(-3)
      .map(([k, v]) => `${k}=${v}`)
      .join(' ');

    const head = document.createElement('div');
    head.className = 'log-node-meta mono';
    head.innerHTML = `<strong>${node.name}</strong><span>T${node.currentTerm} · ${kvPairs || 'vacío'}</span>`;

    const slots = document.createElement('div');
    slots.className = 'log-slots';
    for (let i = 0; i < maxLen; i++) {
      const entry = node.log[i];
      const slot = document.createElement('div');
      if (!entry) {
        slot.className = 'log-slot is-empty mono';
        slot.textContent = String(i + 1);
      } else {
        const committed = entry.index <= node.commitIndex;
        const col = TERM_COLORS[(entry.term - 1) % TERM_COLORS.length] || TERM_COLORS[0];
        slot.className = `log-slot mono${committed ? ' is-committed' : ' is-uncommitted'}`;
        slot.style.borderColor = col;
        if (committed) slot.style.backgroundColor = `${col}22`;
        slot.title = `#${entry.index} (T${entry.term}) ${entry.command} — ${committed ? 'confirmado' : 'pendiente'}`;
        slot.innerHTML = `<span class="slot-term">T${entry.term}</span><span class="slot-cmd">${entry.command.replace('SET ', '')}</span>`;
      }
      slots.appendChild(slot);
    }

    row.appendChild(head);
    row.appendChild(slots);
    container.appendChild(row);
  }
}
