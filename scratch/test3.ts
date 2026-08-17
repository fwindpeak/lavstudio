import { LavaXCompiler } from '../src/compiler';
import { LavaXAssembler } from '../src/compiler/LavaXAssembler';
import { LavaXDecompiler } from '../src/decompiler';
import { LavParser } from '../src/compiler/LavParser';
import fs from 'fs';

const bin = fs.readFileSync('tests/fixtures/official_lav/3.lav');

const decompiler = new LavaXDecompiler();
const compiler = new LavaXCompiler();
const assembler = new LavaXAssembler();

const originalAsm = decompiler.disassemble(new Uint8Array(bin));
fs.writeFileSync('scratch/orig3.asm', originalAsm);

const dec = decompiler.decompile(new Uint8Array(bin));
fs.writeFileSync('scratch/3.c', dec);

const asm2 = compiler.compile(dec);
fs.writeFileSync('scratch/new3.asm', asm2);

console.log("Done");
