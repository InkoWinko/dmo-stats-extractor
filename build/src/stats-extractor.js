import { Transform } from 'node:stream';
function parseLines() { let pending = ''; return new Transform({ readableObjectMode: true, transform(chunk, _encoding, done) { try {
        pending += chunk.toString();
        const lines = pending.split('\n');
        pending = lines.pop() || '';
        for (const line of lines)
            if (line.trim())
                this.push(JSON.parse(line));
        done();
    }
    catch (e) {
        done(e);
    } }, flush(done) { try {
        if (pending.trim())
            this.push(JSON.parse(pending));
        done();
    }
    catch (e) {
        done(e);
    } } }); }
import { pipeline } from 'node:stream/promises';
import fs from 'node:fs';
import readline from 'node:readline';
import { findOgzForMap, readOgzItemEntities } from './map-entities.js';
import { GameReader } from './reader.js';
const weaponKeys = ['fi', 'sg', 'cg', 'rl', 'ri', 'gl', 'pi'];
const gunNameToKey = {
    'FIST': 'fi',
    'SG': 'sg',
    'CG': 'cg',
    'RL': 'rl',
    'RIFLE': 'ri',
    'GL': 'gl',
    'PISTOL': 'pi',
};
// Weapon potential damage per shot (without Quad)
const weaponPotentialDamage = {
    fi: 50, // Fist
    sg: 200, // Shotgun (20 pellets × 10)
    cg: 30, // Chaingun
    rl: 120, // Rocket Launcher
    ri: 100, // Rifle
    gl: 90, // Grenade Launcher
    pi: 35, // Pistol
};
// Helper function to round to 2 decimal places
function roundTo2Decimals(value) {
    return Math.round(value * 100) / 100;
}
function emptyWeaponStats() {
    return Object.fromEntries(weaponKeys.map(key => [key, {
            acc: 0, usg: 0, att: 0, dmg: 0, net: 0, hit: 0, tms: 0, kills: 0,
        }]));
}
function emptyWeaponNumbers() {
    return Object.fromEntries(weaponKeys.map(key => [key, 0]));
}
class EnhancedGameReader {
    constructor(initialItemEntities) {
        this.itemEntities = new Map(initialItemEntities || []);
    }
    reader = new GameReader();
    itemPickups = new Map();
    itemEntities;
    flagEvents = new Map();
    // Active flag possessions keyed by flag id, plus accumulated hold time per player.
    activeFlagHolds = new Map();
    flagHoldStats = new Map();
    flagCarryKills = new Map();
    flagCarryDamage = new Map();
    suicides = new Map();
    teleportUsage = new Map();
    combat = new Map();
    teams = new Map();
    teamMode = false;
    teamkills = new Map();
    jumps = new Map();
    jumppads = new Map();
    drops = new Map();
    quadStarts = new Map();
    quadTime = new Map();
    quadDamage = new Map();
    lastTimestamp = 0;
    quadUntil = new Map();
    currentGun = new Map();
    lastProjectile = new Map();
    projectileShots = new Map();
    attackContext = new Map();
    fatalDamage = new Map();
    getStreamConsumer() {
        const it = this;
        return async function* (chunks) {
            for await (const data of chunks) {
                it.parseEvent(data);
                it.reader['parseEvent'](data);
            }
            for (const flag of it.activeFlagHolds.keys())
                it.endFlagHoldByFlag(flag, it.lastTimestamp);
            for (const cn of it.quadStarts.keys())
                it.closeQuad(cn, it.lastTimestamp);
            it.finalizeCombat();
            it.reader['postProcess']();
        };
    }
    getCombat(cn) {
        let runtime = this.combat.get(cn);
        if (!runtime) {
            runtime = {
                stats: emptyWeaponStats(),
                potential: emptyWeaponNumbers(),
                received: emptyWeaponNumbers(),
                shots: [],
            };
            this.combat.set(cn, runtime);
        }
        return runtime;
    }
    isEnemy(acn, tcn) {
        if (acn === tcn)
            return false;
        if (!this.teamMode)
            return true;
        const ateam = this.teams.get(acn) || '';
        const tteam = this.teams.get(tcn) || '';
        return ateam !== tteam;
    }
    shotKey(cn, gun, id) {
        return `${cn}:${gun}:${id}`;
    }
    isCarryingFlag(cn) {
        for (const hold of this.activeFlagHolds.values()) {
            if (hold.cn === cn)
                return true;
        }
        return false;
    }
    startFlagHold(cn, flag, timestamp) {
        const existing = this.activeFlagHolds.get(flag);
        if (existing) {
            // Duplicate TAKE packets for the same possession should not restart the clock.
            if (existing.cn === cn)
                return;
            this.endFlagHoldByFlag(flag, timestamp);
        }
        this.activeFlagHolds.set(flag, { cn, startedAt: timestamp });
    }
    endFlagHoldByFlag(flag, timestamp, expectedCn) {
        const hold = this.activeFlagHolds.get(flag);
        if (!hold || (expectedCn !== undefined && hold.cn !== expectedCn))
            return;
        const elapsed = Math.max(0, timestamp - hold.startedAt);
        const stats = this.flagHoldStats.get(hold.cn) || { totalMs: 0, possessions: 0 };
        stats.totalMs += elapsed;
        stats.possessions++;
        this.flagHoldStats.set(hold.cn, stats);
        this.activeFlagHolds.delete(flag);
    }
    endAllFlagHoldsForPlayer(cn, timestamp) {
        for (const [flag, hold] of [...this.activeFlagHolds.entries()]) {
            if (hold.cn === cn)
                this.endFlagHoldByFlag(flag, timestamp, cn);
        }
    }
    gunFromState(value) {
        if (typeof value === 'number')
            return value >= 0 && value < weaponKeys.length ? value : undefined;
        if (typeof value !== 'string')
            return undefined;
        const key = gunNameToKey[value];
        return key ? weaponKeys.indexOf(key) : undefined;
    }
    setGunState(cn, value) {
        const gun = this.gunFromState(value);
        if (gun !== undefined)
            this.currentGun.set(cn, gun);
    }
    addPickup(cn, name) {
        if (!this.itemPickups.has(cn))
            this.itemPickups.set(cn, new Map());
        const pickups = this.itemPickups.get(cn);
        pickups.set(name, (pickups.get(name) || 0) + 1);
    }
    closeQuad(cn, timestamp) {
        const start = this.quadStarts.get(cn);
        if (start !== undefined) {
            const end = Math.min(timestamp, this.quadUntil.get(cn) ?? timestamp);
            this.quadTime.set(cn, (this.quadTime.get(cn) || 0) + Math.max(0, end - start));
        }
        this.quadStarts.delete(cn);
        this.quadUntil.delete(cn);
    }
    getExtraStats(cn) {
        return { teamkills: this.teamkills.get(cn) || 0, jumppadUsage: this.jumppads.get(cn) || 0,
            flagsDropped: this.drops.get(cn) || 0, quadDamageTotalTime: roundTo2Decimals((this.quadTime.get(cn) || 0) / 1000),
            quadDamageTotalDamage: this.quadDamage.get(cn) || 0,
            flagCarryKills: this.flagCarryKills.get(cn) || 0,
            flagCarryDamage: this.flagCarryDamage.get(cn) || 0 };
    }
    parseEvent(data, inheritedTimestamp) {
        const timestamp = data.timestamp ?? inheritedTimestamp ?? 0;
        this.lastTimestamp = Math.max(this.lastTimestamp, timestamp);
        // N_WELCOME is a container. Its child messages do not carry their own
        // timestamps, so inherit the timestamp of the wrapper.
        if (data.msg === 'N_WELCOME') {
            for (const ev of (data.data || []))
                this.parseEvent(ev, timestamp);
            return;
        }
        switch (data.msg) {
            case 'N_MAPCHANGE': {
                const mode = Number(data.mode);
                // Sauer's team modes: teamplay/insta-team/effic-team/tac-team and all
                // capture/CTF/protect/hold/collect variants.
                this.teamMode = [2, 4, 6, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22].includes(mode);
                return;
            }
            case 'N_INITCLIENT':
                this.teams.set(data.cn, data.team || '');
                return;
            case 'N_SETTEAM':
                this.teams.set(data.cn, data.name || data.team || '');
                return;
            case 'N_GUNSELECT':
                this.setGunState(data.cn, data.gun);
                return;
            case 'N_SPAWN':
                if (data.cn !== undefined) {
                    this.setGunState(data.cn, data.gunselect ?? data.gun);
                    // fpsstate::respawn() resets quadmillis to zero before parsestate().
                    this.closeQuad(data.cn, timestamp);
                }
                return;
            case 'N_SPAWNSTATE':
                if (data.cn !== undefined) {
                    this.setGunState(data.cn, data.gunselect ?? data.gun);
                    // client.cpp N_SPAWNSTATE calls s->respawn(), which clears Quad.
                    this.closeQuad(data.cn, timestamp);
                }
                return;
            case 'N_RESUME': {
                // The parser represents resume states as numeric CN keys on the packet.
                const states = Array.isArray(data.data)
                    ? data.data
                    : Object.entries(data)
                        .filter(([key, value]) => /^\d+$/.test(key) && value && typeof value === 'object')
                        .map(([key, value]) => ({ cn: Number(key), ...value }));
                for (const state of states) {
                    this.setGunState(state.cn, state.gunselect ?? state.gun);
                    if (typeof state.quadmillis === 'number' && state.quadmillis > 0) {
                        this.closeQuad(state.cn, timestamp);
                        this.quadStarts.set(state.cn, timestamp);
                        this.quadUntil.set(state.cn, timestamp + state.quadmillis);
                    }
                    else if (state.cn !== undefined) {
                        this.closeQuad(state.cn, timestamp);
                    }
                }
                return;
            }
            case 'N_ITEMLIST': {
                // Different demo-parser versions expose this packet either as
                // [{ id, type }, ...] in `data` or [[id, type], ...] in `ents`.
                // Accept both so the demo's authoritative entity table wins over
                // timing inference whenever it is actually present.
                const items = Array.isArray(data.data) ? data.data : (Array.isArray(data.ents) ? data.ents : []);
                for (const item of items) {
                    if (Array.isArray(item)) {
                        const [id, type] = item;
                        if (typeof id === 'number' && typeof type === 'number')
                            this.itemEntities.set(id, type);
                    }
                    else if (item && typeof item.id === 'number' && typeof item.type === 'number') {
                        this.itemEntities.set(item.id, item.type);
                    }
                }
                return;
            }
            case 'N_ITEMACC': {
                const cn = data.cn;
                if (cn === undefined || cn < 0)
                    return;
                // Every N_ITEMACC is a successful normal map-item pickup. The entity
                // index can always be counted even when the demo omits N_ITEMLIST.
                this.addPickup(cn, 'ALL');
                const entid = data.entid ?? data.item;
                const type = this.itemEntities.get(entid);
                if (type === undefined)
                    return;
                // Sauer item entities I_SHELLS..I_QUAD are 8..18. This includes all
                // ammo, health, healthboost, armour and Quad pickups, but not flags.
                if (type >= 8 && type <= 18) {
                    const names = {
                        8: 'SHELLS', 9: 'BULLETS', 10: 'ROCKETS', 11: 'ROUNDS',
                        12: 'GRENADES', 13: 'CARTRIDGES', 14: 'HEALTH', 15: 'HEALTHBOOST',
                        16: 'GA', 17: 'YA', 18: 'QUAD',
                    };
                    this.addPickup(cn, names[type] || `ITEM_${type}`);
                }
                if (type === 18) {
                    // itemstats: Quad adds 20 seconds and is capped at 30 seconds.
                    if ((this.quadUntil.get(cn) || 0) <= timestamp) {
                        this.closeQuad(cn, timestamp);
                        this.quadStarts.set(cn, timestamp);
                    }
                    const oldUntil = this.quadUntil.get(cn) || timestamp;
                    const remaining = Math.max(0, oldUntil - timestamp);
                    this.quadUntil.set(cn, timestamp + Math.min(30000, remaining + 20000));
                }
                return;
            }
            case 'N_CDIS':
            case 'N_FORCEDEATH':
                this.endAllFlagHoldsForPlayer(data.cn, timestamp);
                this.closeQuad(data.cn, timestamp);
                return;
            case 'N_SOUND':
                if (data.s === 0 && typeof data.cn === 'number')
                    this.jumps.set(data.cn, (this.jumps.get(data.cn) || 0) + 1);
                return;
            case 'N_JUMPPAD':
                this.jumppads.set(data.cn, (this.jumppads.get(data.cn) || 0) + 1);
                return;
            case 'N_TELEPORT':
                this.teleportUsage.set(data.cn, (this.teleportUsage.get(data.cn) || 0) + 1);
                return;
            case 'N_INITFLAGS': {
                for (const [flag, state] of (data.flags || []).entries())
                    if (state.owner >= 0)
                        this.startFlagHold(state.owner, flag, timestamp);
                return;
            }
            case 'N_SCOREFLAG': {
                const cn = data.ocn;
                if (cn === undefined)
                    return;
                if (!this.flagEvents.has(cn))
                    this.flagEvents.set(cn, { scored: 0, returned: 0, stolen: 0 });
                this.flagEvents.get(cn).scored++;
                // relayflag is the flag the player was carrying into the score.
                if (typeof data.relayflag === 'number' && data.relayflag >= 0)
                    this.endFlagHoldByFlag(data.relayflag, timestamp, cn);
                else
                    this.endAllFlagHoldsForPlayer(cn, timestamp);
                return;
            }
            case 'N_RETURNFLAG': {
                const cn = data.ocn;
                if (cn === undefined)
                    return;
                if (!this.flagEvents.has(cn))
                    this.flagEvents.set(cn, { scored: 0, returned: 0, stolen: 0 });
                this.flagEvents.get(cn).returned++;
                return;
            }
            case 'N_TAKEFLAG': {
                const cn = data.ocn;
                if (cn === undefined)
                    return;
                if (!this.flagEvents.has(cn))
                    this.flagEvents.set(cn, { scored: 0, returned: 0, stolen: 0 });
                this.flagEvents.get(cn).stolen++;
                if (typeof data.flag === 'number')
                    this.startFlagHold(cn, data.flag, timestamp);
                return;
            }
            case 'N_DROPFLAG': {
                const cn = data.ocn;
                if (typeof cn === 'number' && cn >= 0)
                    this.drops.set(cn, (this.drops.get(cn) || 0) + 1);
                if (typeof data.flag === 'number')
                    this.endFlagHoldByFlag(data.flag, timestamp, typeof cn === 'number' ? cn : undefined);
                else if (typeof cn === 'number')
                    this.endAllFlagHoldsForPlayer(cn, timestamp);
                return;
            }
            case 'N_RESETFLAG': {
                if (typeof data.flag === 'number')
                    this.endFlagHoldByFlag(data.flag, timestamp);
                return;
            }
            case 'N_SHOTFX': {
                const cn = data.cn;
                const gun = data.gun;
                if (cn === undefined || gun === undefined || gun < 0 || gun >= weaponKeys.length)
                    return;
                const key = weaponKeys[gun];
                const runtime = this.getCombat(cn);
                const shot = {
                    cn, gun, key, id: data.id ?? -1, timestamp, enemyHit: false,
                };
                runtime.shots.push(shot);
                this.attackContext.set(cn, { timestamp, shot: gun === 3 || gun === 5 ? undefined : shot });
                runtime.stats[key].att++;
                this.currentGun.set(cn, gun);
                if (gun === 3 || gun === 5)
                    this.lastProjectile.set(cn, gun);
                const quad = (this.quadUntil.get(cn) || 0) > timestamp ? 4 : 1;
                runtime.potential[key] += weaponPotentialDamage[key] * quad;
                if (gun === 3 || gun === 5)
                    this.projectileShots.set(this.shotKey(cn, gun, shot.id), shot);
                return;
            }
            case 'N_EXPLODEFX': {
                const cn = data.ecn ?? data.cn;
                const gun = data.gun;
                if (cn === undefined || gun === undefined)
                    return;
                const shot = this.projectileShots.get(this.shotKey(cn, gun, data.id));
                this.attackContext.set(cn, { timestamp, shot });
                return;
            }
            case 'N_DAMAGE': {
                const tcn = data.tcn;
                const acn = data.acn;
                const damage = data.damage || 0;
                if (tcn === undefined || acn === undefined)
                    return;
                const enemy = this.isEnemy(acn, tcn);
                if (enemy && acn >= 0 && tcn >= 0 && this.isCarryingFlag(acn)) {
                    this.flagCarryDamage.set(acn, (this.flagCarryDamage.get(acn) || 0) + damage);
                }
                if (enemy && (this.quadUntil.get(acn) || 0) > timestamp)
                    this.quadDamage.set(acn, (this.quadDamage.get(acn) || 0) + damage);
                // Reproduce the modified Sauer client.cpp adddmg() logic exactly.
                // The game begins with the actor's current gunselect and falls back to
                // lastprojectile for damage signatures that cannot belong to it.
                let gun = this.currentGun.get(acn);
                if (gun === undefined)
                    return;
                const quad = (this.quadUntil.get(acn) || 0) > timestamp;
                // fpsent starts with lastprojectile = GUN_RL (3) in game.h.
                const lastProjectile = this.lastProjectile.get(acn) ?? 3;
                const useProjectile = () => {
                    if (lastProjectile !== undefined)
                        gun = lastProjectile;
                };
                if (gun === 0 && (damage !== 50 || (quad && damage !== 200)))
                    useProjectile();
                if (gun === 1 && damage % 10 !== 0)
                    useProjectile();
                if (gun === 2 && (damage !== 30 || (quad && damage !== 120)))
                    useProjectile();
                if (gun === 4 && (damage !== 100 || (quad && damage !== 400)))
                    useProjectile();
                if (gun === 6 && (damage !== 35 || (quad && damage !== 140)))
                    useProjectile();
                if (gun === 3 || gun === 5)
                    useProjectile();
                if (gun === undefined || gun < 0 || gun >= weaponKeys.length)
                    return;
                const key = weaponKeys[gun];
                if (enemy) {
                    const attacker = this.getCombat(acn);
                    const victim = this.getCombat(tcn);
                    attacker.stats[key].dmg += damage;
                    attacker.stats[key].hit++;
                    victim.received[key] += damage;
                }
                // Mark whether the originating attack connected with an enemy. For
                // rockets/grenades, N_EXPLODEFX gives the exact projectile ID; for
                // immediate weapons the shot and damage share the same demo timestamp.
                const context = this.attackContext.get(acn);
                const shot = context && context.timestamp === timestamp ? context.shot : undefined;
                if (enemy && shot)
                    shot.enemyHit = true;
                if (data.health !== undefined && data.health <= 0) {
                    this.fatalDamage.set(tcn, { timestamp, acn, gun: shot?.gun ?? gun, enemy });
                }
                return;
            }
            case 'N_HITPUSH':
                // Weapon stats are updated from N_DAMAGE to match client.cpp adddmg().
                // N_HITPUSH is not present for every damage event in recorded demos.
                return;
            case 'N_DIED': {
                const tcn = data.tcn ?? data.vcn;
                if (typeof tcn === 'number')
                    this.endAllFlagHoldsForPlayer(tcn, timestamp);
                const acn = data.acn;
                if (acn >= 0 && tcn >= 0 && this.isEnemy(acn, tcn) && this.isCarryingFlag(acn)) {
                    this.flagCarryKills.set(acn, (this.flagCarryKills.get(acn) || 0) + 1);
                }
                if (tcn === acn)
                    this.suicides.set(tcn, (this.suicides.get(tcn) || 0) + 1);
                if (typeof tcn === 'number')
                    this.closeQuad(tcn, timestamp);
                if (acn !== tcn && acn >= 0 && tcn >= 0 && this.teamMode && this.teams.get(acn) && this.teams.get(acn) === this.teams.get(tcn))
                    this.teamkills.set(acn, (this.teamkills.get(acn) || 0) + 1);
                const fatal = this.fatalDamage.get(tcn);
                if (fatal && fatal.timestamp === timestamp && fatal.acn === acn && fatal.enemy && fatal.gun >= 0 && fatal.gun < weaponKeys.length) {
                    this.getCombat(acn).stats[weaponKeys[fatal.gun]].kills++;
                }
                return;
            }
        }
    }
    finalizeCombat() {
        for (const runtime of this.combat.values()) {
            for (const shot of runtime.shots) {
                if (!shot.enemyHit)
                    runtime.stats[shot.key].tms++;
            }
            const totalDealt = weaponKeys.reduce((sum, key) => sum + runtime.stats[key].dmg, 0);
            for (const key of weaponKeys) {
                const potential = runtime.potential[key];
                runtime.stats[key].acc = potential > 0
                    ? Math.min(100, runtime.stats[key].dmg / potential * 100)
                    : 0;
                // scoreboard.cpp: share of damage dealt.
                runtime.stats[key].usg = totalDealt > 0
                    ? runtime.stats[key].dmg / totalDealt * 100
                    : 0;
                runtime.stats[key].net = runtime.stats[key].dmg - runtime.received[key];
            }
        }
    }
    getGameState(filename) {
        if (filename)
            this.reader['meta'].filename = filename;
        return this.reader.getGameState(filename);
    }
    getWeaponStats(cn) {
        const runtime = this.getCombat(cn);
        return {
            stats: runtime.stats,
            totalPotentialDamage: weaponKeys.reduce((sum, key) => sum + runtime.potential[key], 0),
        };
    }
    getItemPickups(cn) {
        return this.itemPickups.get(cn) || new Map();
    }
    getFlagEvents(cn) {
        return this.flagEvents.get(cn) || { scored: 0, returned: 0, stolen: 0 };
    }
    getAverageFlagHoldTime(cn) {
        const stats = this.flagHoldStats.get(cn);
        if (!stats || stats.possessions === 0)
            return 0;
        return stats.totalMs / stats.possessions / 1000;
    }
    getSuicides(cn) {
        return this.suicides.get(cn) || 0;
    }
    getJumps(cn) { return this.jumps.get(cn) || 0; }
    getTeleportUsage(cn) {
        return this.teleportUsage.get(cn) || 0;
    }
}
function calculateMovementStats(positions) {
    if (positions.length < 2) {
        return { averageSpeed: 0, totalDistance: 0, totalTimeOnGround: 0, totalTimeInAir: 0, jumpCount: 0 };
    }
    let totalDistance = 0;
    let totalTime = 0;
    let jumpCount = 0;
    let groundTime = 0;
    for (let i = 1; i < positions.length; i++) {
        const prev = positions[i - 1];
        const curr = positions[i];
        // Skip if position data is missing
        if (!prev.pos || !curr.pos || !prev.vel || !curr.vel) {
            continue;
        }
        // Calculate distance
        const dx = curr.pos[0] - prev.pos[0];
        const dy = curr.pos[1] - prev.pos[1];
        const dz = curr.pos[2] - prev.pos[2];
        const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
        // Calculate time difference
        const dt = (curr.timestamp - prev.timestamp) / 1000; // convert to seconds
        if (dt <= 0 || dt > 0.5 || curr.lifeParity !== prev.lifeParity)
            continue;
        totalTime += dt;
        if (!curr.discontinuity)
            totalDistance += distance;
        // Check for jump (significant upward velocity)
        if (curr.vel[2] > 50 && prev.vel[2] <= 50) {
            jumpCount++;
        }
        // Estimate ground time (when vertical velocity is low)
        // Use a relative threshold based on the minimum z position in the demo
        if (prev.physicsState !== undefined ? prev.physicsState >= 2 && prev.physicsState <= 6 : Math.abs(prev.vel[2]) < 30) {
            groundTime += dt;
        }
    }
    const averageSpeed = totalTime > 0 ? totalDistance / totalTime : 0;
    return {
        averageSpeed,
        totalDistance,
        totalTimeOnGround: groundTime,
        totalTimeInAir: Math.max(0, totalTime - groundTime),
        jumpCount
    };
}
function calculateLifetime(spawnEvents, deathEvents, maxTs) {
    if (spawnEvents.length === 0)
        return 0;
    const lifetimes = [];
    let aliveSince;
    const events = [...spawnEvents, ...deathEvents].sort((a, b) => a.timestamp - b.timestamp);
    for (const ev of events) {
        if (ev.type === 'SPAWN')
            aliveSince = ev.timestamp;
        else if (aliveSince !== undefined) {
            lifetimes.push(Math.max(0, ev.timestamp - aliveSince) / 1000);
            aliveSince = undefined;
        }
    }
    if (aliveSince !== undefined && maxTs > aliveSince)
        lifetimes.push((maxTs - aliveSince) / 1000);
    if (lifetimes.length === 0)
        return 0;
    return lifetimes.reduce((a, b) => a + b, 0) / lifetimes.length;
}
function findMapChange(value) {
    if (!value || typeof value !== 'object')
        return undefined;
    if (value.msg === 'N_MAPCHANGE') {
        const name = value.map ?? value.name;
        if (typeof name === 'string')
            return name;
    }
    if (Array.isArray(value.data)) {
        for (const child of value.data) {
            const found = findMapChange(child);
            if (found)
                return found;
        }
    }
    return undefined;
}
async function readMapNameFromJson(filePath) {
    const input = fs.createReadStream(filePath, { encoding: 'utf8' });
    const lines = readline.createInterface({ input, crlfDelay: Infinity });
    try {
        for await (const line of lines) {
            if (!line.trim())
                continue;
            try {
                const found = findMapChange(JSON.parse(line));
                if (found)
                    return found;
            }
            catch {
                // Let the real NDJSON parser report malformed input later.
            }
        }
    }
    finally {
        lines.close();
        input.destroy();
    }
    return undefined;
}
function closeTo(value, target, tolerance = 250) {
    return Math.abs(value - target) <= tolerance;
}
/**
 * Infer Sauer's special item entity types from the server's own spawn timing.
 * server.cpp::spawntime(): GA=20s, YA=30s, boost=60s, Quad=70s.
 * GA's 20s can collide with health in a 2-player match, so we only infer GA
 * from its delayed initial spawn (delayspawn()), or from an already-known GA.
 */
async function prepassDemo(filePath) {
    const input = fs.createReadStream(filePath, { encoding: 'utf8' });
    const lines = readline.createInterface({ input, crlfDelay: Infinity });
    const inferredItems = new Map();
    const lastPickup = new Map();
    const sawPickup = new Set();
    let mapName;
    try {
        for await (const line of lines) {
            if (!line.trim())
                continue;
            let data;
            try {
                data = JSON.parse(line);
            }
            catch {
                continue;
            }
            if (!mapName)
                mapName = findMapChange(data);
            const timestamp = Number(data.timestamp ?? 0);
            // Seed exact item types from N_ITEMLIST when the parser exposes them.
            // This avoids relying on respawn-time inference for demos that already
            // contain the map entity/type pairs.
            if (data.msg === 'N_ITEMLIST') {
                const items = Array.isArray(data.data) ? data.data : (Array.isArray(data.ents) ? data.ents : []);
                for (const item of items) {
                    if (Array.isArray(item)) {
                        const [id, type] = item;
                        if (typeof id === 'number' && typeof type === 'number')
                            inferredItems.set(id, type);
                    }
                    else if (item && typeof item.id === 'number' && typeof item.type === 'number') {
                        inferredItems.set(item.id, item.type);
                    }
                }
            }
            else if (data.msg === 'N_ITEMACC') {
                const entid = data.entid ?? data.item;
                if (typeof entid === 'number' && data.cn !== undefined && data.cn >= 0) {
                    lastPickup.set(entid, timestamp);
                    sawPickup.add(entid);
                }
            }
            else if (data.msg === 'N_ITEMSPAWN') {
                const entid = data.entid ?? data.item;
                if (typeof entid !== 'number')
                    continue;
                const pickupTs = lastPickup.get(entid);
                if (pickupTs !== undefined) {
                    const delay = timestamp - pickupTs;
                    if (closeTo(delay, 70000))
                        inferredItems.set(entid, 18); // I_QUAD
                    else if (closeTo(delay, 60000))
                        inferredItems.set(entid, 15); // I_BOOST
                    else if (closeTo(delay, 30000))
                        inferredItems.set(entid, 17); // I_YELLOWARMOUR
                    else if (closeTo(delay, 10000) || closeTo(delay, 15000)) {
                        if (!inferredItems.has(entid))
                            inferredItems.set(entid, 14);
                    }
                    lastPickup.delete(entid);
                }
                else if (!sawPickup.has(entid)) {
                    // Powerful items are delayed at match start. Normal ammo/health are
                    // already spawned, so an unsolicited 20/30/60/70s spawn identifies
                    // the special entity before its first pickup.
                    if (closeTo(timestamp, 70000, 750))
                        inferredItems.set(entid, 18);
                    else if (closeTo(timestamp, 60000, 750))
                        inferredItems.set(entid, 15);
                    else if (closeTo(timestamp, 30000, 750))
                        inferredItems.set(entid, 17);
                    else if (closeTo(timestamp, 20000, 750))
                        inferredItems.set(entid, 16);
                }
            }
        }
    }
    finally {
        lines.close();
        input.destroy();
    }
    return { mapName, inferredItems };
}
async function processDemo(filePath) {
    console.error(`  Reading file: ${filePath}`);
    // Demo playback resolves N_ITEMACC against the loaded map's entity table.
    // Do the same before replaying packets so Quad state is already correct for
    // N_SHOTFX potential-damage accounting and adddmg() weapon attribution.
    const prepass = await prepassDemo(filePath);
    const mapNameHint = prepass.mapName ?? await readMapNameFromJson(filePath);
    // Timing inference works from the demo alone. If the actual .ogz is present,
    // its entity table is authoritative and overwrites inferred values.
    let mapItems = new Map(prepass.inferredItems);
    if (mapNameHint) {
        const ogzPath = findOgzForMap(mapNameHint, filePath);
        if (ogzPath) {
            try {
                const exactItems = readOgzItemEntities(ogzPath);
                mapItems = exactItems;
                console.error(`  Map entities: ${ogzPath} (${exactItems.size} item entities)`);
            }
            catch (error) {
                console.error(`  Warning: failed to read map entities from ${ogzPath}: ${error instanceof Error ? error.message : error}`);
            }
        }
        else if (mapItems.size > 0) {
            console.error(`  Item types inferred from Sauer respawn timings (${mapItems.size} special entities).`);
        }
        else {
            console.error(`  Warning: ${mapNameHint}.ogz not found and no special item types could be inferred.`);
        }
    }
    const reader = new EnhancedGameReader(mapItems);
    await pipeline(fs.createReadStream(filePath), parseLines(), reader.getStreamConsumer());
    const gameState = reader.getGameState(filePath);
    const gameData = gameState.state;
    const meta = gameState.meta;
    const demoName = (filePath.split('/').pop() || filePath).replace(/\.dmo\.jsonl?$/, '.dmo');
    console.error(`  Map: ${meta.map}, Mode: ${meta.mode}, Players in data: ${gameData.size}`);
    const results = [];
    for (const [cn, cnData] of gameData.entries()) {
        // Only process players who spawned (playing, not spectating)
        if (cnData.names.length === 0) {
            console.error(`  Skipping CN ${cn}: no names`);
            continue;
        }
        const playerName = cnData.names[cnData.names.length - 1];
        const gameEvents = cnData.game;
        console.error(`  Processing player: ${playerName} (CN: ${cn}), Game events: ${gameEvents.length}`);
        // Count deaths (DIED events are added to the victim's game events)
        const deaths = gameEvents.filter(e => e.type === 'DIED').length;
        // Count suicides
        const suicides = reader.getSuicides(cn);
        // Weapon stats are reconstructed directly from the ordered demo packet stream.
        const { stats: weaponStats, totalPotentialDamage } = reader.getWeaponStats(cn);
        // Calculate movement stats
        const positions = [...cnData.pos];
        const movementStats = calculateMovementStats(positions);
        // Calculate average lifetime
        const spawnEvents = gameEvents.filter(e => e.type === 'SPAWN');
        const deathEvents = gameEvents.filter(e => e.type === 'DIED');
        const avgLifetime = calculateLifetime(spawnEvents, deathEvents, meta.maxTs);
        // Get flag events for CTF modes
        const flagEvents = reader.getFlagEvents(cn);
        // Get item pickups
        const itemPickups = reader.getItemPickups(cn);
        // Calculate totals
        const totalHits = weaponKeys.reduce((sum, key) => sum + weaponStats[key].hit, 0);
        const totalTms = weaponKeys.reduce((sum, key) => sum + weaponStats[key].tms, 0);
        const totalDamage = weaponKeys.reduce((sum, key) => sum + weaponStats[key].dmg, 0);
        const totalNet = weaponKeys.reduce((sum, key) => sum + weaponStats[key].net, 0);
        // Overall accuracy mirrors getweaponaccuracy() called with a negative gun:
        // total actual damage dealt across all weapons / total potential damage
        // across all weapons * 100, capped at 100%.
        const accuracy = totalPotentialDamage > 0
            ? Math.min((totalDamage / totalPotentialDamage) * 100, 100)
            : 0;
        const totalItemsPickedUp = itemPickups.get('ALL') || 0;
        const totalGreenArmoursPickedUp = itemPickups.get('GA') || 0;
        const totalYellowArmoursPickedUp = itemPickups.get('YA') || 0;
        const totalHealthBoostsPickedUp = itemPickups.get('HEALTHBOOST') || 0;
        const totalQuadDamagesPickedUp = itemPickups.get('QUAD') || 0;
        // Determine win/loss. In team modes Sauer decides the winner from the
        // team's result, not from each player's individual frag count.
        const gameState = reader.getGameState();
        const fragTeamModes = new Set(['teamplay', 'insta team', 'effic team', 'tac team']);
        const objectiveTeamModes = new Set([
            'capture', 'regen capture',
            'ctf', 'insta ctf', 'protect', 'insta protect', 'hold', 'insta hold',
            'effic ctf', 'effic protect', 'effic hold',
            'collect', 'insta collect', 'effic collect',
        ]);
        let winLoss;
        if (fragTeamModes.has(meta.mode) || objectiveTeamModes.has(meta.mode)) {
            const currentTeam = cnData.teams.length ? cnData.teams[cnData.teams.length - 1] : '';
            const teamValues = new Map();
            for (const [team, info] of gameState.meta.teams) {
                if (!team)
                    continue;
                teamValues.set(team, objectiveTeamModes.has(meta.mode) ? info.score : info.frags);
            }
            // Fallback for demos where N_TEAMINFO/N_DIED did not populate team frags:
            // sum the final player frags by each player's current team.
            if (fragTeamModes.has(meta.mode) && (teamValues.size < 2 || [...teamValues.values()].every(v => v === 0))) {
                teamValues.clear();
                for (const data of gameState.state.values()) {
                    const team = data.teams.length ? data.teams[data.teams.length - 1] : '';
                    if (!team)
                        continue;
                    teamValues.set(team, (teamValues.get(team) || 0) + data.frags);
                }
            }
            if (currentTeam && teamValues.has(currentTeam) && teamValues.size > 0) {
                const bestTeamValue = Math.max(...teamValues.values());
                winLoss = teamValues.get(currentTeam) >= bestTeamValue ? 'win' : 'loss';
            }
            else {
                // Malformed/old demo fallback: preserve the previous individual result.
                const maxFrags = Math.max(...Array.from(gameState.state.values()).map(data => data.frags));
                winLoss = cnData.frags >= maxFrags ? 'win' : 'loss';
            }
        }
        else {
            const maxFrags = Math.max(...Array.from(gameState.state.values()).map(data => data.frags));
            winLoss = cnData.frags >= maxFrags ? 'win' : 'loss';
        }
        const extra = reader.getExtraStats(cn);
        const stats = {
            demoName,
            gameMode: meta.mode,
            playerName,
            mapName: meta.map,
            winLoss,
            frags: cnData.frags,
            deaths,
            kd: roundTo2Decimals(deaths > 0 ? cnData.frags / deaths : cnData.frags),
            suicides,
            teamkills: extra.teamkills,
            accuracy: roundTo2Decimals(accuracy),
            totalDamage,
            totalNet,
            fi_acc: roundTo2Decimals(weaponStats.fi.acc),
            sg_acc: roundTo2Decimals(weaponStats.sg.acc),
            cg_acc: roundTo2Decimals(weaponStats.cg.acc),
            rl_acc: roundTo2Decimals(weaponStats.rl.acc),
            ri_acc: roundTo2Decimals(weaponStats.ri.acc),
            gl_acc: roundTo2Decimals(weaponStats.gl.acc),
            pi_acc: roundTo2Decimals(weaponStats.pi.acc),
            fi_usg: roundTo2Decimals(weaponStats.fi.usg),
            sg_usg: roundTo2Decimals(weaponStats.sg.usg),
            cg_usg: roundTo2Decimals(weaponStats.cg.usg),
            rl_usg: roundTo2Decimals(weaponStats.rl.usg),
            ri_usg: roundTo2Decimals(weaponStats.ri.usg),
            gl_usg: roundTo2Decimals(weaponStats.gl.usg),
            pi_usg: roundTo2Decimals(weaponStats.pi.usg),
            fi_dmg: weaponStats.fi.dmg,
            sg_dmg: weaponStats.sg.dmg,
            cg_dmg: weaponStats.cg.dmg,
            rl_dmg: weaponStats.rl.dmg,
            ri_dmg: weaponStats.ri.dmg,
            gl_dmg: weaponStats.gl.dmg,
            pi_dmg: weaponStats.pi.dmg,
            fi_net: weaponStats.fi.net,
            sg_net: weaponStats.sg.net,
            cg_net: weaponStats.cg.net,
            rl_net: weaponStats.rl.net,
            ri_net: weaponStats.ri.net,
            gl_net: weaponStats.gl.net,
            pi_net: weaponStats.pi.net,
            fi_hit: weaponStats.fi.hit,
            sg_hit: weaponStats.sg.hit,
            cg_hit: weaponStats.cg.hit,
            rl_hit: weaponStats.rl.hit,
            ri_hit: weaponStats.ri.hit,
            gl_hit: weaponStats.gl.hit,
            pi_hit: weaponStats.pi.hit,
            totalHits,
            fi_tms: weaponStats.fi.tms,
            sg_tms: weaponStats.sg.tms,
            cg_tms: weaponStats.cg.tms,
            rl_tms: weaponStats.rl.tms,
            ri_tms: weaponStats.ri.tms,
            gl_tms: weaponStats.gl.tms,
            pi_tms: weaponStats.pi.tms,
            totalTms,
            fi_kills: weaponStats.fi.kills,
            sg_kills: weaponStats.sg.kills,
            cg_kills: weaponStats.cg.kills,
            rl_kills: weaponStats.rl.kills,
            ri_kills: weaponStats.ri.kills,
            gl_kills: weaponStats.gl.kills,
            pi_kills: weaponStats.pi.kills,
            averagePlayerSpeed: roundTo2Decimals(movementStats.averageSpeed),
            totalDistanceTravelled: roundTo2Decimals(movementStats.totalDistance),
            totalTimeOnGround: roundTo2Decimals(movementStats.totalTimeOnGround),
            totalTimeInAir: roundTo2Decimals(movementStats.totalTimeInAir),
            totalJumpCount: reader.getJumps(cn),
            averageLifetime: roundTo2Decimals(avgLifetime),
            teleportUsage: reader.getTeleportUsage(cn),
            jumppadUsage: extra.jumppadUsage,
            flagsScored: flagEvents.scored,
            flagsReturned: flagEvents.returned,
            flagsStolen: flagEvents.stolen,
            flagsDropped: extra.flagsDropped,
            averageFlagHoldTime: roundTo2Decimals(reader.getAverageFlagHoldTime(cn)),
            flagCarryKills: extra.flagCarryKills,
            flagCarryDamage: extra.flagCarryDamage,
            totalItemsPickedUp,
            totalHealthPickedUp: itemPickups.get('HEALTH') || 0,
            totalGreenArmoursPickedUp,
            totalYellowArmoursPickedUp,
            totalHealthBoostsPickedUp,
            totalQuadDamagesPickedUp,
            quadDamageTotalTime: extra.quadDamageTotalTime,
            quadDamageTotalDamage: extra.quadDamageTotalDamage,
        };
        results.push(stats);
    }
    return results;
}
async function processFolder(folderPath, outputPath) {
    if (!fs.existsSync(folderPath)) {
        console.error(`Error: Folder ${folderPath} does not exist`);
        process.exit(1);
    }
    const files = fs.readdirSync(folderPath);
    const jsonFiles = files.filter(f => f.endsWith('.json') || f.endsWith('.jsonl'));
    const dmoFiles = files.filter(f => f.endsWith('.dmo'));
    console.error(`Found ${jsonFiles.length} JSON files and ${dmoFiles.length} .dmo files in ${folderPath}`);
    if (jsonFiles.length === 0 && dmoFiles.length === 0) {
        console.error(`No JSON or .dmo files found in ${folderPath}`);
        process.exit(1);
    }
    // Convert .dmo files to JSON first
    const convertedFiles = [];
    if (dmoFiles.length > 0) {
        console.error(`Converting .dmo files to JSON using TypeScript parser...`);
        const { spawn } = await import('node:child_process');
        for (const file of dmoFiles) {
            const dmoPath = `${folderPath}/${file}`;
            const jsonPath = `${folderPath}/${file}.json`;
            console.error(`  Converting ${file} to JSON...`);
            try {
                await new Promise((resolve, reject) => {
                    const output = fs.openSync(jsonPath, 'w');
                    const child = spawn(process.execPath, [new URL('../../src/dmo-parser-main/build/src/main.js', import.meta.url), dmoPath].map(x => x instanceof URL ? decodeURIComponent(x.pathname) : x), { stdio: ['ignore', output, 'inherit'] });
                    fs.closeSync(output);
                    child.once('error', reject);
                    child.once('close', code => code === 0 ? resolve() : reject(new Error(`Parser exited ${code}`)));
                });
                convertedFiles.push(jsonPath);
            }
            catch (e) {
                fs.rmSync(jsonPath, { force: true });
                console.error(`  Failed to convert ${file}, skipping...`);
                process.exitCode = 1;
            }
        }
    }
    // Only process the converted .dmo.json files, not any existing .json files
    const filesToProcess = convertedFiles.length > 0 ? convertedFiles : jsonFiles;
    const writeStream = fs.createWriteStream(outputPath);
    let totalPlayers = 0;
    for (const filePath of filesToProcess) {
        const fileName = filePath.split('/').pop() || filePath;
        console.error(`Processing: ${fileName}`);
        try {
            const stats = await processDemo(filePath);
            console.error(`  Found ${stats.length} players in ${fileName}`);
            for (const stat of stats) {
                writeStream.write(JSON.stringify(stat) + '\n');
                totalPlayers++;
            }
        }
        catch (e) {
            console.error(`Error processing ${fileName}:`, e);
            process.exitCode = 1;
        }
        // Clean up temporary JSON files
        if (filePath.endsWith('.dmo.json')) {
            try {
                fs.unlinkSync(filePath);
            }
            catch (e) {
                // Ignore cleanup errors
            }
        }
    }
    writeStream.end();
    console.error(`Completed! Total players processed: ${totalPlayers}`);
    console.error(`Output written to ${outputPath}`);
}
async function main() {
    const args = process.argv.slice(2);
    if (args.length < 2) {
        console.error('Usage: node build/src/stats-extractor.js <input-folder> <output-file>');
        process.exit(1);
    }
    const inputFolder = args[0];
    const outputFile = args[1];
    await processFolder(inputFolder, outputFile);
}
main();
//# sourceMappingURL=stats-extractor.js.map