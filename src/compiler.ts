import { SystemOp } from './types';
import iconv from 'iconv-lite';
import { LavaXAssembler } from './compiler/LavaXAssembler';
import { SYSCALL_MAP } from './vm/SyscallMetadata';

function encodeToGBK(str: string): number[] {
  try {
    const buf = iconv.encode(str, 'gbk');
    return Array.from(buf);
  } catch (e) {
    return Array.from(str).map(c => c.charCodeAt(0) & 0xFF);
  }
}
function unescapeString(str: string): string {
  return str.replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\');
}


interface Variable {
  offset: number;
  type: string; // 'int', 'char', 'long', 'void', 'addr'
  size: number; // For arrays, this is the number of elements
  pointerDepth: number; // 0 for normal vars, 1 for *p, 2 for **p etc.
  dimensions?: number[];
}

interface StructMember {
  name: string;
  type: string;
  offset: number;
  size: number;
  pointerDepth: number;
  dimensions?: number[];
}

interface StructDef {
  members: Map<string, StructMember>;
  totalSize: number;
}

export class LavaXCompiler {
  /** Optional resolver for #include directives. Return file content as string, or null if not found. */
  public includeResolver: ((filename: string) => string | null) | null = null;

  /**
   * Full C preprocessor: handles #define, #undef, #include, #ifdef, #ifndef,
   * #if, #elif, #else, #endif. Preserves line count for error reporting.
   * sharedDefines is used for recursive #include so macros defined in the
   * parent file are visible inside included files.
   */
  private runPreprocessor(source: string, filename: string = '', visited: Set<string> = new Set(), sharedDefines?: Map<string, string>): string {
    const defines: Map<string, string> = sharedDefines ?? new Map([
      ['NULL', '0'], ['TRUE', '1'], ['FALSE', '0']
    ]);
    // Normalize line endings before splitting so CRLF files work correctly
    const normalized = source.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = normalized.split('\n');
    const outputLines: string[] = [];
    // Stack: {parentEmitting, seenTrue} — "seenTrue" means a true branch was already taken
    const stack: Array<{parentEmitting: boolean, seenTrue: boolean}> = [];
    let emitting = true;

    const evalBool = (expr: string): boolean => {
      let expanded = expr
        .replace(/\bdefined\s*\(\s*(\w+)\s*\)/g, (_, n: string) => defines.has(n) ? '1' : '0')
        .replace(/\bdefined\s+(\w+)/g, (_, n: string) => defines.has(n) ? '1' : '0');
      let limit = 20;
      while (limit-- > 0) {
        let changed = false;
        expanded = expanded.replace(/\b([a-zA-Z_]\w*)\b/g, (m) => {
          if (defines.has(m)) { changed = true; return defines.get(m)!; }
          return m;
        });
        if (!changed) break;
      }
      try { return !!new Function(`return (${expanded});`)(); } catch { return false; }
    };

    // Push one output line and its source-map entry together
    const pushLine = (text: string, origLine: number) => {
      outputLines.push(text);
      this.preprocessorMap.push({ file: filename, line: origLine });
    };

    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
      const line = lines[lineIdx];
      const origLine = lineIdx + 1; // 1-based
      const trimmed = line.trimStart();
      if (trimmed.startsWith('#')) {
        const rest = trimmed.slice(1).replace(/^\s*/, '');
        // Use [^\r\n]* so the match stops at CR/LF regardless of normalization artifacts
        const dm = rest.match(/^(\w+)(?:[ \t]+([^\r\n]*))?/);
        if (!dm) { pushLine(emitting ? line : '', origLine); continue; }
        const directive = dm[1];
        const arg = (dm[2] || '').trim();

        if (directive === 'ifdef') {
          const cond = emitting && defines.has(arg);
          stack.push({ parentEmitting: emitting, seenTrue: cond });
          emitting = cond;
          pushLine('', origLine);
        } else if (directive === 'ifndef') {
          const cond = emitting && !defines.has(arg);
          stack.push({ parentEmitting: emitting, seenTrue: cond });
          emitting = cond;
          pushLine('', origLine);
        } else if (directive === 'if') {
          const cond = emitting && evalBool(arg);
          stack.push({ parentEmitting: emitting, seenTrue: cond });
          emitting = cond;
          pushLine('', origLine);
        } else if (directive === 'elif') {
          const frame = stack[stack.length - 1];
          if (frame) {
            const cond = frame.parentEmitting && !frame.seenTrue && evalBool(arg);
            if (cond) frame.seenTrue = true;
            emitting = cond;
          }
          pushLine('', origLine);
        } else if (directive === 'else') {
          const frame = stack[stack.length - 1];
          if (frame) emitting = frame.parentEmitting && !frame.seenTrue;
          pushLine('', origLine);
        } else if (directive === 'endif') {
          const frame = stack.pop();
          emitting = frame?.parentEmitting ?? true;
          pushLine('', origLine);
        } else if (emitting && directive === 'define') {
          const defm = arg.match(/^(\w+)(?:\s+(.*))?$/);
          if (defm) {
            let val = defm[2] || '';
            const ci = val.indexOf('//');
            if (ci !== -1) val = val.substring(0, ci);
            defines.set(defm[1], val.trim());
          }
          pushLine(line, origLine); // keep so pre-scan also picks it up
        } else if (emitting && directive === 'undef') {
          defines.delete(arg);
          pushLine('', origLine);
        } else if (emitting && directive === 'include') {
          const inclm = arg.match(/^"([^"]+)"/);
          if (inclm) {
            const incFilename = inclm[1];
            if (!this.includeResolver) {
              pushLine(`// #include "${incFilename}" (no resolver)`, origLine);
            } else if (visited.has(incFilename)) {
              pushLine(`// #include "${incFilename}" (circular, skipped)`, origLine);
            } else {
              const content = this.includeResolver(incFilename);
              if (content === null) {
                pushLine(`// #include "${incFilename}" (not found)`, origLine);
              } else {
                visited.add(incFilename);
                // Recursive call appends to this.preprocessorMap directly as a side effect.
                // We spread the expanded lines individually so outputLines and preprocessorMap stay 1:1.
                const expanded = this.runPreprocessor(content, incFilename, visited, defines);
                outputLines.push(...expanded.split('\n'));
                // Note: map entries for included lines were already appended by the recursive call
                visited.delete(incFilename);
              }
            }
          } else {
            pushLine('', origLine); // <system> includes — skip
          }
        } else {
          pushLine(emitting ? line : '', origLine);
        }
      } else {
        pushLine(emitting ? line : '', origLine);
      }
    }

    return outputLines.join('\n');
  }

  // Ensure source is interpreted as GBK: encode -> decode via GBK to coerce codepoints
  private normalizeSourceToGBK(source: string): string {
    try {
      const buf = iconv.encode(source, 'gbk');
      return iconv.decode(buf, 'gbk');
    } catch (e) {
      return source;
    }
  }
  private src: string = "";
  private pos: number = 0;
  private asm: string[] = [];
  private labelCount = 0;
  private globals: Map<string, Variable> = new Map();
  private locals: Map<string, Variable> = new Map();
  private globalOffset = 0x2000;
  private localOffset = 0;
  private functions: Map<string, { params: number, returnType: string }> = new Map();
  private breakLabels: string[] = [];
  private continueLabels: string[] = [];
  private defines: Map<string, string> = new Map();
  private initializers: string[] = [];
  private structs: Map<string, StructDef> = new Map();
  /** Maps each line (0-based) in the preprocessed source to its original file/line. */
  private preprocessorMap: Array<{file: string; line: number}> = [];

  private getTypeSize(type: string): number {
    if (type === 'char') return 1;
    if (type === 'int') return 2;
    return 4;
  }

  private getStorageSize(type: string, pointerDepth: number): number {
    return pointerDepth > 0 ? 4 : this.getTypeSize(type);
  }

  private getVariableElementSize(variable: Variable | StructMember): number {
    // For pointer-to-pointer (int**), subscript element size is pointer size (4 bytes).
    // For a plain pointer (int*), subscript element size is the base type size.
    if (variable.pointerDepth > 1) return 4;
    return this.getTypeSize(variable.type);
  }

  private emitBytewiseLocalInit(offset: number, values: number[]) {
    for (let index = 0; index < values.length; index++) {
      this.pushLiteral(values[index] & 0xFF);
      // Pre-computed handle: (offset + index) | HANDLE_TYPE_BYTE | HANDLE_BASE_EBP
      this.asm.push(`PUSH_D ${(offset + index) | 0x10000 | 0x800000}`);
      this.asm.push('SWAP');
      this.asm.push('STORE');
      this.asm.push('POP');
    }
  }

  private getKnownArraySize(dimensions: number[]): number | null {
    if (dimensions.some(dimension => dimension === 0)) return null;
    return dimensions.reduce((total, dimension) => total * dimension, 1);
  }

  private parseInitializerScalarValue(): number {
    const start = this.pos;
    this.skipInitializerElement();
    const expr = this.src.substring(start, this.pos).trim().replace(/,$/, '').replace(/\}$/, '');
    const value = this.evalConstant(expr);
    return isNaN(value) ? 0 : value;
  }

  private parseCharArrayInitializer(dimensions: number[]): { bytes: number[]; topLevelCount: number } {
    this.expect('{');
    const bytes: number[] = [];
    let topLevelCount = 0;

    // If next token is a flat list of scalars for a multi-dim array,
    // prefer to parse it as a flat initializer list to preserve element order.
    const firstTok = this.peekToken();
    if (dimensions.length > 1 && firstTok !== '{' && !firstTok.startsWith('"')) {
      // Flat scalar list for multi-dim: use parseInitializerList to get values
      const flatValues: number[] = [];
      // parse flat scalar list until '}'
      while (!this.peekToken() || this.peekToken() !== '}') {
        // If we see '}', break
        if (this.peekToken() === '}') break;
        const v = this.parseInitializerScalarValue();
        flatValues.push(v & 0xFF);
        if (!this.match(',')) break;
      }
      // consume trailing '}'
      if (this.peekToken() === '}') this.parseToken();
      topLevelCount = flatValues.length;
      for (const v of flatValues) bytes.push(v & 0xFF);
      const totalSize = this.getKnownArraySize(dimensions);
      if (totalSize !== null) {
        if (bytes.length > totalSize) bytes.length = totalSize;
        while (bytes.length < totalSize) bytes.push(0);
      }
      return { bytes, topLevelCount };
    }

    if (this.peekToken() === '}') {
      this.parseToken();
      return { bytes, topLevelCount };
    }

    do {
      topLevelCount++;
      if (dimensions.length > 1) {
        const subarraySize = dimensions.slice(1).reduce((total, dimension) => (dimension === 0 ? total : total * dimension), 1);
        const token = this.peekToken();
        let elementBytes: number[];

        if (token === '{') {
          elementBytes = this.parseCharArrayInitializer(dimensions.slice(1)).bytes;
        } else if (token.startsWith('"')) {
          const strToken = this.parseToken();
          const raw = strToken.substring(1, strToken.length - 1);
          elementBytes = encodeToGBK(unescapeString(raw));
          if (elementBytes.length < subarraySize) elementBytes.push(0);
        } else {
          elementBytes = [this.parseInitializerScalarValue() & 0xFF];
        }

        if (elementBytes.length > subarraySize) elementBytes = elementBytes.slice(0, subarraySize);
        while (elementBytes.length < subarraySize) elementBytes.push(0);
        bytes.push(...elementBytes);
      } else {
        const token = this.peekToken();
        if (token.startsWith('"')) {
          const strToken = this.parseToken();
          const raw = strToken.substring(1, strToken.length - 1);
          const encoded = encodeToGBK(unescapeString(raw));
          bytes.push(...encoded);
          if (dimensions[0] === 0 || bytes.length < dimensions[0]) bytes.push(0);
        } else {
          bytes.push(this.parseInitializerScalarValue() & 0xFF);
        }
      }
    } while (this.match(','));

    this.expect('}');

    const totalSize = this.getKnownArraySize(dimensions);
    if (totalSize !== null) {
      if (bytes.length > totalSize) bytes.length = totalSize;
      while (bytes.length < totalSize) bytes.push(0);
    }

    return { bytes, topLevelCount };
  }

  private evalConstant(expr: string): number {
    // 1. Recursive macro expansion
    let expanded = expr;
    let limit = 100;
    while (limit-- > 0) {
      let changed = false;
      // Find identifiers
      expanded = expanded.replace(/[a-zA-Z_]\w*/g, (match) => {
        if (this.defines.has(match)) {
          changed = true;
          return this.defines.get(match)!;
        }
        return match;
      });
      if (!changed) break;
    }

    // 2. Evaluate
    try {
      // Safety check: only allow digits, operators, parens, spaces, hex
      // We allow \w for hex (0x...) and identifiers that might be valid (e.g. true/false if supported, or unexpanded)
      // But strictly we should probably limit it.
      // For now, let's try to eval.
      return new Function(`return (${expanded});`)();
    } catch (e) {
      return NaN;
    }
  }

  private getLineInfo(pos: number): {file: string; line: number; col: number} {
    const before = this.src.substring(0, pos);
    const linesBefore = before.split('\n');
    const lineIdx = linesBefore.length - 1; // 0-based index into expanded source
    const col = linesBefore[lineIdx].length + 1;
    if (lineIdx < this.preprocessorMap.length) {
      const entry = this.preprocessorMap[lineIdx];
      return {file: entry.file, line: entry.line, col};
    }
    return {file: '', line: lineIdx + 1, col};
  }

  private _compileFilename: string = '';

  compile(source: string | Buffer, filename: string = ''): string {
    this._compileFilename = filename;
    // Accept either a string or a Buffer. If Buffer, detect encoding.
    if (Buffer.isBuffer(source)) {
      const buf: Buffer = source as Buffer;
      try {
        const tryUtf8 = buf.toString('utf8');
        if (Buffer.from(tryUtf8, 'utf8').equals(buf)) {
          // It's valid UTF-8
          this.src = this.normalizeSourceToGBK(tryUtf8);
        } else {
          // Treat as GBK
          this.src = iconv.decode(buf, 'gbk');
        }
      } catch (e) {
        this.src = iconv.decode(buf, 'gbk');
      }
    } else {
      // source is string
      this.src = this.normalizeSourceToGBK(source as string);
    }
    // Expand preprocessor directives (#include, #ifdef, #define, etc.)
    this.preprocessorMap = [];
    this.src = this.runPreprocessor(this.src, this._compileFilename);
    this.pos = 0;
    this.asm = [];
    this.labelCount = 0;
    this.globals = new Map();
    this.locals = new Map();
    this.globalOffset = 0x2000;
    this.localOffset = 0;
    this.functions = new Map();
    this.breakLabels = [];
    this.continueLabels = [];
    this.structs = new Map();
    this.defines = new Map([
      ['NULL', '0'],
      ['TRUE', '1'],
      ['FALSE', '0'],
      // Official LavaX stdio seek constants (fseek whence)
      ['SEEK_SET', '0'],
      ['SEEK_CUR', '1'],
      ['SEEK_END', '2'],
    ]);
    this.initializers = [];

    try {
      const tempPos = this.pos;
      while (this.pos < this.src.length) {
        this.skipWhitespace();
        const type = this.peekToken();
        if (type === '#') {
          this.parseToken(); // #
          const directive = this.parseToken();
          if (directive === 'define') {
            const key = this.parseToken();
            // Read until newline
            let val = "";
            // Skip horizontal whitespace
            while (this.pos < this.src.length && " \t".includes(this.src[this.pos])) this.pos++;
            const start = this.pos;
            while (this.pos < this.src.length && this.src[this.pos] !== '\n' && this.src[this.pos] !== '\r') {
              this.pos++;
            }
            val = this.src.substring(start, this.pos);
            // Handle // comments
            const commentIdx = val.indexOf('//');
            if (commentIdx !== -1) val = val.substring(0, commentIdx);

            this.defines.set(key, val.trim());
          }
          continue;
        }

        if (!type || !['int', 'char', 'long', 'void', 'addr', 'struct', 'typedef'].includes(type)) {
          // Skip extern declarations entirely (forward decls - actual definition is elsewhere)
          if (type === 'extern') {
            this.parseToken();
            while (this.pos < this.src.length && this.src[this.pos] !== ';' && this.src[this.pos] !== '\n') this.pos++;
            if (this.pos < this.src.length && this.src[this.pos] === ';') this.pos++;
            continue;
          }
          // Skip modifier keywords - re-loop to process the actual type
          if (type === 'const' || type === 'static' || type === 'unsigned' || type === 'signed') {
            this.parseToken();
            continue;
          }
          if (type) this.parseToken(); // Consume unknown top-level or whatever
          continue;
        }

        // Handle struct definitions in pre-scan
        if (type === 'struct') {
          this.parseToken(); // consume 'struct'
          const structName = this.parseToken();
          if (this.match('{')) {
            this.parseStructDefinition(structName);
          } else {
            // struct variable declaration or forward decl - skip
            while (this.pos < this.src.length && this.src[this.pos] !== ';') this.pos++;
            if (this.src[this.pos] === ';') this.pos++;
          }
          continue;
        }

        // Handle typedef in pre-scan (basic - skip it)
        if (type === 'typedef') {
          this.parseToken(); // consume 'typedef'
          let depth = 0;
          while (this.pos < this.src.length) {
            const c = this.src[this.pos];
            if (c === '{') depth++;
            else if (c === '}') depth--;
            else if (c === ';' && depth === 0) { this.pos++; break; }
            this.pos++;
          }
          continue;
        }
        this.parseToken(); // Consume base type
        do {
          let pointerDepth = 0;
          while (this.match('*')) { pointerDepth++; }
          const name = this.parseToken();
          if (this.match('(')) {
            // Pre-scan function to register its existence
            let paramsCount = 0;
            if (!this.match(')')) {
              do {
                this.parseToken(); // type
                while (this.match('*')) { /* consume */ }
                this.parseToken(); // name
                paramsCount++;
              } while (this.match(','));
              this.expect(')');
            }
            this.functions.set(name, { params: paramsCount, returnType: type });

            if (this.match(';')) {
              // Already handled
            } else {
              this.expect('{');
              let depth = 1;
              while (this.pos < this.src.length && depth > 0) {
                const char = this.src[this.pos];
                if (char === '"') {
                  this.pos++;
                  while (this.pos < this.src.length && this.src[this.pos] !== '"') {
                    if (this.src[this.pos] === '\\') this.pos++;
                    this.pos++;
                  }
                  this.pos++;
                } else if (char === "'") {
                  this.pos++;
                  while (this.pos < this.src.length && this.src[this.pos] !== "'") {
                    if (this.src[this.pos] === '\\') this.pos++;
                    this.pos++;
                  }
                  this.pos++;
                } else if (this.src.startsWith('//', this.pos)) {
                  while (this.pos < this.src.length && this.src[this.pos] !== '\n') this.pos++;
                } else if (this.src.startsWith('/*', this.pos)) {
                  this.pos += 2;
                  while (this.pos < this.src.length && !this.src.startsWith('*/', this.pos)) this.pos++;
                  this.pos += 2;
                } else if (char === '{') {
                  depth++;
                  this.pos++;
                } else if (char === '}') {
                  depth--;
                  this.pos++;
                } else {
                  this.pos++;
                }
              }
            }
            break; // functions can't be comma-separated with vars in this simple parser
          } else {
            // Global variable/array
            let size = 1;
            const elementSize = this.getStorageSize(type, pointerDepth);
            const dimensions: number[] = [];
            let isImplicitFirstDim = false;

            while (this.match('[')) {
              if (this.peekToken() === ']') {
                this.parseToken();
                if (dimensions.length > 0) throw new Error("Only the first dimension can be implicit");
                isImplicitFirstDim = true;
                dimensions.push(0);
              } else {
                // Capture expression until ]
                const start = this.pos;
                let depth = 0;
                while (this.pos < this.src.length) {
                  const char = this.src[this.pos];
                  if (char === ']') {
                    if (depth === 0) break;
                    depth--;
                  } else if (char === '[') {
                    depth++;
                  }
                  this.pos++;
                }
                const expr = this.src.substring(start, this.pos);
                // Manually consume ] if loop finished by finding ]
                if (this.src[this.pos] === ']') this.pos++;
                else throw new Error("Expected ']'");

                let dim = this.evalConstant(expr);
                if (isNaN(dim)) throw new Error(`Invalid array dimension: ${expr}`);
                dimensions.push(dim);
              }
            }

            if (dimensions.length > 0) {
              size = dimensions.reduce((a, b) => (b === 0 ? a : a * b), 1);
              if (isImplicitFirstDim) size = 0; // Will be set by initializer
              else {
                // If not implicit, size is product of all dims
                size = dimensions.reduce((a, b) => a * b, 1);
              }
            }

            if (this.match('=')) {
              // Decompiler convention: a global named `g_<hexaddr>` carries its
              // absolute address in the name (e.g. `char g_2004[]` lives at 0x2004).
              // The official binary may have unreferenced bytes before it
              // (0x2000..0x2003 here), so sequential allocation from 0x2000 would
              // shift every global. Resolve the address BEFORE emitting INIT so
              // the initializer targets the right slot.
              let offset = this.globalOffset;
              const gAddrMatch = name.match(/^g_([0-9a-fA-F]+)$/);
              if (gAddrMatch) {
                offset = parseInt(gAddrMatch[1], 16);
              }
              const initializer = this.peekToken();
              if (initializer.startsWith('"')) {
                const str = initializer.substring(1, initializer.length - 1);
                const strRaw = unescapeString(str);
                const bytes = encodeToGBK(strRaw);
                if (size === 0) size = bytes.length + 1;
                // Save INIT for global string
                this.initializers.push(`INIT ${offset} ${bytes.length + 1} ${bytes.join(' ')} 0`);
                this.parseToken(); // consume string
              } else if (initializer === '{') {
                let values: number[] = [];
                let count = 0;
                if (type === 'char' && pointerDepth === 0) {
                  const result = this.parseCharArrayInitializer(dimensions);
                  values = result.bytes;
                  count = result.topLevelCount;
                } else {
                  const parsedValues: number[] = [];
                  count = this.parseInitializerList(parsedValues);
                  values = parsedValues;
                }
                if (size === 0 && isImplicitFirstDim) {
                  // values.length gives actual total element count for both flat and nested initializers.
                  // Using count * innerSize is wrong for flat lists where count = total flat elements.
                  size = values.length;
                }
                // Emit INIT for global array
                const elementSize = this.getStorageSize(type, pointerDepth);
                if (values.length > 0) {
                  const byteValues: number[] = [];
                  for (const v of values) {
                    if (elementSize === 1) byteValues.push(v & 0xFF);
                    else if (elementSize === 2) {
                      byteValues.push(v & 0xFF, (v >> 8) & 0xFF);
                    } else {
                      byteValues.push(v & 0xFF, (v >> 8) & 0xFF, (v >> 16) & 0xFF, (v >> 24) & 0xFF);
                    }
                  }
                  this.initializers.push(`INIT ${offset} ${byteValues.length} ${byteValues.join(' ')}`);
                }
              } else {
                const firstTok = this.parseToken();
                let val: number;
                if (firstTok === '&') {
                  // &globalVar — compile-time constant: address of a global variable
                  const varName = this.parseToken();
                  const gvar = this.globals.get(varName);
                  val = gvar !== undefined ? gvar.offset : NaN;
                } else {
                  val = this.evalConstant(firstTok);
                }
                if (!isNaN(val)) {
                  if (elementSize === 1) this.initializers.push(`INIT ${offset} 1 ${val & 0xFF}`);
                  else if (elementSize === 2) this.initializers.push(`INIT ${offset} 2 ${val & 0xFF} ${(val >> 8) & 0xFF}`);
                  else this.initializers.push(`INIT ${offset} 4 ${val & 0xFF} ${(val >> 8) & 0xFF} ${(val >> 16) & 0xFF} ${(val >> 24) & 0xFF}`);
                }
              }
            }

            if (size === 0) throw new Error(`Array size required for ${name}`);

            // Resolve the decompiler address convention again so the final slot
            // (globals map + globalOffset) matches the INIT target above.
            let offset = this.globalOffset;
            const gAddrMatch = name.match(/^g_([0-9a-fA-F]+)$/);
            if (gAddrMatch) {
              offset = parseInt(gAddrMatch[1], 16);
            }

            this.globals.set(name, { offset, type, size, pointerDepth, dimensions });
            this.globalOffset = offset + size * elementSize;
          }
        } while (this.match(','));
        this.match(';');
      }
      this.pos = tempPos;

      this.asm.push(`SPACE ${this.globalOffset}`);
      this.asm.push(...this.initializers);
      // Main function is the entry point - use JMP not CALL
      // because main should not return, it should exit directly
      this.asm.push('JMP main');

      while (this.pos < this.src.length) {
        this.skipWhitespace();
        if (this.pos >= this.src.length) break;
        this.parseTopLevel();
      }
    } catch (e: any) {
      const info = this.getLineInfo(this.pos);
      const locationStr = `${info.file || 'source'}:${info.line}:${info.col}`;
      const contextStart = Math.max(0, this.pos - 20);
      const contextEnd = Math.min(this.src.length, this.pos + 30);
      const context = this.src.substring(contextStart, contextEnd);
      const pointer = ' '.repeat(this.pos - contextStart) + '^';
      console.error('[COMPILER ERROR]', e.message);
      console.error(`At ${locationStr}`);
      console.error('Context:', context);
      console.error('        ', pointer);
      return `ERROR: ${e.message} at ${locationStr}\nContext: ${context}\n         ${pointer}`;
    }
    this.peepholeOptimize();
    return this.asm.join('\n');
  }

  // Peephole optimizer: combine PUSH_B/W + OP → OP_C patterns
  private peepholeOptimize() {
    const comboOps = new Set(['ADD', 'SUB', 'MUL', 'DIV', 'MOD', 'SHL', 'SHR', 'EQ', 'NEQ', 'GT', 'LT', 'GE', 'LE']);
    const result: string[] = [];
    for (let i = 0; i < this.asm.length; i++) {
      const line = this.asm[i];
      if (i + 1 < this.asm.length && (line.startsWith('PUSH_B ') || line.startsWith('PUSH_W '))) {
        const nextLine = this.asm[i + 1];
        if (comboOps.has(nextLine)) {
          const val = parseInt(line.split(' ')[1], 10);
          if (val >= -32768 && val <= 32767) {
            result.push(`${nextLine}_C ${val}`);
            i++; // skip the OP
            continue;
          }
        }
      }
      result.push(line);
    }
    this.asm = result;
  }

  private peekToken(): string {
    const oldPos = this.pos;
    const token = this.parseToken();
    this.pos = oldPos;
    return token;
  }

  private match(str: string) {
    this.skipWhitespace();
    if (this.peekToken() === str) {
      this.parseToken();
      return true;
    }
    return false;
  }

  private expect(str: string) {
    if (!this.match(str)) throw new Error(`Expected '${str}'`);
  }

  private skipWhitespace() {
    while (this.pos < this.src.length) {
      const c = this.src[this.pos];
      if (/\s/.test(c)) { this.pos++; continue; }
      if (this.src.startsWith('//', this.pos)) {
        while (this.pos < this.src.length && this.src[this.pos] !== '\n') this.pos++;
        continue;
      }
      if (this.src.startsWith('/*', this.pos)) {
        this.pos += 2;
        while (this.pos < this.src.length && !this.src.startsWith('*/', this.pos)) this.pos++;
        this.pos += 2;
        continue;
      }
      break;
    }
  }

  private parseToken(): string {
    this.skipWhitespace();
    const start = this.pos;
    if (this.pos >= this.src.length) return "";

    if (this.src[this.pos] === '"') {
      this.pos++;
      while (this.pos < this.src.length && this.src[this.pos] !== '"') {
        if (this.src[this.pos] === '\\') this.pos++;
        this.pos++;
      }
      this.pos++;
      return this.src.substring(start, this.pos);
    }

    // Handle character literals (single quotes)
    if (this.src[this.pos] === "'") {
      this.pos++;
      while (this.pos < this.src.length && this.src[this.pos] !== "'") {
        if (this.src[this.pos] === '\\') this.pos++;
        this.pos++;
      }
      this.pos++;
      return this.src.substring(start, this.pos);
    }

    const special = "(){}[],;=+-*/%><!&|^~#.:";
    if (special.includes(this.src[this.pos])) {
      let op = this.src[this.pos++];
      if (op === '<' && this.src[this.pos] === '<') {
        op += this.src[this.pos++];
        if (this.src[this.pos] === '=') op += this.src[this.pos++];
      }
      else if (op === '>' && this.src[this.pos] === '>') {
        op += this.src[this.pos++];
        if (this.src[this.pos] === '=') op += this.src[this.pos++];
      }
      else if ((op === '=' || op === '!' || op === '<' || op === '>') && this.src[this.pos] === '=') op += this.src[this.pos++];
      else if ((op === '&' || op === '|') && this.src[this.pos] === op) {
        op += this.src[this.pos++];
        if (this.src[this.pos] === '=') op += this.src[this.pos++];
      }
      else if ((op === '+' || op === '-') && this.src[this.pos] === op) op += this.src[this.pos++];
      else if (op === '-' && this.src[this.pos] === '>') op += this.src[this.pos++];
      else if ("+-*/%&|^!".includes(op) && this.src[this.pos] === '=') op += this.src[this.pos++];
      return op;
    }

    while (this.pos < this.src.length && !/\s/.test(this.src[this.pos]) && !special.includes(this.src[this.pos])) {
      this.pos++;
    }
    return this.src.substring(start, this.pos);
  }

  private parseTopLevel() {
    let type = this.parseToken();
    if (!type) return;

    // Skip modifier keywords, consuming them before the actual type
    while (type === 'extern' || type === 'const' || type === 'static' || type === 'unsigned' || type === 'signed') {
      if (type === 'extern') {
        // extern is a forward declaration — skip the whole statement
        while (this.pos < this.src.length && this.src[this.pos] !== ';' && this.src[this.pos] !== '\n') this.pos++;
        if (this.pos < this.src.length && this.src[this.pos] === ';') this.pos++;
        return;
      }
      type = this.parseToken();
    }

    // Handle struct definition (already pre-scanned, skip the body)
    if (type === 'struct') {
      const structName = this.parseToken();
      if (this.match('{')) {
        // Skip struct body - already parsed in pre-scan
        let depth = 1;
        while (this.pos < this.src.length && depth > 0) {
          const c = this.src[this.pos];
          if (c === '{') depth++;
          else if (c === '}') depth--;
          this.pos++;
        }
        this.match(';');
      } else {
        // struct variable declaration at global scope
        const varName = this.parseToken();
        const structDef = this.structs.get(structName);
        if (structDef && varName) {
          this.globals.set(varName, {
            offset: this.globalOffset,
            type: 'struct:' + structName,
            size: structDef.totalSize,
            pointerDepth: 0
          });
          this.globalOffset += structDef.totalSize;
        }
        this.match(';');
      }
      return;
    }

    // Handle typedef - skip
    if (type === 'typedef') {
      let depth = 0;
      while (this.pos < this.src.length) {
        const c = this.src[this.pos];
        if (c === '{') depth++;
        else if (c === '}') depth--;
        else if (c === ';' && depth === 0) { this.pos++; break; }
        this.pos++;
      }
      return;
    }

    if (!['int', 'char', 'long', 'void', 'addr'].includes(type)) return;
    while (this.match('*')) { /* consume stars */ }
    const name = this.parseToken();
    if (this.match('(')) {
      const params: { name: string, type: string }[] = [];
      if (!this.match(')')) {
        do {
          const pType = this.parseToken();
          let pDepth = 0;
          while (this.match('*')) { pDepth++; }
          const pName = this.parseToken();
          // We cheat a bit and store depth in type for now or just ignore it for params? 
          // No, we need it. 
          // Let's store it in a way we can retrieve.
          // Since params are {name, type}, we might lose depth.
          // Let's hack: type = "int*" if depth 1.
          params.push({ name: pName, type: pType, pointerDepth: pDepth } as any);
        } while (this.match(','));
        this.expect(')');
      }

      if (this.match(';')) return;

      this.expect('{');
      this.asm.push('F_FLAG');
      this.asm.push(`${name}:`);
      this.localOffset = 5;
      this.locals.clear();
      params.forEach((p, i) => {
        // Simple param parsing in parseTopLevel doesn't capture pointer depth properly in 'type' string
        // We'd need to parse stars there too.
        // For now, let's assume params are simple types or we need to fix parseTopLevel param parsing.
        // The params array structure is { name: string, type: string }. 
        // We really should capture depth there.
        // But for this edit, let's update where params are parsed: lines 243-250.
        this.locals.set(p.name, { offset: 5 + i * 4, type: p.type, size: 1, pointerDepth: (p as any).pointerDepth || 0 });
        this.localOffset += 4;
      });
      const localSizePos = this.asm.length;
      this.asm.push('REPLACE_ME_FUNC');
      this.parseBlock();
      // FUNC frameSize paramCount
      // Frame layout: [0-2] saved PC, [3-4] saved BASE, [5+] params, [5+params*4+] locals
      // frameSize = localOffset because localOffset already tracks the max extent of all
      // local variables (including decompiler-generated l_N variables placed at fixed offsets).
      const frameSize = this.localOffset;
      this.asm[localSizePos] = `FUNC ${frameSize} ${params.length}`;

      // For main function (void main), we should use EXIT not RET
      // because there's nowhere to return to
      if (name === 'main') {
        // Main should exit directly, not return
        // If there's no explicit return, add EXIT
        const lastInsn = this.asm[this.asm.length - 1].trim();
        if (!lastInsn.startsWith('RET') && !lastInsn.startsWith('EXIT')) {
          this.asm.push('EXIT');
        }
      } else {
        if (type !== 'void') {
          this.asm.push('PUSH_B 0');
        }
        this.asm.push('RET');
      }
      this.locals = new Map();
      this.localOffset = 0;
    } else {
      // Global already handled in pre-scan, but let's skip it and its initializer
      let depth = 0;
      while (this.pos < this.src.length) {
        const c = this.src[this.pos];
        if (c === '{') depth++;
        else if (c === '}') depth--;
        else if (c === ';' && depth === 0) {
          this.pos++;
          break;
        }
        this.pos++;
      }
    }
  }
  private parseBlock() {
    while (this.pos < this.src.length) {
      this.skipWhitespace();
      if (this.src[this.pos] === '}') {
        this.pos++;
        break;
      }
      this.parseStatement();
    }
  }

  private parseStatement() {
    this.skipWhitespace();
    const token = this.peekToken();
    if (!token) return;

    // Empty statement: just a semicolon (e.g. while(cond); or standalone ;)
    if (token === ';') {
      this.parseToken();
      return;
    }

    // Nested bare block `{ ... }` (official sources use them as scoping)
    if (token === '{') {
      this.parseToken();
      this.parseBlock();
      return;
    }

    // C-style label definition: `identifier :` (goto target, e.g. `exit_SetMark:`)
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(token) && this.peekNextToken() === ':') {
      this.parseToken(); // identifier
      this.parseToken(); // ':'
      this.asm.push(`${token}:`);
      return;
    }

    if (token.endsWith(':')) {
      this.parseToken();
      this.asm.push(token);
      return;
    }

    if (token === 'struct') {
      // Local struct variable declaration
      this.parseToken(); // consume 'struct'
      const structTypeName = this.parseToken();
      const structDef = this.structs.get(structTypeName);
      if (!structDef) throw new Error(`Unknown struct type: ${structTypeName}`);
      do {
        const varName = this.parseToken();
        // Register the local variable with struct type
        this.locals.set(varName, {
          offset: this.localOffset,
          type: 'struct:' + structTypeName,
          size: structDef.totalSize,
          pointerDepth: 0
        });
        this.localOffset += structDef.totalSize;
      } while (this.match(','));
      this.expect(';');
      return;
    }

    if (token === 'const' || token === 'static') {
      this.parseToken(); // consume modifier, then re-parse as a regular statement
      this.parseStatement();
      return;
    }

    if (token === 'int' || token === 'char' || token === 'long' || token === 'void' || token === 'addr') {
      this.parseToken();
      do {
        let pointerDepth = 0;
        while (this.match('*')) { pointerDepth++; }
        const name = this.parseToken();
        let size = 1;
        const elementSize = this.getStorageSize(token, pointerDepth);
        const dimensions: number[] = [];

        // Decompiler-generated locals: l_<offset> encodes the byte offset from base.
        // When present, place the variable at that exact offset instead of allocating
        // sequentially, so the recompiled frame layout matches the original binary.
        const decompLocalMatch = /^l_(\d+)$/.exec(name);
        const fixedOffset = decompLocalMatch ? parseInt(decompLocalMatch[1], 10) : -1;
        let isImplicitFirstDim = false;

        while (this.match('[')) {
          if (this.peekToken() === ']') {
            this.parseToken();
            if (dimensions.length > 0) throw new Error("Only the first dimension can be implicit");
            isImplicitFirstDim = true;
            dimensions.push(0);
          } else {
            const start = this.pos;
            let depth = 0;
            while (this.pos < this.src.length) {
              const char = this.src[this.pos];
              if (char === ']') {
                if (depth === 0) break;
                depth--;
              } else if (char === '[') {
                depth++;
              }
              this.pos++;
            }
            const expr = this.src.substring(start, this.pos);
            this.expect(']');
            const dim = this.evalConstant(expr);
            if (isNaN(dim)) throw new Error(`Invalid array dimension: ${expr}`);
            dimensions.push(dim);
          }
        }

        if (dimensions.length > 0) {
          size = dimensions.reduce((a, b) => (b === 0 ? a : a * b), 1);
          if (isImplicitFirstDim) size = 0;
        }

        if (this.match('=')) {
          const initializerToken = this.peekToken();
          if (initializerToken.startsWith('"')) {
            const str = initializerToken.substring(1, initializerToken.length - 1);
            const bytes = encodeToGBK(unescapeString(str));
            if (size === 0) size = bytes.length + 1;

            if (token !== 'char' || pointerDepth > 0) {
              throw new Error(`String initializer requires char array: ${name}`);
            }
            if (size < bytes.length + 1) {
              throw new Error(`Initializer too long for ${name}`);
            }

            this.parseToken();
            const addr = fixedOffset >= 0 ? fixedOffset : this.localOffset;
            this.locals.set(name, { offset: addr, type: token, size, pointerDepth, dimensions });
            if (fixedOffset >= 0) {
              this.localOffset = Math.max(this.localOffset, addr + size * elementSize);
            } else {
              this.localOffset += size * elementSize;
            }
            this.emitBytewiseLocalInit(addr, [...bytes, 0]);
            continue;
          } else if (initializerToken === '{') {
            // Local array initialization with list
            let values: number[] = [];
            let count = 0;
            if (token === 'char' && pointerDepth === 0) {
              const result = this.parseCharArrayInitializer(dimensions);
              values = result.bytes;
              count = result.topLevelCount;
            } else {
              const parsedValues: number[] = [];
              count = this.parseInitializerList(parsedValues);
              values = parsedValues;
            }
            if (size === 0 && isImplicitFirstDim) {
              // values.length gives actual total element count for both flat and nested initializers.
              // Using count * innerSize is wrong for flat lists where count = total flat elements.
              size = values.length;
            }
            if (size === 0) throw new Error(`Array size required for ${name}`);

            const baseAddr = fixedOffset >= 0 ? fixedOffset : this.localOffset;
            this.locals.set(name, { offset: baseAddr, type: token, size, pointerDepth, dimensions });
            if (fixedOffset >= 0) {
              this.localOffset = Math.max(this.localOffset, baseAddr + size * elementSize);
            } else {
              this.localOffset += size * elementSize;
            }

            // Generate initialization code
            // We need to store values into the allocated stack space
            // The stack space corresponds to [baseAddr, baseAddr + size*elementSize) relative to BP

            // For each value in values, store it to the appropriate offset
            for (let i = 0; i < values.length; i++) {
              const val = values[i];
              const offset = baseAddr + i * elementSize;

              // 1. Push value first
              this.pushLiteral(val);

              // 2. Pre-computed handle: offset | handleType | HANDLE_BASE_EBP
              let handleType = 0x10000; // HANDLE_TYPE_BYTE
              if (pointerDepth > 0) handleType = 0x40000;
              else if (token === 'int') handleType = 0x20000;
              else if (token === 'long' || token === 'addr') handleType = 0x40000;
              this.asm.push(`PUSH_D ${offset | handleType | 0x800000}`);
              this.asm.push('SWAP');

              // 3. Store
              this.asm.push('STORE');
              // 4. Pop result of store (which is the value)
              this.asm.push('POP');
            }

            // We have handled initialization, so we don't need the generic assignment parsing below
            // which expects a single expression.
            continue;
          }

          if (size === 0) throw new Error(`Array size required for ${name}`);
          const addr = fixedOffset >= 0 ? fixedOffset : this.localOffset;
          this.locals.set(name, { offset: addr, type: token, size, pointerDepth, dimensions });
          if (fixedOffset >= 0) {
            this.localOffset = Math.max(this.localOffset, addr + size * elementSize);
          } else {
            this.localOffset += size * elementSize;
          }

          // Parse the value expression first
          this.parseExpression();
          // Then get address for the destination variable
          // For pointer variables (pointerDepth > 0), they store a full handle (24-bit),
          // so we treat them as DWORD (4-byte) storage.
          // We use PUSH_W + PUSH_D 0x800000 + OR to avoid pre-baked type bits from LEA.
          if (pointerDepth > 0) {
            // Pointer variable: store as DWORD (handle is 24-bit)
            this.asm.push(`PUSH_W ${addr}`);
            this.asm.push('PUSH_D 0x800000');
            this.asm.push('OR');
            this.asm.push('PUSH_D 0x40000');
            this.asm.push('OR');
          } else {
            // Normal variable: use pre-computed handle
            let handleType = 0x10000;
            if (token === 'int') handleType = 0x20000;
            else if (token === 'long' || token === 'addr') handleType = 0x40000;
            this.asm.push(`PUSH_D ${addr | handleType | 0x800000}`);
          }
          this.asm.push('SWAP');
          this.asm.push('STORE');
          this.asm.push('POP');
        } else {
          if (size === 0) throw new Error(`Array size required for ${name}`);
          const unInitAddr = fixedOffset >= 0 ? fixedOffset : this.localOffset;
          this.locals.set(name, { offset: unInitAddr, type: token, size, pointerDepth });
          if (fixedOffset >= 0) {
            this.localOffset = Math.max(this.localOffset, unInitAddr + size * elementSize);
          } else {
            this.localOffset += size * elementSize;
          }
        }
      } while (this.match(','));
      this.expect(';');
    } else if (token === 'if') {
      this.parseToken();
      this.expect('(');
      this.parseExpression();
      this.expect(')');
      const labelElse = `L_ELSE_${this.labelCount++}`;
      const labelEnd = `L_END_${this.labelCount++}`;
      this.asm.push('POP');
      this.asm.push(`JZ ${labelElse}`);
      this.parseInnerStatement();
      if (this.match('else')) {
        this.asm.push(`JMP ${labelEnd}`);
        this.asm.push(`${labelElse}:`);
        this.parseInnerStatement();
        this.asm.push(`${labelEnd}:`);
      } else {
        this.asm.push(`${labelElse}:`);
      }
    } else if (token === 'while') {
      this.parseToken();
      const labelStart = `L_WHILE_${this.labelCount++}`;
      const labelEnd = `L_WEND_${this.labelCount++}`;
      this.asm.push(`${labelStart}:`);
      this.expect('(');
      this.parseExpression();
      this.expect(')');
      this.asm.push('POP');
      this.asm.push(`JZ ${labelEnd}`);
      this.breakLabels.push(labelEnd);
      this.continueLabels.push(labelStart);
      this.parseInnerStatement();
      this.breakLabels.pop();
      this.continueLabels.pop();
      this.asm.push(`JMP ${labelStart}`);
      this.asm.push(`${labelEnd}:`);
    } else if (token === 'do') {
      this.parseToken();
      const labelStart = `L_DO_${this.labelCount++}`;
      const labelContinue = `L_DOCONT_${this.labelCount++}`;
      const labelEnd = `L_DOEND_${this.labelCount++}`;
      this.asm.push(`${labelStart}:`);
      this.breakLabels.push(labelEnd);
      this.continueLabels.push(labelContinue);
      this.parseInnerStatement();
      this.breakLabels.pop();
      this.continueLabels.pop();
      this.asm.push(`${labelContinue}:`);
      this.expect('while');
      this.expect('(');
      this.parseExpression();
      this.expect(')');
      // Official LavaX accepts `do { ... } while (cond)` without the trailing
      // semicolon; some official sources omit it.
      if (this.peekToken() === ';') this.parseToken();
      this.asm.push('POP');
      this.asm.push(`JNZ ${labelStart}`);
      this.asm.push(`${labelEnd}:`);
    } else if (token === 'switch') {
      this.parseToken();
      this.expect('(');
      this.parseExpression();
      this.expect(')');
      this.expect('{');
      // switch expression is on stack
      const labelEnd = `L_SWEND_${this.labelCount++}`;
      this.breakLabels.push(labelEnd);
      // Parse case labels and body
      // Strategy: collect all case values and generate dispatch code
      // Each case: DUP, PUSH_B caseVal, EQ, JNZ caseLabel
      // After all cases: JMP default/end
      const caseLabels: { val: number | null, label: string }[] = [];
      const caseStmts: { label: string, stmts: string[] }[] = [];
      // Parse all case/default blocks
      while (true) {
        this.skipWhitespace();
        if (this.pos >= this.src.length || this.src[this.pos] === '}') break;
        const nextTok = this.peekToken();
        if (nextTok === 'case') {
          this.parseToken(); // consume 'case'
          // Capture expression until ':'
          const start = this.pos;
          while (this.pos < this.src.length && this.src[this.pos] !== ':') this.pos++;
          const expr = this.src.substring(start, this.pos).trim();
          this.expect(':');
          const val = this.evalConstant(expr);
          const caseLabel = `L_CASE_${this.labelCount++}`;
          caseLabels.push({ val, label: caseLabel });
          // Collect statements until next case/default/}
          const savedAsm = this.asm;
          this.asm = [];
          while (true) {
            this.skipWhitespace();
            if (this.pos >= this.src.length) break;
            const peekTok = this.peekToken();
            if (peekTok === 'case' || peekTok === 'default' || peekTok === 'default:' || peekTok === '}') break;
            this.parseStatement();
          }
          const stmts = this.asm;
          this.asm = savedAsm;
          caseStmts.push({ label: caseLabel, stmts });
        } else if (nextTok === 'default' || nextTok === 'default:') {
          this.parseToken(); // consume 'default' or 'default:'
          // If we got 'default' (without ':'), consume the ':' separately
          if (nextTok === 'default') this.expect(':');
          const caseLabel = `L_CASE_${this.labelCount++}`;
          caseLabels.push({ val: null, label: caseLabel }); // null = default
          const savedAsm = this.asm;
          this.asm = [];
          while (true) {
            this.skipWhitespace();
            if (this.pos >= this.src.length) break;
            const peekTok = this.peekToken();
            if (peekTok === 'case' || peekTok === 'default' || peekTok === 'default:' || peekTok === '}') break;
            this.parseStatement();
          }
          const stmts = this.asm;
          this.asm = savedAsm;
          caseStmts.push({ label: caseLabel, stmts });
        } else {
          // Unexpected - break
          break;
        }
      }
      this.expect('}');
      this.breakLabels.pop();
      // Emit dispatch code
      // switch value is on stack, we'll DUP for each comparison
      for (const c of caseLabels) {
        if (c.val !== null) {
          this.asm.push('DUP');
          this.pushLiteral(c.val);
          this.asm.push('EQ');
          this.asm.push('POP');
          this.asm.push(`JNZ ${c.label}`);
        }
      }
      // Check for default case
      const defaultCase = caseLabels.find(c => c.val === null);
      if (defaultCase) {
        this.asm.push(`JMP ${defaultCase.label}`);
      } else {
        this.asm.push(`JMP ${labelEnd}`);
      }
      // Emit case bodies
      for (const cs of caseStmts) {
        this.asm.push(`${cs.label}:`);
        this.asm.push(...cs.stmts);
      }
      // Pop the switch expression value
      this.asm.push(`${labelEnd}:`);
      this.asm.push('POP'); // pop the original switch expression value
    } else if (token === 'for') {
      this.parseToken();
      this.expect('(');
      if (!this.match(';')) { this.parseExprStmt(); this.expect(';'); }
      const labelStart = `L_FOR_${this.labelCount++}`;
      const labelEnd = `L_FEND_${this.labelCount++}`;
      const labelStep = `L_FSTEP_${this.labelCount++}`;
      this.asm.push(`${labelStart}:`);
      if (!this.match(';')) { this.parseExpression(); this.asm.push('POP'); this.asm.push(`JZ ${labelEnd}`); this.expect(';'); }
      let stepExprStart = this.pos;
      let parenDepth = 0;
      while (true) {
        if (this.src[this.pos] === '(') parenDepth++;
        if (this.src[this.pos] === ')') {
          if (parenDepth === 0) break;
          parenDepth--;
        }
        this.pos++;
      }
      let stepExprEnd = this.pos;
      this.expect(')');
      this.breakLabels.push(labelEnd);
      this.continueLabels.push(labelStep);
      this.parseInnerStatement();
      this.breakLabels.pop();
      this.continueLabels.pop();
      this.asm.push(`${labelStep}:`);
      const savedPos = this.pos;
      this.pos = stepExprStart;
      if (this.pos < stepExprEnd) { this.parseExprStmt(); }
      this.pos = savedPos;
      this.asm.push(`JMP ${labelStart}`);
      this.asm.push(`${labelEnd}:`);
    } else if (token === 'goto') {
      this.parseToken();
      const label = this.parseToken();
      this.asm.push(`JMP ${label}`);
      this.expect(';');
    } else if (token === 'break') {
      this.parseToken();
      if (this.breakLabels.length === 0) throw new Error("break outside of loop");
      this.asm.push(`JMP ${this.breakLabels[this.breakLabels.length - 1]}`);
      this.expect(';');
    } else if (token === 'continue') {
      this.parseToken();
      if (this.continueLabels.length === 0) throw new Error("continue outside of loop");
      this.asm.push(`JMP ${this.continueLabels[this.continueLabels.length - 1]}`);
      this.expect(';');
    } else if (token === 'return') {
      this.parseToken();
      if (!this.match(';')) {
        this.parseExpression();
        this.expect(';');
      }
      this.asm.push('RET');
    } else {
      this.parseExprStmt();
      this.expect(';');
    }
  }

  private parseInnerStatement() {
    if (this.match('{')) this.parseBlock();
    else this.parseStatement();
  }

  private parseExprStmt() {
    const hasValue = this.parseExpression();
    if (hasValue) {
      this.asm.push('POP');
    }
  }

  private peekNextToken(): string {
    const oldPos = this.pos;
    this.parseToken();
    const next = this.peekToken();
    this.pos = oldPos;
    return next;
  }

  private parseExpression(): boolean {
    return this.parseAssignment();
  }

  private parseAssignment(): boolean {
    const token = this.peekToken();

    // Support (type *)ptr = value  (LavaX pointer-cast lvalue)
    const savedPosCast = this.pos;
    const savedAsmLenCast = this.asm.length;
    if (this.match('(')) {
      const castType = this.parseToken();
      if (['int', 'char', 'long', 'float', 'addr'].includes(castType)) {
        let pDepth = 0;
        while (this.match('*')) pDepth++;
        if (pDepth > 0 && this.match(')')) {
          this.parseUnary(); // parse the pointer expression onto the stack
          const castOp = this.peekToken();
          const isCastCompound = castOp.endsWith('=') && castOp.length > 1 && !['==', '!=', '<=', '>='].includes(castOp);
          if (castOp === '=' || isCastCompound) {
            this.parseToken(); // consume =
            // CPTR/CIPTR/CLPTR strips upper bits and sets the cast type.
            if (castType === 'char') this.asm.push('CPTR');
            else if (castType === 'int') this.asm.push('CIPTR');
            else this.asm.push('CLPTR'); // long, addr, float
            if (isCastCompound) {
              this.asm.push('DUP');
              this.asm.push('LD_IND');
              this.parseExpression();
              this.emitCompoundOp(castOp);
            } else {
              this.parseExpression();
            }
            this.asm.push('STORE');
            return true;
          }
        }
      }
      this.pos = savedPosCast;
      this.asm.length = savedAsmLenCast;
    }

    // Support *ptr = value
    const savedPos = this.pos;
    const savedAsmLen = this.asm.length;
    if (this.match('*')) {
      try {
        // ... (existing *ptr logic)
        let handleType = '0x10000';
        const savedPos2 = this.pos;
        const possibleVar = this.parseToken();
        const variable = this.locals.get(possibleVar) || this.globals.get(possibleVar);
        if (variable && variable.pointerDepth > 0) {
          if (variable.type === 'int') handleType = '0x20000';
          else if (variable.type === 'long' || variable.type === 'addr') handleType = '0x40000';
        }
        this.pos = savedPos2;
        this.parseUnary(); // Stack: [..., addr]
        const op = this.peekToken();
        const isCompound = op.endsWith('=') && op.length > 1 && !['==', '!=', '<=', '>='].includes(op);
        if (op === '=' || isCompound) {
          this.parseToken(); // consume op
          // Apply type via CPTR/CIPTR/CLPTR (strips upper bits, sets type).
          if (handleType === '0x10000') this.asm.push('CPTR');
          else if (handleType === '0x20000') this.asm.push('CIPTR');
          else this.asm.push('CLPTR');
          if (isCompound) {
            this.asm.push('DUP');
            this.asm.push('LD_IND');
            this.parseExpression();
            this.emitCompoundOp(op);
          } else {
            this.parseExpression();
          }
          this.asm.push('STORE');
          // Result of assignment is the value, so it leaves 1 value on stack
          return true;
        }
      } catch (e) { /* Fallthrough */ }
      this.pos = savedPos;
      this.asm.length = savedAsmLen;
    }

    const variable = (token && (this.locals.get(token) || this.globals.get(token))) || null;
    const isLocal = token ? this.locals.has(token) : false;

    if (variable) {
      const oldPos = this.pos;
      const oldAsmLen = this.asm.length;
      this.parseToken(); // consume name

      // Struct member assignment: var.member = expr or var->member = expr
      if (variable.type.startsWith('struct:') && (this.peekToken() === '.' || this.peekToken() === '->')) {
        this.parseToken(); // consume '.' or '->'
        const memberName = this.parseToken();
        const member = this.resolveStructMember(token!, memberName, isLocal);
        if (!member) throw new Error(`Unknown member '${memberName}' in struct`);
        const op = this.peekToken();
        const isCompound = op.endsWith('=') && op.length > 1 && !['==', '!=', '<=', '>='].includes(op);
        if (op === '=' || isCompound) {
          this.parseToken(); // consume op
          const opSuffix = member.type === 'char' ? 'B' : (member.type === 'int' ? 'W' : 'D');
          if (isCompound) {
            const ldPrefix = isLocal ? 'LD_L' : 'LD_G';
            this.asm.push(`${ldPrefix}_${opSuffix} ${member.offset}`);
            this.parseAssignment();
            this.emitCompoundOp(op);
          } else {
            this.parseAssignment();
          }
          this.emitVarHandle(member, isLocal);
          this.asm.push('SWAP');
          this.asm.push('STORE');
          return true;
        }
        // Not an assignment - rollback
        this.pos = oldPos;
        this.asm.length = oldAsmLen;
        return this.parseLogicalOr();
      }

      if (this.match('[')) {
        this.parseExpression();
        this.expect(']');
        let dimIdx = 1;
        while (this.match('[')) {
          if (variable.dimensions && dimIdx < variable.dimensions.length) {
            const nextDim = variable.dimensions[dimIdx];
            this.pushLiteral(nextDim);
            this.asm.push('MUL');
            this.parseExpression();
            this.asm.push('ADD');
            dimIdx++;
          } else {
            this.parseExpression();
            this.asm.push('ADD');
          }
          this.expect(']');
        }
        const op = this.peekToken();
        const isCompound = op.endsWith('=') && op.length > 1 && !['==', '!=', '<=', '>='].includes(op);
        if (op === '=' || isCompound) {
          this.parseToken(); // consume op
          const elementSize = this.getVariableElementSize(variable);
          if (elementSize > 1) {
            this.pushLiteral(elementSize);
            this.asm.push('MUL');
          }
          let usedLea = false;
          if (variable.pointerDepth > 0 && variable.size === 1) {
            // Pointer subscript assignment: load pointer value and add byte offset
            const ptrLoadOp = isLocal ? 'LD_L_D' : 'LD_G_D';
            this.asm.push(`${ptrLoadOp} ${variable.offset}`);
            this.asm.push('SWAP');
            this.asm.push('ADD');
          } else if (isLocal) {
            if (variable.type === 'char' && !variable.pointerDepth) {
              this.asm.push(`LEA_L_B ${variable.offset}`);
              usedLea = true;
            } else {
              this.pushLiteral(variable.offset);
              this.asm.push('ADD');
              this.asm.push('PUSH_D 0x800000');
              this.asm.push('OR');
            }
          } else {
            if (variable.type === 'char' && !variable.pointerDepth) {
              this.asm.push(`LEA_G_B ${variable.offset}`);
              usedLea = true;
            } else {
              this.pushLiteral(variable.offset);
              this.asm.push('ADD');
            }
          }
          if (!usedLea) {
            const handleType = variable.pointerDepth > 1 ? '0x40000'
              : (variable.type === 'char' ? '0x10000' : (variable.type === 'int' ? '0x20000' : '0x40000'));
            this.asm.push(`PUSH_D ${handleType}`);
            this.asm.push('OR');
          }
          if (isCompound) {
            this.asm.push('DUP');
            this.asm.push('LD_IND');
            this.parseAssignment();
            this.emitCompoundOp(op);
          } else {
            this.parseAssignment();
          }
          this.asm.push('STORE');
          return true;
        }
        // Not an assignment - rollback both pos and asm
        this.pos = oldPos;
        this.asm.length = oldAsmLen;
      } else {
        const op = this.peekToken();
        const isCompound = op.endsWith('=') && op.length > 1 && !['==', '!=', '<=', '>='].includes(op);
        if (op === '=' || isCompound) {
          this.parseToken(); // consume op

          // For compound assignment (e.g., i = i + 1):
          // We need to evaluate the right side expression first, then store
          // The correct order is:
          // 1. Parse right side expression (new value)
          // 2. Get address
          // 3. SWAP to get [value, addr]
          // 4. STORE

          const opPrefix = isLocal ? 'LEA_L' : 'LEA_G';
          // Pointer variables store a 24-bit handle (4 bytes), must use D suffix
          const opSuffix = (variable as any).pointerDepth > 0 ? 'D' :
            (variable.type === 'char' ? 'B' : (variable.type === 'int' ? 'W' : 'D'));
          if (isCompound) {
            const ldPrefix = isLocal ? 'LD_L' : 'LD_G';
            this.asm.push(`${ldPrefix}_${opSuffix} ${variable.offset}`);
            this.parseAssignment();
            this.emitCompoundOp(op);
          } else {
            this.parseAssignment();
          }

          // Now get the address and prepare for store
          // Use pre-computed handle (offset | type | baseFlags)
          this.emitVarHandle(variable, isLocal);
          this.asm.push('SWAP');
          this.asm.push('STORE');
          return true;
        }
        this.pos = oldPos;
      }
    }
    return this.parseLogicalOr();
  }

  private parseLogicalOr(): boolean {
    let hasValue = this.parseLogicalAnd();
    while (true) {
      if (this.match('||')) {
        this.parseLogicalAnd();
        this.asm.push('L_OR');
        hasValue = true;
      } else break;
    }
    return hasValue;
  }

  private parseLogicalAnd(): boolean {
    let hasValue = this.parseBitwiseOr();
    while (true) {
      if (this.match('&&')) {
        this.parseBitwiseOr();
        this.asm.push('L_AND');
        hasValue = true;
      } else break;
    }
    return hasValue;
  }

  private parseBitwiseOr(): boolean {
    let hasValue = this.parseBitwiseXor();
    while (true) {
      if (this.match('|')) {
        this.parseBitwiseXor();
        this.asm.push('OR');
        hasValue = true;
      } else break;
    }
    return hasValue;
  }

  private parseBitwiseXor(): boolean {
    let hasValue = this.parseBitwiseAnd();
    while (true) {
      if (this.match('^')) {
        this.parseBitwiseAnd();
        this.asm.push('XOR');
        hasValue = true;
      } else break;
    }
    return hasValue;
  }

  private parseBitwiseAnd(): boolean {
    let hasValue = this.parseEquality();
    while (true) {
      if (this.match('&')) {
        this.parseEquality();
        this.asm.push('AND');
        hasValue = true;
      } else break;
    }
    return hasValue;
  }

  private parseEquality(): boolean {
    let hasValue = this.parseRelational();
    while (true) {
      if (this.match('==')) { this.parseRelational(); this.asm.push('EQ'); hasValue = true; }
      else if (this.match('!=')) { this.parseRelational(); this.asm.push('NEQ'); hasValue = true; }
      else break;
    }
    return hasValue;
  }

  private parseRelational(): boolean {
    let hasValue = this.parseShift();
    while (true) {
      if (this.match('<')) { this.parseShift(); this.asm.push('LT'); hasValue = true; }
      else if (this.match('>')) { this.parseShift(); this.asm.push('GT'); hasValue = true; }
      else if (this.match('<=')) { this.parseShift(); this.asm.push('LE'); hasValue = true; }
      else if (this.match('>=')) { this.parseShift(); this.asm.push('GE'); hasValue = true; }
      else break;
    }
    return hasValue;
  }

  private parseShift(): boolean {
    let hasValue = this.parseAdditive();
    while (true) {
      if (this.match('<<')) { this.parseAdditive(); this.asm.push('SHL'); hasValue = true; }
      else if (this.match('>>')) { this.parseAdditive(); this.asm.push('SHR'); hasValue = true; }
      else break;
    }
    return hasValue;
  }

  private parseAdditive(): boolean {
    let hasValue = this.parseTerm();
    while (true) {
      if (this.match('+')) { this.parseTerm(); this.asm.push('ADD'); hasValue = true; }
      else if (this.match('-')) { this.parseTerm(); this.asm.push('SUB'); hasValue = true; }
      else break;
    }
    return hasValue;
  }

  private parseTerm(): boolean {
    let hasValue = this.parseUnary();
    while (true) {
      if (this.match('*')) { this.parseUnary(); this.asm.push('MUL'); hasValue = true; }
      else if (this.match('/')) { this.parseUnary(); this.asm.push('DIV'); hasValue = true; }
      else if (this.match('%')) { this.parseUnary(); this.asm.push('MOD'); hasValue = true; }
      else break;
    }
    return hasValue;
  }

  private parseUnary(): boolean {
    if (this.match('++')) {
      const token = this.parseToken();
      const variable = this.locals.get(token) || this.globals.get(token);
      const isLocal = this.locals.has(token);
      if (variable) {
        this.emitVarHandle(variable, isLocal);
        this.asm.push('INC_PRE');
        return true;
      } else {
        throw new Error(`++ requires lvalue, got ${token} `);
      }
    } else if (this.match('--')) {
      const token = this.parseToken();
      const variable = this.locals.get(token) || this.globals.get(token);
      const isLocal = this.locals.has(token);
      if (variable) {
        this.emitVarHandle(variable, isLocal);
        this.asm.push('DEC_PRE');
        return true;
      } else {
        throw new Error(`-- requires lvalue, got ${token} `);
      }
    } else if (this.match('+')) {
      // Unary plus: just parse the expression (no code generation needed)
      this.parseUnary();
      return true;
    } else if (this.match('(')) {
      const savedPos = this.pos;
      const token = this.parseToken();
      if (['int', 'char', 'long', 'void', 'addr', 'float'].includes(token)) {
        let pointerDepth = 0;
        while (this.match('*')) { pointerDepth++; }
        this.expect(')');
        this.parseUnary();
        if (pointerDepth > 0) {
          // LavaX (type *) reads from the address stored in the expression.
          // CPTR/CIPTR/CLPTR strips upper bits and sets correct type, then LD_IND reads.
          if (token === 'char') this.asm.push('CPTR');
          else if (token === 'int') this.asm.push('CIPTR');
          else this.asm.push('CLPTR'); // long, addr, float
          this.asm.push('LD_IND');
          return true;
        }
        return true;
      }
      this.pos = savedPos;
      const res = this.parseExpression();
      this.expect(')');
      return res;
    } else if (this.match('*')) {
      const savedPos = this.pos;
      const possibleVar = this.parseToken();
      const variable = this.locals.get(possibleVar) || this.globals.get(possibleVar);
      this.pos = savedPos;
      this.parseUnary();
      // If the expression is a pointer variable (pointerDepth > 0), the value on the stack
      // is already a complete handle (HANDLE_BASE_EBP | type | offset), loaded with LD_L_D.
      // We should NOT OR additional type bits - just call LD_IND directly.
      // If the pointer came from an expression (not a direct variable), we may need type bits.
      if (variable && (variable as any).pointerDepth > 0) {
        // C-style typed pointer: apply the declared element type, then LD_IND.
        if (variable.type === 'int') this.asm.push('CIPTR');
        else if (variable.type === 'long' || variable.type === 'addr') this.asm.push('CLPTR');
        else this.asm.push('CPTR'); // char
      } else {
        // LavaX-style: * is shorthand for (char *) - always read 1 byte.
        this.asm.push('CPTR');
      }
      this.asm.push('LD_IND');
      return true;
    } else if (this.match('&')) {
      const token = this.peekToken();
      const variable = this.locals.get(token) || this.globals.get(token);
      const isLocal = this.locals.has(token);
      if (variable) {
        this.parseToken();
        // Determine the type bits for the element the pointer points to
        const ptrElemDepth = (variable as any).pointerDepth > 0 ? 1 : 0;
        const ptrHandleType = ptrElemDepth > 0 ? '0x40000'
          : (variable.type === 'char' ? '0x10000' : (variable.type === 'int' ? '0x20000' : '0x40000'));
        if (this.match('[')) {
          this.parseExpression();
          this.expect(']');
          const elementSize = this.getVariableElementSize(variable);
          this.asm.push(`PUSH_B ${elementSize}`);
          this.asm.push('MUL');
          if (isLocal) {
            this.asm.push(`PUSH_W ${variable.offset}`);
            this.asm.push('ADD');
            this.asm.push('LEA_L_PH 0');
          } else {
            this.asm.push(`PUSH_W ${variable.offset}`);
            this.asm.push('ADD');
          }
          // Add type bits so LD_IND knows how many bytes to read/write
          this.asm.push(`PUSH_D ${ptrHandleType}`);
          this.asm.push('OR');
        } else {
          // For &variable, produce an absolute (not EBP-relative) raw address.
          // Type bits are applied at the dereference site (CPTR/CIPTR/CLPTR), so no
          // need to embed them here. This also avoids spurious globals in the decompiler.
          if (isLocal) {
            this.asm.push(`LEA_ABS ${variable.offset}`);
          } else {
            this.asm.push(`PUSH_W ${variable.offset}`);
          }
        }
        return true;
      } else {
        throw new Error(`& requires lvalue, got ${token} `);
      }
    } else if (this.match('-')) {
      this.parseUnary();
      this.asm.push('NEG');
      return true;
    } else if (this.match('!')) {
      this.parseUnary();
      this.asm.push('L_NOT');
      return true;
    } else if (this.match('~')) {
      this.parseUnary();
      this.asm.push('NOT');
      return true;
    } else {
      return this.parseFactor();
    }
  }

  private parseFactor(): boolean {
    const token = this.peekToken();
    if (!token) return false;

    if (token === '(') {
      this.parseToken();
      const hasVal = this.parseExpression();
      this.expect(')');
      return hasVal;
    } else if (token.match(/^0x[0-9a-fA-F]+$/)) {
      this.parseToken();
      this.pushLiteral(parseInt(token.substring(2), 16));
      return true;
    } else if (token.match(/^[0-9]+$/)) {
      this.parseToken();
      this.pushLiteral(parseInt(token));
      return true;
    } else if (token.startsWith('"')) {
      this.parseToken();
      this.asm.push(`PUSH_STR ${token}`);
      return true;
    } else if (token.startsWith("'")) {
      this.parseToken();
      this.pushLiteral(this.parseCharLiteral(token));
      return true;
    } else if (token === '_TEXT') {
      this.parseToken();
      this.asm.push('LD_TEXT');
      return true;
    } else if (token === '_GRAPH') {
      this.parseToken();
      this.asm.push('LD_GRAP');
      return true;
    } else if (token === '_GBUF') {
      this.parseToken();
      this.asm.push('LD_GBUF');
      return true;
    } else if (this.functions.has(token) || SystemOp[token as keyof typeof SystemOp] !== undefined) {
      this.parseToken();
      const func = this.functions.get(token);
      this.expect('(');
      const isVariadic = token === 'printf' || token === 'sprintf';
      const args: string[][] = [];
      if (!this.match(')')) {
        do {
          const currentAsm = this.asm;
          this.asm = [];
          this.parseExpression();
          args.push(this.asm);
          this.asm = currentAsm;
        } while (this.match(','));
        this.expect(')');
      }

      for (let i = 0; i < args.length; i++) {
        this.asm.push(...args[i]);
      }

      if (isVariadic) {
        this.asm.push(`PUSH_B ${args.length}`);
      }

      if (SYSCALL_MAP[token]) {
        const sys = SYSCALL_MAP[token];
        const expectedCount = sys.params;
        if (!sys.isVariadic && args.length !== expectedCount) {
          throw new Error(`Function ${token} expects ${expectedCount} arguments, but got ${args.length}`);
        }
        if (token === 'printf' && args.length < 1) {
          throw new Error(`printf expects at least 1 argument`);
        }
        if (token === 'sprintf' && args.length < 2) {
          throw new Error(`sprintf expects at least 2 arguments`);
        }
        this.asm.push(`${token}`);
        return sys.hasReturn;
      } else if (SystemOp[token as keyof typeof SystemOp] !== undefined) {
        // Fallback for syscalls not in map
        this.asm.push(`${token}`);
        return true;
      } else {
        if (func && args.length !== func.params) {
          throw new Error(`Function ${token} expects ${func.params} arguments, but got ${args.length}`);
        }
        this.asm.push(`CALL ${token}`);
        return func?.returnType !== 'void';
      }
    } else if (this.defines.has(token)) {
      this.parseToken();
      const val = this.evalConstant(token);
      this.pushLiteral(val);
      return true;
    } else if (this.locals.has(token) || this.globals.has(token)) {
      this.parseToken();
      const variable = (this.locals.get(token) || this.globals.get(token))!;
      const isLocal = this.locals.has(token);

      // Struct member access: var.member or var->member
      if (variable.type.startsWith('struct:') && (this.peekToken() === '.' || this.peekToken() === '->')) {
        this.parseToken(); // consume '.' or '->'
        const memberName = this.parseToken();
        const member = this.resolveStructMember(token, memberName, isLocal);
        if (!member) throw new Error(`Unknown member '${memberName}' in struct`);
        const opPrefix = isLocal ? 'LD_L' : 'LD_G';
        const opSuffix = member.type === 'char' ? 'B' : (member.type === 'int' ? 'W' : 'D');
        this.asm.push(`${opPrefix}_${opSuffix} ${member.offset}`);
        return true;
      }

      if (this.match('[')) {
        this.parseExpression();
        this.expect(']');
        let dimIdx = 1;
        while (this.match('[')) {
          if (variable.dimensions && dimIdx < variable.dimensions.length) {
            const nextDim = variable.dimensions[dimIdx];
            this.pushLiteral(nextDim);
            this.asm.push('MUL');
            this.parseExpression();
            this.asm.push('ADD');
            dimIdx++;
          } else {
            this.parseExpression();
            this.asm.push('ADD');
          }
          this.expect(']');
        }
        const elementSize = this.getVariableElementSize(variable);
        if (elementSize > 1) {
          this.pushLiteral(elementSize);
          this.asm.push('MUL');
        }
        // For pointer variables (e.g., int* arr passed as parameter), the variable stores
        // an absolute address to the array data — load the pointer and use LD_IND.
        if (variable.pointerDepth > 0 && variable.size === 1) {
          const ptrLoadOp = isLocal ? 'LD_L_D' : 'LD_G_D';
          this.asm.push(`${ptrLoadOp} ${variable.offset}`);  // load pointer (absolute addr)
          this.asm.push('SWAP'); // swap so byte_offset is on top
          this.asm.push('ADD');  // absolute element address
          const typeFlag = variable.pointerDepth > 1 ? '0x40000'
            : (variable.type === 'char' ? '0x10000' : (variable.type === 'int' ? '0x20000' : '0x40000'));
          this.asm.push(`PUSH_D ${typeFlag}`);
          this.asm.push('OR');
          this.asm.push('LD_IND');
        } else if (isLocal) {
          if (variable.type === 'char' && !variable.pointerDepth) {
            this.asm.push(`LD_L_O_B ${variable.offset}`);
          } else {
            this.pushLiteral(variable.offset);
            this.asm.push('ADD');
            const opSuffix = variable.type === 'char' ? 'B' : (variable.type === 'int' ? 'W' : 'D');
            this.asm.push(`LD_L_O_${opSuffix} 0`);
          }
        } else {
          if (variable.type === 'char' && !variable.pointerDepth) {
            this.asm.push(`LD_G_O_B ${variable.offset}`);
          } else {
            this.pushLiteral(variable.offset);
            this.asm.push('ADD');
            const opSuffix = variable.type === 'char' ? 'B' : (variable.type === 'int' ? 'W' : 'D');
            this.asm.push(`LD_G_O_${opSuffix} 0`);
          }
        }
      } else if (variable.size > 1) {
        // Local array referenced without subscript: push absolute address so it can be
        // passed to functions that expect a pointer (e.g., sum(arr, n)).
        if (isLocal) {
          this.asm.push(`LEA_ABS ${variable.offset}`);
        } else {
          // Global arrays: push the global offset directly (it's already absolute)
          this.pushLiteral(variable.offset);
        }
      } else {
        const opPrefix = isLocal ? 'LD_L' : 'LD_G';
        // Pointer variables store a full 24-bit handle, must use DWORD (4-byte) load
        // regardless of the base type (e.g. int* still uses LD_L_D)
        const opSuffix = (variable as any).pointerDepth > 0 ? 'D' :
          (variable.type === 'char' ? 'B' : (variable.type === 'int' ? 'W' : 'D'));
        this.asm.push(`${opPrefix}_${opSuffix} ${variable.offset}`);
      }

      if (this.match('++')) {
        this.asm.pop();
        this.emitVarHandle(variable, isLocal);
        this.asm.push('INC_POS');
      } else if (this.match('--')) {
        this.asm.pop();
        this.emitVarHandle(variable, isLocal);
        this.asm.push('DEC_POS');
      }
      return true;
    } else {
      throw new Error(`Unexpected token: ${token} `);
    }
  }

  private pushLiteral(val: number) {
    if (val >= 0 && val <= 255) this.asm.push(`PUSH_B ${val}`);
    else if (val >= -32768 && val <= 32767) this.asm.push(`PUSH_W ${val}`);
    else this.asm.push(`PUSH_D ${val}`);
  }

  // Emit a pre-computed handle for a simple (non-array) variable.
  // For globals:  offset | handleType
  // For locals:   offset | handleType | HANDLE_BASE_EBP
  private emitVarHandle(variable: { offset: number; type: string; pointerDepth?: number }, isLocal: boolean) {
    let handleType = 0x10000; // HANDLE_TYPE_BYTE
    if ((variable as any).pointerDepth > 0) handleType = 0x40000;
    else if (variable.type === 'int') handleType = 0x20000;
    else if (variable.type === 'long' || variable.type === 'addr') handleType = 0x40000;
    let handle = variable.offset | handleType;
    if (isLocal) handle |= 0x800000; // HANDLE_BASE_EBP
    this.asm.push(`PUSH_D ${handle}`);
  }

  private parseCharLiteral(token: string): number {
    let char = token.substring(1, token.length - 1);
    if (char.startsWith('\\')) {
      switch (char[1]) {
        case 'n': return 10;
        case 't': return 9;
        case 'r': return 13;
        case '0': return 0;
        case '\\': return 92;
        case "'": return 39;
        case '"': return 34;
        default: return char.charCodeAt(1);
      }
    }
    return char.charCodeAt(0);
  }

  private parseInitializerList(values?: number[]): number {
    // Consumes { ... } and returns number of top-level elements
    this.expect('{');
    let count = 0;
    if (this.peekToken() === '}') {
      this.parseToken();
      return 0;
    }

    do {
      count++;
      const token = this.peekToken();
      if (token === '{') {
        this.parseInitializerList(values); // recurse
      } else {
        const start = this.pos;
        this.skipInitializerElement();
        if (values) {
          const expr = this.src.substring(start, this.pos);
          const val = this.evalConstant(expr.trim().replace(/,$/, '').replace(/\}$/, ''));
          if (!isNaN(val)) values.push(val);
          else values.push(0); // Default for non-constant or complex
        }
      }
    } while (this.match(','));

    this.expect('}');
    return count;
  }

  private skipInitializerElement() {
    let depth = 0;
    while (this.pos < this.src.length) {
      const token = this.peekToken();
      if (token === '{' || token === '(' || token === '[') {
        depth++;
        this.parseToken();
      } else if (token === '}' || token === ')' || token === ']') {
        if (depth === 0) {
          if (token === '}') return; // End of list
          // ) or ] without opening is weird but let's just return if we see comma/semicolon/brace
        }
        depth--;
        this.parseToken();
      } else if (token === ',' && depth === 0) {
        return;
      } else if (token === ';' && depth === 0) {
        return; // Should not happen in init list
      } else {
        this.parseToken();
      }
    }
  }

  private emitCompoundOp(op: string) {
    const baseOp = op.substring(0, op.length - 1);
    const opMap: { [key: string]: string } = {
      '+': 'ADD', '-': 'SUB', '*': 'MUL', '/': 'DIV', '%': 'MOD',
      '&': 'AND', '|': 'OR', '^': 'XOR', '<<': 'SHL', '>>': 'SHR'
    };
    if (opMap[baseOp]) {
      this.asm.push(opMap[baseOp]);
    } else {
      throw new Error(`Unsupported compound operator: ${op} `);
    }
  }

  /**
   * Parse a struct definition: reads member declarations inside { }
   * and registers the struct definition in this.structs.
   * Assumes the opening '{' has already been consumed.
   */
  private parseStructDefinition(structName: string): void {
    const members = new Map<string, StructMember>();
    let offset = 0;

    while (this.pos < this.src.length) {
      this.skipWhitespace();
      if (this.src[this.pos] === '}') {
        this.pos++;
        break;
      }
      const memberType = this.parseToken();
      if (!memberType || !['int', 'char', 'long', 'void', 'addr'].includes(memberType)) {
        // Skip unknown - advance to semicolon
        while (this.pos < this.src.length && this.src[this.pos] !== ';' && this.src[this.pos] !== '}') this.pos++;
        if (this.src[this.pos] === ';') this.pos++;
        continue;
      }
      do {
        let pointerDepth = 0;
        while (this.match('*')) pointerDepth++;
        const elementSize = this.getStorageSize(memberType, pointerDepth);
        const memberName = this.parseToken();
        let size = 1;
        const dimensions: number[] = [];
        while (this.match('[')) {
          const start = this.pos;
          let depth = 0;
          while (this.pos < this.src.length) {
            const c = this.src[this.pos];
            if (c === ']' && depth === 0) break;
            if (c === '[') depth++;
            if (c === ']') depth--;
            this.pos++;
          }
          const expr = this.src.substring(start, this.pos);
          this.expect(']');
          const dim = this.evalConstant(expr);
          if (!isNaN(dim)) {
            dimensions.push(dim);
            size *= dim;
          }
        }
        members.set(memberName, {
          name: memberName,
          type: memberType,
          offset,
          size,
          pointerDepth,
          dimensions: dimensions.length > 0 ? dimensions : undefined
        });
        // Align to element size (simple alignment)
        const memberBytes = size * elementSize;
        offset += memberBytes;
      } while (this.match(','));
      this.expect(';');
    }
    this.match(';'); // optional trailing semicolon after }

    this.structs.set(structName, { members, totalSize: offset });
  }

  /**
   * Resolve struct member access: variable.member or variable->member
   * Returns the member's info for use in load/store operations.
   */
  private resolveStructMember(varName: string, memberName: string, isLocal: boolean): { offset: number, type: string, pointerDepth: number } | null {
    const variable = isLocal ? this.locals.get(varName) : this.globals.get(varName);
    if (!variable) return null;
    const structTypeName = variable.type.startsWith('struct:') ? variable.type.substring(7) : null;
    if (!structTypeName) return null;
    const structDef = this.structs.get(structTypeName);
    if (!structDef) return null;
    const member = structDef.members.get(memberName);
    if (!member) return null;
    return {
      offset: variable.offset + member.offset,
      type: member.type,
      pointerDepth: member.pointerDepth
    };
  }
}

export { LavaXAssembler };
