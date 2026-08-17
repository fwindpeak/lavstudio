import fs from 'fs';
import { LavaXCompiler } from '../src/compiler';
import { LavaXAssembler } from '../src/compiler/LavaXAssembler';
import { LavaXDecompiler } from '../src/decompiler';

async function main() {
  console.log("Reading boshi.lav...");
  const bin = fs.readFileSync('examples/boshi.lav');
  const d = new LavaXDecompiler();
  const c = new LavaXCompiler();
  const a = new LavaXAssembler();
  
  console.log("Decompiling...");
  const source = d.decompile(new Uint8Array(bin));
  fs.writeFileSync('scratch/boshi.c', source);
  
  console.log("Compiling...");
  const asmNewStr = c.compile(source);
  fs.writeFileSync('scratch/boshi_new.asm', asmNewStr);
  
  console.log("Assembling...");
  const newBin = a.assemble(asmNewStr);
  fs.writeFileSync('scratch/boshi_new.lav', new Uint8Array(newBin));
  
  console.log("Disassembling original...");
  const origAsm = d.disassemble(new Uint8Array(bin));
  fs.writeFileSync('scratch/boshi_orig.asm', origAsm);
  
  console.log(`Original size: ${bin.length} bytes, Recompiled size: ${newBin.length} bytes`);
  console.log("Done.");
}

main().catch(console.error);
