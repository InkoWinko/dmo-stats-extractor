# Sauerbraten Demo Expositor

Extracts detailed per-player statistics from Sauerbraten `.dmo` demos. Based off of extra'a demo parser and expositor

## Setup

```bash
npm install
npm run build
```

## Extract stats

```bash
npm run stats demos stats.jsonl
```

- `demos` is the folder containing `.dmo` files.
- `stats.jsonl` is the output file.
- One JSON object is written per participating player per demo.

# Stats extracted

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
- FI ATT
- SG ATT
- CG ATT
- RL ATT
- RI ATT
- GL ATT
- PI ATT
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
- Total jump count
- Average lifetime
- Teleport usage
- Flags scored
- Flags returned
- Flags stolen
- Average flag hold time
- Total items picked up
- Green armours picked up
- Yellow armours picked up
- Healthboosts picked up
- Quad Damages picked up

Usage (USG) is the percentage of all shots fired that used a specific weapon  
Attacks (ATT) is the percentage of shots fired with that weapon that resulted in a hit (hits ÷ shots × 100) (my dumbass only realised a week after this is the same as accuracy - planning on removal)
