import fs from 'fs';
import { LavaXVM } from '../src/vm';
import { LocalStorageDriver } from '../src/vm/VFSStorageDriver';
import { Op, SystemOp } from '../src/types';

let fakeTime = 0;
Date.now = () => fakeTime;

async function runGame(bin: Uint8Array, name: string) {
  const vfs = new LocalStorageDriver();
  const vm = new LavaXVM(vfs as any);
  vm.load(bin);
  try {
    const font = fs.readFileSync('public/fonts.dat');
    vm.setInternalFontData(new Uint8Array(font));
  } catch {}

  const keyEvents = [
    { time: 100, key: 13 },   // Title menu: Enter
    { time: 3000, key: 13 },  // Level select: Enter
    { time: 6000, key: 23 },  // Move Up
    { time: 7000, key: 23 },
    { time: 8000, key: 23 },
    { time: 9000, key: 122 }, // 'z'
    { time: 10000, key: 22 }, // Move Down
    { time: 11000, key: 22 },
    { time: 12000, key: 120 }, // 'x'
    { time: 13000, key: 20 },  // Move Left
    { time: 14000, key: 21 },  // Move Right
    { time: 15000, key: 23 },
    { time: 16000, key: 13 },
  ];
  let keyIdx = 0;

  vm.setState('running');
  const syscalls: string[] = [];
  
  for (let i = 0; i < 500000; i++) {
    fakeTime += 1;
    
    if (keyIdx < keyEvents.length && fakeTime >= keyEvents[keyIdx].time) {
      vm.pushKey(keyEvents[keyIdx].key);
      keyIdx++;
    }
    
    if (vm.getState() === 'waiting' && fakeTime >= vm.delayUntil) {
       vm.setState('running');
       if ((vm as any).resolveKeySignal) { (vm as any).resolveKeySignal(); (vm as any).resolveKeySignal = null; }
    }
    if (vm.getState() === 'idle' && (vm as any).currentKeyDown) {
       vm.setState('running');
       if ((vm as any).resolveKeySignal) { (vm as any).resolveKeySignal(); (vm as any).resolveKeySignal = null; }
    }
    
    (vm as any).stepSync();
    if (vm.getState() === 'stopped' || vm.getState() === 'faulted') {
      console.log(`${name} VM stopped at step ${i}, state: ${vm.getState()}`);
      break;
    }
  }
  
  fs.writeFileSync(`scratch/deep_vram_${name}.bin`, Buffer.from(vm.memory.subarray(0, 1600)));
  console.log(`${name}: finished at time ${fakeTime}, final state: ${vm.getState()}`);
}

async function main() {
  const origBin = fs.readFileSync('examples/xpw.lav');
  const newBin = fs.readFileSync('scratch/xpw_new.lav');
  
  fakeTime = 0;
  await runGame(new Uint8Array(origBin), 'orig');
  fakeTime = 0;
  await runGame(new Uint8Array(newBin), 'new');
  
  const v1 = fs.readFileSync('scratch/deep_vram_orig.bin');
  const v2 = fs.readFileSync('scratch/deep_vram_new.bin');
  let vDiff = 0;
  for (let i = 0; i < 1600; i++) {
    if (v1[i] !== v2[i]) vDiff++;
  }
  console.log(`Deep Play VRAM diffs: ${vDiff} / 1600`);
}
main().catch(console.error);
