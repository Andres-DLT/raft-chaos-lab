# Raft Chaos Lab

Implementación real del protocolo de consenso distribuido **Raft** (Ongaro & Ousterhout,
2014) corriendo en vivo en el navegador, junto a un **laboratorio interactivo de
ingeniería del caos** para cortar cables, provocar *split-brain*, derribar líderes,
inyectar latencia y pérdida de paquetes y verificar en tiempo real la recuperación de
logs y los invariantes de seguridad.

**▶ Pruébalo en vivo: https://andres-dlt.github.io/raft-chaos-lab/**

## Qué puedes probar

- **Topología interactiva de 5 nodos** ([`src/visuals.js`](src/visuals.js)): haz clic en
  cualquier nodo para derribarlo o reiniciarlo, o haz clic sobre cualquier cable para
  seccionarlo o reconectarlo mientras vuelan los paquetes RPC (`RV`, `AE`, `OK`).
- **Escenarios de caos de 1 clic**: *Matar líder*, *Split-Brain (3 vs 2)*, *Aislar líder*,
  *Sanar red y nodos*, además de controles continuos de velocidad, latencia y pérdida de
  paquetes (`0–45 %`).
- **Protocolo Raft fiel a la Figura 2** ([`src/raft.js`](src/raft.js)): `RequestVote` con
  comprobación de frescura del log, `AppendEntries` con verificación `prevLogIndex` /
  `prevLogTerm`, truncado automático de conflictos al sanar particiones y confirmación por
  mayoría solo para entradas del término actual.
- **Verificador continuo de invariantes**: comprueba en vivo *Election Safety*,
  *Log Matching* y *State Machine Safety*.

## Uso local y pruebas

```bash
npm test      # elección, split-brain 3 vs 2, reconciliación de logs, failover y DOM/i18n
npm run serve # abre http://localhost:8769
```

## Licencia

[MIT](LICENSE) — © 2026 Andres De La Torre F.
