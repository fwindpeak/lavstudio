import { LavaXCompiler } from '../src/compiler';

const c1 = new LavaXCompiler();
c1.compile(`
char g_33ab[126];
void main() {
  *(&g_33ab + 1) = 5;
}
`);
console.log("=== *(&g_33ab + 1) ===");
console.log((c1 as any).asm.join('\n'));

const c2 = new LavaXCompiler();
c2.compile(`
char g_33ab[126];
void main() {
  *(g_33ab + 1) = 5;
}
`);
console.log("\n=== *(g_33ab + 1) ===");
console.log((c2 as any).asm.join('\n'));
