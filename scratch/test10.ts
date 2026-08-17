import { LavaXDecompiler } from '../src/decompiler';
import fs from 'fs';

const bin = fs.readFileSync('tests/fixtures/official_lav/3.lav');

class DebugDecompiler extends LavaXDecompiler {
  protected handleOp(op: string, args: string[], stack: string[], emit: (s: string) => void, func: any, iSP: boolean, resolveAddr: any, helpers: any) {
    if (op === 'WriteBlock') {
      const copy = [...stack];
      console.log("WriteBlock top of stack:", copy);
      // Wait, we need to intercept resolveAddr
      const myResolveAddr = (v: string) => {
         const ret = resolveAddr(v);
         if (v === "-8" || ret === "l_65528") {
             console.log(`resolveAddr("${v}") returned "${ret}"`);
         }
         return ret;
      };
      super.handleOp(op, args, stack, emit, func, iSP, myResolveAddr, helpers);
      return;
    }
    super.handleOp(op, args, stack, emit, func, iSP, resolveAddr, helpers);
  }
}

const d = new DebugDecompiler();
d.decompile(new Uint8Array(bin));
