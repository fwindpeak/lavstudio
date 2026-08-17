import fs from 'fs';
import { LavaXVM } from '../src/vm';
import { LocalStorageDriver } from '../src/vm/VFSStorageDriver';
import { Op, SystemOp } from '../src/types';

let fakeTime = 0;
Date.now = () => fakeTime;

async function runVM(bin: Uint8Array, name: string) {
  const vfs = new LocalStorageDriver();
  const vm = new LavaXVM(vfs as any);
  vm.load(bin);
  try {
    const font = fs.readFileSync('public/fonts.dat');
    vm.setInternalFontData(new Uint8Array(font));
  } catch {}

  // Key sequence:
  // Initial menu: Press Enter (13) to start game
  // Level select: Press Enter (13) to enter level 1
  const keySchedule = [
    { step: 1000, key: 13 },
    { step: 5000, key: 13 },
    { step: 15000, key: 13 },
    { step: 25000, key: 13 },
  ];
  let keyIdx = 0;

  vm.setState('running');
  const log: string[] = [];
  
  for (let i = 0; i < 60000; i++) {
    fakeTime += 1;
    
    if (keyIdx < keySchedule.length && i === keySchedule[keyIdx].step) {
      vm.pushKey(keySchedule[keyIdx].key);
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
    
    // Log important syscalls
    if (opName === 'WriteBlock' || opName === 'ClearScreen' || opName === 'Refresh' || opName === 'TextOut' || opName === 'Block' || opName === 'Box' || opName === 'fread' || opName === 'fwrite' || opName === 'fopen') {
      log.push(`Step ${i}: PC=${pc} ${opName} SP=${(vm as any).sp} args: top=${(vm as any).stk[(vm as any).sp-1]}`);
    }
    
    (vm as any).stepSync();
    if (vm.getState() === 'stopped' || vm.getState() === 'faulted') {
      log.push(`VM ${vm.getState()} at step ${i}`);
      break;
    }
  }
  
  fs.writeFileSync(`scratch/game_log_${name}.txt`, log.join('\n'));
  // Also dump VRAM as ASCII/hex
  fs.writeFileSync(`scratch/vram_${name}.bin`, Buffer.from(vm.memory.subarray(0, 1600)));
  console.log(`Finished ${name}, log length: ${log.length}`);
}

async function main() {
  const origBin = fs.readFileSync('examples/xpw.lav');
  const newBin = fs.readFileSync('scratch/xpw_new.lav');
  
  fakeTime = 0;
  await runVM(new Uint8Array(origBin), 'orig');
  fakeTime = 0;
  await runVM(new Uint8Array(newBin), 'new');
  
  // Compare VRAM
  const v1 = fs.readFileSync('scratch/vram_orig.bin');
  const v2 = fs.readFileSync('scratch/vram_new.bin');
  let vDiff = 0;
  for (let i = 0; i < 1600; i++) {
    if (v1[i] !== v2[i]) vDiff++;
  }
  console.log(`VRAM byte differences: ${vDiff} / 1600`);
}

main().catch(console.error);
