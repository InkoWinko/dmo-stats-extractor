import { gunNames, CnData, GameMeta, TeamInfo, modeName } from "./types.js";
import { GameState } from "./game-state.js";
export class GameReader {
    data = new Map();
    meta = new GameMeta();
    spawned = new Set();
    isPause = false;
    discontinuities = new Set();
    getStreamConsumer() {
        const it = this;
        return async function* (chunks) {
            for await (const data of chunks) {
                it.parseEvent(data);
            }
            it.postProcess();
        };
    }
    getGameState(filename) {
        if (filename) {
            this.meta.filename = filename;
        }
        return new GameState(this.data, this.meta);
    }
    postProcess() {
        const gameData = new Map();
        const spawnedNames = new Set();
        for (const cn of this.spawned) {
            const data = this.data.get(cn);
            gameData.set(cn, data);
            const names = data.names;
            names.forEach(name => spawnedNames.add(name));
        }
        for (const team of this.meta.teams.values()) {
            const players = [...team.players.values()].filter(name => spawnedNames.has(name));
            team.players = new Set(players);
        }
        this.data = gameData;
    }
    parseEvent(data) {
        const { timestamp, cn } = data;
        if (timestamp > this.meta.maxTs) {
            this.meta.maxTs = timestamp;
        }
        if (data.msg === 'N_PAUSEGAME') {
            this.isPause = data.isPause;
            return;
        }
        switch (data.msg) {
            case 'N_WELCOME':
                for (const ev of (data.data || [])) {
                    this.parseEvent({ ...ev, timestamp: ev.timestamp ?? timestamp });
                }
                return;
            case 'N_MAPCHANGE': {
                const { name, mode } = data;
                this.meta.map = name;
                this.meta.mode = modeName[mode] ?? mode;
                return;
            }
            case 'N_TEAMINFO': {
                for (const info of (data.data || [])) {
                    this.addTeamFrags(info.name, info.frags);
                }
                return;
            }
            case 'N_INITCLIENT': {
                const { cn, name, team } = data;
                this.addName(cn, name);
                this.addTeam(cn, team);
                this.addTeamPlayer(team, name);
                return;
            }
            case 'N_SWITCHNAME': {
                const { cn, name } = data;
                this.addName(cn, name);
                return;
            }
            case 'N_SETTEAM': {
                const { cn, name } = data;
                this.addTeam(cn, name);
                const cnData = this.getCnData(cn);
                if (cnData) {
                    const player = cnData.names[cnData.names.length - 1];
                    if (player) {
                        this.addTeamPlayer(name, player);
                    }
                }
                return;
            }
            case 'N_INITTOKENS': {
                const scores = Array.isArray(data.scores) ? data.scores : [];
                if (scores.length >= 2) {
                    this.addTeamScore('good', Number(scores[0]) || 0);
                    this.addTeamScore('evil', Number(scores[1]) || 0);
                }
                return;
            }
            case 'N_DEPOSITTOKENS':
            case 'N_STEALTOKENS': {
                const teamName = data.team === 1 ? 'good' : (data.team === 2 ? 'evil' : '');
                if (teamName)
                    this.addTeamScore(teamName, Number(data.score) || 0);
                return;
            }
            case 'N_INITFLAGS': {
                const scores = Array.isArray(data.scores) ? data.scores : [];
                if (scores.length >= 2) {
                    this.addTeamScore('good', Number(scores[0]) || 0);
                    this.addTeamScore('evil', Number(scores[1]) || 0);
                }
                return;
            }
            case 'N_BASESCORE': {
                const team = data.team || '';
                if (team)
                    this.addTeamScore(team, Number(data.total) || 0);
                return;
            }
            case 'N_RESETFLAG': {
                // RESETFLAG includes the team whose score was updated and its new score.
                const teamName = data.team === 1 ? 'good' : (data.team === 2 ? 'evil' : '');
                if (teamName)
                    this.addTeamScore(teamName, Number(data.score) || 0);
                return;
            }
            case 'N_SCOREFLAG': {
                const { ocn, team, score, oflags } = data;
                const teamName = team === 1 ? 'good' : (team === 2 ? 'evil' : '');
                this.addTeamScore(teamName, score);
                const cnData = this.getCnData(ocn);
                if (cnData) {
                    cnData.score = oflags;
                }
                return;
            }
            case 'N_TELEPORT':
                this.discontinuities.add(cn);
                return;
            case 'N_POS': {
                if (this.isPause) {
                    return;
                }
                const { yaw, pitch, roll, pos, vel } = data;
                const ev = {
                    type: 'POS',
                    timestamp, yaw, pitch, roll, pos, vel, physicsState: data.physicsState, lifeParity: data.lifeParity, discontinuity: this.discontinuities.delete(cn)
                };
                this.addEvent(ev, cn);
                return;
            }
            case 'N_CLIENTPING': {
                if (this.isPause) {
                    return;
                }
                const { ping } = data;
                const ev = {
                    type: 'PING',
                    timestamp,
                    ping,
                };
                this.addEvent(ev, cn);
                return;
            }
            case 'N_SHOTFX': {
                let { gun, from, to } = data;
                const ev = {
                    type: 'SHOT',
                    timestamp,
                    gun: gunNames[gun],
                    from,
                    to
                };
                this.addEvent(ev, cn);
                return;
            }
            case 'N_DAMAGE': {
                let { tcn, acn, damage } = data;
                const ev1 = {
                    type: 'HIT',
                    timestamp,
                    tcn,
                    damage,
                };
                const ev2 = {
                    type: 'DAMAGE',
                    timestamp,
                    acn,
                    damage,
                };
                this.addEvent(ev1, acn);
                this.addEvent(ev2, tcn);
                return;
            }
            case 'N_HITPUSH': {
                let { cn, gun, damage } = data;
                const ev = {
                    type: 'HITPUSH',
                    timestamp,
                    cn,
                    gun: gunNames[gun],
                    damage,
                };
                // HITPUSH is sent to the victim (cn), add to their game events
                this.addEvent(ev, cn);
                return;
            }
            case 'N_DIED': {
                let { tcn, acn, frags, tfrags } = data;
                const ev1 = {
                    type: 'KILL',
                    timestamp,
                    tcn,
                };
                const ev2 = {
                    type: 'DIED',
                    timestamp,
                    acn,
                };
                this.addEvent(ev1, acn);
                this.addEvent(ev2, tcn);
                const acnData = this.getCnData(acn);
                if (acnData) {
                    const team = acnData.teams[acnData.teams.length - 1];
                    if (team) {
                        this.addTeamFrags(team, tfrags);
                    }
                }
                this.addFrags(acn, frags);
                return;
            }
            case 'N_SPAWN': {
                const ev = {
                    type: 'SPAWN',
                    timestamp,
                };
                this.spawned.add(cn);
                this.addEvent(ev, cn);
                return;
            }
            default: {
                return;
            }
        }
    }
    addEvent(ev, cn) {
        let cnData = this.getCnData(cn);
        switch (ev.type) {
            case 'POS': {
                cnData.pos.add(ev);
                return;
            }
            case 'PING': {
                cnData.ping.add(ev);
                return;
            }
            default: {
                cnData.game.push(ev);
                return;
            }
        }
    }
    addName(cn, name) {
        let cnData = this.getCnData(cn);
        cnData.names.push(name);
    }
    addTeam(cn, name) {
        let cnData = this.getCnData(cn);
        cnData.teams.push(name);
    }
    addFrags(cn, frags) {
        let cnData = this.getCnData(cn);
        cnData.frags = frags;
    }
    getCnData(cn) {
        let cnData = this.data.get(cn);
        if (!cnData) {
            cnData = new CnData();
            this.data.set(cn, cnData);
        }
        return cnData;
    }
    addTeamFrags(name, frags) {
        const teamInfo = this.getTeamData(name);
        teamInfo.frags = frags;
    }
    addTeamScore(name, score) {
        const teamInfo = this.getTeamData(name);
        teamInfo.score = score;
    }
    addTeamPlayer(team, player) {
        const teamInfo = this.getTeamData(team);
        teamInfo.players.add(player);
    }
    getTeamData(name) {
        let teamData = this.meta.teams.get(name);
        if (!teamData) {
            teamData = new TeamInfo();
            this.meta.teams.set(name, teamData);
        }
        return teamData;
    }
}
//# sourceMappingURL=reader.js.map