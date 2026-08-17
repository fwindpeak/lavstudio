import { LavaXCompiler } from '../src/compiler';
const compiler = new LavaXCompiler();
compiler.compile(`
void main() {
  char l_107[102];
  int idx;
  *(&l_107 + idx) = 0;
}
`);
console.log((compiler as any).asm.join('\n'));
