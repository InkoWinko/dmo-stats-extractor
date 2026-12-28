# Sauerbraten DMO Stats Extractor

Extracts detailed per-player statistics from Sauerbraten `.dmo` demos. Based on extra's demo parser and expositor.

## Setup

Requires Node.js 18 or newer. Precompiled JavaScript is included, so the stats command can be run immediately. To rebuild from TypeScript:

```bash
npm ci
npm run build
```

## Extract stats

```bash
npm run stats demos stats.jsonl
```

- Place your own `.dmo` files in `demos/` (or specify another input folder). Raw event `.json` and `.jsonl` files are also accepted.
- `stats.jsonl` is the output file.
- One JSON object is written per participating player per demo.

## Stats extracted (87 fields)

- Demo name
- Game mode
- Player name
- Map name
- Win/loss
- Frags
- Deaths
- K/D
- Suicides
- Teamkills
- Accuracy
- Total damage
- Total net
- FI accuracy
- SG accuracy
- CG accuracy
- RL accuracy
- RI accuracy
- GL accuracy
- PI accuracy
- FI usage
- SG usage
- CG usage
- RL usage
- RI usage
- GL usage
- PI usage
- FI damage
- SG damage
- CG damage
- RL damage
- RI damage
- GL damage
- PI damage
- FI net
- SG net
- CG net
- RL net
- RI net
- GL net
- PI net
- FI hits
- SG hits
- CG hits
- RL hits
- RI hits
- GL hits
- PI hits
- Total hits
- FI missed shots
- SG missed shots
- CG missed shots
- RL missed shots
- RI missed shots
- GL missed shots
- PI missed shots
- Total missed shots
- FI kills
- SG kills
- CG kills
- RL kills
- RI kills
- GL kills
- PI kills
- Average player speed
- Total distance travelled
- Total time on ground
- Total time in air
- Total jump count
- Average lifetime
- Teleport usage
- Jumppad usage
- Flags scored
- Flags returned
- Flags stolen
- Flags dropped
- Average flag hold time
- Enemy kills while carrying a flag (`flagCarryKills`)
- Enemy damage dealt while carrying a flag (`flagCarryDamage`)
- Total items picked up
- Total health picked up
- Green armours picked up
- Yellow armours picked up
- Healthboosts picked up
- Quad Damages picked up
- Quad Damage total time
- Quad Damage total damage

Usage (USG) is the percentage of total enemy damage dealt with a specific weapon (scoreboard.cpp).  

Health counts normal health pickups, not HP restored. Item identification requires map entities or reliable demo inference; unknown items are not counted by type. Ground/air time uses N_POS physics states, sampled between packets; intervals over 0.5 seconds and life-parity changes are excluded. Teleport discontinuities are excluded from distance. Jumps count recorded N_SOUND/S_JUMP events. Quad time is seconds and Quad damage is enemy damage received by the target while the attacker has Quad active at the damage event (not projectile launch).

Flag carry stats use possession at the kill or damage event in demo packet order. Both fields are zero for players with no qualifying events.

## Source-guided rebuild

References from supplied Sauer source: fpsgame/game.h (weapon and item constants), fpsgame/client.cpp (adddmg, addshots, position decoding), fpsgame/scoreboard.cpp (accuracy and usage), fpsgame/server.cpp (shot/explosion order and item respawns), fpsgame/fps.cpp (jump sound), shared/ents.h and engine/physics.cpp (physics states). Damage and hit counts retain client attribution heuristics; missed attacks and kills use ordered attack context where available. A hit is a damage event, not a pellet or necessarily a unique shot. Protocols 259 and 260 only.

The prebuilt stats CLI runs with Node.js 18+ without npm ci. Legacy library functions and full TypeScript builds still require npm dependencies. Six private test demos were executed with Node 22, producing 22 rows of 85 fields each. Full TypeScript type-check was not performed. The historical validation summary is in [docs/AUDIT.md](docs/AUDIT.md). Test demos and generated output are not distributed. No independent in-game scoreboard comparison was performed.

## Attribution and licensing

The original package metadata declares ISC. The supplied archive did not include a license text or complete copyright attribution. Confirm the upstream license and required notices before public redistribution.
