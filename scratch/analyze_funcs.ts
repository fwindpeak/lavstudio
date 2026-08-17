import fs from 'fs';

const origAsm = fs.readFileSync('scratch/xpw_orig.asm', 'utf-8');
const newAsm = fs.readFileSync('scratch/xpw_new.asm', 'utf-8');

function countFuncSizes(asm: string) {
  const lines = asm.split('\n');
  const map = new Map<string, number>();
  let curFunc = "INIT/GLOBAL";
  let count = 0;
  for (const line of lines) {
    const t = line.trim();
    if (t.endsWith(':') && !t.startsWith('L_') && !t.includes(' ')) {
      map.set(curFunc, count);
      curFunc = t.slice(0, -1);
      count = 0;
    } else if (t.startsWith('FUNC ')) {
      // function start
    }
    count++;
  }
  map.set(curFunc, count);
  return map;
}

const s1 = countFuncSizes(origAsm);
const s2 = countFuncSizes(newAsm);

console.log("=== Function Line Count Comparison ===");
console.log("Function".padEnd(20), "Original".padStart(10), "Recompiled".padStart(12), "Delta".padStart(8));
console.log("-".repeat(52));

for (const [f, c2] of s2) {
  // Try to find matching orig func
  let origName = f;
  if (f.startsWith('func_')) origName = `L_${f.substring(5)}`;
  if (f === 'main') origName = 'L_36fa';
  const c1 = s1.get(origName) || 0;
  console.log(f.padEnd(20), String(c1).padStart(10), String(c2).padStart(12), (c2 - c1 > 0 ? `+${c2 - c1}` : String(c2 - c1)).padStart(8));
}
