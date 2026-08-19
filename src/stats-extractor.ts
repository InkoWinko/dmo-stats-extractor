import ndjson from 'ndjson';
import { pipeline } from 'node:stream/promises';
import fs from 'node:fs';
import readline from 'node:readline';
import { findOgzForMap, readOgzItemEntities } from './map-entities.js';
import { GameReader } from './lib.js';
import { GunNames, Died, Spawn, Position } from './types.js';

interface WeaponStats {
  acc: number;
  usg: number;
  att: number;
  dmg: number;
  net: number;
  hit: number;
  tms: number;
  kills: number;
}

interface PlayerStats {
  demoName: string;
  gameMode: string;
  playerName: string;
  mapName: string;
  winLoss: string;
  frags: number;
  deaths: number;
  kd: number;
  suicides: number;
  accuracy: number;
  totalDamage: number;
  totalNet: number;
  fi_acc: number;
  sg_acc: number;
  cg_acc: number;
  rl_acc: number;
  ri_acc: number;
  gl_acc: number;
  pi_acc: number;
  fi_usg: number;
  sg_usg: number;
  cg_usg: number;
  rl_usg: number;
  ri_usg: number;
  gl_usg: number;
  pi_usg: number;
  fi_att: number;
  sg_att: number;
  cg_att: number;
  rl_att: number;
  ri_att: number;
  gl_att: number;
  pi_att: number;
  fi_dmg: number;
  sg_dmg: number;
  cg_dmg: number;
  rl_dmg: number;
  ri_dmg: number;
  gl_dmg: number;
  pi_dmg: number;
  fi_net: number;
  sg_net: number;
  cg_net: number;
  rl_net: number;
  ri_net: number;
  gl_net: number;
  pi_net: number;
  fi_hit: number;
  sg_hit: number;
  cg_hit: number;
  rl_hit: number;
  ri_hit: number;
  gl_hit: number;
  pi_hit: number;
  totalHits: number;
  fi_tms: number;
  sg_tms: number;
  cg_tms: number;
  rl_tms: number;
  ri_tms: number;
  gl_tms: number;
  pi_tms: number;
  totalTms: number;
  fi_kills: number;
  sg_kills: number;
  cg_kills: number;
  rl_kills: number;
  ri_kills: number;
  gl_kills: number;
  pi_kills: number;
  averagePlayerSpeed: number;
  totalDistanceTravelled: number;
  totalTimeOnGround: number;
  totalJumpCount: number;
  averageLifetime: number;
  teleportUsage: number;
  flagsScored: number;
  flagsReturned: number;
  flagsStolen: number;
  averageFlagHoldTime: number;
  totalItemsPickedUp: number;
  totalGreenArmoursPickedUp: number;
  totalYellowArmoursPickedUp: number;
  totalHealthBoostsPickedUp: number;
  totalQuadDamagesPickedUp: number;
}

const weaponKeys = ['fi', 'sg', 'cg', 'rl', 'ri', 'gl', 'pi'] as const;
const gunNameToKey: Record<GunNames, string> = {
  'FIST': 'fi',
  'SG': 'sg',
  'CG': 'cg',
  'RL': 'rl',
  'RIFLE': 'ri',
  'GL': 'gl',
  'PISTOL': 'pi',
};

// Weapon potential damage per shot (without Quad)
const weaponPotentialDamage: Record<string, number> = {
  fi: 50,   // Fist
  sg: 200,  // Shotgun (20 pellets × 10)
  cg: 30,   // Chaingun
  rl: 120,  // Rocket Launcher
  ri: 100,  // Rifle
  gl: 90,   // Grenade Launcher
  pi: 35,   // Pistol
};

// Helper function to round to 2 decimal places
function roundTo2Decimals(value: number): number {
  return Math.round(value * 100) / 100;
}

interface TrackedShot {
  cn: number;
  gun: number;
  key: string;
  id: number;
  timestamp: number;
  enemyHit: boolean;
}


interface CombatRuntime {
  stats: Record<string, WeaponStats>;
  potential: Record<string, number>;
  received: Record<string, number>;
  shots: TrackedShot[];
}

function emptyWeaponStats(): Record<string, WeaponStats> {
  return Object.fromEntries(weaponKeys.map(key => [key, {
    acc: 0, usg: 0, att: 0, dmg: 0, net: 0, hit: 0, tms: 0, kills: 0,
  }])) as Record<string, WeaponStats>;
}

function emptyWeaponNumbers(): Record<string, number> {
  return Object.fromEntries(weaponKeys.map(key => [key, 0])) as Record<string, number>;
}

class EnhancedGameReader {
  constructor(initialItemEntities?: Map<number, number>) {
    this.itemEntities = new Map(initialItemEntities || []);
  }

  private reader = new GameReader();
  private itemPickups = new Map<number, Map<string, number>>();
  private itemEntities: Map<number, number>;
  private flagEvents = new Map<number, { scored: number, returned: number, stolen: number }>();
  // Active flag possessions keyed by flag id, plus accumulated hold time per player.
  private activeFlagHolds = new Map<number, { cn: number, startedAt: number }>();
  private flagHoldStats = new Map<number, { totalMs: number, possessions: number }>();
  private suicides = new Map<number, number>();
  private teleportUsage = new Map<number, number>();
  private combat = new Map<number, CombatRuntime>();
  private teams = new Map<number, string>();
  private teamMode = false;
  private quadUntil = new Map<number, number>();
  private currentGun = new Map<number, number>();
  private lastProjectile = new Map<number, number>();
  private projectileShots = new Map<string, TrackedShot>();
  private activeExplosions = new Map<string, TrackedShot>();
  private lastShotByGun = new Map<string, TrackedShot>();
  private fatalDamage = new Map<number, { timestamp: number, acn: number, gun: number, enemy: boolean }>();

  getStreamConsumer() {
    const it = this;
    return async function* (chunks: any) {
      for await (const data of chunks) {
        it.parseEvent(data);
        it.reader['parseEvent'](data);
      }
      it.finalizeCombat();
      it.reader['postProcess']();
    }
  }

  private getCombat(cn: number): CombatRuntime {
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

  private isEnemy(acn: number, tcn: number): boolean {
    if (acn === tcn) return false;
    if (!this.teamMode) return true;
    const ateam = this.teams.get(acn) || '';
    const tteam = this.teams.get(tcn) || '';
    return !ateam || !tteam || ateam !== tteam;
  }

  private shotKey(cn: number, gun: number, id: number): string {
    return `${cn}:${gun}:${id}`;
  }

  private gunKey(cn: number, gun: number): string {
    return `${cn}:${gun}`;
  }

  private explosionKey(cn: number, gun: number, timestamp: number): string {
    return `${cn}:${gun}:${timestamp}`;
  }

  private startFlagHold(cn: number, flag: number, timestamp: number) {
    const existing = this.activeFlagHolds.get(flag);
    if (existing) {
      // Duplicate TAKE packets for the same possession should not restart the clock.
      if (existing.cn === cn) return;
      this.endFlagHoldByFlag(flag, timestamp);
    }
    this.activeFlagHolds.set(flag, { cn, startedAt: timestamp });
  }

  private endFlagHoldByFlag(flag: number, timestamp: number, expectedCn?: number) {
    const hold = this.activeFlagHolds.get(flag);
    if (!hold || (expectedCn !== undefined && hold.cn !== expectedCn)) return;
    const elapsed = Math.max(0, timestamp - hold.startedAt);
    const stats = this.flagHoldStats.get(hold.cn) || { totalMs: 0, possessions: 0 };
    stats.totalMs += elapsed;
    stats.possessions++;
    this.flagHoldStats.set(hold.cn, stats);
    this.activeFlagHolds.delete(flag);
  }

  private endAllFlagHoldsForPlayer(cn: number, timestamp: number) {
    for (const [flag, hold] of [...this.activeFlagHolds.entries()]) {
      if (hold.cn === cn) this.endFlagHoldByFlag(flag, timestamp, cn);
    }
  }

  private gunFromState(value: any): number | undefined {
    if (typeof value === 'number') return value >= 0 && value < weaponKeys.length ? value : undefined;
    if (typeof value !== 'string') return undefined;
    const key = gunNameToKey[value as GunNames];
    return key ? weaponKeys.indexOf(key as typeof weaponKeys[number]) : undefined;
  }

  private setGunState(cn: number, value: any) {
    const gun = this.gunFromState(value);
    if (gun !== undefined) this.currentGun.set(cn, gun);
  }

  private addPickup(cn: number, name: string) {
    if (!this.itemPickups.has(cn)) this.itemPickups.set(cn, new Map());
    const pickups = this.itemPickups.get(cn)!;
    pickups.set(name, (pickups.get(name) || 0) + 1);
  }

  private parseEvent(data: any, inheritedTimestamp?: number) {
    const timestamp = data.timestamp ?? inheritedTimestamp ?? 0;

    // N_WELCOME is a container. Its child messages do not carry their own
    // timestamps, so inherit the timestamp of the wrapper.
    if (data.msg === 'N_WELCOME') {
      for (const ev of (data.data || [])) this.parseEvent(ev, timestamp);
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
          this.quadUntil.delete(data.cn);
        }
        return;
      case 'N_SPAWNSTATE':
        if (data.cn !== undefined) {
          this.setGunState(data.cn, data.gunselect ?? data.gun);
          // client.cpp N_SPAWNSTATE calls s->respawn(), which clears Quad.
          this.quadUntil.delete(data.cn);
        }
        return;
      case 'N_RESUME': {
        // The parser represents resume states as numeric CN keys on the packet.
        const states = Array.isArray(data.data)
          ? data.data
          : Object.entries(data)
              .filter(([key, value]) => /^\d+$/.test(key) && value && typeof value === 'object')
              .map(([key, value]) => ({ cn: Number(key), ...(value as Record<string, unknown>) }));
        for (const state of states as any[]) {
          this.setGunState(state.cn, state.gunselect ?? state.gun);
          if (typeof state.quadmillis === 'number' && state.quadmillis > 0) {
            this.quadUntil.set(state.cn, timestamp + state.quadmillis);
          } else if (state.cn !== undefined) {
            this.quadUntil.delete(state.cn);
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
            if (typeof id === 'number' && typeof type === 'number') this.itemEntities.set(id, type);
          } else if (item && typeof item.id === 'number' && typeof item.type === 'number') {
            this.itemEntities.set(item.id, item.type);
          }
        }
        return;
      }
      case 'N_ITEMACC': {
        const cn = data.cn;
        if (cn === undefined || cn < 0) return;
        // Every N_ITEMACC is a successful normal map-item pickup. The entity
        // index can always be counted even when the demo omits N_ITEMLIST.
        this.addPickup(cn, 'ALL');
        const entid = data.entid ?? data.item;
        const type = this.itemEntities.get(entid);
        if (type === undefined) return;

        // Sauer item entities I_SHELLS..I_QUAD are 8..18. This includes all
        // ammo, health, healthboost, armour and Quad pickups, but not flags.
        if (type >= 8 && type <= 18) {
          const names: Record<number, string> = {
            8: 'SHELLS', 9: 'BULLETS', 10: 'ROCKETS', 11: 'ROUNDS',
            12: 'GRENADES', 13: 'CARTRIDGES', 14: 'HEALTH', 15: 'HEALTHBOOST',
            16: 'GA', 17: 'YA', 18: 'QUAD',
          };
          this.addPickup(cn, names[type] || `ITEM_${type}`);
        }

        if (type === 18) {
          // itemstats: Quad adds 20 seconds and is capped at 30 seconds.
          const oldUntil = this.quadUntil.get(cn) || timestamp;
          const remaining = Math.max(0, oldUntil - timestamp);
          this.quadUntil.set(cn, timestamp + Math.min(30000, remaining + 20000));
        }
        return;
      }
      case 'N_TELEPORT':
        this.teleportUsage.set(data.cn, (this.teleportUsage.get(data.cn) || 0) + 1);
        return;
      case 'N_SCOREFLAG': {
        const cn = data.ocn;
        if (cn === undefined) return;
        if (!this.flagEvents.has(cn)) this.flagEvents.set(cn, { scored: 0, returned: 0, stolen: 0 });
        this.flagEvents.get(cn)!.scored++;
        // relayflag is the flag the player was carrying into the score.
        if (typeof data.relayflag === 'number') this.endFlagHoldByFlag(data.relayflag, timestamp, cn);
        else this.endAllFlagHoldsForPlayer(cn, timestamp);
        return;
      }
      case 'N_RETURNFLAG': {
        const cn = data.ocn;
        if (cn === undefined) return;
        if (!this.flagEvents.has(cn)) this.flagEvents.set(cn, { scored: 0, returned: 0, stolen: 0 });
        this.flagEvents.get(cn)!.returned++;
        return;
      }
      case 'N_TAKEFLAG': {
        const cn = data.ocn;
        if (cn === undefined) return;
        if (!this.flagEvents.has(cn)) this.flagEvents.set(cn, { scored: 0, returned: 0, stolen: 0 });
        this.flagEvents.get(cn)!.stolen++;
        if (typeof data.flag === 'number') this.startFlagHold(cn, data.flag, timestamp);
        return;
      }
      case 'N_DROPFLAG': {
        const cn = data.ocn;
        if (typeof data.flag === 'number') this.endFlagHoldByFlag(data.flag, timestamp, typeof cn === 'number' ? cn : undefined);
        else if (typeof cn === 'number') this.endAllFlagHoldsForPlayer(cn, timestamp);
        return;
      }
      case 'N_RESETFLAG': {
        if (typeof data.flag === 'number') this.endFlagHoldByFlag(data.flag, timestamp);
        return;
      }
      case 'N_SHOTFX': {
        const cn = data.cn;
        const gun = data.gun;
        if (cn === undefined || gun === undefined || gun < 0 || gun >= weaponKeys.length) return;
        const key = weaponKeys[gun];
        const runtime = this.getCombat(cn);
        const shot: TrackedShot = {
          cn, gun, key, id: data.id ?? -1, timestamp, enemyHit: false,
        };
        runtime.shots.push(shot);
        runtime.stats[key].att++;
        this.currentGun.set(cn, gun);
        if (gun === 3 || gun === 5) this.lastProjectile.set(cn, gun);
        const quad = (this.quadUntil.get(cn) || 0) > timestamp ? 4 : 1;
        runtime.potential[key] += weaponPotentialDamage[key] * quad;
        this.lastShotByGun.set(this.gunKey(cn, gun), shot);
        if (gun === 3 || gun === 5) this.projectileShots.set(this.shotKey(cn, gun, shot.id), shot);
        return;
      }
      case 'N_EXPLODEFX': {
        const cn = data.ecn ?? data.cn;
        const gun = data.gun;
        if (cn === undefined || gun === undefined) return;
        const shot = this.projectileShots.get(this.shotKey(cn, gun, data.id));
        if (shot) this.activeExplosions.set(this.explosionKey(cn, gun, timestamp), shot);
        return;
      }
      case 'N_DAMAGE': {
        const tcn = data.tcn;
        const acn = data.acn;
        const damage = data.damage || 0;
        if (tcn === undefined || acn === undefined) return;

        // Reproduce the modified Sauer client.cpp adddmg() logic exactly.
        // The game begins with the actor's current gunselect and falls back to
        // lastprojectile for damage signatures that cannot belong to it.
        let gun = this.currentGun.get(acn);
        if (gun === undefined) return;
        const quad = (this.quadUntil.get(acn) || 0) > timestamp;
        // fpsent starts with lastprojectile = GUN_RL (3) in game.h.
        const lastProjectile = this.lastProjectile.get(acn) ?? 3;
        const useProjectile = () => {
          if (lastProjectile !== undefined) gun = lastProjectile;
        };

        if (gun === 0 && (damage !== 50 || (quad && damage !== 200))) useProjectile();
        if (gun === 1 && damage % 10 !== 0) useProjectile();
        if (gun === 2 && (damage !== 30 || (quad && damage !== 120))) useProjectile();
        if (gun === 4 && (damage !== 100 || (quad && damage !== 400))) useProjectile();
        if (gun === 6 && (damage !== 35 || (quad && damage !== 140))) useProjectile();
        if (gun === 3 || gun === 5) useProjectile();

        if (gun === undefined || gun < 0 || gun >= weaponKeys.length) return;
        const key = weaponKeys[gun];
        const enemy = this.isEnemy(acn, tcn);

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
        let shot: TrackedShot | undefined;
        if (gun === 3 || gun === 5) {
          shot = this.activeExplosions.get(this.explosionKey(acn, gun, timestamp));
        }
        // If adddmg() attributed the damage to the actor's current hitscan gun
        // but there is exactly one projectile exploding for that actor at this
        // timestamp, use the projectile only for hit/miss ownership. Damage
        // attribution above intentionally remains identical to Sauer.
        if (!shot) {
          const exploding = [...this.activeExplosions.entries()]
            .filter(([k]) => k.startsWith(`${acn}:`) && k.endsWith(`:${timestamp}`))
            .map(([, value]) => value);
          if (exploding.length === 1) shot = exploding[0];
        }
        if (!shot) {
          const candidate = this.lastShotByGun.get(this.gunKey(acn, gun));
          if (candidate && candidate.timestamp === timestamp) shot = candidate;
        }
        if (enemy && shot) shot.enemyHit = true;

        if (data.health !== undefined && data.health <= 0) {
          this.fatalDamage.set(tcn, { timestamp, acn, gun, enemy });
        }
        return;
      }
      case 'N_HITPUSH':
        // Weapon stats are updated from N_DAMAGE to match client.cpp adddmg().
        // N_HITPUSH is not present for every damage event in recorded demos.
        return;
      case 'N_DIED': {
        const tcn = data.tcn ?? data.vcn;
        if (typeof tcn === 'number') this.endAllFlagHoldsForPlayer(tcn, timestamp);
        const acn = data.acn;
        if (tcn === acn) this.suicides.set(tcn, (this.suicides.get(tcn) || 0) + 1);
        const fatal = this.fatalDamage.get(tcn);
        if (fatal && fatal.timestamp === timestamp && fatal.acn === acn && fatal.enemy && fatal.gun >= 0 && fatal.gun < weaponKeys.length) {
          this.getCombat(acn).stats[weaponKeys[fatal.gun]].kills++;
        }
        return;
      }
    }
  }

  private finalizeCombat() {
    for (const runtime of this.combat.values()) {
      for (const shot of runtime.shots) {
        if (!shot.enemyHit) runtime.stats[shot.key].tms++;
      }
      const totalShots = weaponKeys.reduce((sum, key) => sum + runtime.stats[key].att, 0);
      for (const key of weaponKeys) {
        const potential = runtime.potential[key];
        runtime.stats[key].acc = potential > 0
          ? Math.min(100, runtime.stats[key].dmg / potential * 100)
          : 0;
        // USG = percentage of all weapon shots fired with this weapon.
        runtime.stats[key].usg = totalShots > 0
          ? runtime.stats[key].att / totalShots * 100
          : 0;
        runtime.stats[key].net = runtime.stats[key].dmg - runtime.received[key];
      }
    }
  }

  getGameState(filename?: string) {
    if (filename) this.reader['meta'].filename = filename;
    return this.reader.getGameState(filename);
  }

  getWeaponStats(cn: number): { stats: Record<string, WeaponStats>; totalPotentialDamage: number } {
    const runtime = this.getCombat(cn);
    return {
      stats: runtime.stats,
      totalPotentialDamage: weaponKeys.reduce((sum, key) => sum + runtime.potential[key], 0),
    };
  }

  getItemPickups(cn: number): Map<string, number> {
    return this.itemPickups.get(cn) || new Map();
  }

  getFlagEvents(cn: number) {
    return this.flagEvents.get(cn) || { scored: 0, returned: 0, stolen: 0 };
  }

  getAverageFlagHoldTime(cn: number): number {
    const stats = this.flagHoldStats.get(cn);
    if (!stats || stats.possessions === 0) return 0;
    return stats.totalMs / stats.possessions / 1000;
  }

  getSuicides(cn: number): number {
    return this.suicides.get(cn) || 0;
  }

  getTeleportUsage(cn: number): number {
    return this.teleportUsage.get(cn) || 0;
  }
}

function calculateMovementStats(positions: Position[]): {
  averageSpeed: number;
  totalDistance: number;
  totalTimeOnGround: number;
  jumpCount: number;
} {
  if (positions.length < 2) {
    return { averageSpeed: 0, totalDistance: 0, totalTimeOnGround: 0, jumpCount: 0 };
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
    totalDistance += distance;

    // Calculate time difference
    const dt = (curr.timestamp - prev.timestamp) / 1000; // convert to seconds
    totalTime += dt;

    // Check for jump (significant upward velocity)
    if (curr.vel[2] > 50 && prev.vel[2] <= 50) {
      jumpCount++;
    }

    // Estimate ground time (when vertical velocity is low)
    // Use a relative threshold based on the minimum z position in the demo
    if (Math.abs(curr.vel[2]) < 30) {
      groundTime += dt;
    }
  }

  const averageSpeed = totalTime > 0 ? totalDistance / totalTime : 0;

  return {
    averageSpeed,
    totalDistance,
    totalTimeOnGround: groundTime,
    jumpCount
  };
}

function calculateLifetime(spawnEvents: Spawn[], deathEvents: Died[], maxTs: number): number {
  if (spawnEvents.length === 0) return 0;

  const lifetimes: number[] = [];
  let lastSpawnTime = spawnEvents[0].timestamp;

  for (const death of deathEvents) {
    if (death.timestamp > lastSpawnTime) {
      lifetimes.push((death.timestamp - lastSpawnTime) / 1000);
      // Find next spawn
      const nextSpawn = spawnEvents.find(s => s.timestamp > death.timestamp);
      if (nextSpawn) {
        lastSpawnTime = nextSpawn.timestamp;
      }
    }
  }

  // Add final lifetime if still alive at end
  if (lastSpawnTime < maxTs) {
    lifetimes.push((maxTs - lastSpawnTime) / 1000);
  }

  if (lifetimes.length === 0) return 0;
  return lifetimes.reduce((a, b) => a + b, 0) / lifetimes.length;
}

function findMapChange(value: any): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  if (value.msg === 'N_MAPCHANGE') {
    const name = value.map ?? value.name;
    if (typeof name === 'string') return name;
  }
  if (Array.isArray(value.data)) {
    for (const child of value.data) {
      const found = findMapChange(child);
      if (found) return found;
    }
  }
  return undefined;
}

async function readMapNameFromJson(filePath: string): Promise<string | undefined> {
  const input = fs.createReadStream(filePath, { encoding: 'utf8' });
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      try {
        const found = findMapChange(JSON.parse(line));
        if (found) return found;
      } catch {
        // Let the real NDJSON parser report malformed input later.
      }
    }
  } finally {
    lines.close();
    input.destroy();
  }
  return undefined;
}


interface DemoPrepass {
  mapName?: string;
  inferredItems: Map<number, number>;
}

function closeTo(value: number, target: number, tolerance = 250): boolean {
  return Math.abs(value - target) <= tolerance;
}

/**
 * Infer Sauer's special item entity types from the server's own spawn timing.
 * server.cpp::spawntime(): GA=20s, YA=30s, boost=60s, Quad=70s.
 * GA's 20s can collide with health in a 2-player match, so we only infer GA
 * from its delayed initial spawn (delayspawn()), or from an already-known GA.
 */
async function prepassDemo(filePath: string): Promise<DemoPrepass> {
  const input = fs.createReadStream(filePath, { encoding: 'utf8' });
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  const inferredItems = new Map<number, number>();
  const lastPickup = new Map<number, number>();
  const sawPickup = new Set<number>();
  let mapName: string | undefined;

  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      let data: any;
      try { data = JSON.parse(line); }
      catch { continue; }

      if (!mapName) mapName = findMapChange(data);
      const timestamp = Number(data.timestamp ?? 0);

      // Seed exact item types from N_ITEMLIST when the parser exposes them.
      // This avoids relying on respawn-time inference for demos that already
      // contain the map entity/type pairs.
      if (data.msg === 'N_ITEMLIST') {
        const items = Array.isArray(data.data) ? data.data : (Array.isArray(data.ents) ? data.ents : []);
        for (const item of items) {
          if (Array.isArray(item)) {
            const [id, type] = item;
            if (typeof id === 'number' && typeof type === 'number') inferredItems.set(id, type);
          } else if (item && typeof item.id === 'number' && typeof item.type === 'number') {
            inferredItems.set(item.id, item.type);
          }
        }
      } else if (data.msg === 'N_ITEMACC') {
        const entid = data.entid ?? data.item;
        if (typeof entid === 'number' && data.cn !== undefined && data.cn >= 0) {
          lastPickup.set(entid, timestamp);
          sawPickup.add(entid);
        }
      } else if (data.msg === 'N_ITEMSPAWN') {
        const entid = data.entid ?? data.item;
        if (typeof entid !== 'number') continue;
        const pickupTs = lastPickup.get(entid);
        if (pickupTs !== undefined) {
          const delay = timestamp - pickupTs;
          if (closeTo(delay, 70000)) inferredItems.set(entid, 18);      // I_QUAD
          else if (closeTo(delay, 60000)) inferredItems.set(entid, 15); // I_BOOST
          else if (closeTo(delay, 30000)) inferredItems.set(entid, 17); // I_YELLOWARMOUR
          else if (closeTo(delay, 20000) && inferredItems.get(entid) === 16) inferredItems.set(entid, 16);
          lastPickup.delete(entid);
        } else if (!sawPickup.has(entid)) {
          // Powerful items are delayed at match start. Normal ammo/health are
          // already spawned, so an unsolicited 20/30/60/70s spawn identifies
          // the special entity before its first pickup.
          if (closeTo(timestamp, 70000, 750)) inferredItems.set(entid, 18);
          else if (closeTo(timestamp, 60000, 750)) inferredItems.set(entid, 15);
          else if (closeTo(timestamp, 30000, 750)) inferredItems.set(entid, 17);
          else if (closeTo(timestamp, 20000, 750)) inferredItems.set(entid, 16);
        }
      }
    }
  } finally {
    lines.close();
    input.destroy();
  }
  return { mapName, inferredItems };
}

async function processDemo(filePath: string): Promise<PlayerStats[]> {
  console.error(`  Reading file: ${filePath}`);

  // Demo playback resolves N_ITEMACC against the loaded map's entity table.
  // Do the same before replaying packets so Quad state is already correct for
  // N_SHOTFX potential-damage accounting and adddmg() weapon attribution.
  const prepass = await prepassDemo(filePath);
  const mapNameHint = prepass.mapName ?? await readMapNameFromJson(filePath);
  // Timing inference works from the demo alone. If the actual .ogz is present,
  // its entity table is authoritative and overwrites inferred values.
  const mapItems = new Map(prepass.inferredItems);
  if (mapNameHint) {
    const ogzPath = findOgzForMap(mapNameHint, filePath);
    if (ogzPath) {
      try {
        const exactItems = readOgzItemEntities(ogzPath);
        for (const [entid, type] of exactItems) mapItems.set(entid, type);
        console.error(`  Map entities: ${ogzPath} (${exactItems.size} item entities)`);
      } catch (error) {
        console.error(`  Warning: failed to read map entities from ${ogzPath}: ${error instanceof Error ? error.message : error}`);
      }
    } else if (mapItems.size > 0) {
      console.error(`  Item types inferred from Sauer respawn timings (${mapItems.size} special entities).`);
    } else {
      console.error(`  Warning: ${mapNameHint}.ogz not found and no special item types could be inferred.`);
    }
  }

  const reader = new EnhancedGameReader(mapItems);
  await pipeline(
    fs.createReadStream(filePath),
    ndjson.parse(),
    reader.getStreamConsumer(),
  );

  const gameState = reader.getGameState(filePath);
  const gameData = gameState.state;
  const meta = gameState.meta;
  const demoName = filePath.split('/').pop() || filePath;

  console.error(`  Map: ${meta.map}, Mode: ${meta.mode}, Players in data: ${gameData.size}`);

  const results: PlayerStats[] = [];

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
    const spawnEvents = gameEvents.filter(e => e.type === 'SPAWN') as Spawn[];
    const deathEvents = gameEvents.filter(e => e.type === 'DIED') as Died[];
    const avgLifetime = calculateLifetime(spawnEvents, deathEvents, meta.maxTs);

    // Get flag events for CTF modes
    const flagEvents = reader.getFlagEvents(cn);

    // Get item pickups
    const itemPickups = reader.getItemPickups(cn);

    // Calculate totals
    const totalHits = weaponKeys.reduce((sum: number, key) => sum + weaponStats[key].hit, 0);
    const totalTms = weaponKeys.reduce((sum: number, key) => sum + weaponStats[key].tms, 0);
    const totalDamage = weaponKeys.reduce((sum: number, key) => sum + weaponStats[key].dmg, 0);
    const totalNet = weaponKeys.reduce((sum: number, key) => sum + weaponStats[key].net, 0);
    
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

    let winLoss: string;
    if (fragTeamModes.has(meta.mode) || objectiveTeamModes.has(meta.mode)) {
      const currentTeam = cnData.teams.length ? cnData.teams[cnData.teams.length - 1] : '';
      const teamValues = new Map<string, number>();

      for (const [team, info] of gameState.meta.teams) {
        if (!team) continue;
        teamValues.set(team, objectiveTeamModes.has(meta.mode) ? info.score : info.frags);
      }

      // Fallback for demos where N_TEAMINFO/N_DIED did not populate team frags:
      // sum the final player frags by each player's current team.
      if (fragTeamModes.has(meta.mode) && (teamValues.size < 2 || [...teamValues.values()].every(v => v === 0))) {
        teamValues.clear();
        for (const data of gameState.state.values()) {
          const team = data.teams.length ? data.teams[data.teams.length - 1] : '';
          if (!team) continue;
          teamValues.set(team, (teamValues.get(team) || 0) + data.frags);
        }
      }

      if (currentTeam && teamValues.has(currentTeam) && teamValues.size > 0) {
        const bestTeamValue = Math.max(...teamValues.values());
        winLoss = teamValues.get(currentTeam)! >= bestTeamValue ? 'win' : 'loss';
      } else {
        // Malformed/old demo fallback: preserve the previous individual result.
        const maxFrags = Math.max(...Array.from(gameState.state.values()).map(data => data.frags));
        winLoss = cnData.frags >= maxFrags ? 'win' : 'loss';
      }
    } else {
      const maxFrags = Math.max(...Array.from(gameState.state.values()).map(data => data.frags));
      winLoss = cnData.frags >= maxFrags ? 'win' : 'loss';
    }

    const stats: PlayerStats = {
      demoName,
      gameMode: meta.mode,
      playerName,
      mapName: meta.map,
      winLoss,
      frags: cnData.frags,
      deaths,
      kd: roundTo2Decimals(deaths > 0 ? cnData.frags / deaths : cnData.frags),
      suicides,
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
      fi_att: roundTo2Decimals(weaponStats.fi.att > 0 ? weaponStats.fi.hit / weaponStats.fi.att * 100 : 0),
      sg_att: roundTo2Decimals(weaponStats.sg.att > 0 ? weaponStats.sg.hit / weaponStats.sg.att * 100 : 0),
      cg_att: roundTo2Decimals(weaponStats.cg.att > 0 ? weaponStats.cg.hit / weaponStats.cg.att * 100 : 0),
      rl_att: roundTo2Decimals(weaponStats.rl.att > 0 ? weaponStats.rl.hit / weaponStats.rl.att * 100 : 0),
      ri_att: roundTo2Decimals(weaponStats.ri.att > 0 ? weaponStats.ri.hit / weaponStats.ri.att * 100 : 0),
      gl_att: roundTo2Decimals(weaponStats.gl.att > 0 ? weaponStats.gl.hit / weaponStats.gl.att * 100 : 0),
      pi_att: roundTo2Decimals(weaponStats.pi.att > 0 ? weaponStats.pi.hit / weaponStats.pi.att * 100 : 0),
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
      totalJumpCount: movementStats.jumpCount,
      averageLifetime: roundTo2Decimals(avgLifetime),
      teleportUsage: reader.getTeleportUsage(cn),
      flagsScored: flagEvents.scored,
      flagsReturned: flagEvents.returned,
      flagsStolen: flagEvents.stolen,
      averageFlagHoldTime: roundTo2Decimals(reader.getAverageFlagHoldTime(cn)),
      totalItemsPickedUp,
      totalGreenArmoursPickedUp,
      totalYellowArmoursPickedUp,
      totalHealthBoostsPickedUp,
      totalQuadDamagesPickedUp,
    };

    results.push(stats);
  }

  return results;
}

async function processFolder(folderPath: string, outputPath: string) {
  if (!fs.existsSync(folderPath)) {
    console.error(`Error: Folder ${folderPath} does not exist`);
    process.exit(1);
  }

  const files = fs.readdirSync(folderPath);
  const jsonFiles = files.filter(f => f.endsWith('.json'));
  const dmoFiles = files.filter(f => f.endsWith('.dmo'));

  console.error(`Found ${jsonFiles.length} JSON files and ${dmoFiles.length} .dmo files in ${folderPath}`);

  if (jsonFiles.length === 0 && dmoFiles.length === 0) {
    console.error(`No JSON or .dmo files found in ${folderPath}`);
    process.exit(1);
  }

  // Convert .dmo files to JSON first
  const convertedFiles: string[] = [];
  if (dmoFiles.length > 0) {
    console.error(`Converting .dmo files to JSON using TypeScript parser...`);
    
    const { exec } = await import('node:child_process');
    
    for (const file of dmoFiles) {
      const dmoPath = `${folderPath}/${file}`;
      const jsonPath = `${folderPath}/${file}.json`;
      
      console.error(`  Converting ${file} to JSON...`);
      
      try {
        await new Promise<void>((resolve, reject) => {
          exec(`node src/dmo-parser-main/build/src/main.js "${dmoPath}" > "${jsonPath}"`, { cwd: process.cwd() }, (error) => {
            if (error) {
              console.error(`    Error converting ${file}: ${error.message}`);
              reject(error);
            } else {
              console.error(`    Successfully converted ${file}`);
              resolve();
            }
          });
        });
        convertedFiles.push(jsonPath);
      } catch (e) {
        console.error(`  Failed to convert ${file}, skipping...`);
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
    } catch (e) {
      console.error(`Error processing ${fileName}:`, e);
    }

    // Clean up temporary JSON files
    if (filePath.endsWith('.dmo.json')) {
      try {
        fs.unlinkSync(filePath);
      } catch (e) {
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
