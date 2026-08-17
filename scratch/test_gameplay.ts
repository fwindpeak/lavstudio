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
    { time: 6000, key: 20 },  // In game: Move Up
    { time: 7000, key: 21 },  // Move Down
    { time: 8000, key: 22 },  // Move Left
    { time: 9000, key: 23 },  // Move Right
    { time: 10000, key: 122 }, // 'z'
    { time: 11000, key: 120 }, // 'x'
    { time: 12000, key: 13 },  // Enter
  ];
  let keyIdx = 0;

  vm.setState('running');
  const syscalls: string[] = [];
  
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
    
    const pc = (vm as any).pc;
    const opcode = (vm as any).fd[pc];
    const opName = Op[opcode] || SystemOp[opcode] || `0x${opcode?.toString(16)}`;
    
    if (['WriteBlock', 'Block', 'Box', 'TextOut', 'Inkey', 'CheckKey', 'ClearScreen', 'Refresh'].includes(opName)) {
      const sp = (vm as any).sp;
      const stk = (vm as any).stk;
      let argsStr = "";
      if (opName === 'WriteBlock') {
        argsStr = `x=${stk[sp-6]} y=${stk[sp-5]} w=${stk[sp-4]} h=${stk[sp-3]} mode=${stk[sp-2]} buf=${stk[sp-1]}`;
      } else if (opName === 'TextOut') {
        argsStr = `x=${stk[sp-4]} y=${stk[sp-3]} str=${stk[sp-2]} mode=${stk[sp-1]}`;
      } else if (opName === 'CheckKey') {
        argsStr = `key=${stk[sp-1]}`;
      }
      syscalls.push(`${fakeTime}: ${opName} ${argsStr}`);
    }
    
    (vm as any).stepSync();
    if (vm.getState() === 'stopped' || vm.getState() === 'faulted') {
      syscalls.push(`${fakeTime}: VM ${vm.getState()}`);
      break;
    }
  }
  
  fs.writeFileSync(`scratch/play_${name}.txt`, syscalls.join('\n'));
  fs.writeFileSync(`scratch/play_vram_${name}.bin`, Buffer.from(vm.memory.subarray(0, 1600)));
  console.log(`${name}: total logged ${syscalls.length}, final state: ${vm.getState()}`);
}

async function main() {
  const origBin = fs.readFileSync('examples/xpw.lav');
  const newBin = fs.readFileSync('scratch/xpw_new.lav');
  
  fakeTime = 0;
  await runGame(new Uint8Array(origBin), 'orig');
  fakeTime = 0;
  await runGame(new Uint8Array(newBin), 'new');
  
  const v1 = fs.readFileSync('scratch/play_vram_orig.bin');
  const v2 = fs.readFileSync('scratch/play_vram_new.bin');
  let vDiff = 0;
  for (let i = 0; i < 1600; i++) {
    if (v1[i] !== v2[i]) vDiff++;
  }
  console.log(`VRAM diffs: ${vDiff} / 1600`);
}
main().catch(console.error);
