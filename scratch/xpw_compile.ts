import fs from 'fs';
import { LavaXCompiler } from '../src/compiler';
import { LavaXAssembler } from '../src/compiler/LavaXAssembler';
import { LavaXDecompiler } from '../src/decompiler';

async function main() {
  console.log("Reading xpw.lav...");
  const bin = fs.readFileSync('examples/xpw.lav');
  const d = new LavaXDecompiler();
  const c = new LavaXCompiler();
  const a = new LavaXAssembler();
  
  console.log("Decompiling...");
  const source = d.decompile(new Uint8Array(bin));
  fs.writeFileSync('scratch/xpw.c', source);
  
  console.log("Compiling...");
  const asmNewStr = c.compile(source);
  fs.writeFileSync('scratch/xpw_new.asm', asmNewStr);
  
  console.log("Assembling...");
  const newBin = a.assemble(asmNewStr);
  fs.writeFileSync('scratch/xpw_new.lav', new Uint8Array(newBin));
  
  console.log("Disassembling original...");
  const d2 = new LavaXDecompiler();
  const origAsm = d2.disassemble(new Uint8Array(bin));
  fs.writeFileSync('scratch/xpw_orig.asm', origAsm);
  
  console.log("Done.");
}

main().catch(console.error);
