import fs from 'fs';
import { LavaXCompiler } from '../src/compiler';
import { LavaXAssembler } from '../src/compiler/LavaXAssembler';
import { LavaXDecompiler } from '../src/decompiler';
import { LavaXVM } from '../src/vm';
import { LocalStorageDriver } from '../src/vm/VFSStorageDriver';

async function runDeterministic(bin: Uint8Array, name: string) {
  const vfs = new LocalStorageDriver();
  const vm = new LavaXVM(vfs as any);
  try {
    const font = fs.readFileSync('public/fonts.dat');
    vm.setInternalFontData(new Uint8Array(font));
  } catch {}
  vm.load(bin);
  
  const keys = [27, 13, 20, 21, 22, 23];
  let ki = 0;
  let steps = 0;
  
  while (steps < 200) {
    if (steps % 10 === 0 && ki < keys.length) {
      vm.pushKey(keys[ki++]);
    }
    const state = vm.run(1000); // 1000 instructions per step
    steps++;
    if (state === 'stopped' || state === 'faulted') break;
  }
  
  return {
    state: vm.getState(),
    vram: Buffer.from(vm.memory.subarray(0, 1600)).toString('hex'),
  };
}

async function main() {
  const bin = fs.readFileSync('tests/fixtures/official_lav/3.lav');
  const newBin = fs.readFileSync('scratch/newBin.lav');
  
  const s1 = await runDeterministic(new Uint8Array(bin), 'ORIG');
  const s2 = await runDeterministic(new Uint8Array(newBin), 'NEW');
  
  const v1 = Buffer.from(s1.vram, 'hex');
  const v2 = Buffer.from(s2.vram, 'hex');
  
  let diffs = 0;
  for (let i = 0; i < v1.length; i++) {
    if (v1[i] !== v2[i]) {
      console.log(`VRAM DIFF at index ${i}: orig=${v1[i]} new=${v2[i]}`);
      diffs++;
      if (diffs > 10) break;
    }
  }
  if (diffs === 0) console.log("VRAM EXACTLY MATCHES!");
}
main();
