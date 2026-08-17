import fs from 'fs';
import { LavaXDecompiler } from '../src/decompiler';
import { LavaXCompiler } from '../src/compiler';
import { LavaXAssembler } from '../src/compiler/LavaXAssembler';

const orig = fs.readFileSync('examples/xpw.lav');
const dec = new LavaXDecompiler();
const cSrc = dec.decompile(new Uint8Array(orig));
console.log(`Decompiled C source lines: ${cSrc.split('\n').length}`);

const comp = new LavaXCompiler();
comp.compile(cSrc);
const asm = (comp as any).asm;
console.log(`Compiler generated assembly lines: ${asm.length}`);

const asmbler = new LavaXAssembler();
const recompiled = asmbler.assemble(asm);
console.log(`Recompiled binary size: ${recompiled.length} bytes (orig: ${orig.length} bytes)`);
