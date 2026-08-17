import fs from 'fs';
import { LavaXVM } from '../src/vm';
import { LocalStorageDriver } from '../src/vm/VFSStorageDriver';

let fakeTime = 0;
Date.now = () => fakeTime;

async function runAndGetMem(bin: Uint8Array, totalSteps: number) {
  const vfs = new LocalStorageDriver();
  const vm = new LavaXVM(vfs as any);
  vm.load(bin);
  try {
    const font = fs.readFileSync('public/fonts.dat');
    vm.setInternalFontData(new Uint8Array(font));
  } catch {}

  const keys = [13, 20, 13, 21, 13, 22, 13, 23, 13, 13, 13];
  let ki = 0;
  
  vm.setState('running');
  for (let i = 0; i < totalSteps; i++) {
    fakeTime += 1;
    if (i % 5000 === 0 && ki < keys.length) {
      vm.pushKey(keys[ki++]);
    }
    
    if (vm.getState() === 'waiting' && fakeTime >= vm.delayUntil) {
       vm.setState('running');
       if ((vm as any).resolveKeySignal) {
         (vm as any).resolveKeySignal();
         (vm as any).resolveKeySignal = null;
       }
    }
    
    if (vm.getState() === 'idle' && (vm as any).currentKeyDown) {
       vm.setState('running');
       if ((vm as any).resolveKeySignal) {
         (vm as any).resolveKeySignal();
         (vm as any).resolveKeySignal = null;
       }
    }
    
    (vm as any).stepSync();
    if (vm.getState() === 'stopped' || vm.getState() === 'faulted') break;
  }
  return new Uint8Array(vm.memory);
}

async function main() {
  const origBin = fs.readFileSync('examples/xpw.lav');
  const newBin = fs.readFileSync('scratch/xpw_new.lav');
  
  fakeTime = 0;
  const m1 = await runAndGetMem(new Uint8Array(origBin), 100000);
  fakeTime = 0;
  const m2 = await runAndGetMem(new Uint8Array(newBin), 100000);
  
  let memDiff = false;
  for (let i = 8192; i < 16128; i++) {
    if (m1[i] !== m2[i]) {
      console.log(`Global diff at ${i.toString(16)}: orig=${m1[i]} new=${m2[i]}`);
      memDiff = true;
    }
  }
  if (!memDiff) console.log("Globals match!");
  
  let vramDiff = false;
  for (let i = 0; i < 1600; i++) {
    if (m1[i] !== m2[i]) {
      console.log(`VRAM diff at ${i}: orig=${m1[i]} new=${m2[i]}`);
      vramDiff = true;
      break;
    }
  }
  if (!vramDiff) console.log("VRAM match!");
}
main().catch(console.error);
