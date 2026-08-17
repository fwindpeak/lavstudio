import fs from 'fs';

const origAsm = fs.readFileSync('scratch/boshi_orig.asm', 'utf-8');
const lines = origAsm.split('\n');

let start = -1;
for (let i = 0; i < lines.length; i++) {
  if (lines[i].includes('L_3aad')) { start = i; break; }
}

if (start >= 0) {
  for (let k = start; k < start + 60; k++) {
    console.log(`${k}: ${lines[k]}`);
  }
}
