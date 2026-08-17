import fs from 'fs';

const origAsm = fs.readFileSync('scratch/xpw_orig.asm', 'utf-8');
const lines = origAsm.split('\n');

// Find WriteBlock in func_172f (lines 387 to 1892)
for (let i = 387; i < 1892; i++) {
  const line = lines[i].trim();
  if (line === 'WriteBlock') {
    console.log(`Line ${i}: WriteBlock`);
    // Print 10 lines before
    for (let k = Math.max(0, i - 12); k <= i; k++) {
      console.log(`  ${k}: ${lines[k].trim()}`);
    }
  }
}
