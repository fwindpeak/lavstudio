import fs from 'fs';

const origAsm = fs.readFileSync('scratch/xpw_orig.asm', 'utf-8');
const newAsm = fs.readFileSync('scratch/xpw_new.asm', 'utf-8');

// Check what C code func_1467 decompiles to
const xpwC = fs.readFileSync('scratch/xpw.c', 'utf-8');

// Find func_1467 
const funcMatch = xpwC.match(/int func_1467\([^)]*\)\s*\{[\s\S]*?\n\}\n/);
if (funcMatch) {
  console.log("=== C code for func_1467 ===");
  console.log(funcMatch[0]);
}

// Find func_2537
const func2537 = xpwC.match(/void func_2537\([^)]*\)\s*\{[\s\S]*?\n\}\n/);
if (func2537) {
  console.log("\n=== C code for func_2537 ===");
  console.log(func2537[0].substring(0, 500));
}

// Find func_2d30
const func2d30 = xpwC.match(/(int|void) func_2d30\([^)]*\)\s*\{[\s\S]*?\n\}\n/);
if (func2d30) {
  console.log("\n=== C code for func_2d30 (first 500 chars) ===");
  console.log(func2d30[0].substring(0, 500));
}
