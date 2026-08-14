
import { LavaXVM } from '../../src/vm';
import { GBUF_OFFSET, VRAM_OFFSET, SystemOp } from '../../src/types';

function assert(condition: boolean, message: string) {
    if (!condition) throw new Error(message);
}

function test() {
    const vm = new LavaXVM();

    const getCounts = () => ({
        vram: vm.memory.subarray(VRAM_OFFSET, VRAM_OFFSET + 1600).filter(b => b !== 0).length,
        gbuf: vm.memory.subarray(GBUF_OFFSET, GBUF_OFFSET + 1600).filter(b => b !== 0).length
    });
    const reset = () => {
        vm.memory.fill(0, VRAM_OFFSET, VRAM_OFFSET + 1600);
        vm.memory.fill(0, GBUF_OFFSET, GBUF_OFFSET + 1600);
    };

    console.log("Testing drawing primitives through syscalls...");

    // 1. Line mode 1 -> VRAM; mode 0x41 -> GBUF (official: bit6=1 -> GBUF for Line)
    reset();
    vm.push(0); vm.push(0); vm.push(10); vm.push(10); vm.push(1);
    vm.syscall.handleSync(SystemOp.Line);
    let counts = getCounts();
    assert(counts.vram > 0, `Line(mode=1) should draw to VRAM (count: ${counts.vram})`);
    assert(counts.gbuf === 0, `Line(mode=1) must not draw to GBUF (count: ${counts.gbuf})`);
    console.log(`Line(mode=1) -> VRAM: ${counts.vram} PASS`);

    reset();
    vm.push(0); vm.push(0); vm.push(10); vm.push(10); vm.push(0x41);
    vm.syscall.handleSync(SystemOp.Line);
    counts = getCounts();
    assert(counts.gbuf > 0, `Line(mode=0x41) should draw to GBUF (count: ${counts.gbuf})`);
    assert(counts.vram === 0, `Line(mode=0x41) must not draw to VRAM (count: ${counts.vram})`);
    console.log(`Line(mode=0x41) -> GBUF: ${counts.gbuf} PASS`);

    // 2. Rectangle mode 1 -> GBUF; mode 0x41 -> VRAM (official: no_buf = mode & 0x40)
    reset();
    vm.push(10); vm.push(10); vm.push(20); vm.push(20); vm.push(1);
    vm.syscall.handleSync(SystemOp.Rectangle);
    counts = getCounts();
    assert(counts.gbuf > 0, `Rectangle(mode=1) should draw to GBUF (count: ${counts.gbuf})`);
    assert(counts.vram === 0, `Rectangle(mode=1) must not draw to VRAM (count: ${counts.vram})`);
    console.log(`Rectangle(mode=1) -> GBUF: ${counts.gbuf} PASS`);

    reset();
    vm.push(10); vm.push(10); vm.push(20); vm.push(20); vm.push(0x41);
    vm.syscall.handleSync(SystemOp.Rectangle);
    counts = getCounts();
    assert(counts.vram > 0, `Rectangle(mode=0x41) should draw to VRAM (count: ${counts.vram})`);
    assert(counts.gbuf === 0, `Rectangle(mode=0x41) must not draw to GBUF (count: ${counts.gbuf})`);
    console.log(`Rectangle(mode=0x41) -> VRAM: ${counts.vram} PASS`);

    // 3. Circle mode 1 -> VRAM; mode 0x41 -> GBUF (official: bit6=1 -> GBUF)
    reset();
    vm.push(40); vm.push(30); vm.push(10); vm.push(0); vm.push(1);
    vm.syscall.handleSync(SystemOp.Circle);
    counts = getCounts();
    assert(counts.vram > 0, `Circle(mode=1) should draw to VRAM (count: ${counts.vram})`);
    assert(counts.gbuf === 0, `Circle(mode=1) must not draw to GBUF (count: ${counts.gbuf})`);
    console.log(`Circle(mode=1) -> VRAM: ${counts.vram} PASS`);

    reset();
    vm.push(40); vm.push(30); vm.push(10); vm.push(0); vm.push(0x41);
    vm.syscall.handleSync(SystemOp.Circle);
    counts = getCounts();
    assert(counts.gbuf > 0, `Circle(mode=0x41) should draw to GBUF (count: ${counts.gbuf})`);
    assert(counts.vram === 0, `Circle(mode=0x41) must not draw to VRAM (count: ${counts.vram})`);
    console.log(`Circle(mode=0x41) -> GBUF: ${counts.gbuf} PASS`);

    console.log("\nPASS: All drawing primitive buffer-rule checks passed.");
}

test();
