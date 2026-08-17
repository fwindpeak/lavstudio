import fs from 'fs';
import { LavaXDecompiler } from '../src/decompiler';
import { LavaXCompiler } from '../src/compiler';
import { LavaXAssembler } from '../src/compiler/LavaXAssembler';

const bin = fs.readFileSync('examples/xpw.lav');

// Let's count label jump references in xpw_orig.asm
const origAsm = fs.readFileSync('scratch/xpw_orig.asm', 'utf-8');
const lines = origAsm.split('\n');
const labelRefs = new Map<string, number>();

for (const line of lines) {
  const t = line.trim();
  const parts = t.split(/\s+/);
  const op = parts[0];
  if ((op === 'JZ' || op === 'JNZ' || op === 'JMP' || op === 'CALL') && parts[1]) {
    const target = parts[1];
    labelRefs.set(target, (labelRefs.get(target) || 0) + 1);
  }
}

console.log("Total unique jump targets:", labelRefs.size);
let singleUse = 0;
let multiUse = 0;
for (const [lbl, count] of labelRefs) {
  if (count === 1) singleUse++;
  else multiUse++;
}
console.log(`Single-use labels: ${singleUse}, Multi-use labels: ${multiUse}`);

