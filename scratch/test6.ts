import { LavaXDecompiler } from '../src/decompiler';
import fs from 'fs';

const bin = fs.readFileSync('tests/fixtures/official_lav/3.lav');
const d = new LavaXDecompiler();
const asm = d.disassemble(new Uint8Array(bin));

const lines = asm.split('\n').filter(l => l.trim() !== '');
const lineIdx = lines.findIndex(l => l.includes('L_0314:'));
console.log(lines.slice(lineIdx, lineIdx + 10));

// Wait, I just want to see the exact C code output for func_025a.
const c = d.decompile(new Uint8Array(bin));
console.log(c.split('void func_025a() {')[1].split('}')[0]);
