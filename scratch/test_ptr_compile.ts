import { LavaXCompiler } from '../src/compiler';

// Test 3 FIXED: memset with LOCAL buffer, not global
const c3 = new LavaXCompiler();
c3.compile(`
void func() {
  char l_5[102];
  char l_107[102];
  memset(&l_5, 204, 0);
}
`);
console.log("=== Test 3: memset LOCAL ===");
console.log((c3 as any).asm.filter((l: string) => !l.startsWith('SPACE') && !l.startsWith('JMP ')).join('\n'));

// Test: fread with LOCAL buffer
const c4 = new LavaXCompiler();
c4.compile(`
int g_3506;
void func() {
  char l_5[102];
  char l_107[102];
  fread(&l_5, 1, 102, g_3506);
}
`);
console.log("\n=== Test 4: fread LOCAL ===");
console.log((c4 as any).asm.filter((l: string) => !l.startsWith('SPACE') && !l.startsWith('JMP ')).join('\n'));

// Test: sprintf with &local char var
const c5 = new LavaXCompiler();
c5.compile(`
int g_34ed;
void func() {
  char l_13;
  sprintf(&l_13, "%c", g_34ed);
}
`);
console.log("\n=== Test 5: sprintf &local char ===");
console.log((c5 as any).asm.filter((l: string) => !l.startsWith('SPACE') && !l.startsWith('JMP ')).join('\n'));

// What the original asm should look like for memset(&l_5, 204, 0):
console.log("\n=== EXPECTED for memset(&l_5, 204, 0): ===");
console.log("LEA_ABS 5");
console.log("PUSH_B 204 (or 0xCC)");
console.log("PUSH_B 0");
console.log("memset");
