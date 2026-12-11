import path from 'node:path';
import { open } from 'node:fs/promises';
import zlib from 'node:zlib';
import { parseDemo } from './parser.js';
async function main() {
    try {
        const filePath = process.argv[2];
        let filehandle;
        try {
            filehandle = await open(path.normalize(filePath), 'r');
            const compressedBuff = await filehandle.readFile();
            const buff = zlib.gunzipSync(compressedBuff);
            parseDemo(buff);
        }
        finally {
            await filehandle?.close();
        }
    }
    catch (e) {
        console.error(e);
        process.exit(-1);
    }
    process.exit(0);
}
main();
//# sourceMappingURL=main.js.map