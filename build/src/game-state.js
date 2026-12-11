import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
function newTree() { const mod = require('node-interval-tree'); return new (mod.default ?? mod)(); }
export class GameState {
    state;
    meta;
    constructor(state, meta) {
        this.state = state;
        this.meta = meta;
    }
    getPing(cn, ts) {
        const cnData = this.state.get(cn);
        if (!cnData) {
            return;
        }
        const vals = cnData.ping.getInterval(ts);
        if (!vals) {
            return;
        }
        return this.interpolatePing(ts, vals);
    }
    getPos(cn, ts) {
        const cnData = this.state.get(cn);
        if (!cnData) {
            return;
        }
        const vals = cnData.pos.getInterval(ts);
        if (!vals) {
            return;
        }
        return this.interpolatePos(ts, vals);
    }
    makeEventFilter(cn, filter, offseter, kind = 'game') {
        const tree = newTree();
        let prevStart = 0;
        let prevEnd = 0;
        let prevEv = [];
        for (const ev of this.state.get(cn)[kind]) {
            const data = filter(ev);
            if (data != null) {
                const offsets = offseter ? offseter(data) : { before: 0, after: 0, mergeOverlap: false };
                const currStart = ev.timestamp - offsets.before;
                const currEnd = ev.timestamp + offsets.after;
                if (!offsets.mergeOverlap || currStart > prevEnd) {
                    prevStart = currStart;
                    prevEnd = currEnd;
                    prevEv = [data];
                    tree.insert(prevStart, prevEnd, prevEv);
                }
                else {
                    tree.remove(prevStart, prevEnd, prevEv);
                    prevEv.push(data);
                    prevEnd = currEnd;
                    tree.insert(prevStart, prevEnd, prevEv);
                }
            }
        }
        return tree;
    }
    filterAnd(primary, secondary, merger) {
        const tree = newTree();
        for (const dataPrimary of primary.inOrder()) {
            const dataSecondary = secondary.search(dataPrimary.low, dataPrimary.high).flat();
            if (dataSecondary && dataSecondary.length > 0) {
                if (merger) {
                    tree.insert(dataPrimary.low, dataPrimary.high, merger(dataPrimary.data, dataSecondary));
                }
                else {
                    tree.insert(dataPrimary.low, dataPrimary.high, dataPrimary.data);
                }
            }
        }
        return tree;
    }
    filterAndNot(primary, secondary) {
        const tree = newTree();
        for (const dataPrimary of primary.inOrder()) {
            const dataSecondary = secondary.search(dataPrimary.low, dataPrimary.high).flat();
            if (dataSecondary && dataSecondary.length === 0) {
                tree.insert(dataPrimary.low, dataPrimary.high, dataPrimary.data);
            }
        }
        return tree;
    }
    reduceFilteredTime(filter, initial, fn, resolution = 1) {
        let acc = initial;
        for (const intervalData of filter.inOrder()) {
            for (let ts = intervalData.low; ts <= intervalData.high; ts += resolution) {
                acc = fn(acc, ts, intervalData.data);
            }
        }
        return acc;
    }
    getGameDescription() {
        const players = [...this.state.entries()].map(([cn, cnInfo]) => ({ cn, names: [...new Set(cnInfo.names)], frags: cnInfo.frags, score: cnInfo.score }));
        const map = this.meta.map;
        const mode = this.meta.mode;
        const gametime = Math.trunc(this.meta.maxTs / 1000);
        const teams = [...this.meta.teams.entries()].filter(([, teamInfo]) => teamInfo.players.size > 0).map(([team, teamInfo]) => ({ team, ...teamInfo, players: [...teamInfo.players] }));
        const res = { players, map, mode, gametime };
        if (teams && teams.length > 1) {
            res.teams = teams;
        }
        if (this.meta.filename) {
            res.file = this.meta.filename;
        }
        return res;
    }
    reduceGameEvents(cn, startTs, endTs, initial, fn) {
        const arr = this.state.get(cn).game;
        let acc = initial;
        const startIdx = this.searchClosestGameEventIdx(cn, startTs);
        const endIdx = this.searchClosestGameEventIdx(cn, endTs);
        for (let idx = startIdx; idx <= endIdx; idx++) {
            const ev = arr[idx];
            acc = fn(acc, ev);
        }
        return acc;
    }
    searchClosestGameEventIdx(cn, ts) {
        const arr = this.state.get(cn).game;
        let start = 0;
        let end = arr.length - 1;
        while (start <= end) {
            let mid = Math.floor((start + end) / 2);
            if (arr[mid].timestamp === ts || start === end) {
                return mid;
            }
            if (ts < arr[mid].timestamp) {
                end = mid - 1;
            }
            else {
                start = mid + 1;
            }
        }
        return start;
    }
    interpolatePing(timestamp, [start, end]) {
        const ping = this.linInterpolate(timestamp, start.timestamp, start.ping, end.timestamp, end.ping);
        const value = {
            type: 'PING',
            timestamp,
            ping,
        };
        return { value, rawInterval: [start, end] };
    }
    interpolatePos(timestamp, [start, end]) {
        const pitch = this.linInterpolate(timestamp, start.timestamp, start.pitch, end.timestamp, end.pitch);
        const yaw = this.circleInterpolate(timestamp, start.timestamp, start.yaw, end.timestamp, end.yaw);
        const roll = this.linInterpolate(timestamp, start.timestamp, start.roll, end.timestamp, end.roll);
        const pos = this.interpolateVec3(timestamp, start.pos, start.timestamp, end.pos, end.timestamp);
        const vel = this.interpolateVec3(timestamp, start.vel, start.timestamp, end.vel, end.timestamp);
        const value = {
            type: 'POS',
            timestamp,
            yaw,
            pitch,
            roll,
            pos,
            vel
        };
        return { value, rawInterval: [start, end] };
    }
    interpolateVec3(timestamp, start, startTime, end, endTime) {
        return [0, 1, 2].map((idx) => this.linInterpolate(timestamp, startTime, start[idx], endTime, end[idx]));
    }
    circleInterpolate(x, x0, y0, x1, y1) {
        const shortest_angle = ((((y1 - y0) % 360) + 540) % 360) - 180;
        const delta = (x - x0) / (x1 - x0);
        const a = y0 + shortest_angle * delta;
        return a < 0 ? 360 + a : a % 360;
    }
    linInterpolate(x, x0, y0, x1, y1) {
        if (x1 === x0) {
            return y0;
        }
        return (y0 * (x1 - x) + y1 * (x - x0)) / (x1 - x0);
    }
}
//# sourceMappingURL=game-state.js.map