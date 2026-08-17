import fs from 'fs';
import { LavaXVM } from '../src/vm';
import { LocalStorageDriver } from '../src/vm/VFSStorageDriver';

let fakeTime = 0;
Date.now = () => fakeTime;

async function runBoshi(bin: Uint8Array, name: string) {
  const vfs = new LocalStorageDriver();
  const vm = new LavaXVM(vfs as any);
  vm.load(bin);
  try {
    const font = fs.readFileSync('public/fonts.dat');
    vm.setInternalFontData(new Uint8Array(font));
  } catch {}

  // Key sequence: Enter through title/intro, then arrow keys
  const keyEvents = [
    { time: 100, key: 13 },   // Title: Enter
    { time: 500, key: 13 },   // Next screen / dialogue
    { time: 1000, key: 13 },
    { time: 2000, key: 13 },
    { time: 3000, key: 13 },
    { time: 5000, key: 23 },  // Move Up
    { time: 6000, key: 23 },
    { time: 7000, key: 22 },  // Move Down
    { time: 8000, key: 20 },  // Move Left
    { time: 9000, key: 21 },  // Move Right
  ];
  let keyIdx = 0;

  vm.setState('running');
  const trace: string[] = [];
  
  for (let i = 0; i < 200000; i++) {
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
    
    const pc = vm.pc;
    const op = vm.memory[pc];
    if (i < 5000 && (op === 0x48 || op === 0x49 || op === 0x51 || op === 0x52 || op === 0x53)) {
      // Trace key checks / input / writes
      trace.push(`step ${i}: pc=${pc} op=0x${op.toString(16)} sp=${vm.sp}`);
    }

    (vm as any).stepSync();
    if (vm.getState() === 'stopped' || vm.getState() === 'faulted') {
      console.log(`${name} VM stopped at step ${i}, state: ${vm.getState()}`);
      break;
    }
  }
  
  fs.writeFileSync(`scratch/boshi_vram_${name}.bin`, Buffer.from(vm.memory.subarray(0, 1600)));
  fs.writeFileSync(`scratch/boshi_trace_${name}.txt`, trace.join('\n'));
  console.log(`${name}: finished at time ${fakeTime}, final state: ${vm.getState()}`);
}

async function main() {
  const origBin = fs.readFileSync('examples/boshi.lav');
  const newBin = fs.readFileSync('scratch/boshi_new.lav');
  
  fakeTime = 0;
  await runBoshi(new Uint8Array(origBin), 'orig');
  fakeTime = 0;
  await runBoshi(new Uint8Array(newBin), 'new');
  
  const v1 = fs.readFileSync('scratch/boshi_vram_orig.bin');
  const v2 = fs.readFileSync('scratch/boshi_vram_new.bin');
  let vDiff = 0;
  for (let i = 0; i < 1600; i++) {
    if (v1[i] !== v2[i]) vDiff++;
  }
  console.log(`Boshi VRAM diffs: ${vDiff} / 1600`);
}
main().catch(console.error);
