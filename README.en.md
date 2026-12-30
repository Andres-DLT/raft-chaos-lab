# Raft Chaos Lab

[Open the live site](https://andres-dlt.github.io/raft-chaos-lab/?view=guided&lang=en) · [Documentación en español](README.md) · [Portfolio](https://andres-dlt.github.io/?lang=en)

See how five servers agree on a log when a network split leaves two machines believing they can lead.

## Try it

Isolate the leader and let the remaining four elect a replacement. Compare terms and committed entries on both sides, then reconnect the old leader. Watch what happens to any uncommitted suffix.

## How it works

A majority requires three votes here. An isolated leader may still accept a local entry, but it cannot gather a quorum. A higher term makes an old leader step down. The simulator makes those transitions observable without running a physical cluster.

## Verify locally

Run `npm test` with Node 22. Follow a scenario from the event sequence into the Raft state machine and check the log assertions. Compare committed entries separately from local, uncommitted writes.

## Read the source

- [`src/scenarios.js`](src/scenarios.js)
- [`src/raft.js`](src/raft.js)
- [`test/raft.test.mjs`](test/raft.test.mjs)
- [`src/visuals.js`](src/visuals.js)
