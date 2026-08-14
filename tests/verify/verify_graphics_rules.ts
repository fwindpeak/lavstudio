
import { LavaXVM } from '../../src/vm';
import { GBUF_OFFSET, VRAM_OFFSET, SystemOp } from '../../src/types';
import fs from 'fs';
import path from 'path';

function assert(condition: boolean, message: string) {
    if (!condition) throw new Error(message);
}

async function test() {
    const vm = new LavaXVM();
    // Load fonts so TextOut actually renders glyphs
    try {
        const fontPath = path.join(process.cwd(), 'public', 'fonts.dat');
        const fontData = fs.readFileSync(fontPath);
        vm.setInternalFontData(new Uint8Array(fontData.buffer, fontData.byteOffset, fontData.byteLength));
    } catch {
        // TextOut assertions will be skipped if fonts are unavailable
    }

    const getCounts = () => ({
        vram: vm.memory.subarray(VRAM_OFFSET, VRAM_OFFSET + 1600).filter(b => b !== 0).length,
        gbuf: vm.memory.subarray(GBUF_OFFSET, GBUF_OFFSET + 1600).filter(b => b !== 0).length
    });

    const reset = () => {
        vm.memory.fill(0, VRAM_OFFSET, VRAM_OFFSET + 1600);
        vm.memory.fill(0, GBUF_OFFSET, GBUF_OFFSET + 1600);
    };

    console.log("Starting Graphics Rule Verification (official C VM semantics)...");

    // ---- Line: bit6=1 -> GBUF, bit6=0 -> VRAM ----
    console.log("\nTesting Line:");
    reset();
    vm.push(0); vm.push(0); vm.push(159); vm.push(79); vm.push(1);
    vm.syscall.handleSync(SystemOp.Line);
    let counts = getCounts();
    assert(counts.vram > 0 && counts.gbuf === 0, `Line(1) should draw to VRAM, got VRAM=${counts.vram} GBUF=${counts.gbuf}`);
    console.log(`Line(1): VRAM=${counts.vram}, GBUF=${counts.gbuf} -> PASS`);

    reset();
    vm.push(0); vm.push(0); vm.push(159); vm.push(79); vm.push(0x41);
    vm.syscall.handleSync(SystemOp.Line);
    counts = getCounts();
    assert(counts.vram === 0 && counts.gbuf > 0, `Line(0x41) should draw to GBUF, got VRAM=${counts.vram} GBUF=${counts.gbuf}`);
    console.log(`Line(0x41): VRAM=${counts.vram}, GBUF=${counts.gbuf} -> PASS`);

    // ---- Point: bit6=1 -> GBUF, bit6=0 -> VRAM ----
    console.log("\nTesting Point:");
    reset();
    vm.push(5); vm.push(5); vm.push(1);
    vm.syscall.handleSync(SystemOp.Point);
    counts = getCounts();
    assert(counts.vram === 1 && counts.gbuf === 0, `Point(1) should draw to VRAM, got VRAM=${counts.vram} GBUF=${counts.gbuf}`);
    console.log(`Point(1): VRAM=${counts.vram}, GBUF=${counts.gbuf} -> PASS`);

    reset();
    vm.push(5); vm.push(5); vm.push(0x41);
    vm.syscall.handleSync(SystemOp.Point);
    counts = getCounts();
    assert(counts.vram === 0 && counts.gbuf === 1, `Point(0x41) should draw to GBUF, got VRAM=${counts.vram} GBUF=${counts.gbuf}`);
    console.log(`Point(0x41): VRAM=${counts.vram}, GBUF=${counts.gbuf} -> PASS`);

    // ---- Block: bit6=1 -> VRAM, bit6=0 -> GBUF (official no_buf = a1 & 0x40) ----
    console.log("\nTesting Block:");
    reset();
    vm.push(10); vm.push(10); vm.push(20); vm.push(20); vm.push(1);
    vm.syscall.handleSync(SystemOp.Block);
    counts = getCounts();
    assert(counts.vram === 0 && counts.gbuf > 0, `Block(1) should draw to GBUF, got VRAM=${counts.vram} GBUF=${counts.gbuf}`);
    console.log(`Block(1): VRAM=${counts.vram}, GBUF=${counts.gbuf} -> PASS`);

    reset();
    vm.push(10); vm.push(10); vm.push(20); vm.push(20); vm.push(0x41);
    vm.syscall.handleSync(SystemOp.Block);
    counts = getCounts();
    assert(counts.vram > 0 && counts.gbuf === 0, `Block(0x41) should draw to VRAM, got VRAM=${counts.vram} GBUF=${counts.gbuf}`);
    console.log(`Block(0x41): VRAM=${counts.vram}, GBUF=${counts.gbuf} -> PASS`);

    // ---- Box: always draws directly to VRAM (official no_buf = 0x40) ----
    console.log("\nTesting Box:");
    reset();
    vm.push(10); vm.push(10); vm.push(20); vm.push(20); vm.push(1); vm.push(1);
    vm.syscall.handleSync(SystemOp.Box);
    counts = getCounts();
    assert(counts.vram > 0 && counts.gbuf === 0, `Box(1) should draw to VRAM, got VRAM=${counts.vram} GBUF=${counts.gbuf}`);
    console.log(`Box(1): VRAM=${counts.vram}, GBUF=${counts.gbuf} -> PASS`);

    reset();
    vm.push(10); vm.push(10); vm.push(20); vm.push(20); vm.push(1); vm.push(0x41);
    vm.syscall.handleSync(SystemOp.Box);
    counts = getCounts();
    assert(counts.vram > 0 && counts.gbuf === 0, `Box(0x41) must still draw to VRAM, got VRAM=${counts.vram} GBUF=${counts.gbuf}`);
    console.log(`Box(0x41): VRAM=${counts.vram}, GBUF=${counts.gbuf} -> PASS`);

    // ---- TextOut: bit6=1 -> VRAM, bit6=0 -> GBUF (needs font data) ----
    console.log("\nTesting TextOut:");
    const strAddr = 0x5000;
    const str = "Test";
    for (let i = 0; i < str.length; i++) vm.memory[strAddr + i] = str.charCodeAt(i);
    vm.memory[strAddr + str.length] = 0;

    reset();
    vm.push(20); vm.push(20); vm.push(strAddr); vm.push(1);
    vm.syscall.handleSync(SystemOp.TextOut);
    counts = getCounts();
    console.log(`TextOut(1): VRAM=${counts.vram}, GBUF=${counts.gbuf}`);
    assert(counts.vram === 0 && counts.gbuf > 0, `TextOut(1) should draw to GBUF, got VRAM=${counts.vram} GBUF=${counts.gbuf}`);

    reset();
    vm.push(20); vm.push(20); vm.push(strAddr); vm.push(0x41);
    vm.syscall.handleSync(SystemOp.TextOut);
    counts = getCounts();
    console.log(`TextOut(0x41): VRAM=${counts.vram}, GBUF=${counts.gbuf}`);
    assert(counts.vram > 0 && counts.gbuf === 0, `TextOut(0x41) should draw to VRAM, got VRAM=${counts.vram} GBUF=${counts.gbuf}`);
    console.log('PASS: TextOut buffer selection matches official semantics.');

    // ---- WriteBlock: bit6=1 -> VRAM; mode 0 (lcmd=0) must fall back to COPY ----
    console.log("\nTesting WriteBlock (draw mode 0 = copy):");
    const fa = [
        0xff, 0xe0, 0x80, 0x20, 0xbb, 0xa0, 0x8a, 0x20,
        0x91, 0x20, 0xa0, 0xa0, 0xbb, 0xa0, 0x8a, 0xa0,
        0xba, 0xa0, 0xa0, 0x20, 0xbb, 0xa0, 0x8a, 0xa0,
        0x89, 0x20, 0xba, 0xa0, 0x80, 0x20, 0xff, 0xe0,
    ];
    const dataAddr = 0x6000;
    vm.memory.set(fa, dataAddr);

    // type=0x40: bit6=1 -> VRAM directly, draw mode 0 -> COPY (must draw!)
    reset();
    vm.push(60); vm.push(30); vm.push(11); vm.push(16); vm.push(0x40); vm.push(dataAddr);
    vm.syscall.handleSync(SystemOp.WriteBlock);
    counts = getCounts();
    assert(counts.vram > 0 && counts.gbuf === 0,
        `WriteBlock(0x40) must draw directly to VRAM with copy mode, got VRAM=${counts.vram} GBUF=${counts.gbuf}`);
    console.log(`WriteBlock(0x40): VRAM=${counts.vram}, GBUF=${counts.gbuf} -> PASS`);

    // type=1: bit6=0 -> GBUF, draw mode 1 -> COPY
    reset();
    vm.push(60); vm.push(30); vm.push(11); vm.push(16); vm.push(1); vm.push(dataAddr);
    vm.syscall.handleSync(SystemOp.WriteBlock);
    counts = getCounts();
    assert(counts.vram === 0 && counts.gbuf > 0,
        `WriteBlock(1) must draw to GBUF, got VRAM=${counts.vram} GBUF=${counts.gbuf}`);
    console.log(`WriteBlock(1): VRAM=${counts.vram}, GBUF=${counts.gbuf} -> PASS`);

    // type=0: bit6=0 -> GBUF, draw mode 0 -> COPY (official lcmd=0 falls through)
    reset();
    vm.push(60); vm.push(30); vm.push(11); vm.push(16); vm.push(0); vm.push(dataAddr);
    vm.syscall.handleSync(SystemOp.WriteBlock);
    counts = getCounts();
    assert(counts.vram === 0 && counts.gbuf > 0,
        `WriteBlock(0) must draw to GBUF with copy mode, got VRAM=${counts.vram} GBUF=${counts.gbuf}`);
    console.log(`WriteBlock(0): VRAM=${counts.vram}, GBUF=${counts.gbuf} -> PASS`);

    console.log("\nPASS: All graphics buffer-rule checks verified against official C VM semantics.");
}

test().catch(e => { console.error(e); process.exit(1); });
