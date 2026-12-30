/**
 * Visualizador SVG de topología Raft interactiva (envolventes de quórum Mayoría/Minoría,
 * cables clicables, medidor radial de timeout, paquetes RPC en lenguaje humano/técnico)
 * y matriz de logs replicados.
 */

import { ROLE, computeConnectedComponents } from './raft.js';
import { createTranslator } from './i18n.js';

export { computeConnectedComponents };

const SVG_NS = 'http://www.w3.org/2000/svg';
const TERM_COLORS = ['#1b4d89', '#176962', '#8f5807', '#b03a16', '#5c4d7d', '#2f634c'];

function nodePositions(count, cx, cy, r) {
  return Array.from({ length: count }, (_, i) => {
    const ang = -Math.PI / 2 + (i * Math.PI * 2) / count;
    return { x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r };
  });
}

function packetPillFill(type, dark) {
  // Fondos con contraste >= 4.5:1 contra texto #ffffff en ambos temas
  if (type === 'RV' || type === 'RV-RES') return dark ? '#8f5807' : '#965c08';
  if (type === 'AE') return dark ? '#1f5a9e' : '#1b4d89';
  return dark ? '#14635c' : '#176962';
}

export function renderTopology(
  svg,
  cluster,
  { dark = false, guided = true, lang = 'es', i18n = null, onToggleLink, onToggleNode }
) {
  const tr = i18n || createTranslator(lang);
  const prevFocus =
    typeof document !== 'undefined' && svg.contains(document.activeElement)
      ? document.activeElement.getAttribute('data-topo-focus')
      : null;

  while (svg.firstChild) svg.removeChild(svg.firstChild);
  const W = 620;
  const H = 408;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);

  const pos = nodePositions(cluster.nodeCount, W / 2, H / 2 + 12, 142);
  const ink = dark ? '#ece7dc' : '#171511';
  const faint = dark ? '#a89f90' : '#5e584d';
  const surface = dark ? '#23201c' : '#ffffff';
  const vermilion = dark ? '#f08966' : '#b03a16';
  const vermilionPill = dark ? '#b83c17' : '#b03a16';
  const cobalt = dark ? '#6ca8ea' : '#1b4d89';
  const teal = dark ? '#4fc2b7' : '#176962';
  const tealPill = dark ? '#14635c' : '#176962';
  const ochre = dark ? '#e3aa4a' : '#8f5807';

  // 0. Envolventes visuales de quórum (Mayoría vs. Minoría) cuando hay partición o nodos caídos
  const comps = computeConnectedComponents(cluster);
  const showPartitions = comps.length > 1 || cluster.cutLinks.size > 0 || cluster.nodes.some((n) => !n.alive);
  if (showPartitions && comps.length > 0) {
    const partG = document.createElementNS(SVG_NS, 'g');
    const pad = 52;
    for (const comp of comps) {
      if (!comp.length) continue;
      const isMajority = comp.length >= cluster.quorum;
      const strokeColor = isMajority ? teal : vermilion;
      const pillFill = isMajority ? tealPill : vermilionPill;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const nid of comp) {
        const p = pos[nid];
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      const rx = minX - pad;
      const ry = minY - pad;
      const rw = maxX - minX + pad * 2;
      const rh = maxY - minY + pad * 2;

      const box = document.createElementNS(SVG_NS, 'rect');
      box.setAttribute('x', rx.toFixed(1));
      box.setAttribute('y', ry.toFixed(1));
      box.setAttribute('width', rw.toFixed(1));
      box.setAttribute('height', rh.toFixed(1));
      box.setAttribute('rx', '26');
      box.setAttribute(
        'fill',
        isMajority
          ? dark ? 'rgba(79,194,183,0.09)' : 'rgba(23,105,98,0.06)'
          : dark ? 'rgba(240,137,102,0.10)' : 'rgba(176,58,22,0.07)'
      );
      box.setAttribute('stroke', strokeColor);
      box.setAttribute('stroke-width', '1.8');
      box.setAttribute('stroke-dasharray', isMajority ? '6 4' : '4 4');
      box.style.pointerEvents = 'none';
      partG.appendChild(box);

      const labelTxt = tr.t(isMajority ? 'hullMajority' : 'hullMinority', {
        n: comp.length,
        total: cluster.nodeCount,
      });

      const pillW = 134;
      const pillX = Math.max(8, Math.min(W - pillW - 8, (minX + maxX) / 2 - pillW / 2));
      const pillY = Math.max(6, ry - 12);

      const pill = document.createElementNS(SVG_NS, 'rect');
      pill.setAttribute('x', pillX.toFixed(1));
      pill.setAttribute('y', pillY.toFixed(1));
      pill.setAttribute('width', String(pillW));
      pill.setAttribute('height', '20');
      pill.setAttribute('rx', '10');
      pill.setAttribute('fill', pillFill);
      pill.style.pointerEvents = 'none';
      partG.appendChild(pill);

      const t = document.createElementNS(SVG_NS, 'text');
      t.setAttribute('x', (pillX + pillW / 2).toFixed(1));
      t.setAttribute('y', (pillY + 13.5).toFixed(1));
      t.setAttribute('text-anchor', 'middle');
      t.setAttribute('font-family', 'IBM Plex Sans, sans-serif');
      t.setAttribute('font-size', '10.5');
      t.setAttribute('font-weight', '700');
      t.setAttribute('fill', '#ffffff');
      t.style.pointerEvents = 'none';
      t.textContent = labelTxt;
      partG.appendChild(t);
    }
    svg.appendChild(partG);
  }

  // 1. Enlaces clicables entre todos los pares de nodos
  const linksG = document.createElementNS(SVG_NS, 'g');
  for (let a = 0; a < cluster.nodeCount; a++) {
    for (let b = a + 1; b < cluster.nodeCount; b++) {
      const cut = cluster.isLinkCut(a, b);
      const hitLine = document.createElementNS(SVG_NS, 'line');
      hitLine.setAttribute('class', 'topo-link');
      hitLine.setAttribute('data-topo-focus', `link-${a}-${b}`);
      hitLine.setAttribute('tabindex', '0');
      hitLine.setAttribute('role', 'button');
      hitLine.setAttribute(
        'aria-label',
        tr.t('linkAria', {
          a: a + 1,
          b: b + 1,
          state: tr.t(cut ? 'linkStateCut' : 'linkStateUp'),
        })
      );
      hitLine.setAttribute('x1', pos[a].x.toFixed(1));
      hitLine.setAttribute('y1', pos[a].y.toFixed(1));
      hitLine.setAttribute('x2', pos[b].x.toFixed(1));
      hitLine.setAttribute('y2', pos[b].y.toFixed(1));
      hitLine.setAttribute('stroke', 'transparent');
      hitLine.setAttribute('stroke-width', '14');
      hitLine.style.cursor = 'pointer';
      hitLine.addEventListener('click', () => onToggleLink(a, b));
      hitLine.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onToggleLink(a, b);
        }
      });

      const line = document.createElementNS(SVG_NS, 'line');
      line.setAttribute('x1', pos[a].x.toFixed(1));
      line.setAttribute('y1', pos[a].y.toFixed(1));
      line.setAttribute('x2', pos[b].x.toFixed(1));
      line.setAttribute('y2', pos[b].y.toFixed(1));
      line.setAttribute('stroke', cut ? vermilion : dark ? 'rgba(236,231,220,0.24)' : 'rgba(23,21,17,0.20)');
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

  // 2. Paquetes RPC en vuelo (etiquetas humanas en Guiado, siglas en Laboratorio)
  const pktG = document.createElementNS(SVG_NS, 'g');
  for (const msg of cluster.inFlight) {
    const p1 = pos[msg.from];
    const p2 = pos[msg.to];
    const t = Math.max(0, Math.min(1, msg.progress));
    const px = p1.x + (p2.x - p1.x) * t;
    const py = p1.y + (p2.y - p1.y) * t;
    const col = msg.dropped ? vermilionPill : packetPillFill(msg.type, dark);

    let text;
    if (guided) {
      if (msg.type === 'RV') text = tr.t('pktVote');
      else if (msg.type === 'RV-RES') text = msg.payload?.voteGranted === false ? 'V✗' : 'V✓';
      else if (msg.type === 'AE') text = tr.t('pktData');
      else text = msg.payload?.success === false ? 'NO' : 'OK';
    } else {
      if (msg.type === 'RV-RES') text = msg.payload?.voteGranted === false ? 'V✗' : 'V✓';
      else if (msg.type === 'AE-RES') text = msg.payload?.success === false ? 'NO' : 'OK';
      else text = msg.type;
    }

    const pw = guided ? 36 : 30;
    const pill = document.createElementNS(SVG_NS, 'rect');
    pill.setAttribute('x', (px - pw / 2).toFixed(1));
    pill.setAttribute('y', (py - 8).toFixed(1));
    pill.setAttribute('width', String(pw));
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
    lbl.textContent = text;
    pktG.appendChild(lbl);
  }
  svg.appendChild(pktG);

  // 3. Nodos Raft con arco radial de temporizador de elección
  const nodesG = document.createElementNS(SVG_NS, 'g');
  const R = 33;
  const circ = 2 * Math.PI * (R + 5);

  cluster.nodes.forEach((node, idx) => {
    const { x, y } = pos[idx];
    const roleTag = !node.alive
      ? tr.t('roleDown')
      : node.role === ROLE.LEADER
        ? tr.t('roleLeader')
        : node.role === ROLE.CANDIDATE
          ? tr.t('roleCandidate')
          : tr.t('roleFollower');

    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', 'topo-node');
    g.setAttribute('data-topo-focus', `node-${node.id}`);
    g.setAttribute('tabindex', '0');
    g.setAttribute('role', 'button');
    g.setAttribute(
      'aria-label',
      tr.t('nodeAria', {
        name: node.name,
        role: roleTag,
        term: node.currentTerm,
        commits: node.commitIndex,
      })
    );
    g.style.cursor = 'pointer';
    g.addEventListener('click', () => onToggleNode(node.id));
    g.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onToggleNode(node.id);
      }
    });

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
    // Separate the three SVG text runs when the browser reads them as one label.
    tName.textContent = node.name + ' ';
    g.appendChild(tName);

    const tRole = document.createElementNS(SVG_NS, 'text');
    tRole.setAttribute('x', x.toFixed(1));
    tRole.setAttribute('y', (y + 8).toFixed(1));
    tRole.setAttribute('text-anchor', 'middle');
    tRole.setAttribute('font-family', 'IBM Plex Mono, monospace');
    tRole.setAttribute('font-size', '9');
    tRole.setAttribute('font-weight', '600');
    tRole.setAttribute('fill', strokeCol);
    tRole.textContent = roleTag + ' ';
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

  if (prevFocus) {
    const restore = svg.querySelector(`[data-topo-focus="${prevFocus}"]`);
    if (restore && typeof restore.focus === 'function') {
      restore.focus({ preventScroll: true });
    }
  }
}

export function renderLogMatrix(container, cluster, i18n = null) {
  const tr = i18n || createTranslator('es');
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
    const strong = document.createElement('strong');
    strong.textContent = node.name;
    const meta = document.createElement('span');
    meta.textContent = `T${node.currentTerm} · ${kvPairs || tr.t('logEmpty')}`;
    head.appendChild(strong);
    head.appendChild(meta);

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
        slot.title = `#${entry.index} (T${entry.term}) ${entry.command} — ${tr.t(
          committed ? 'logCommitted' : 'logPending'
        )}`;
        const sTerm = document.createElement('span');
        sTerm.className = 'slot-term';
        sTerm.textContent = `T${entry.term}`;
        const sCmd = document.createElement('span');
        sCmd.className = 'slot-cmd';
        sCmd.textContent = entry.command.replace(/^SET\s+/, '');
        slot.appendChild(sTerm);
        slot.appendChild(sCmd);
      }
      slots.appendChild(slot);
    }

    row.appendChild(head);
    row.appendChild(slots);
    container.appendChild(row);
  }
}
