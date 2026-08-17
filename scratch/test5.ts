import { LavaXDecompiler } from '../src/decompiler';
import fs from 'fs';

const decompiler = new LavaXDecompiler();
const asm = `
L_070e:
  FUNC 0 0
  PUSH_B 0
  PUSH_W -8
  PUSH_B 160
  PUSH_B 80
  PUSH_B 1
  LEA_OFT 8226
  WriteBlock
  RET
`;
const c = decompiler.decompile(asm);
console.log(c);
