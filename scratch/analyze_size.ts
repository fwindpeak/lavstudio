import fs from 'fs';
import { LavParser } from '../src/vst/LavParser';

const orig = fs.readFileSync('examples/xpw.lav');
const recompiled = fs.readFileSync('scratch/xpw_new.lav');

console.log(`Original size:   ${orig.length} bytes`);
console.log(`Recompiled size: ${recompiled.length} bytes`);
console.log(`Difference:      +${recompiled.length - orig.length} bytes (+${((recompiled.length - orig.length)/orig.length*100).toFixed(1)}%)`);

const pOrig = LavParser.parse(new Uint8Array(orig));
const pNew = LavParser.parse(new Uint8Array(recompiled));

console.log(`Original instructions:   ${pOrig.instructions.length}`);
console.log(`Recompiled instructions: ${pNew.instructions.length}`);

// Count opcode frequencies
const countOps = (insts: any[]) => {
  const map = new Map<string, number>();
  for (const inst of insts) {
    map.set(inst.mnemonic, (map.get(inst.mnemonic) || 0) + 1);
  }
  return map;
};

const op1 = countOps(pOrig.instructions);
const op2 = countOps(pNew.instructions);

const allKeys = Array.from(new Set([...op1.keys(), ...op2.keys()])).sort();
console.log("\n=== Opcode Frequency Comparison (showing top differences) ===");
console.log("Opcode".padEnd(15), "Original".padStart(10), "Recompiled".padStart(12), "Delta".padStart(8));
console.log("-".repeat(47));

const diffs: { op: string, c1: number, c2: number, delta: number }[] = [];
for (const op of allKeys) {
  const c1 = op1.get(op) || 0;
  const c2 = op2.get(op) || 0;
  const delta = c2 - c1;
  diffs.push({ op, c1, c2, delta });
}

diffs.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

for (const d of diffs.slice(0, 20)) {
  console.log(d.op.padEnd(15), String(d.c1).padStart(10), String(d.c2).padStart(12), (d.delta > 0 ? `+${d.delta}` : String(d.delta)).padStart(8));
}

