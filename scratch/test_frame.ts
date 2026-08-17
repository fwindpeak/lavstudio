import fs from 'fs';

const origAsm = fs.readFileSync('scratch/xpw_orig.asm', 'utf-8');
const lines = origAsm.split('\n');

// Find exact function body for L_1467
let inFunc = false;
let funcLines: string[] = [];
for (const line of lines) {
  const t = line.trim();
  if (t === 'L_1467:') { inFunc = true; funcLines = []; continue; }
  if (inFunc) {
    // Stop at next function label (not a branch label)
    if (/^L_[0-9a-f]+:$/.test(t)) {
      const nextLine = lines[lines.indexOf(line) + 1]?.trim();
      if (nextLine && nextLine.startsWith('FUNC ')) {
        break;
      }
    }
    funcLines.push(t);
    if (t === 'RET' && funcLines.length > 5) break;
  }
}

// Now find accesses involving LEA_ABS 13 or LD_L_B 15
console.log("=== func_1467 full asm ===");
funcLines.forEach(l => console.log(l));
