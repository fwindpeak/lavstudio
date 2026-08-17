import fs from 'fs';
import { LavaXDecompiler } from '../src/decompiler';

const bin = fs.readFileSync('tests/fixtures/official_lav/28.lav');
const dec = new LavaXDecompiler();
const src = dec.decompile(new Uint8Array(bin));
const lines = src.split('\n');
for (let i = 3200; i < 3215; i++) {
  if (lines[i]) console.log(`${i+1}: ${lines[i]}`);
}
