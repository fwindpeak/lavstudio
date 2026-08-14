// Closed-loop regression: for/while/do-while/break/continue must survive
// source -> lav -> decompile -> C -> recompile -> lav2 -> run, compare output.
import { LavaXCompiler } from '../../src/compiler';
import { LavaXAssembler } from '../../src/compiler/LavaXAssembler';
import { LavaXDecompiler } from '../../src/decompiler';
import { LavaXVM } from '../../src/vm';
import { LocalStorageDriver } from '../../src/vm/VFSStorageDriver';
import { TEXT_OFFSET } from '../../src/types';
import iconv from 'iconv-lite';

const PROGRAMS: Array<{ name: string; src: string }> = [
  {
    name: 'for_break_continue',
    src: `
void main() {
  int i, sum;
  sum = 0;
  for (i = 0; i < 10; i++) {
    if (i == 2) continue;
    if (i == 7) break;
    sum = sum + i;
  }
  printf("SUM:%d\\n", sum);
  getchar();
}`,
  },
  {
    name: 'while_loop',
    src: `
void main() {
  int i;
  i = 0;
  while (i < 5) {
    printf("%d", i);
    i++;
  }
  printf("\\n");
  getchar();
}`,
  },
  {
    name: 'do_while',
    src: `
void main() {
  int i;
  i = 0;
  do {
    i++;
  } while (i < 4);
  printf("I:%d\\n", i);
  getchar();
}`,
  },
  {
    name: 'nested_loops',
    src: `
void main() {
  int i, j, count;
  count = 0;
  for (i = 0; i < 3; i++) {
    for (j = 0; j < 3; j++) {
      if (j == 1) continue;
      count++;
    }
  }
  printf("N:%d\\n", count);
  getchar();
}`,
  },
  {
    name: 'loop_with_printf',
    src: `
void main() {
  int i;
  for (i = 1; i <= 3; i++) {
    printf("Row %d\\n", i);
  }
  getchar();
}`,
  },
];

async function runBin(bin: Uint8Array, keys: number[]): Promise<string> {
  const vm = new LavaXVM(new LocalStorageDriver());
  vm.onLog = () => {};
  vm.load(bin);
  const timer = setTimeout(() => vm.stop(), 2000);
  let ki = 0;
  const injector = setInterval(() => { if (ki < keys.length) vm.pushKey(keys[ki++]); }, 100);
  await vm.run();
  clearTimeout(timer);
  clearInterval(injector);
  const bytes = vm.memory.subarray(TEXT_OFFSET, TEXT_OFFSET + 256);
  return iconv.decode(Buffer.from(bytes), 'gbk').replace(/\u0000/g, '.');
}

async function main() {
  const c = new LavaXCompiler();
  const a = new LavaXAssembler();
  const d = new LavaXDecompiler();
  let pass = 0, fail = 0;
  for (const p of PROGRAMS) {
    const asm = c.compile(p.src);
    if (asm.startsWith('ERROR')) { fail++; console.log(`FAIL ${p.name}: compile error ${asm.slice(0,80)}`); continue; }
    const bin = a.assemble(asm);
    const dec = d.decompile(bin);
    const asm2 = c.compile(dec);
    if (asm2.startsWith('ERROR')) {
      fail++; console.log(`FAIL ${p.name}: recompile error: ${asm2.slice(0,120)}`);
      console.log('--- decompiled (first 40 lines) ---');
      dec.split('\n').slice(0, 40).forEach(l => console.log(' ', l));
      continue;
    }
    const bin2 = a.assemble(asm2);
    const keys = [27];
    const out1 = await runBin(bin, keys);
    const out2 = await runBin(bin2, keys);
    if (out1 === out2) {
      pass++;
      console.log(`PASS ${p.name}: output identical (${JSON.stringify(out1.slice(0, 40))})`);
    } else {
      fail++;
      console.log(`FAIL ${p.name}: output differs orig=${JSON.stringify(out1)} roundtrip=${JSON.stringify(out2)}`);
      console.log('--- decompiled ---');
      dec.split('\n').slice(0, 30).forEach(l => console.log(' ', l));
    }
  }
  console.log(`\n=== loop closed-loop: ${pass}/${pass + fail} ===`);
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
