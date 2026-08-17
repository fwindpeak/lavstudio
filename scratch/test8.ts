import { LavaXDecompiler } from '../src/decompiler';
import { SYSCALL_MAP } from '../src/vm/SyscallMetadata';
import fs from 'fs';

const bin = fs.readFileSync('tests/fixtures/official_lav/3.lav');

class DebugDecompiler extends LavaXDecompiler {
  protected handleOp(op: string, args: string[], stack: string[], emit: (s: string) => void, func: any, iSP: boolean, resolveAddr: any, helpers: any) {
    if (op === 'WriteBlock') {
        console.log("WriteBlock stack before pop:", [...stack]);
    }
    super.handleOp(op, args, stack, emit, func, iSP, resolveAddr, helpers);
  }
}

const d = new DebugDecompiler();
d.decompile(new Uint8Array(bin));
