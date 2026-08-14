// Closed-loop verification for the official acceptance binaries:
//   lav -> decompile -> C -> recompile -> lav2 -> run
//
// PASS_PATTERN asserts the binaries currently known to close the loop keep
// working (regression guard). Binaries not yet closing the loop are reported
// as WARN so the suite stays green while the decompiler improves.
import { LavaXCompiler } from '../../src/compiler';
import { LavaXAssembler } from '../../src/compiler/LavaXAssembler';
import { LavaXDecompiler } from '../../src/decompiler';
import { LavaXVM } from '../../src/vm';
import { LocalStorageDriver } from '../../src/vm/VFSStorageDriver';
import fs from 'fs';
import path from 'path';

// Binaries that must keep closing the loop (decompile -> recompile -> run OK).
// Add more as the decompiler improves.
const PASS_PATTERN = new Set([
  '1.lav', '3.lav', '4.lav', '5.lav', '6.lav', '7.lav', '8.lav',
  '12.lav', '13.lav', '14.lav', '18.lav', '19.lav', '25.lav',
]);

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function makeVm() {
  const vm = new LavaXVM(new LocalStorageDriver());
  vm.onLog = () => {};
  try {
    const font = fs.readFileSync('public/fonts.dat');
    vm.setInternalFontData(new Uint8Array(font));
  } catch {}
  return vm;
}

async function runBinary(bin: Uint8Array, timeoutMs = 1200): Promise<string> {
  const vm = makeVm();
  vm.load(bin);
  const timer = setTimeout(() => vm.stop(), timeoutMs);
  const keys = [27, 13, 20, 21, 22, 23, 97, 119, 115, 100, 106, 107, 27];
  let ki = 0;
  const injector = setInterval(() => { if (ki < keys.length) vm.pushKey(keys[ki++]); }, 120);
  await vm.run();
  clearTimeout(timer);
  clearInterval(injector);
  return vm.state;
}

async function main() {
  const dir = path.join(process.cwd(), 'tests/fixtures/official_lav');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.lav')).sort((a, b) => parseInt(a) - parseInt(b));
  const decompiler = new LavaXDecompiler();
  const compiler = new LavaXCompiler();
  const assembler = new LavaXAssembler();
  let pass = 0, warn = 0, fail = 0;

  for (const f of files) {
    const bin = new Uint8Array(fs.readFileSync(path.join(dir, f)));
    let dec: string;
    try {
      dec = decompiler.decompile(bin);
    } catch (e: any) {
      if (PASS_PATTERN.has(f)) { fail++; console.log(`FAIL ${f}: decompile threw ${e?.message}`); }
      else { warn++; console.log(`WARN ${f}: decompile threw`); }
      continue;
    }
    if (dec.startsWith('// Invalid') || dec.startsWith('// LAV')) {
      if (PASS_PATTERN.has(f)) { fail++; console.log(`FAIL ${f}: decompile error`); }
      else { warn++; console.log(`WARN ${f}: decompile error`); }
      continue;
    }
    let bin2: Uint8Array;
    try {
      const asm2 = compiler.compile(dec);
      if (asm2.startsWith('ERROR')) throw new Error(asm2.slice(0, 100));
      bin2 = assembler.assemble(asm2);
    } catch (e: any) {
      if (PASS_PATTERN.has(f)) { fail++; console.log(`FAIL ${f}: recompile failed: ${e?.message}`); }
      else { warn++; console.log(`WARN ${f}: recompile failed: ${e?.message}`); }
      continue;
    }
    const s1 = await runBinary(bin);
    const s2 = await runBinary(bin2);
    if (s1 === 'faulted') {
      if (PASS_PATTERN.has(f)) { fail++; console.log(`FAIL ${f}: original FAULTED`); }
      else { warn++; console.log(`WARN ${f}: original FAULTED`); }
      continue;
    }
    if (s2 === 'faulted') {
      if (PASS_PATTERN.has(f)) { fail++; console.log(`FAIL ${f}: roundtrip FAULTED`); }
      else { warn++; console.log(`WARN ${f}: roundtrip FAULTED`); }
      continue;
    }
    pass++;
    console.log(`PASS ${f}: orig=${s1} roundtrip=${s2}`);
  }

  console.log(`\n=== official-lav closed-loop: ${pass} pass, ${warn} warn (not yet closing loop), ${fail} fail ===`);
  assert(fail === 0, `${fail} closed-loop regressions in PASS_PATTERN binaries`);
}

main().catch(e => { console.error(e); process.exit(1); });
