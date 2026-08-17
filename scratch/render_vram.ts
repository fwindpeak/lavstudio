import fs from 'fs';

function renderVRAM(buf: Buffer) {
  const lines: string[] = [];
  for (let y = 0; y < 80; y++) {
    let line = "";
    for (let x = 0; x < 160; x++) {
      const byteIdx = y * 20 + Math.floor(x / 8);
      const bit = (buf[byteIdx] >> (7 - (x % 8))) & 1;
      line += bit ? "█" : " ";
    }
    lines.push(line);
  }
  return lines.join('\n');
}

const v1 = fs.readFileSync('scratch/play_vram_orig.bin');
const v2 = fs.readFileSync('scratch/play_vram_new.bin');

fs.writeFileSync('scratch/screen_orig.txt', renderVRAM(v1));
fs.writeFileSync('scratch/screen_new.txt', renderVRAM(v2));

// Compare diffs
for (let i = 0; i < 1600; i++) {
  if (v1[i] !== v2[i]) {
    const y = Math.floor(i / 20);
    const xByte = i % 20;
    console.log(`Diff at byte ${i} (y=${y}, x=${xByte*8}): orig=0x${v1[i].toString(16)} new=0x${v2[i].toString(16)}`);
  }
}
