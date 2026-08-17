import fs from 'fs';
import { LavaXDecompiler } from '../src/decompiler';
const bin = fs.readFileSync('examples/xpw.lav');
const decompiler = new LavaXDecompiler();
decompiler.decompile(new Uint8Array(bin), { getOpcodes: true });
console.log("Decompiled block at 14074:", (decompiler as any).blocks.get(14074));
