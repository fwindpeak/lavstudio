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
import { VRAM_OFFSET, TEXT_OFFSET } from '../../src/types';
import fs from 'fs';
import path from 'path';

// Binaries that must keep closing the loop (decompile -> recompile -> run OK).
// Add more as the decompiler improves.
const PASS_PATTERN = new Set([
  '1.lav', '3.lav', '4.lav', '5.lav', '6.lav', '7.lav', '8.lav',
  '12.lav', '13.lav', '14.lav', '18.lav', '19.lav', '22.lav', '25.lav',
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

export async function runBinary(bin: Uint8Array, timeoutMs = 500): Promise<{ state: string; vram: string; text: string }> {
  const vm = makeVm();
  vm.load(bin);
  const keys = [27, 13, 20, 21, 22, 23];
  let ki = 0;
  let steps = 0;
  
  while (steps < 200) {
    if (steps % 10 === 0 && ki < keys.length) {
      vm.pushKey(keys[ki++]);
    }
    const state = vm.run(1000);
    steps++;
    if (state === 'stopped' || state === 'faulted') break;
  }
  
  return {
    state: vm.state,
    vram: JSON.stringify(Array.from(vm.memory.subarray(VRAM_OFFSET, VRAM_OFFSET + 1600))),
    text: JSON.stringify(Array.from(vm.memory.subarray(TEXT_OFFSET, TEXT_OFFSET + 512))),
  };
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
    if (s1.state === 'faulted') {
      if (PASS_PATTERN.has(f)) { fail++; console.log(`FAIL ${f}: original FAULTED`); }
      else { warn++; console.log(`WARN ${f}: original FAULTED`); }
      continue;
    }
    if (s2.state === 'faulted') {
      if (PASS_PATTERN.has(f)) { fail++; console.log(`FAIL ${f}: roundtrip FAULTED`); }
      else { warn++; console.log(`WARN ${f}: roundtrip FAULTED`); }
      continue;
    }
    // Byte-exact screen comparison: VRAM (1600B) and TEXT (512B) must match
    // between the official binary and the decompiled→recompiled binary. A
    // state-only comparison hides silent divergence (e.g. a skipped branch).
    const vramMatch = s1.vram === s2.vram;
    const textMatch = s1.text === s2.text;
    if (!vramMatch || !textMatch) {
      if (PASS_PATTERN.has(f)) {
        fail++;
        console.log(`FAIL ${f}: byte-exact mismatch vram=${vramMatch ? 'ok' : 'DIFF'} text=${textMatch ? 'ok' : 'DIFF'} orig=${s1.state} rt=${s2.state}`);
      } else {
        warn++;
        console.log(`WARN ${f}: byte-exact mismatch vram=${vramMatch ? 'ok' : 'DIFF'} text=${textMatch ? 'ok' : 'DIFF'} orig=${s1.state} rt=${s2.state}`);
      }
      continue;
    }
    pass++;
    console.log(`PASS ${f}: orig=${s1.state} roundtrip=${s2.state} vram/text byte-exact`);
  }

  console.log(`\n=== official-lav closed-loop: ${pass} pass, ${warn} warn (not yet closing loop), ${fail} fail ===`);
  assert(fail === 0, `${fail} closed-loop regressions in PASS_PATTERN binaries`);
  process.exit(0);
}

main().catch(e => { console.error(e); process.exit(1); });
