import { LavaXDecompiler } from '../src/decompiler';
import fs from 'fs';

const bin = fs.readFileSync('tests/fixtures/official_lav/3.lav');

class DebugDecompiler extends LavaXDecompiler {
  protected handleOp(op: string, args: string[], stack: string[], emit: (s: string) => void, func: any, iSP: boolean, resolveAddr: any, helpers: any) {
    let captured = "";
    const myEmit = (s: string) => {
      if (s.includes('WriteBlock')) {
        console.log("Emitted WriteBlock:", s);
      }
      emit(s);
    };
    super.handleOp(op, args, stack, myEmit, func, iSP, resolveAddr, helpers);
  }
}

const d = new DebugDecompiler();
d.decompile(new Uint8Array(bin));
