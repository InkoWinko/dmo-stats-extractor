import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
const ENTITY_SIZE = 24;
const ITEM_FIRST = 8;
const ITEM_LAST = 18;
function fixedEntityType(type, version) {
    let t = type;
    if (version <= 10 && t >= 7)
        t++;
    if (version <= 12 && t >= 8)
        t++;
    if (version <= 14 && t >= 2 && t <= 16)
        t = t === 16 ? 2 : t + 1;
    if (version <= 20 && t >= 4)
        t++;
    if (version <= 21 && t >= 5)
        t++;
    if (version <= 22 && t >= 6)
        t++;
    if (version <= 23 && t >= 7)
        t++;
    return t;
}
function ensure(buf, offset, bytes, what) {
    if (offset < 0 || offset + bytes > buf.length)
        throw new Error(`Malformed .ogz while reading ${what}`);
}
/**
 * Read only Sauerbraten's persistent map entity table from an .ogz.
 * This mirrors engine/worldio.cpp::loadents(): map variable data and header
 * extensions are skipped, then each 24-byte persistent entity is read in its
 * original entity-index order. That index is exactly what N_ITEMACC carries.
 */
export function readOgzItemEntities(filePath) {
    const compressed = fs.readFileSync(filePath);
    const buf = zlib.gunzipSync(compressed);
    ensure(buf, 0, 28, 'OCTA header');
    if (buf.toString('ascii', 0, 4) !== 'OCTA')
        throw new Error(`${filePath} is not a Sauerbraten OCTA map`);
    const version = buf.readInt32LE(4);
    const headerSize = buf.readInt32LE(8);
    const numents = buf.readInt32LE(16);
    if (headerSize < 28 || numents < 0)
        throw new Error(`Malformed OCTA header in ${filePath}`);
    let numvars = 0;
    if (version > 28) {
        ensure(buf, 32, 4, 'map variable count');
        numvars = buf.readInt32LE(32);
    }
    let off = headerSize;
    for (let i = 0; i < numvars; i++) {
        ensure(buf, off, 3, 'map variable');
        const type = buf.readUInt8(off);
        off += 1;
        const nameLen = buf.readUInt16LE(off);
        off += 2;
        ensure(buf, off, nameLen, 'map variable name');
        off += nameLen;
        if (type === 0 || type === 1) {
            ensure(buf, off, 4, 'numeric map variable');
            off += 4;
        }
        else if (type === 2) {
            ensure(buf, off, 2, 'string map variable length');
            const stringLen = buf.readUInt16LE(off);
            off += 2;
            ensure(buf, off, stringLen, 'string map variable');
            off += stringLen;
        }
        else {
            throw new Error(`Unsupported map variable type ${type} in ${filePath}`);
        }
    }
    if (version >= 16) {
        ensure(buf, off, 1, 'game identifier');
        const gameLen = buf.readUInt8(off);
        off += 1;
        ensure(buf, off, gameLen + 1, 'game identifier');
        off += gameLen + 1;
        ensure(buf, off, 4, 'entity extra-info header');
        const entityExtraSize = buf.readUInt16LE(off);
        off += 2;
        const extraSize = buf.readUInt16LE(off);
        off += 2;
        ensure(buf, off, extraSize, 'game extra data');
        off += extraSize;
        ensure(buf, off, 2, 'texture MRU count');
        const mru = buf.readUInt16LE(off);
        off += 2;
        ensure(buf, off, mru * 2, 'texture MRU');
        off += mru * 2;
        const result = new Map();
        for (let i = 0; i < numents; i++) {
            ensure(buf, off, ENTITY_SIZE, `entity ${i}`);
            const type = fixedEntityType(buf.readUInt8(off + 22), version);
            if (type >= ITEM_FIRST && type <= ITEM_LAST)
                result.set(i, type);
            off += ENTITY_SIZE;
            if (entityExtraSize > 0) {
                ensure(buf, off, entityExtraSize, `entity ${i} extra data`);
                off += entityExtraSize;
            }
        }
        return result;
    }
    // Versions 14-15 have the newer MRU list but no game identifier/eif;
    // versions below 14 use the fixed 256-byte legacy MRU block.
    if (version < 14) {
        ensure(buf, off, 256, 'legacy texture MRU');
        off += 256;
    }
    else {
        ensure(buf, off, 2, 'texture MRU count');
        const mru = buf.readUInt16LE(off);
        off += 2;
        ensure(buf, off, mru * 2, 'texture MRU');
        off += mru * 2;
    }
    const result = new Map();
    for (let i = 0; i < numents; i++) {
        ensure(buf, off, ENTITY_SIZE, `entity ${i}`);
        const type = fixedEntityType(buf.readUInt8(off + 22), version);
        if (type >= ITEM_FIRST && type <= ITEM_LAST)
            result.set(i, type);
        off += ENTITY_SIZE;
    }
    return result;
}
function candidateRoots(inputPath) {
    const home = os.homedir();
    const inputDir = path.dirname(path.resolve(inputPath));
    const cwd = process.cwd();
    const envRoots = [process.env.SAUERBRATEN_HOME, process.env.SAUERBRATEN_PATH].filter((v) => !!v);
    return [
        inputDir,
        cwd,
        ...envRoots,
        path.join(home, '.sauerbraten'),
        path.join(home, 'sauerbraten'),
        path.join(home, 'Sauerbraten'),
        path.join(home, '.local', 'share', 'sauerbraten'),
        '/usr/share/games/sauerbraten',
        '/usr/share/sauerbraten',
        '/opt/sauerbraten',
    ];
}
/** Locate a map without changing the required `npm run stats demos stats.jsonl` CLI. */
export function findOgzForMap(mapName, inputPath) {
    const clean = mapName.replace(/\\/g, '/').replace(/^\/+/, '');
    const names = clean.endsWith('.ogz') ? [clean] : [`${clean}.ogz`];
    for (const root of candidateRoots(inputPath)) {
        for (const name of names) {
            const candidates = [
                path.join(root, name),
                path.join(root, 'base', name),
                path.join(root, 'packages', name),
                path.join(root, 'packages', 'base', name),
                path.join(root, 'maps', name),
            ];
            for (const candidate of candidates)
                if (fs.existsSync(candidate) && fs.statSync(candidate).isFile())
                    return candidate;
        }
    }
    return undefined;
}
//# sourceMappingURL=map-entities.js.map