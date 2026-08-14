
import {
  GLOBAL_RAM_START,
  HANDLE_BASE_EBP,
  HANDLE_TYPE_BYTE,
  HANDLE_TYPE_DWORD,
  HANDLE_TYPE_WORD,
  Op,
} from './types';
import {
  formatPushString,
  isJumpMnemonic,
  isUnsignedWordMnemonic,
  LAV_HEADER_SIZE,
  OperandType,
  type LavInstructionNode,
} from './lav/format';
import { LavParser } from './vst/LavParser';
import { SYSCALL_MAP, SYSCALL_OP_MAP } from './vm/SyscallMetadata';

// Instructions that consume the top-of-stack value (used to detect non-void return usage)
const VALUE_CONSUMER_OPS = new Set([
  'ADD','SUB','MUL','DIV','MOD','AND','OR','XOR','SHL','SHR',
  'EQ','NEQ','LT','GT','LE','GE','L_AND','L_OR',
  'STORE','SWAP','NEG','NOT','L_NOT',
  'INC_PRE','DEC_PRE','INC_POS','DEC_POS','DUP',
]);

export class LavaXDecompiler {
  private labelToAddr = new Map<string, number>();
  private addrToLine = new Map<number, number>();

  disassemble(lav: Uint8Array): string {
    try {
      const program = LavParser.parse(lav);
      if (program.header.version !== 0x12) {
        return `// Invalid LAV version: 0x${program.header.version.toString(16).toUpperCase()}, expected 0x12`;
      }

      const lines: string[] = [];
      const jumpTargets = new Set<number>();
      let currentStrMask = program.header.strMask;

      for (const instruction of program.instructions) {
        if (instruction.mnemonic === 'MASK' && typeof instruction.operand === 'number') {
          currentStrMask = instruction.operand;
        }
        if (isJumpMnemonic(instruction.mnemonic) && typeof instruction.operand === 'number') {
          jumpTargets.add(instruction.operand - LAV_HEADER_SIZE);
        }
      }

      currentStrMask = program.header.strMask;
      for (const instruction of program.instructions) {
        const relativeOffset = instruction.offset - LAV_HEADER_SIZE;
        if (jumpTargets.has(relativeOffset)) {
          lines.push(`L_${relativeOffset.toString(16).padStart(4, '0')}:`);
        }
        lines.push(this.formatInstruction(instruction, currentStrMask));
        if (instruction.mnemonic === 'MASK' && typeof instruction.operand === 'number') {
          currentStrMask = instruction.operand;
        }
      }

      return lines.join('\n');
    } catch (error: any) {
      return `// ${error.message}`;
    }
  }

  private formatInstruction(instruction: LavInstructionNode, currentStrMask: number): string {
    if (instruction.mnemonic === 'DB') {
      return `  DB 0x${instruction.opcode.toString(16).padStart(2, '0')}`;
    }

    let line = `  ${instruction.mnemonic}`;
    switch (instruction.operandType) {
      case OperandType.NONE:
        return line;
      case OperandType.U8:
        return `${line} ${instruction.operand as number}`;
      case OperandType.I16:
      case OperandType.U16: {
        const value = instruction.operand as number;
        return `${line} ${instruction.operandType === OperandType.U16 || isUnsignedWordMnemonic(instruction.mnemonic) ? (value & 0xffff) : value}`;
      }
      case OperandType.U24: {
        const target = (instruction.operand as number) - LAV_HEADER_SIZE;
        return `${line} L_${target.toString(16).padStart(4, '0')}`;
      }
      case OperandType.I32:
        return `${line} ${instruction.operand as number}`;
      case OperandType.STRING_Z:
        return `${line} "${formatPushString(instruction.operand as Uint8Array, currentStrMask)}"`;
      case OperandType.INIT: {
        const operand = instruction.operand as any;
        return `${line} ${operand.targetAddr} ${operand.dataLength} ${Array.from(operand.data).join(' ')}`.trimEnd();
      }
      case OperandType.FUNC_META: {
        const operand = instruction.operand as any;
        return `${line} ${operand.frameSize} ${operand.argCount}`;
      }
    }
  }

  decompile(lav: Uint8Array): string {
    const asm = this.disassemble(lav);
    if (asm.startsWith("//")) return asm;
    const lines = asm.split('\n');
    const addrToName = new Map<number, string>();
    const globals = new Map<number, { size: number, data?: number[] }>();
    this.labelToAddr.clear();
    this.addrToLine.clear();

    lines.forEach((l, idx) => {
      const t = l.trim();
      if (t.endsWith(':')) {
          const label = t.slice(0, -1);
          const addr = parseInt(label.substring(2), 16);
          this.labelToAddr.set(label, addr);
          this.addrToLine.set(addr, idx);
      }
    });

    lines.forEach(line => {
      const t = line.trim();
      if (t.startsWith('JMP') && !Array.from(addrToName.values()).includes('main')) {
        const lbl = t.split(' ')[1];
        if (this.labelToAddr.has(lbl)) addrToName.set(this.labelToAddr.get(lbl)!, 'main');
      } else if (t.startsWith('CALL')) {
        const label = t.split(' ')[1];
        if (this.labelToAddr.has(label)) {
            const addr = this.labelToAddr.get(label)!;
            if (!addrToName.has(addr)) addrToName.set(addr, `func_${label.substring(2)}`);
        }
      } else if (/^LD_G_[BWD]\s/.test(t) || /^LEA_G_[BWD]\s/.test(t)) {
          // Direct global address load (LD_G_O_*/LEA_G_O_* are offset-indexed
          // accesses whose base is on the stack — the numeric operand is an
          // array offset, NOT a global address).
          const addr = parseInt(t.split(' ')[1]);
          // Infer the variable width from the access kind: B=1, W=2, D=4.
          // Byte accesses (`LD_G_B 0x34e2`) mean a `char` — misdeclaring them as
          // `int` (4 bytes) shifts every later global's address on recompile.
          const width = /_B$/.test(t) ? 1 : (/_W$/.test(t) ? 2 : 4);
          const existing = globals.get(addr);
          if (existing) {
            if (existing.size > width) existing.size = width;
          } else {
            globals.set(addr, { size: width });
          }
      } else if (t.startsWith('INIT')) {
          const parts = t.split(/\s+/);
          const addr = parseInt(parts[1]);
          const len = parseInt(parts[2]);
          globals.set(addr, { size: len, data: parts.slice(3).map(x => parseInt(x)) });
      }
    });

    // Pass 1.5: Aggressive Global Discovery
    lines.forEach(line => {
        const t = line.trim();
        const parts = t.split(/\s+/), op = parts[0], args = parts.slice(1);
        if (op === 'PUSH_D' || op === 'PUSH_W') {
            const val = parseInt(args[0]);
        // Strip handle type bits (0x10000/0x20000/0x40000) and the EBP flag
        // (0x800000) before treating the value as an address — otherwise a
        // BYTE-typed handle like 0x134da is mistaken for absolute address
        // 0x134da instead of global 0x34da.
        const hasHandleBits = !!(val & (HANDLE_BASE_EBP | HANDLE_TYPE_BYTE | HANDLE_TYPE_WORD | HANDLE_TYPE_DWORD));
        const addr = hasHandleBits ? (val & 0xFFFF) : (val >= GLOBAL_RAM_START ? val : (val & 0xFFFF));
        // Skip addresses that fall inside a known INIT array — they are array
        // offsets (e.g. a WriteBlock data pointer), not independent globals.
        const insideArray = Array.from(globals.entries()).some(([start, info]) =>
          info.data && addr >= start && addr < start + info.size);
        if (addr >= GLOBAL_RAM_START && addr < 0x20000 && !globals.has(addr) && !insideArray) globals.set(addr, { size: 4 });
        }
    });

    let bodySrc = "";

    const fAddrs = Array.from(addrToName.keys()).sort((a, b) => a - b);
    const functionInfo = new Map<number, { name: string, params: number, returnsValue: boolean }>();
    fAddrs.forEach((addr, idx) => {
      const sLine = this.addrToLine.get(addr)!;
      const eLine = (idx + 1 < fAddrs.length) ? this.addrToLine.get(fAddrs[idx + 1])! - 1 : lines.length - 1;
      const fl = lines.slice(sLine, eLine + 1).find(l => l.trim().startsWith('FUNC'));
      const params = fl ? parseInt(fl.trim().split(/\s+/)[2]) : 0;
      functionInfo.set(addr, { name: addrToName.get(addr)!, params, returnsValue: false });
    });
    lines.forEach((line, idx) => {
      const t = line.trim();
      if (!t.startsWith('CALL ')) return;
      const label = t.split(/\s+/)[1];
      const calleeAddr = this.labelToAddr.get(label);
      if (calleeAddr === undefined || !functionInfo.has(calleeAddr)) return;
      const nextOp = idx + 1 < lines.length ? lines[idx + 1].trim().split(/\s+/)[0] : '';
      const nextNextOp = idx + 2 < lines.length ? lines[idx + 2].trim().split(/\s+/)[0] : '';
      const consumesReturn =
        (nextOp === 'POP' && (nextNextOp === 'JZ' || nextNextOp === 'JNZ')) ||
        nextOp === 'RET' ||
        nextOp === 'JZ' ||
        nextOp === 'JNZ' ||
        VALUE_CONSUMER_OPS.has(nextOp) ||
        nextOp.startsWith('LEA_') ||
        nextOp.startsWith('LD_IND') ||
        nextOp.startsWith('LD_G_O_') ||
        nextOp.startsWith('LD_L_O_');
      if (consumesReturn) functionInfo.get(calleeAddr)!.returnsValue = true;
    });

    let current: { name: string, locals: Map<number, { size: number, isArray: boolean, data?: string[] }>, params: number, returnsValue: boolean } | null = null;
    let stack: string[] = [];

    const typedHandle = (kind: 'char' | 'int' | 'long', expr: string) => `__lavptr_${kind}__(${expr})`;

    const parseTypedHandle = (expr: string | undefined): { kind: 'char' | 'int' | 'long', expr: string } | null => {
      if (!expr) return null;
      const match = expr.match(/^__lavptr_(char|int|long)__\((.*)\)$/);
      if (!match) return null;
      return { kind: match[1] as 'char' | 'int' | 'long', expr: match[2] };
    };

    const stripOuterParens = (expr: string) => {
      let value = expr.trim();
      while (value.startsWith('(') && value.endsWith(')')) {
        // Never unwrap an assignment expression: `(g = 0)` inside an address
        // like `*(&x + (g = 0))` becomes invalid C `*(&x + g = 0)` if stripped.
        if (/(^|[^=<>!])=(?!=[^=])/.test(value) && !/^[-\d\s|]+$/.test(value)) break;
        let depth = 0;
        let balanced = true;
        for (let i = 0; i < value.length; i++) {
          const ch = value[i];
          if (ch === '(') depth++;
          else if (ch === ')') depth--;
          if (depth === 0 && i < value.length - 1) {
            balanced = false;
            break;
          }
        }
        if (!balanced) break;
        value = value.slice(1, -1).trim();
      }
      return value;
    };

    const simplifyHandleBits = (expr: string) => {
      let value = expr.trim();
      const handleBits = new Set([
        HANDLE_TYPE_BYTE.toString(),
        HANDLE_TYPE_WORD.toString(),
        HANDLE_TYPE_DWORD.toString(),
        HANDLE_BASE_EBP.toString(),
      ]);
      while (true) {
        const stripped = stripOuterParens(value);
        const match = stripped.match(/^(.*)\|\s*(-?\d+)$/);
        if (!match) return stripped;
        const rhs = match[2].trim();
        if (!handleBits.has(rhs)) return stripped;
        value = match[1].trim();
      }
    };

    const evalOrExpression = (expr: string): number | null => {
      const stripped = stripOuterParens(expr).replace(/[()]/g, '').trim();
      if (!stripped || !/^[-\d\s|]+$/.test(stripped)) return null;
      const parts = stripped.split('|').map(part => part.trim()).filter(Boolean);
      if (!parts.length) return null;
      let result = 0;
      for (const part of parts) {
        const num = parseInt(part, 10);
        if (isNaN(num)) return null;
        result |= num;
      }
      return result;
    };

    const resolveHandleNumber = (val: number) => {
      const hasHandleBits = !!(val & (HANDLE_BASE_EBP | HANDLE_TYPE_BYTE | HANDLE_TYPE_WORD | HANDLE_TYPE_DWORD));
      // An address inside a known array (e.g. the data pointer of WriteBlock)
      // must resolve to `g_array + offset`, NOT to an independent `g_<addr>`
      // variable — otherwise the array is split into phantom scalars and the
      // recompiled layout shifts.
      const resolveInArray = (absolute: number): string | null => {
        for (const [start, info] of globals.entries()) {
          if (info.data && absolute >= start && absolute < start + info.size) {
            const off = absolute - start;
            return off === 0 ? `${getGlobalAddr(start)}` : `(${getGlobalAddr(start)} + ${off})`;
          }
        }
        return null;
      };
      if (!hasHandleBits && val >= GLOBAL_RAM_START) {
        const inArray = resolveInArray(val);
        if (inArray !== null) return inArray;
        return `g_${val.toString(16)}`;
      }
      const addr = val & 0xFFFF;
      const isEBP = !!(val & HANDLE_BASE_EBP);
      if (isEBP) {
        if (current) {
          const pLimit = 5 + current.params * 4;
          if (addr >= 5 && addr < pLimit) return `p_${addr}`;
          if (!current.locals.has(addr)) current.locals.set(addr, { size: 4, isArray: false });
          return `l_${addr}`;
        }
        return `local_${addr}`;
      }
      const inArray = resolveInArray(addr);
      if (inArray !== null) return inArray;
      if (globals.has(addr) || addr >= GLOBAL_RAM_START) return `g_${addr.toString(16)}`;
      return String(addr);
    };

    const resolveAddrLiteral = (lit: string | undefined): string => {
      if (!lit) return '0';
      const typed = parseTypedHandle(lit);
      if (typed) return typedHandle(typed.kind, resolveAddrLiteral(typed.expr));

      // Assignment expressions nested inside addresses (e.g. `(g_2000 = 0)` used
      // as an array index) must keep their parentheses — stripping them turns
      // `*(&x + (g = 0))` into invalid C like `*(&x + g = 0)`.
      if (/(^|[^=<>!])=(?!=[^=])/.test(lit) && !/^[-+\d\s|()]+$/.test(lit)) {
        return lit;
      }

      const directEval = evalOrExpression(lit);
      if (directEval !== null) return resolveHandleNumber(directEval);

      const simplified = simplifyHandleBits(lit);
      const evaluated = evalOrExpression(simplified);
      if (evaluated !== null) return resolveHandleNumber(evaluated);
      if (/^-?\d+$/.test(simplified)) return resolveHandleNumber(parseInt(simplified, 10));
      return simplified;
    };

    const getGlobalAddr = (addr: number) => {
      const name = `g_${addr.toString(16)}`;
      return name;
    };

    const normalizeCondition = (expr: string | undefined) => {
      const resolved = resolveAddrLiteral(expr);
      if (!resolved || resolved === '""' || resolved === '"\\""') return '0';
      return resolved;
    };

    const formatTypedRead = (expr: string | undefined, forceKind?: 'char' | 'int' | 'long') => {
      const resolved = resolveAddrLiteral(expr);
      const typed = parseTypedHandle(resolved);
      const kind = forceKind || typed?.kind || 'char';
      const addrExpr = typed ? resolveAddrLiteral(typed.expr) : resolved;
      const directVar = addrExpr.match(/^&(g_[0-9a-f]+|l_\d+|p_\d+(?:\[[^\]]+\])?|l_\d+(?:\[[^\]]+\])?|g_[0-9a-f]+(?:\[[^\]]+\])?)$/);
      if (directVar) return directVar[1];
      if (kind === 'char') return `*(${addrExpr})`;
      if (kind === 'int') return `(int *)(${addrExpr})`;
      return `(long *)(${addrExpr})`;
    };

    const formatStoreTarget = (expr: string | undefined) => {
      const resolved = resolveAddrLiteral(expr);
      const typed = parseTypedHandle(resolved);
      const addrExpr = typed ? resolveAddrLiteral(typed.expr) : resolved;
      const directValuePattern = /^(g_[0-9a-f]+|l_\d+|p_\d+)(?:\[[^\]]+\])?$/;
      const directVar = addrExpr.match(/^&(g_[0-9a-f]+|l_\d+|p_\d+(?:\[[^\]]+\])?|l_\d+(?:\[[^\]]+\])?|g_[0-9a-f]+(?:\[[^\]]+\])?)$/);
      if (directVar) return directVar[1];
      if (!typed) {
        if (directValuePattern.test(addrExpr)) return addrExpr;
        if (addrExpr.startsWith('&')) return addrExpr.substring(1);
        return `*(${addrExpr})`;
      }
      if (typed.kind === 'char') return `*(${addrExpr})`;
      if (typed.kind === 'int') return `*(int *)(${addrExpr})`;
      return `*(long *)(${addrExpr})`;
    };

    let emittedLabels = new Set<string>();
    // Loop regions of the function currently being decompiled (set per function)
    let loopRegions: LoopRegion[] = [];
    // Labels referenced by jumps in the current function (goto targets must always be emitted)
    let referencedLabels = new Set<string>();

    // ---- Structured control-flow: pre-analyze loop regions for one function ----
    // Returns loop regions ordered by start line. Each region describes a
    // while/do-while loop produced by the compiler, so the linear scan in
    // decompileBlock can emit `while/do-while/for` structures instead of gotos
    // and translate inner `JMP` to the loop header/end into continue/break.
    interface LoopRegion {
      kind: 'while' | 'do-while';
      startLine: number;    // while: the cond-check line; do-while: first body line
      endLine: number;      // while: the L_end label line; do-while: the trailing JNZ line
      startLabel: string;   // loop header label (continue target for while)
      endLabel: string;     // loop end label (break target)
      stepLine: number | null; // label line of the step section (for loops), if any
      condLine: number;     // line of the condition jump instruction
    }

    const buildLoopRegions = (start: number, end: number): LoopRegion[] => {
      const regions: LoopRegion[] = [];
      for (let i = start; i <= end; i++) {
        const t = lines[i].trim();
        const parts = t.split(/\s+/);
        const op = parts[0];
        if (op !== 'JZ' && op !== 'JNZ') continue;
        const target = parts[1];
        const tAddr = this.labelToAddr.get(target);
        if (tAddr === undefined) continue;
        const targetLine = this.addrToLine.get(tAddr)!;

        if (targetLine > i) {
          // Forward jump: candidate while/for header `cond; JZ L_end; ...; JMP L_start`
          const pT = lines[targetLine - 1]?.trim() || '';
          if (!pT.startsWith('JMP')) continue;
          const jL = pT.split(/\s+/)[1];
          const jAddr = this.labelToAddr.get(jL);
          if (jAddr === undefined) continue;
          const jLine = this.addrToLine.get(jAddr)!;
          if (jLine < i) {
            // The loop-header label must be directly followed by the condition
            // evaluation. If the code between the header and this JZ contains
            // statement-level side effects (STORE/CALL/RET or the drawing/input
            // syscalls), then this JZ is an `if` inside a `while(1)` body whose
            // trailing JMP merely loops back — NOT a while loop header.
            let pureCondition = true;
            for (let k = jLine + 1; k < i; k++) {
              const kt = lines[k].trim();
              if (!kt) continue;
              const kop = kt.split(/\s+/)[0];
              if (kop === 'STORE' || kop === 'CALL' || kop === 'RET' || kop === 'EXIT' ||
                  /^(WriteBlock|Delay|Inkey|CheckKey|getchar|GetWord|ClearScreen|Refresh|TextOut|Box|Line|Circle|Ellipse|Rectangle|Block|printf|putchar|memcpy|memset|memmove|strcpy|strcat|sprintf)$/.test(kop)) {
                pureCondition = false;
                break;
              }
            }
            if (!pureCondition) continue;
            // Step section: find the label nearest before the trailing JMP that
            // still has instructions after it (for-loops: `L_FSTEP: i++; JMP L_start`).
            // A bare label directly before the JMP (e.g. an if-else end label) or
            // the loop-header label itself is NOT a step section.
            let stepLine: number | null = null;
            for (let k = targetLine - 2; k > jLine; k--) {
              const lt = lines[k].trim();
              if (lt.endsWith(':')) {
                let hasBody = false;
                for (let m = k + 1; m < targetLine - 1; m++) {
                  const mt = lines[m].trim();
                  if (mt && !mt.endsWith(':')) { hasBody = true; break; }
                }
                if (hasBody) { stepLine = k; break; }
              }
            }
            regions.push({ kind: 'while', startLine: i, endLine: targetLine, startLabel: jL, endLabel: target, stepLine, condLine: i });
          }
        } else if (op === 'JNZ') {
          // Backward jump: do-while tail `...; cond; JNZ L_start`
          // Find the end label that follows this loop (first label after i)
          let endLabel = '';
          for (let k = i + 1; k <= end; k++) {
            const lt = lines[k].trim();
            if (lt.endsWith(':')) { endLabel = lt.slice(0, -1); break; }
          }
          regions.push({ kind: 'do-while', startLine: targetLine, endLine: i, startLabel: target, endLabel: endLabel || target, stepLine: null, condLine: i });
        }
      }
      return regions;
    };

    // Nested regions only — build child lists per region (inclusive ranges)
    const nestingOf = (regions: LoopRegion[]) => {
      const children = new Map<LoopRegion, LoopRegion[]>();
      for (const r of regions) children.set(r, []);
      for (const r of regions) {
        for (const o of regions) {
          if (r === o) continue;
          if (r.startLine < o.startLine && o.endLine < r.endLine) {
            children.get(r)!.push(o);
          }
        }
      }
      for (const r of regions) {
        // keep only the direct children (no other child contains them)
        const direct = children.get(r)!.filter(o => !children.get(r)!.some(p => p !== o && p.startLine < o.startLine && o.endLine < p.endLine));
        children.set(r, direct.sort((a, b) => a.startLine - b.startLine));
      }
      return children;
    };

    // Compute the condition expression of a do-while tail by simulating the
    // expression stack over its body (statements are stack-balanced, so by the
    // trailing JNZ the condition is the only thing left on the stack).
    const computeDoWhileCond = (region: LoopRegion): string => {
      const simStack: string[] = [];
      let simPendingCond: string | null = null;
      const simEmit = () => {};
      for (let k = region.startLine; k <= region.condLine; k++) {
        const st = lines[k].trim();
        if (!st || st.endsWith(':') || st.startsWith('SPACE') || st.startsWith('INIT') || st.startsWith('F_FLAG')) continue;
        const sp = st.split(/\s+/);
        const sop = sp[0];
        const sargs = sp.slice(1);
        if (sop === 'POP') {
          const nextOp = k + 1 <= region.condLine ? lines[k + 1].trim().split(/\s+/)[0] : '';
          if (nextOp === 'JZ' || nextOp === 'JNZ') {
            // POP+JZ/JNZ fusion: keep the condition for the jump
            simPendingCond = normalizeCondition(simStack.pop());
            continue;
          }
          if (simStack.length) simStack.pop();
          continue;
        }
        if (sop === 'JZ' || sop === 'JNZ') {
          const cond = simPendingCond ?? normalizeCondition(simStack.pop());
          return cond;
        }
        const iSP = false;
        this.handleOp(sop, sargs, simStack, simEmit, current!, iSP, resolveAddrLiteral, {
          typedHandle, parseTypedHandle, formatTypedRead, formatStoreTarget, getGlobalAddr, stripOuterParens,
        });
      }
      return normalizeCondition(simStack.pop());
    };

    const decompileBlock = (start: number, end: number, indent: string, loops: Array<{ startLabel: string; endLabel: string; stepLine: number | null }> = []): string => {
      let bSrc = "";
      let pendingBranchCond: string | null = null;
      for (let i = start; i <= end; i++) {
        // do-while: entering the loop body's first line consumes the whole loop
        const doWhileRegion = loopRegions.find(r => r.kind === 'do-while' && r.startLine === i);
        if (doWhileRegion) {
          const cond = computeDoWhileCond(doWhileRegion);
          const innerLoops = [...loops, { startLabel: doWhileRegion.startLabel, endLabel: doWhileRegion.endLabel, stepLine: null }];
          const bodySrc = decompileBlock(i + 1, doWhileRegion.condLine - 1, indent + "  ", innerLoops);
          bSrc += `${indent}do {\n${bodySrc}${indent}} while (${cond});\n`;
          i = doWhileRegion.condLine; // trailing JNZ consumed by the do-while
          continue;
        }
        // Skip the step section of an enclosing for-loop. The compiler may merge
        // an empty `else` branch with the loop's step label, so a recursive body
        // (e.g. an if-else `else` branch) can land inside the step region — those
        // instructions were already hoisted into the for-header and must not be
        // emitted again.
        const curLoopTop = loops[loops.length - 1];
        if (curLoopTop && curLoopTop.stepLine !== null) {
          const endAddrTop = this.labelToAddr.get(curLoopTop.endLabel);
          if (endAddrTop !== undefined) {
            const stepEnd = this.addrToLine.get(endAddrTop)!;
            if (i > curLoopTop.stepLine && i < stepEnd) {
              i = stepEnd - 1; // skip step instructions and the trailing JMP
              continue;
            }
          }
        }
        const t = lines[i].trim();
        if (!t || t.startsWith('SPACE') || t.startsWith('INIT') || t.startsWith('F_FLAG')) continue;
        if (t.endsWith(':')) {
          const label = t.slice(0, -1);
          // Labels referenced by a remaining `goto` must always be emitted, even
          // if the structured pass would otherwise consume them (loop header /
          // step label). Otherwise recompilation fails with "Unknown label".
          if (referencedLabels.has(label) && !emittedLabels.has(t)) {
            emittedLabels.add(t);
            bSrc += `${t}\n`;
            continue;
          }
          // The step section of an enclosing for-loop has already been hoisted
          // into the for-header — skip it entirely (it may leak into recursive
          // bodies such as an if-else `else` branch).
          const curLoop = loops[loops.length - 1];
          if (curLoop && curLoop.stepLine !== null && i === curLoop.stepLine) {
            const endAddr = this.labelToAddr.get(curLoop.endLabel);
            if (endAddr !== undefined) {
              const endLine = this.addrToLine.get(endAddr)!;
              i = endLine - 1; // skip step instructions and the trailing JMP
              continue;
            }
          }
          // Skip the loop-header label line of an active while-loop (already consumed)
          if (curLoop && t === `${curLoop.startLabel}:`) continue;
          if (emittedLabels.has(t)) continue;
          emittedLabels.add(t);
          bSrc += `${t}\n`;
          continue;
        }
        const parts = t.split(/\s+/), op = parts[0], args = parts.slice(1);
        
        // Pattern 1: PUSH_*  value + PUSH_D encoded_addr + SWAP + STORE + POP (local array initialization)
        if ((op === 'PUSH_B' || op === 'PUSH_W' || op === 'PUSH_D') && i + 4 <= end) {
          const n1 = lines[i+1].trim().split(/\s+/);
          const n2 = lines[i+2].trim().split(/\s+/);
          const n3 = lines[i+3].trim().split(/\s+/);
          
          if ((n1[0] === 'PUSH_D' || n1[0] === 'PUSH_W') && n2[0] === 'SWAP' && n3[0] === 'STORE') {
            const firstVal = parseInt(args[0] || '0');
            const encodedAddr = parseInt(n1[1] || '0');
            const hasEBP = !!(encodedAddr & 0x800000);
            
            if (hasEBP) {
              const offset = encodedAddr & 0xFFFF;
              const values: string[] = [`0x${(firstVal & 0xFF).toString(16).toUpperCase().padStart(2, '0')}`];
              let j = i + 4; // After STORE
              
              // Skip POP
              if (j <= end && lines[j].trim() === 'POP') j++;
              
              // Look for more values in the sequence
              while (j + 4 <= end) {
                const p0 = lines[j].trim().split(/\s+/);
                const p1 = lines[j+1].trim().split(/\s+/);
                const p2 = lines[j+2].trim().split(/\s+/);
                const p3 = lines[j+3].trim().split(/\s+/);
                
                if ((p0[0] === 'PUSH_B' || p0[0] === 'PUSH_W' || p0[0] === 'PUSH_D') &&
                    (p1[0] === 'PUSH_D' || p1[0] === 'PUSH_W') &&
                    p2[0] === 'SWAP' &&
                    p3[0] === 'STORE') {
                  
                  const val = parseInt(p0[1] || '0');
                  const nextAddr = parseInt(p1[1] || '0');
                  const nextOffset = nextAddr & 0xFFFF;
                  
                  if ((nextAddr & 0x800000) && nextOffset === offset + values.length) {
                    values.push(`0x${(val & 0xFF).toString(16).toUpperCase().padStart(2, '0')}`);
                    j += 4;
                    if (j <= end && lines[j].trim() === 'POP') j++;
                  } else {
                    break;
                  }
                } else {
                  break;
                }
              }
              
              // Mark this as an array if we found multiple values
              if (values.length >= 2 && current) {
                current.locals.set(offset, { size: values.length, isArray: true, data: values });
                i = j - 1;
                continue;
              }
            }
          }
        }
        
        // Pattern 2: LEA_L_ + PUSH + STORE + POP (alternative array pattern)
        if (op.startsWith('LEA_L_') && i + 3 <= end) {
            const n1 = lines[i+1].trim().split(/\s+/), n2 = lines[i+2].trim().split(/\s+/), n3 = lines[i+3].trim().split(/\s+/);
            if (n1[0].startsWith('PUSH_') && n2[0] === 'STORE' && n3[0] === 'POP') {
                const sOff = parseInt(args[0]), values: string[] = []; let k = i;
                while (k + 3 <= end) {
                    const cO = lines[k].trim().split(/\s+/), cV = lines[k+1].trim().split(/\s+/), cS = lines[k+2].trim().split(/\s+/), cP = lines[k+3].trim().split(/\s+/);
                    if (cO[0].startsWith('LEA_L_') && parseInt(cO[1]) === sOff + values.length && cV[0].startsWith('PUSH_') && cS[0] === 'STORE' && cP[0] === 'POP') {
                        values.push('0x' + (parseInt(cV[1]) & 0xFF).toString(16)); k += 4;
                    } else break;
                }
                if (values.length > 2) { current!.locals.set(sOff, { size: values.length, isArray: true, data: values }); i = k - 1; continue; }
            }
        }

        if (op === 'FUNC' || op === 'RET' || op === 'EXIT' || op === 'DBG' || op === 'FUNCID' || op === 'VOID' || op === 'PASS') {
            if (op === 'RET') {
              // Flush leftover expressions from void function calls that were pushed to the stack
              // but never consumed. Keep the last item as the (optional) return value.
              while (stack.length > 1) {
                  const v = resolveAddrLiteral(stack.shift()!);
                  if (v && (v.includes('(') || v.includes('='))) bSrc += `${indent}${v};\n`;
              }
              const rv = stack.length ? resolveAddrLiteral(stack.pop()) : "";
              const strippedRv = rv ? stripOuterParens(rv) : "";
              const isZeroReturn = strippedRv === '0' || /^0x0+$/i.test(strippedRv);
              if (rv && current && current.name !== 'main' && (!isZeroReturn || current.returnsValue)) {
                current.returnsValue = true;
                bSrc += `${indent}return ${rv};\n`;
              } else {
                if (rv && (rv.includes('(') || rv.includes('=') || rv.includes('++') || rv.includes('--')) && !isZeroReturn) {
                  bSrc += `${indent}${rv};\n`;
                }
                bSrc += `${indent}return;\n`;
              }
          }
          if (op === 'EXIT' && current?.name !== 'main') bSrc += `${indent}exit(0);\n`;
          continue;
        }

        // Handle user-defined function calls
        if (op === 'CALL') {
          const funcLabel = args[0];
          const funcAddr = this.labelToAddr.get(funcLabel);
          const funcName = funcAddr !== undefined ? (addrToName.get(funcAddr) || funcLabel) : funcLabel;
          // Find param count from the called function's FUNC instruction
          let paramCount = 0;
          if (funcAddr !== undefined) {
            const funcStartLine = this.addrToLine.get(funcAddr);
            if (funcStartLine !== undefined) {
              for (let k = funcStartLine; k <= Math.min(funcStartLine + 3, lines.length - 1); k++) {
                const lt = lines[k].trim();
                if (lt.startsWith('FUNC')) { paramCount = parseInt(lt.split(/\s+/)[2]) || 0; break; }
              }
            }
          }
          const callArgs: string[] = [];
          for (let k = 0; k < paramCount; k++) callArgs.unshift(resolveAddrLiteral(stack.pop() || '0'));
          const callExpr = `${funcName}(${callArgs.join(', ')})`;
          // Determine if the return value is consumed by the immediately following instruction
          const nextParts = i + 1 <= end ? lines[i + 1].trim().split(/\s+/) : [];
          const nextOp2 = nextParts[0] || '';
          if (nextOp2 === 'POP') {
            // Non-void called as a statement, return value discarded
            bSrc += `${indent}${callExpr};\n`;
            i++; // skip POP
          } else if (VALUE_CONSUMER_OPS.has(nextOp2) || nextOp2.startsWith('LEA_') || nextOp2.startsWith('LD_IND')) {
            // Return value used in an expression
            stack.push(callExpr);
          } else {
            // Void function call (no return value consumed)
            bSrc += `${indent}${callExpr};\n`;
          }
          continue;
        }
        // Handle POP+JZ/JNZ fusion: skip POP if next is JZ/JNZ (combined pattern)
        if (op === 'POP') {
          const nextOp = i + 1 <= end ? lines[i+1].trim().split(/\s+/)[0] : "";
          if (nextOp === 'JZ' || nextOp === 'JNZ') {
            pendingBranchCond = normalizeCondition(stack.pop());
            continue;
          }
        }
        // Structured control flow: while/for/do-while/if-else/break/continue
        if (op === 'JZ' || op === 'JNZ') {
          const rawCond = pendingBranchCond ?? normalizeCondition(stack.pop());
          pendingBranchCond = null;
          const condFor = (invert: boolean) => invert ? `!(${rawCond})` : rawCond;
          const target = args[0], tAddr = this.labelToAddr.get(target);
          if (tAddr === undefined) {
            bSrc += `${indent}if (${condFor(op === 'JNZ')}) goto ${target};\n`;
            continue;
          }
          const targetLine = this.addrToLine.get(tAddr)!;
          if (targetLine > i) {
            // Forward jump
            const pT = lines[targetLine - 1]?.trim() || "";
            if (pT.startsWith('JMP')) {
              const jL = pT.split(/\s+/)[1];
              const ja = this.labelToAddr.get(jL);
              if (ja !== undefined) {
                const jLine = this.addrToLine.get(ja)!;
                if (jLine < i) {
                  // while/for header: [init;] L_start: cond; JZ L_end; body; [step;] JMP L_start; L_end:
                  // Only treat it as a loop if buildLoopRegions recognized it
                  // (it enforces that the condition block is directly after the
                  // header). Otherwise this JZ is an `if` inside a while(1) whose
                  // trailing JMP merely loops back.
                  const region = loopRegions.find(r => r.startLine === i && r.kind === 'while');
                  if (!region) {
                    const cond = condFor(op === 'JNZ');
                    const thenSrc = decompileBlock(i + 1, targetLine - 1, indent + "  ", loops);
                    bSrc += `${indent}if (${cond}) {\n${thenSrc}${indent}}\n`;
                    i = targetLine - 1;
                    continue;
                  }
                  const stepLine = region.stepLine;
                  // for-loop recovery: the statement right before the header label
                  // (already emitted into bSrc) is the initializer; the step section
                  // before the trailing JMP is the increment. Recover both so we can
                  // emit a real `for` (whose continue must run the step — a plain
                  // `while` would lose it).
                  let initExpr: string | null = null;
                  if (stepLine !== null) {
                    const outLines = bSrc.split('\n');
                    let o = outLines.length - 1;
                    while (o >= 0 && !outLines[o].trim()) o--;
                    // the loop-header label line emitted right after the init —
                    // keep it if an outside `goto` still references it
                    let headerLabel: string | null = null;
                    if (o >= 0 && outLines[o].trim().endsWith(':')) {
                      headerLabel = outLines[o].trim().slice(0, -1);
                      o--;
                    }
                    while (o >= 0 && !outLines[o].trim()) o--;
                    const lastStmt = o >= 0 ? outLines[o].trim() : '';
                    if (/^[\w\[\].]+ = .+;?$/.test(lastStmt) && !lastStmt.includes('__lavptr_')) {
                      initExpr = lastStmt.replace(/;$/, '');
                      const keepLabel = headerLabel !== null && referencedLabels.has(headerLabel);
                      bSrc = outLines.slice(0, o).join('\n');
                      if (bSrc && !bSrc.endsWith('\n')) bSrc += '\n';
                      if (keepLabel && headerLabel !== null) bSrc += `${indent}${headerLabel}:\n`;
                    }
                  }
                  // extract the step expression from the step section
                  let stepExpr: string | null = null;
                  if (stepLine !== null) {
                    const simStack: string[] = [];
                    const simStmts: string[] = [];
                    const simEmit = (s: string) => simStmts.push(s);
                    for (let k = stepLine + 1; k < targetLine - 1; k++) {
                      const kt = lines[k].trim();
                      if (!kt) continue;
                      const kp = kt.split(/\s+/);
                      this.handleOp(kp[0], kp.slice(1), simStack, simEmit, current!, false, resolveAddrLiteral, {
                        typedHandle, parseTypedHandle, formatTypedRead, formatStoreTarget, getGlobalAddr, stripOuterParens,
                      });
                    }
                    stepExpr = simStmts[simStmts.length - 1] ?? null;
                  }
                  const innerLoops = [...loops, { startLabel: jL, endLabel: target, stepLine }];
                  if (initExpr !== null && stepExpr !== null) {
                    // for-loop body excludes the step section (already hoisted into
                    // the for-header), otherwise the step would run twice per iteration
                    const bodyEnd = stepLine !== null ? stepLine - 1 : targetLine - 2;
                    bSrc += `${indent}for (${initExpr}; ${condFor(op === 'JNZ')}; ${stepExpr}) {\n${decompileBlock(i + 1, bodyEnd, indent + "  ", innerLoops)}${indent}}\n`;
                  } else {
                    bSrc += `${indent}while (${condFor(op === 'JNZ')}) {\n${decompileBlock(i + 1, targetLine - 2, indent + "  ", innerLoops)}${indent}}\n`;
                  }
                  i = targetLine - 1; // leave the L_end label line for the outer scan
                  continue;
                }
                if (jLine > targetLine) {
                  // if-else: cond; JZ L_else; then...; JMP L_end; L_else: else...; L_end:
                  const thenSrc = decompileBlock(i + 1, targetLine - 1, indent + "  ", loops);
                  const elseSrc = decompileBlock(targetLine + 1, jLine - 1, indent + "  ", loops);
                  bSrc += `${indent}if (${condFor(op === 'JNZ')}) {\n${thenSrc}${indent}} else {\n${elseSrc}${indent}}\n`;
                  i = jLine - 1;
                  continue;
                }
              }
            }
            // Plain if (no else): cond; JZ L_end; then...; L_end:
            const thenSrc = decompileBlock(i + 1, targetLine - 1, indent + "  ", loops);
            bSrc += `${indent}if (${condFor(op === 'JNZ')}) {\n${thenSrc}${indent}}\n`;
            i = targetLine - 1;
            continue;
          } else {
            // Backward jump not matched to a structured loop: fall back to goto
            bSrc += `${indent}if (${condFor(op === 'JNZ')}) goto ${target};\n`;
            continue;
          }
        }
        if (op === 'JMP') {
          const target = args[0];
          const curLoop = loops[loops.length - 1];
          if (curLoop && target === curLoop.endLabel) {
            bSrc += `${indent}break;\n`;
            continue;
          }
          if (curLoop && target === curLoop.startLabel) {
            bSrc += `${indent}continue;\n`;
            continue;
          }
          if (curLoop && curLoop.stepLine !== null) {
            // continue to the step section of a for-loop
            const stepLabel = lines[curLoop.stepLine].trim().replace(/:$/, '');
            if (target === stepLabel) {
              bSrc += `${indent}continue;\n`;
              continue;
            }
          }
          bSrc += `${indent}goto ${target};\n`;
          continue;
        }
        const nO = i + 1 <= end ? lines[i+1].trim() : "";
        const iSP = op === 'STORE' && nO === 'POP';
        this.handleOp(
          op,
          args,
          stack,
          (s) => bSrc += `${indent}${s};\n`,
          current!,
          iSP,
          resolveAddrLiteral,
          { typedHandle, parseTypedHandle, formatTypedRead, formatStoreTarget, getGlobalAddr, stripOuterParens },
        );
        if (iSP) i++;
      }
      return bSrc;
    };

    fAddrs.forEach((addr, idx) => {
        let sLine = this.addrToLine.get(addr)!, eLine = (idx + 1 < fAddrs.length) ? this.addrToLine.get(fAddrs[idx + 1])! - 1 : lines.length - 1;
        const info = functionInfo.get(addr)!;
      emittedLabels = new Set();
      loopRegions = buildLoopRegions(sLine + 1, eLine);
      // All labels referenced by jumps in this function — any label still
      // reached by a `goto` in the output must be emitted (never consumed by
      // the structured pass).
      referencedLabels = new Set();
      for (let k = sLine + 1; k <= eLine; k++) {
        const kt = lines[k].trim();
        if (/^(JMP|JZ|JNZ|CALL)\s+L_/.test(kt)) {
          referencedLabels.add(kt.split(/\s+/)[1]);
        }
      }
        current = { name: info.name, locals: new Map(), params: info.params, returnsValue: info.returnsValue }; stack = [];
        let body = decompileBlock(sLine + 1, eLine, "  ");
        for (const match of body.matchAll(/\bl_(\d+)\b/g)) {
          const off = parseInt(match[1], 10);
          if (!current.locals.has(off)) current.locals.set(off, { size: 4, isArray: false });
        }
        const returnType = current.returnsValue && current.name !== 'main' ? 'int' : 'void';
        bodySrc += `${returnType} ${current.name}(${Array.from({length: current.params}, (_, j) => `int p_${5+j*4}`).join(', ')}) {\n`;
        Array.from(current.locals.entries()).sort((a, b) => a[0] - b[0]).forEach(([off, info]) => {
          if (info.isArray) bodySrc += `  char l_${off}[] = { ${info.data?.join(', ')} };\n`;
          else bodySrc += `  int l_${off};\n`;
        });
        bodySrc += body + "}\n\n";
    });

    const referencedGlobals = new Set<number>();
    for (const match of bodySrc.matchAll(/\bg_([0-9a-f]+)\b/g)) {
      referencedGlobals.add(parseInt(match[1], 16));
    }
    referencedGlobals.forEach(addr => {
      if (!globals.has(addr)) globals.set(addr, { size: 4 });
    });

    // After collecting all globals, refine scalar types using address spacing:
    // adjacent scalars with a 1-byte gap are `char`, 2-byte `int`, 4-byte `long`.
    // This fixes byte variables that were only ever read via LD_G_D (a 4-byte
    // read that spans several adjacent chars), which the access-width heuristic
    // alone would misclassify as `long`.
    {
      const addrs = Array.from(globals.keys()).sort((a, b) => a - b);
      for (let i = 0; i < addrs.length; i++) {
        const info = globals.get(addrs[i])!;
        if (info.data) continue; // arrays already sized by their INIT length
        const nextAddr = addrs[i + 1];
        if (nextAddr === undefined) continue;
        const nextInfo = globals.get(nextAddr)!;
        if (nextInfo.data) continue; // next is an array — cannot infer gap
        const gap = nextAddr - addrs[i];
        if (gap === 1) info.size = 1;
        else if (gap === 2) info.size = 2;
        else if (gap === 4) info.size = 4;
        else if (gap > 4) {
          // A gap larger than any scalar means this is an uninitialised array
          // (e.g. a WriteBlock bitmap) that occupies the whole gap. Declare it
          // as a byte array so the following globals stay address-aligned.
          info.isArray = true;
          info.size = gap;
        }
      }
    }

    let src = "// Decompiled LavaX Source\n\n";
    Array.from(globals.keys()).sort((a, b) => a - b).forEach(addr => {
        const info = globals.get(addr)!;
        if (info.data) {
          src += `char g_${addr.toString(16)}[] = { ${info.data.map(b => '0x' + b.toString(16)).join(', ')} };\n`;
        } else if (info.isArray) {
          src += `char g_${addr.toString(16)}[${info.size}];\n`;
        } else if (info.size === 1) {
          src += `char g_${addr.toString(16)};\n`;
        } else if (info.size === 2) {
          src += `int g_${addr.toString(16)};\n`;
        } else {
          src += `long g_${addr.toString(16)};\n`;
        }
    });
    src += "\n";
    src += bodySrc;
    return src;
  }

  private handleOp(op: string, args: string[], stack: string[], emit: (s: string) => void, func: any, iSP: boolean, resolveAddr: any, helpers: any) {
    const getLocal = (off: number) => {
      const paramLimit = 5 + func.params * 4;
      if (off >= 5 && off < paramLimit) return `p_${off}`;
      for (const [start, info] of func.locals.entries()) {
          if (off >= start && off < start + info.size) {
              if (info.isArray) return `l_${start}[${off - start}]`;
              if (off === start) return `l_${start}`;
          }
      }
      func.locals.set(off, { size: 4, isArray: false });
      return `l_${off}`;
    };
    const deref = (s: string | undefined) => helpers.formatStoreTarget(s);
    // Resolve a numeric operand that is a global address (>= GLOBAL_RAM_START)
    // to its symbol; leaves other operands untouched.
    const resolveOperand = (s: string) => {
      const n = parseInt(s, 10);
      if (!isNaN(n) && n >= GLOBAL_RAM_START) return resolveAddr(s);
      return s;
    };
    const getAddr = (off: number) => { for (const [start, info] of func.locals.entries()) { if (off === start && info.isArray) return `l_${start}`; } return `&${getLocal(off)}`; };
    const directValuePattern = /^(g_[0-9a-f]+|l_\d+|p_\d+)(?:\[[^\]]+\])?$/;
    const buildIncDecExpr = (operand: string | undefined, delta: 1 | -1, postfix: boolean) => {
      const resolvedOperand = resolveAddr(operand);
      const targetExpr = deref(resolvedOperand);
      if (directValuePattern.test(targetExpr)) {
        if (postfix) return `${targetExpr}${delta > 0 ? '++' : '--'}`;
        return `${delta > 0 ? '++' : '--'}${targetExpr}`;
      }
      const typed = helpers.parseTypedHandle(resolvedOperand);
      const readExpr = helpers.formatTypedRead(resolvedOperand, typed?.kind);
      return `(${targetExpr} = ${readExpr} ${delta > 0 ? '+' : '-'} 1)`;
    };

    switch (op) {
      case 'PUSH_B': case 'PUSH_W': case 'PUSH_D': stack.push(args[0]); break;
      case 'PUSH_STR': stack.push(args.join(' ')); break;
      case 'LD_G_B': case 'LD_G_W': case 'LD_G_D': stack.push(`g_${parseInt(args[0]).toString(16)}`); break;
      case 'LD_L_B': case 'LD_L_W': case 'LD_L_D': stack.push(getLocal(parseInt(args[0]))); break;
      case 'LEA_G_B': { const idx = resolveAddr(stack.pop()); stack.push(helpers.typedHandle('char', `${helpers.getGlobalAddr(parseInt(args[0]))} + ${idx}`)); break; }
      case 'LEA_G_W': { const idx = resolveAddr(stack.pop()); stack.push(helpers.typedHandle('int', `${helpers.getGlobalAddr(parseInt(args[0]))} + ${idx}`)); break; }
      case 'LEA_G_D': { const idx = resolveAddr(stack.pop()); stack.push(helpers.typedHandle('long', `${helpers.getGlobalAddr(parseInt(args[0]))} + ${idx}`)); break; }
      case 'LEA_L_B': { const idx = resolveAddr(stack.pop()); stack.push(helpers.typedHandle('char', `${getAddr(parseInt(args[0]))} + ${idx}`)); break; }
      case 'LEA_L_W': { const idx = resolveAddr(stack.pop()); stack.push(helpers.typedHandle('int', `${getAddr(parseInt(args[0]))} + ${idx}`)); break; }
      case 'LEA_L_D': { const idx = resolveAddr(stack.pop()); stack.push(helpers.typedHandle('long', `${getAddr(parseInt(args[0]))} + ${idx}`)); break; }
      case 'LEA_OFT': if (stack.length) stack[stack.length - 1] = `(${resolveAddr(stack[stack.length - 1])} + ${args[0]})`; break;
      case 'LEA_L_PH': if (stack.length) stack[stack.length - 1] = `(${resolveAddr(stack[stack.length - 1])} + ${args[0]})`; break;
      case 'LEA_ABS': stack.push(getAddr(parseInt(args[0]))); break;
      case 'PUSH_ADDR': if (stack.length) stack[stack.length - 1] = `(${resolveAddr(stack[stack.length - 1])} + ${args[0]})`; break;
      case 'STORE': {
        const val = resolveAddr(stack.pop());
        const rawAddrExpr = resolveAddr(stack.pop());
        // Try to evaluate address as a numeric handle encoding (offset | EBP_flag | type_bits)
        // e.g. "((9 | 8388608) | 131072)" → resolve as local var at offset 9
        const lhs = (() => {
          const cleaned = rawAddrExpr.replace(/[()]/g, '').trim();
          if (/^[\d\s|]+$/.test(cleaned)) {
            const parts = cleaned.split('|');
            let result = 0, valid = true;
            for (const p of parts) { const n = parseInt(p.trim()); if (isNaN(n)) { valid = false; break; } result |= n; }
            if (valid) {
              const resolved = resolveAddr(String(result));
              if (resolved !== String(result)) return deref(resolved);
            }
          }
          return deref(rawAddrExpr);
        })();
        if (iSP) {
          emit(`${lhs} = ${val}`);
        } else {
          stack.push(`(${lhs} = ${val})`);
        }
        break;
      }
      case 'POP': if (stack.length) { const v = resolveAddr(stack.pop())!; if (v.includes('(') || v.includes('=') || v.includes('++') || v.includes('--')) emit(v); } break;
      case 'ADD': case 'SUB': case 'MUL': case 'DIV': case 'MOD': case 'AND': case 'OR': case 'XOR': case 'SHL': case 'SHR': case 'EQ': case 'NEQ': case 'LT': case 'GT': case 'LE': case 'GE': case 'L_AND': case 'L_OR': { const b = resolveOperand(stack.pop() || "0"), a = resolveOperand(stack.pop() || "0"); const ops:any = {ADD:'+',SUB:'-',MUL:'*',DIV:'/',MOD:'%',AND:'&',OR:'|',XOR:'^',SHL:'<<',SHR:'>>',EQ:'==',NEQ:'!=',LT:'<',GT:'>',LE:'<=',GE:'>=',L_AND:'&&',L_OR:'||'}; stack.push(`(${a} ${ops[op]} ${b})`); break; }
      case 'ADD_C': case 'SUB_C': case 'MUL_C': case 'DIV_C': case 'MOD_C': case 'SHL_C': case 'SHR_C': case 'EQ_C': case 'NEQ_C': case 'GT_C': case 'LT_C': case 'GE_C': case 'LE_C': {
        const a = stack.pop() || '0';
        let imm = args[0] || '0';
        // A large immediate (>= GLOBAL_RAM_START) is a global address used in
        // pointer arithmetic (e.g. `ADD_C 8796` for `g_225c + index`). Resolve it
        // to the global symbol so the recompiled layout stays correct.
        const immNum = parseInt(imm, 10);
        if (!isNaN(immNum) && immNum >= GLOBAL_RAM_START) {
          imm = resolveAddr(imm);
        }
        const ops:any = {ADD_C:'+',SUB_C:'-',MUL_C:'*',DIV_C:'/',MOD_C:'%',SHL_C:'<<',SHR_C:'>>',EQ_C:'==',NEQ_C:'!=',GT_C:'>',LT_C:'<',GE_C:'>=',LE_C:'<='};
        stack.push(`(${a} ${ops[op]} ${imm})`);
        break;
      }
      case 'NEG': case 'NOT': case 'L_NOT': { const ops:any = {NEG:'-',NOT:'~',L_NOT:'!'}; stack.push(`(${ops[op]}${stack.pop()})`); break; }
      case 'INC_PRE': stack.push(buildIncDecExpr(stack.pop(), 1, false)); break;
      case 'DEC_PRE': stack.push(buildIncDecExpr(stack.pop(), -1, false)); break;
      case 'INC_POS': stack.push(buildIncDecExpr(stack.pop(), 1, true)); break;
      case 'DEC_POS': stack.push(buildIncDecExpr(stack.pop(), -1, true)); break;
      case 'LD_IND': stack.push(helpers.formatTypedRead(stack.pop())); break;
      case 'LD_IND_W': stack.push(helpers.formatTypedRead(stack.pop(), 'int')); break;
      case 'LD_IND_D': stack.push(helpers.formatTypedRead(stack.pop(), 'long')); break;
      case 'LD_L_O_B':
      case 'LD_L_O_W':
      case 'LD_L_O_D':
      case 'LD_G_O_B':
      case 'LD_G_O_W':
      case 'LD_G_O_D': {
        const rawOffsetExpr = resolveAddr(stack.pop());
        const isLocal = op.startsWith('LD_L_');
        const kind = op.endsWith('_B') ? 'char' : (op.endsWith('_W') ? 'int' : 'long');
        const inlineOffset = parseInt(args[0] || '0', 10) || 0;
        const buildOffsetAddress = (expr: string) => {
          const normalized = helpers.stripOuterParens(expr);
          const forms = [
            normalized.match(/^(.*)\+\s*(-?\d+)$/),
            normalized.match(/^(-?\d+)\s*\+\s*(.*)$/),
          ].filter(Boolean) as RegExpMatchArray[];
          const directNumeric = /^-?\d+$/.test(normalized) ? parseInt(normalized, 10) : null;
          const baseToExpr = (baseOffset: number, dynamicExpr?: string) => {
            const baseAddr = isLocal ? getAddr(baseOffset) : helpers.getGlobalAddr(baseOffset);
            if (!dynamicExpr) return baseAddr;
            return `(${baseAddr} + ${helpers.stripOuterParens(dynamicExpr)})`;
          };
          if (directNumeric !== null) return baseToExpr(directNumeric + inlineOffset);
          for (const match of forms) {
            const left = match[1].trim();
            const right = match[2].trim();
            if (/^-?\d+$/.test(right)) return baseToExpr(parseInt(right, 10) + inlineOffset, left);
            if (/^-?\d+$/.test(left)) return baseToExpr(parseInt(left, 10) + inlineOffset, right);
          }
          const numericEval = /^[-\d\s|]+$/.test(normalized) ? parseInt(normalized, 10) : NaN;
          if (!isNaN(numericEval)) return baseToExpr(numericEval + inlineOffset);
          const fallbackBase = isLocal ? getAddr(inlineOffset) : helpers.getGlobalAddr(inlineOffset);
          return `(${fallbackBase} + ${normalized})`;
        };
        stack.push(helpers.formatTypedRead(buildOffsetAddress(rawOffsetExpr), kind));
        break;
      }
      case 'CPTR': stack.push(helpers.typedHandle('char', resolveAddr(stack.pop()))); break;
      case 'CIPTR': stack.push(helpers.typedHandle('int', resolveAddr(stack.pop()))); break;
      case 'CLPTR': stack.push(helpers.typedHandle('long', resolveAddr(stack.pop()))); break;
      case 'L2C': stack.push(`(char)(${resolveAddr(stack.pop())})`); break;
      case 'L2I': stack.push(`(int)(${resolveAddr(stack.pop())})`); break;
      case 'DUP': if (stack.length) stack.push(stack[stack.length - 1]); break;
      case 'SWAP': if (stack.length >= 2) { const t = stack[stack.length-1]; stack[stack.length-1] = stack[stack.length-2]; stack[stack.length-2] = t; } break;
      default: {
        const sys = SYSCALL_MAP[op as keyof typeof SYSCALL_MAP] || (typeof op === 'number' ? SYSCALL_OP_MAP[op] : null);
        if (sys) {
          let c = sys.params;
          let argSpecs = sys.paramTypes;
          if (sys.isVariadic) {
              const countStr = stack.pop();
              c = (countStr !== undefined) ? (parseInt(countStr) || 0) : 0;
              argSpecs = Array(c).fill(0);
              if (sys.name === 'printf') argSpecs[0] = 1;
              else if (sys.name === 'sprintf') { argSpecs[0] = 1; argSpecs[1] = 1; }
          }
          const a: string[] = [];
          for (let i = 0; i < c; i++) {
              let val = stack.pop() || '0';
              const argIdxFromRight = c - 1 - i;
              
              if (argSpecs[argIdxFromRight] === 1 && func) {
                const rawVal = val.trim();
                if (/^\d+$/.test(rawVal)) {
                  const offset = parseInt(rawVal);
                  for (const [start, info] of func.locals.entries()) {
                    if (info.isArray && start === offset) {
                      val = `l_${start}`;
                      break;
                    }
                  }
                }
              }
              
              val = resolveAddr(val);
              if (argSpecs[argIdxFromRight] === 1) val = resolveAddr(val);
              a.unshift(val);
          }
          const call = `${sys.name}(${a.join(', ')})`;
          if (sys.hasReturn) stack.push(call); else emit(call);
        }
        break;
      }
    }
  }
}
