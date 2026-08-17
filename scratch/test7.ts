import { LavaXDecompiler } from '../src/decompiler';
import fs from 'fs';

const bin = fs.readFileSync('tests/fixtures/official_lav/3.lav');

class DebugDecompiler extends LavaXDecompiler {
  decompile(lav: Uint8Array): string {
    const asm = this.disassemble(lav);
    const lines = asm.split('\n');
    let in025a = false;
    const instrumentedLines = lines.map(line => {
      if (line.includes('L_025a:')) in025a = true;
      if (line.includes('L_073c:')) in025a = false;
      if (in025a && line.includes('WriteBlock')) {
        return line + '\n  DEBUG_WRITEBLOCK';
      }
      return line;
    });
    // This is getting complicated. I should just monkeypatch emit or something.
  }
}

// Just copy the pass 2 loop for WriteBlock and see what args it uses
