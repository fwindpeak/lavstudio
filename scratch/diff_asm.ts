import fs from 'fs';
import { LavaXCompiler } from '../src/compiler';
import { LavaXAssembler } from '../src/compiler/LavaXAssembler';
import { LavaXDecompiler } from '../src/decompiler';

const bin = fs.readFileSync('tests/fixtures/official_lav/3.lav');
const d = new LavaXDecompiler();
const c = new LavaXCompiler();
const a = new LavaXAssembler();

const asmOrig = d.disassemble(new Uint8Array(bin));
fs.writeFileSync('scratch/asm_orig.txt', asmOrig);

const source = d.decompile(new Uint8Array(bin));
const asmNewStr = c.compile(source);
const newBin = a.assemble(asmNewStr);
const asmNew = d.disassemble(new Uint8Array(newBin));
fs.writeFileSync('scratch/asm_new.txt', asmNew);
