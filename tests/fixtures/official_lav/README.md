# Official LavaX acceptance-test binaries

These `.lav` files are the official compiler/VM acceptance tests shipped with the
original LavaX (文曲星) SDK — i.e. real WQX programs that the official compiler
compiled successfully. They were copied from the reference material at
`docs/ref_prjs/编译器/资料/通过/` (which is git-ignored because the folder also
contains third-party source code) into this tracked fixtures directory so the CI
regression suite (`verify_lav_structure.ts`) can run on a fresh checkout.

- `*.lav` — 30 compiled binaries (numbered, as in the original SDK folder)
- `src/*.txt` — the corresponding C source programs, renamed back to their
  original names so it is obvious what each binary does
- Source of both: `docs/ref_prjs/编译器/资料/通过/`
- License: distributed with the original LavaX SDK material; kept here solely as
  test fixtures for byte-level round-trip verification.

The test parses every binary with `LavParser` and asserts the rebuilt output is
byte-identical to the original.

## Number ↔ source mapping

| .lav | Original source | Description (from source header/comments) |
|------|-----------------|--------------------------------------------|
| `1.lav`  | `src/24点.txt`          | 24点计算器 (24-game calculator) |
| `2.lav`  | `src/6502.txt`          | 6502 (assembly tool) |
| `3.lav`  | `src/ActDemo.txt`       | ActDemo |
| `4.lav`  | `src/allout.txt`        | allout |
| `5.lav`  | `src/b16browser.txt`    | b16browser |
| `6.lav`  | `src/CopyTool.txt`      | CopyTool |
| `7.lav`  | `src/crazyball.txt`     | crazyball (game) |
| `8.lav`  | `src/Dancer.txt`        | Dancer (animation demo) |
| `9.lav`  | `src/DOS.txt`           | DOS |
| `10.lav` | `src/EWW060803.txt`     | EWW060803 |
| `11.lav` | `src/FT038101.txt`      | FT038101 |
| `12.lav` | `src/just_fly.txt`      | just_fly (plane game) |
| `13.lav` | `src/LLK部分代码.txt`    | LLK 部分代码 (link-link look game, partial) |
| `14.lav` | `src/mapedit.txt`       | mapedit (map editor) |
| `15.lav` | `src/part.txt`          | part |
| `16.lav` | `src/playFlm.txt`       | playFlm (FLM player) |
| `17.lav` | `src/playFlmAsm.txt`    | playFlmAsm |
| `18.lav` | `src/Q版Dancer.txt`      | Q版Dancer |
| `19.lav` | `src/Q版Dancer修改版.txt` | Q版Dancer 修改版 |
| `20.lav` | `src/Reader2_24.txt`    | Reader2_24 |
| `21.lav` | `src/Reader2_27.txt`    | Reader2_27 |
| `22.lav` | `src/Reader2_29源码.txt` | Reader2_29 源码 |
| `23.lav` | `src/RPG_engine.txt`    | RPG_engine (RPG engine) |
| `24.lav` | `src/Snoopy.txt`        | Snoopy (game) |
| `25.lav` | `src/WQX工具箱.txt`      | WQX 工具箱 (toolbox) |
| `26.lav` | `src/zipmgr.txt`        | zipmgr (zip manager) |
| `27.lav` | `src/暗棋.txt`           | 暗棋 (dark chess game) |
| `28.lav` | `src/编译器(修改版).txt`  | 编译器 (compiler, modified) |
| `29.lav` | `src/勇者斗恶龙.txt`     | 勇者斗恶龙 (Dragon Quest clone) |
| `30.lav` | `src/Y2.21版编译器.txt`  | Y2.21 版编译器 (compiler) |
