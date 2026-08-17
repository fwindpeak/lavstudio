import fs from 'fs';
import { LavaXCompiler } from '../src/compiler';

const cCode = fs.readFileSync('scratch/xpw.c', 'utf-8');
const lines = cCode.split('\n');

// Let's inspect some loops and conditions in func_172f (lines 203 to 350)
const snippet = lines.slice(263, 298).join('\n');
console.log("=== C Snippet (Nested loops initializing map) ===");
console.log(snippet);

const comp = new LavaXCompiler();
comp.compile(`
char g_2b86[1020];
char g_2f82[1020];
char g_33ab[126];
char g_3429[133];
char g_34dd, g_34de, g_34da, g_34d6, g_34d8, g_34db, g_34e1, g_34e2, g_34e3, g_34e4, g_34e5, g_34e6, g_34e7, g_34e8;
char g_3518;
void test() {
  char l_9[102];
  char l_111[102];
${snippet}
}
`);
console.log("\n=== Generated Assembly for snippet ===");
const asm = (comp as any).asm;
console.log(`Total generated instructions: ${asm.length}`);
console.log(asm.slice(0, 40).join('\n'));
console.log("...\n" + asm.slice(-20).join('\n'));

