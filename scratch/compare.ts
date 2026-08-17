import fs from 'fs';
import { LavaXCompiler } from '../src/compiler';
import { LavaXAssembler } from '../src/compiler/LavaXAssembler';
import { LavaXDecompiler } from '../src/decompiler';

const bin = fs.readFileSync('tests/fixtures/official_lav/3.lav');
const d = new LavaXDecompiler();
const c = new LavaXCompiler();
const a = new LavaXAssembler();

const source = d.decompile(new Uint8Array(bin));
const asm = c.compile(source);
const newBin = a.assemble(asm);

let firstDiff = -1;
for (let i = 0; i < Math.max(bin.length, newBin.length); i++) {
  if (bin[i] !== newBin[i]) {
    firstDiff = i;
    break;
  }
}
if (firstDiff === -1) {
    console.log("IDENTICAL!");
} else {
    console.log("DIFF at", firstDiff, "orig:", bin[firstDiff], "new:", newBin[firstDiff]);
}
