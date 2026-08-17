import fs from 'fs';

const origAsm = fs.readFileSync('scratch/xpw_orig.asm', 'utf-8');
const lines = origAsm.split('\n');

const funcs: { name: string, start: number, end: number, lines: number }[] = [];
let curName = "INIT";
let curStart = 0;

for (let i = 0; i < lines.length; i++) {
  const line = lines[i].trim();
  if (line.startsWith('FUNC ')) {
    const prevLabel = lines[i-1]?.trim() || "";
    funcs.push({ name: curName, start: curStart, end: i - 2, lines: (i - 2) - curStart + 1 });
    curName = prevLabel.replace(':', '');
    curStart = i - 1;
  }
}
funcs.push({ name: curName, start: curStart, end: lines.length - 1, lines: lines.length - curStart });

console.log("Original Assembly Function Breakdown:");
for (const f of funcs) {
  console.log(`${f.name.padEnd(15)}: lines ${f.start}..${f.end} (${f.lines} lines)`);
}
