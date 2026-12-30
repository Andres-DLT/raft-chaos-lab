# Raft Chaos Lab

**[Simular una partición de red](https://andres-dlt.github.io/raft-chaos-lab/)** · [Ficha en el portafolio](https://andres-dlt.github.io/?lang=es&q=raft-chaos-lab) · [English guide](README.en.md)

Aísla al líder del grupo de cinco servidores. Los otros cuatro pueden elegir un sustituto. El líder aislado puede conservar entradas que la mayoría no ha confirmado. Exigir una mayoría evita que los dos lados consoliden decisiones incompatibles.

[Código](#guía-del-código) · [Inicio local](#ejecutar-y-probar) · [Experimento de aislamiento](#experimento-de-aislamiento) · [Qué fallos puedes provocar](#qué-fallos-puedes-provocar)

[Motor de consenso](src/raft.js) · [Experimentos reproducibles](test/raft.test.mjs)

**¿Qué pasa si el líder sigue vivo, pero pierde contacto con el resto del clúster?** Este simulador de cinco nodos permite cortar la red mientras se replican comandos. Está pensado para estudiar sistemas distribuidos, preparar una intervención ante fallos o explicar en clase por qué una escritura aceptada puede seguir sin confirmar.

## Guía del código

La elección y la replicación se simulan en [`src/raft.js`](src/raft.js). Para reproducir una partición, empieza con [`src/scenarios.js`](src/scenarios.js) y observa si el líder aislado logra confirmar una escritura sin mayoría. La representación se controla en [`src/visuals.js`](src/visuals.js).

### Comprobación práctica

Durante una partición, distingue la entrada que aparece en un registro de la entrada confirmada por el grupo. Observa el término y el índice de confirmación a ambos lados del corte. Al reconectar, comprueba qué entradas permanecen.

## Experimento de aislamiento

1. Abre el laboratorio con los valores iniciales. Espera a que aparezcan un líder y dos comandos confirmados, `SET x=10` y `SET y=20`.
2. Pulsa **Aislar líder**. Observa la bitácora y el número de término junto a cada líder. El nodo aislado puede seguir creyéndose líder mientras los demás eligen otro en un término posterior.
3. Pulsa **Sanar red y nodos**. Espera hasta que el panel muestre un solo líder.
4. Pulsa **+ Escribir comando** una vez. Busca `SET z=30` en los cinco registros y comprueba que la máquina de estados de cada nodo muestra el mismo valor. Un borde punteado indica que la entrada sigue pendiente. Un borde sólido indica que se confirmó.

El clúster necesita **tres de cinco votos** para elegir líder. Para confirmar una escritura de su término, el líder necesita que al menos tres nodos, incluido él mismo, la almacenen. Este es un ejemplo con N1 como líder inicial.

```mermaid
sequenceDiagram
    participant A as N1 aislado
    participant B as N2 candidato
    participant C as N3, N4 y N5
    Note over A: Conserva el término anterior
    B->>C: RequestVote en un término superior
    C-->>B: Votos suficientes para formar mayoría
    Note over B: Pasa a líder
    B->>C: AppendEntries
    C-->>B: Confirmación de recepción
    Note over A,C: Se restablece la red
    B->>A: AppendEntries con término superior
    Note over A: Pasa a seguidor y reconcilia el registro
```

## Qué fallos puedes provocar

| Control | Pregunta que permite investigar | Evidencia en pantalla |
| --- | --- | --- |
| **Matar líder** | ¿Quién dirige el clúster tras una caída? | Nueva elección, incremento del término y cambio de líder. |
| **Split-Brain (3 vs 2)** | ¿Qué lado puede confirmar entradas nuevas? | N3, N4 y N5 pueden reunir quórum. N1 y N2 quedan por debajo de tres. |
| **Clic en un cable o nodo** | ¿Cómo cambia el resultado al recuperar un enlace o reiniciar un nodo? | Mensajes en vuelo, entradas pendientes y registros que se ponen al día. |
| **Latencia y pérdida de paquetes** | ¿Qué ocurre si los latidos llegan tarde? | Más elecciones y posibles intervalos sin progreso. Ajusta la velocidad o pausa para inspeccionarlos. |

## Del reloj simulado al registro replicado

```mermaid
flowchart LR
    UI["Controles y reloj"] --> M["RaftCluster en memoria"]
    M --> R["Cola de mensajes con latencia y pérdida"]
    R --> M
    M --> V["Topología SVG, registros y eventos"]
    M --> I["Comprobación de invariantes"]
```

- [`src/app.js`](src/app.js) avanza el reloj con `tick` y conecta los controles de la interfaz con el motor. Las [traducciones](src/i18n.js) permiten alternar español e inglés.
- [`src/raft.js`](src/raft.js) implementa elecciones, replicación y aplicación de comandos. `RequestVote` compara la actualidad de los registros. `AppendEntries` valida `prevLogIndex` y `prevLogTerm`, corrige entradas en conflicto y propaga el índice confirmado.
- [`src/visuals.js`](src/visuals.js) dibuja la topología interactiva en SVG y distingue solicitudes de voto, replicación y respuestas. Separar la visualización permite ejecutar el mismo motor en Node.js sin navegador.

### Qué comprueba el monitor

| Propiedad | Comprobación en `verifyInvariants()` |
| --- | --- |
| *Election Safety* | A lo sumo un líder elegido por término. |
| *Log Matching* | Si dos entradas coinciden en índice y término, los índices y términos anteriores también coinciden. |
| *State Machine Safety* | Al comparar entradas confirmadas con el historial compartido, coinciden el comando y el término para el mismo índice. |

Los indicadores describen la ejecución observada. Un clúster sin quórum puede cumplir las tres propiedades y aun así dejar de confirmar comandos. Todos los nodos comparten un proceso JavaScript y memoria volátil. La simulación permite repetir fallos con semillas fijas, pero deja fuera la persistencia en disco y la comunicación entre procesos reales.

## Ejecutar y probar

Con Node.js 22 y Python 3, sin paquetes externos, ejecuta lo siguiente.

```bash
git clone https://github.com/Andres-DLT/raft-chaos-lab.git
cd raft-chaos-lab
npm test
npm run serve
```

Abre [localhost:8769](http://localhost:8769). Si Python se instala como `python`, sustituye el último comando por `python -m http.server 8769`.

Las [pruebas](test/raft.test.mjs) usan las semillas `123`, `42` y `77` para reproducir la elección inicial, la partición y el reemplazo del líder. En el segundo caso, la mayoría confirma `SET k=99`. Si queda un líder en la minoría, el ensayo le envía `SET k=BAD` y comprueba que su índice confirmado no avanza. Tras reconectar la red, los cinco nodos deben conservar `k=99`.

## Licencia

[MIT](LICENSE) — © 2026 Andres De La Torre F.
