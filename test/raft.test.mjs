import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { RaftCluster, ROLE } from '../src/raft.js';
import { I18N } from '../src/i18n.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function advance(cluster, totalMs, stepMs = 40) {
  for (let t = 0; t < totalMs; t += stepMs) cluster.tick(stepMs);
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

test('matar al líder dispara re-elección y auditoría DOM/i18n pasa limpiamente', async () => {
  const c = new RaftCluster({ nodeCount: 5, seed: 77, latencyMs: 160 });
  advance(c, 3500);
  const oldLeaderId = c.getLeader().id;
  c.killLeader();
  advance(c, 4500);

  const newLeader = c.getLeader();
  assert.ok(newLeader && newLeader.id !== oldLeaderId, 'Otro nodo vivo debe convertirse en líder');
  assert.equal(c.verifyInvariants().allSafe, true);

  // Paridad exacta de claves ES y EN
  const esKeys = Object.keys(I18N.es).sort();
  const enKeys = Object.keys(I18N.en).sort();
  assert.deepEqual(esKeys, enKeys, 'Las claves i18n en ES y EN deben coincidir exactamente');

  const html = await fs.readFile(path.join(ROOT, 'index.html'), 'utf8');
  const appJs = await fs.readFile(path.join(ROOT, 'src/app.js'), 'utf8');
  const htmlIds = new Set(Array.from(html.matchAll(/\bid="([^"]+)"/g), (m) => m[1]));
  for (const [, refId] of appJs.matchAll(/\bid\('([^']+)'\)/g)) {
    assert.ok(htmlIds.has(refId), `ID faltante en index.html: ${refId}`);
  }
  for (const [, helpId] of html.matchAll(/data-help="([^"]+)"/g)) {
    assert.ok(htmlIds.has(helpId), `Drawer de ayuda faltante en index.html: ${helpId}`);
  }
  for (const [, key] of html.matchAll(/data-i18n="([^"]+)"/g)) {
    assert.ok(key in I18N.es && key in I18N.en, `Clave i18n faltante: ${key}`);
  }
});
