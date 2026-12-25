import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { RaftCluster, ROLE } from '../src/raft.js';
import { I18N, createTranslator } from '../src/i18n.js';
import { ChallengeManager, CHALLENGE_IDS, areAllLogsConverged, findMajorityLeader } from '../src/challenges.js';
import {
  SIM_STEP_MS,
  warmupCluster,
  createSampleScenario,
  ScenarioRecorder,
  parseScenarioJson,
  replayScenarioSync,
  parseUrlState,
  buildUrlSearch,
} from '../src/scenarios.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function advance(cluster, totalMs, stepMs = 40) {
  for (let t = 0; t < totalMs; t += stepMs) cluster.tick(stepMs);
}

function extractPlaceholders(str) {
  return Array.from(str.matchAll(/\{(\w+)\}/g), (m) => m[1]).sort();
}

test('elección de líder único y replicación por quórum cumplen invariantes', () => {
  const c = new RaftCluster({ nodeCount: 5, seed: 123, latencyMs: 180 });
  advance(c, 4000);
  const leader = c.getLeader();
  assert.ok(leader, 'Debe elegirse un líder tras vencer los timeouts');

  c.submitClientCommand('SET alpha=42');
  advance(c, 1500);

  let committedNodes = 0;
  for (const n of c.nodes) {
    if (n.commitIndex >= 1 && n.stateMachine.alpha === '42') committedNodes++;
  }
  assert.ok(committedNodes >= 3, `Quórum debe aplicar alpha=42 (nodos=${committedNodes})`);
  assert.equal(c.verifyInvariants().allSafe, true);
});

test('split-brain (3 vs 2): minoría NO puede confirmar, mayoría sigue operando y al sanar se reconcilian logs', () => {
  const c = new RaftCluster({ nodeCount: 5, seed: 42, latencyMs: 160 });
  advance(c, 3500);
  c.submitClientCommand('SET k=1');
  advance(c, 1200);

  // Provocar partición {N1, N2} vs {N3, N4, N5}
  c.triggerSplitBrain();
  advance(c, 4500);

  const majorityLeaders = c.nodes.slice(2).filter((n) => n.alive && n.role === ROLE.LEADER);
  assert.equal(majorityLeaders.length, 1, 'La partición mayoritaria debe elegir exactamente 1 líder');

  // Escribir un comando en la partición mayoritaria -> se confirma
  c.submitClientCommand('SET k=99', majorityLeaders[0].id);
  advance(c, 1500);
  assert.equal(majorityLeaders[0].stateMachine.k, '99');

  // Si un líder viejo en minoría intenta escribir sin quórum, jamás debe comprometer ese índice
  const minorityLeader = c.nodes.slice(0, 2).find((n) => n.role === ROLE.LEADER);
  if (minorityLeader) {
    const beforeCommit = minorityLeader.commitIndex;
    c.submitClientCommand('SET k=BAD', minorityLeader.id);
    advance(c, 1200);
    assert.equal(minorityLeader.commitIndex, beforeCommit, 'La minoría nunca debe confirmar sin quórum');
  }

  // Sanar red: todos los 5 nodos deben converger al mismo estado k=99 y pasar invariantes
  c.healAll();
  advance(c, 3500);
  for (const n of c.nodes) {
    assert.equal(n.stateMachine.k, '99', `${n.name} debe converger a k=99 tras sanar la red`);
  }
  assert.equal(c.verifyInvariants().allSafe, true);
});

test('matar al líder dispara re-elección y getLeader prefiere líder de mayor término', () => {
  const c = new RaftCluster({ nodeCount: 5, seed: 77, latencyMs: 160 });
  advance(c, 3500);
  const oldLeaderId = c.getLeader().id;
  c.killLeader();
  advance(c, 4500);

  const newLeader = c.getLeader();
  assert.ok(newLeader && newLeader.id !== oldLeaderId, 'Otro nodo vivo debe convertirse en líder');
  assert.equal(c.verifyInvariants().allSafe, true);
});

test('paridad 100% ES/EN: claves, placeholders y retraducción en vivo de eventos pasados de la bitácora', () => {
  const esKeys = Object.keys(I18N.es).sort();
  const enKeys = Object.keys(I18N.en).sort();
  assert.deepEqual(esKeys, enKeys, 'Las claves i18n en ES y EN deben coincidir exactamente');

  for (const k of esKeys) {
    assert.deepEqual(
      extractPlaceholders(I18N.es[k]),
      extractPlaceholders(I18N.en[k]),
      `Placeholders distintos entre ES y EN en la clave "${k}"`
    );
  }

  // Generar una secuencia completa de eventos pasados (elección, líder, cliente, commit, caos, split, heal, truncate)
  const c = new RaftCluster({ nodeCount: 5, seed: 42, latencyMs: 160 });
  c.submitClientCommand('SET none=0'); // evNoLeader
  advance(c, 3500);
  c.submitClientCommand('SET k=1'); // evClient + evCommit
  advance(c, 1200);
  c.toggleLink(0, 1); // evLinkCut
  c.toggleLink(0, 1); // evLinkUp
  c.isolateLeader(); // evIsolate
  c.healAll(); // evHeal
  c.triggerSplitBrain(); // evSplit
  advance(c, 4500);
  const majLdr = findMajorityLeader(c);
  const minLdr = c.nodes.slice(0, 2).find((n) => n.role === ROLE.LEADER);
  if (minLdr) c.submitClientCommand('SET conflict=1', minLdr.id);
  if (majLdr) c.submitClientCommand('SET k=99', majLdr.id);
  advance(c, 1400);
  c.healAll(); // fuerza evTruncate si minLdr escribió sin quórum
  advance(c, 3000);
  c.killLeader(); // evNodeCrash
  c.toggleNodeAlive(c.nodes.find((n) => !n.alive).id); // evNodeReboot

  const allEventKeys = [
    'evLinkUp', 'evLinkCut', 'evNodeCrash', 'evNodeReboot', 'evSplit', 'evIsolate',
    'evHeal', 'evNoLeader', 'evClient', 'evElection', 'evLeader', 'evTruncate', 'evCommit',
  ];
  const syntheticEvents = [
    ...c.events,
    { timeMs: 100, kind: 'recover', key: 'evTruncate', params: { name: 'N1', index: 2 } },
  ];
  const observedKeys = new Set(syntheticEvents.map((e) => e.key));
  for (const k of allEventKeys) {
    assert.ok(observedKeys.has(k), `Evento no ejercitado en la prueba de retraducción: ${k}`);
  }

  const tr = createTranslator('es');
  const renderedEs = syntheticEvents.map((ev) => tr.event(ev));
  tr.setLang('en');
  const renderedEn = syntheticEvents.map((ev) => tr.event(ev));

  const spanishLeakPattern = /\b(Cable|Término|Quórum|LÍDER|derribado|reiniciado|Partición|Escritura|sanada|truncó|inicia|elegido|confirmó|aislado|reconectado|cortado)\b/;
  for (let i = 0; i < syntheticEvents.length; i++) {
    assert.notEqual(renderedEs[i], renderedEn[i], `El evento ${syntheticEvents[i].key} debe cambiar al pasar de ES a EN`);
    assert.ok(!/\{\w+\}/.test(renderedEs[i]), `Placeholder sin sustituir en ES: ${renderedEs[i]}`);
    assert.ok(!/\{\w+\}/.test(renderedEn[i]), `Placeholder sin sustituir en EN: ${renderedEn[i]}`);
    assert.ok(!spanishLeakPattern.test(renderedEn[i]), `Texto en español filtrado en modo EN: ${renderedEn[i]}`);
  }
});

test('desafíos interactivos: victoria, derrota y retraducción ES/EN para los 3 retos', () => {
  const tr = createTranslator('es');

  // 1. Recuperar líder en < 10 s (victoria)
  {
    const c = new RaftCluster({ nodeCount: 5, seed: 2026, latencyMs: 220 });
    warmupCluster(c);
    const cm = new ChallengeManager();
    cm.start(c, 'recover_leader');
    assert.equal(cm.getSnapshot().status, 'running');
    c.killLeader();
    for (let i = 0; i < 350 && cm.getSnapshot().status === 'running'; i++) {
      c.tick(SIM_STEP_MS);
      cm.update(c, SIM_STEP_MS);
    }
    const snap = cm.getSnapshot();
    assert.equal(snap.status, 'won', 'Debe ganar al recuperarse el líder en menos de 10 s');
    tr.setLang('es');
    const esMsg = tr.t(snap.messageKey, snap.messageParams);
    tr.setLang('en');
    const enMsg = tr.t(snap.messageKey, snap.messageParams);
    assert.match(esMsg, /Logrado/);
    assert.match(enMsg, /Success/);
  }

  // 1b. Recuperar líder (derrota si se pierden 3 nodos > 10 s)
  {
    const c = new RaftCluster({ nodeCount: 5, seed: 2026, latencyMs: 220 });
    warmupCluster(c);
    const cm = new ChallengeManager();
    cm.start(c, 'recover_leader');
    c.toggleNodeAlive(0);
    c.toggleNodeAlive(1);
    c.toggleNodeAlive(2);
    for (let i = 0; i < 600 && cm.getSnapshot().status === 'running'; i++) {
      c.tick(SIM_STEP_MS);
      cm.update(c, SIM_STEP_MS);
    }
    assert.equal(cm.getSnapshot().status, 'lost', 'Sin quórum durante > 10 s el desafío debe fallar');
  }

  // 2. Partición + confirmación en mayoría con minoría congelada
  {
    const c = new RaftCluster({ nodeCount: 5, seed: 42, latencyMs: 180 });
    warmupCluster(c);
    const cm = new ChallengeManager();
    cm.start(c, 'split_commit');
    c.triggerSplitBrain();
    let wrote = false;
    for (let i = 0; i < 600 && cm.getSnapshot().status === 'running'; i++) {
      c.tick(SIM_STEP_MS);
      const maj = findMajorityLeader(c);
      if (maj && !wrote) {
        c.submitClientCommand('SET maj=1', maj.id);
        wrote = true;
      }
      cm.update(c, SIM_STEP_MS);
    }
    const snap = cm.getSnapshot();
    assert.equal(snap.status, 'won', 'Debe ganar cuando la mayoría confirma y la minoría se queda congelada');
    assert.ok(snap.steps.every((s) => s.done));
  }

  // 3. Sanar partición y converger los 5 registros
  {
    const c = new RaftCluster({ nodeCount: 5, seed: 2026, latencyMs: 180 });
    warmupCluster(c);
    const cm = new ChallengeManager();
    cm.start(c, 'heal_converge');
    assert.equal(areAllLogsConverged(c), false, 'El desafío 3 debe partir de un estado divergente/partido');
    c.healAll();
    for (let i = 0; i < 500 && cm.getSnapshot().status === 'running'; i++) {
      c.tick(SIM_STEP_MS);
      cm.update(c, SIM_STEP_MS);
    }
    const snap = cm.getSnapshot();
    assert.equal(snap.status, 'won', 'Debe ganar al converger los 5 nodos tras sanar la red');
    assert.equal(areAllLogsConverged(c), true);
  }
});

test('escenarios reproducibles JSON: grabar, validar, rechazar errores y reproducir determinísticamente', () => {
  const rec = new ScenarioRecorder({ seed: 31415, latencyMs: 240, dropRate: 0, speed: 1.0, baseTimeMs: 5000 });
  rec.record(5400, 'splitBrain');
  rec.record(7600, 'write', { command: 'SET demo=7' });
  rec.record(9600, 'healAll');
  rec.record(11200, 'write', { command: 'SET converged=8' });
  const jsonText = rec.toJsonString(14500);

  const parsed = parseScenarioJson(jsonText);
  assert.equal(parsed.ok, true, 'El JSON exportado debe pasar validación');
  assert.equal(parsed.scenario.seed, 31415);
  assert.equal(parsed.scenario.events.length, 4);

  // Reproducir dos veces y comprobar determinismo exacto bit a bit
  const runA = replayScenarioSync(parsed.scenario);
  const runB = replayScenarioSync(parsed.scenario);

  const snapshotOf = (cl) => ({
    timeMs: cl.timeMs,
    leader: cl.getLeader()?.id ?? null,
    nodes: cl.nodes.map((n) => ({
      id: n.id,
      term: n.currentTerm,
      role: n.role,
      commitIndex: n.commitIndex,
      log: n.log,
      sm: n.stateMachine,
    })),
    events: cl.events,
  });

  assert.deepEqual(snapshotOf(runA.cluster), snapshotOf(runB.cluster), 'Dos reproducciones deben ser idénticas');
  assert.equal(runA.cluster.verifyInvariants().allSafe, true);
  assert.equal(areAllLogsConverged(runA.cluster), true);

  // Validar ejemplo integrado
  const sampleParsed = parseScenarioJson(JSON.stringify(createSampleScenario(2026)));
  assert.equal(sampleParsed.ok, true);
  const sampleRun = replayScenarioSync(sampleParsed.scenario);
  assert.equal(sampleRun.cluster.verifyInvariants().allSafe, true);

  // Rechazar JSON malformado y esquema inválido con claves i18n existentes
  const badJson = parseScenarioJson('{not-json');
  assert.equal(badJson.ok, false);
  assert.ok(badJson.errorKey in I18N.es && badJson.errorKey in I18N.en);

  const badAction = parseScenarioJson(JSON.stringify({ seed: 1, events: [{ atMs: 100, action: 'explode' }] }));
  assert.equal(badAction.ok, false);
  assert.ok(badAction.detailKey in I18N.es && badAction.detailKey in I18N.en);
});

test('estado compartible en URL: serialización y restauración desde query y hash', () => {
  const qs = buildUrlSearch({
    view: 'lab',
    lang: 'en',
    lesson: 2,
    seed: 9876,
    challenge: CHALLENGE_IDS[1],
    theme: 'dark',
  });
  const restored = parseUrlState(qs, '');
  assert.deepEqual(restored, {
    view: 'lab',
    lang: 'en',
    lesson: 2,
    seed: 9876,
    challenge: 'split_commit',
    theme: 'dark',
  });

  // También restaura desde hash y acota valores extremos
  const fromHash = parseUrlState('', '#view=guided&lang=es&lesson=99&seed=42');
  assert.deepEqual(fromHash, { view: 'guided', lang: 'es', lesson: 4, seed: 42 });
});

test('auditoría DOM, CSS, accesibilidad, meta OG/Twitter, assets/og.png, portafolio y tour', async () => {
  const html = await fs.readFile(path.join(ROOT, 'index.html'), 'utf8');
  const appJs = await fs.readFile(path.join(ROOT, 'src/app.js'), 'utf8');
  const visualsJs = await fs.readFile(path.join(ROOT, 'src/visuals.js'), 'utf8');
  const css = await fs.readFile(path.join(ROOT, 'css/styles.css'), 'utf8');

  // IDs de DOM referenciados en app.js
  const htmlIds = new Set(Array.from(html.matchAll(/\bid="([^"]+)"/g), (m) => m[1]));
  for (const [, refId] of appJs.matchAll(/\bid\('([^']+)'\)/g)) {
    assert.ok(htmlIds.has(refId), `ID faltante en index.html: ${refId}`);
  }
  for (const [, helpId] of html.matchAll(/data-help="([^"]+)"/g)) {
    assert.ok(htmlIds.has(helpId), `Drawer de ayuda faltante en index.html: ${helpId}`);
  }
  for (const [, key] of html.matchAll(/data-i18n="([^"]+)"/g)) {
    assert.ok(key in I18N.es && key in I18N.en, `Clave data-i18n faltante: ${key}`);
  }
  for (const [, key] of html.matchAll(/data-i18n-aria="([^"]+)"/g)) {
    assert.ok(key in I18N.es && key in I18N.en, `Clave data-i18n-aria faltante: ${key}`);
  }

  // Sin cadenas en español hardcodeadas en src/visuals.js
  for (const forbidden of ["'vacío'", "'confirmado'", "'pendiente'", "'CAÍDO'", "'LÍDER'", 'Mayoría ${', 'Minoría ${']) {
    assert.ok(!visualsJs.includes(forbidden), `Cadena hardcodeada detectada en src/visuals.js: ${forbidden}`);
  }

  // Enlace al inicio del portafolio + los 6 demos en .portfolio-strip
  assert.ok(
    html.includes('href="https://andres-dlt.github.io/"') && html.includes('data-i18n="pfHome"'),
    'Debe existir enlace traducido a https://andres-dlt.github.io/ en .portfolio-strip'
  );
  for (const slug of ['micro-gpt-cristal', 'repo-metropolis', 'radiance-sand', 'vector-atlas-3d', 'raft-chaos-lab', 'criaturas-evolutivas']) {
    assert.ok(html.includes(`https://andres-dlt.github.io/${slug}/`), `Falta demo del portafolio: ${slug}`);
  }

  // Meta tags Open Graph y Twitter + validación binaria de assets/og.png (1200x630)
  const ogUrl = 'https://andres-dlt.github.io/raft-chaos-lab/assets/og.png';
  assert.ok(html.includes(`property="og:image" content="${ogUrl}"`), 'Falta meta og:image');
  assert.ok(html.includes(`name="twitter:image" content="${ogUrl}"`), 'Falta meta twitter:image');
  assert.ok(html.includes('property="og:title"'), 'Falta meta og:title');
  assert.ok(html.includes('property="og:description"'), 'Falta meta og:description');
  assert.ok(html.includes('name="twitter:card" content="summary_large_image"'), 'Falta meta twitter:card');

  const pngBuf = await fs.readFile(path.join(ROOT, 'assets/og.png'));
  assert.equal(pngBuf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'assets/og.png debe ser un PNG válido');
  const ogWidth = pngBuf.readUInt32BE(16);
  const ogHeight = pngBuf.readUInt32BE(20);
  assert.equal(ogWidth, 1200, 'assets/og.png debe medir 1200 px de ancho');
  assert.equal(ogHeight, 630, 'assets/og.png debe medir 630 px de alto');

  // Tour persistido en localStorage raft_chaos_tour_v1 + Escape
  assert.ok(appJs.includes("'raft_chaos_tour_v1'"), 'Debe persistir el tour con raft_chaos_tour_v1');
  assert.ok(appJs.includes("e.key === 'Escape'"), 'Debe permitir descartar el tour con Escape');

  // Reglas CSS de accesibilidad y diseño responsivo móvil
  assert.ok(css.includes(':focus-visible'), 'css/styles.css debe incluir estilos :focus-visible');
  assert.ok(
    css.includes('@media (prefers-reduced-motion: reduce)'),
    'css/styles.css debe incluir @media (prefers-reduced-motion: reduce)'
  );
  assert.ok(css.includes('@media (max-width: 768px)'), 'css/styles.css debe incluir breakpoint <= 768px');
  assert.ok(css.includes('@media (max-width: 480px)'), 'css/styles.css debe incluir breakpoint <= 480px');
});
