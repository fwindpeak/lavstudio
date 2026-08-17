import fs from 'fs';
import { LavaXDecompiler } from '../src/decompiler';
const bin = fs.readFileSync('tests/fixtures/official_lav/3.lav');
const d = new LavaXDecompiler();
const asm = d.disassemble(new Uint8Array(bin));
fs.writeFileSync('scratch/out3.asm', asm);
