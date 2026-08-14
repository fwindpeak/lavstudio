# LavStudio 已知问题追踪

> 所有问题按优先级排序，修复后标记为 ✅ 并注明修复版本

---

## 🔴 P0 - 阻塞性问题（导致崩溃或无法使用）

### VM-001: 栈下溢无保护
- **状态**: ⚠️ 待修复（已回退）
- **模块**: VM (`src/vm.ts`)
- **现象**: 程序莫名其妙退出，无错误信息
- **原因**: `pop()` 在栈空时返回 `lastValue` 而不是抛出错误
- **潜在风险**: 直接抛出错误可能破坏正常程序运行，需要更仔细的分析
- **建议**: 先验证其他问题，VM 修复放在最后
- **测试验证**: 运行 `tests/repro_underflow.ts`

---

### GFX-001: 绘图缓冲区规则
- **状态**: ✅ 已修复 (2026-05 轮次，按官方 C VM `no_buf` 语义逐项核对)
- **模块**: GraphicsEngine, SyscallHandler
- **修复内容**（对照官方 `docs/ref_prjs/LavaXVM/lava.c`）:
  - `Point` / `Line` / `Circle` / `Ellipse`: bit6=1 → GBUF，bit6=0 → VRAM（与官方 `no_buf=(mode&0x40)^0x40` 一致，原本正确）
  - `Block` / `Rectangle`: bit6=1 → VRAM，bit6=0 → GBUF（官方 `no_buf=mode&0x40`；此前强制 GBUF 是错的）
  - `Box`: 始终画 VRAM（官方 `no_buf=0x40`；此前按 bit6 选择是错的）
  - `TextOut` / `WriteBlock` / `GetBlock`: bit6=1 → VRAM（原本正确，保持）
- **测试**: `tests/verify/verify_graphics_rules.ts`、`tests/verify/verify_drawing.ts` 已按官方语义重写并加断言

---

### VM-003: 死循环 watchdog 回归（已修复）
- **状态**: ✅ 已修复 (2026-05 轮次)
- **模块**: VM (`src/vm.ts` run loop)
- **根因**: a334694 引入 `madeProgress = (pc!==sliceStartPc) || (sliceOps>128)`，使同 PC 紧密循环被误判为"有进度"；a22ade5 又移除了 busy 限制触发。结果 `JMP` 自循环永不暂停，只能靠外部超时。
- **修复**: `madeProgress = pc !== sliceStartPc`；恢复 no-progress + busy 双检测；waiting 状态重置计数器；空输入轮询（Inkey/Getms）通过 `requestHostYield` 限速但不触发暂停（兼容真实游戏的输入等待循环，如 szmenu.c 的 KeyPause）。
- **测试**: `tests/verify/verify_vm_watchdog_pause_contract.ts`（暂停快照不可变、rAF 让步、等待不误判、轮询限速不误暂停四项契约）

---

### IN-001: GetWord 中文输入（已修复）
- **状态**: ✅ 已修复 (2026-05 轮次)
- **模块**: VM (`src/vm.ts` pushText/takePendingText), SyscallHandler (flushPendingText), worker ('pushText' 消息), UI (Device 文本输入框)
- **说明**: GetWord(2) 中文模式下，通过 `pushText()` 输入的文本按 GBK 编码打包为 `(trailByte<<8)|leadByte` 的带符号 16 位值（官方 GetWord 文档示例 `han[0]=c; han[1]=c>>8` 可正确还原汉字）；英文/数字模式按 ASCII 字节投递。文本先缓存、程序真正读输入时再按 mode 转换，避免启动时序问题。UI 增加"文本输入"框，支持系统输入法输入中文。
- **测试**: 官方 GetWord 文档示例程序（中文/英文两种输入）验证通过

---

## 🟡 P1 - 高优先级（影响功能完整性）

### DC-001: 反编译器改进
- **状态**: ⚠️ 大幅改进 (2026-05 轮次)
- **模块**: Decompiler (`src/decompiler.ts`)
- **本轮完成**:
  - ✅ **循环结构恢复**：`while` / `do-while` / `for`（含 init+step 提取）、`break` / `continue`
  - ✅ 循环区间预分析（`buildLoopRegions`）+ 递归结构输出；while 误判修复（条件块须紧邻循环头，避免把 while(1) 内的 if 当循环）
  - ✅ **全局变量类型推断**：按访问宽度（LD_G_B/W/D）推断 char/int/long，并用地址间距修正（相邻差 1/2/4）
  - ✅ **数组内部偏移解析**：`g_2b56` → `g_2b26 + 48`（WriteBlock 位图数据指针不再分裂成幽灵标量）
  - ✅ **地址常量解析**：`ADD_C 8796` / `ADD` 操作数中 >= 0x2000 的立即数解析为全局符号
  - ✅ **带类型位句柄**：`0x134da`（BYTE 类型位 + 0x34da）正确剥位
  - ✅ 赋值表达式括号保留、被引用标签强制保留、修复 `LD_G_O_*` 偏移误判
  - ✅ **闭环验证**：`verify_docs_vm_stress.ts`（FLOW 238）通过；`verify_loop_closure.ts`（5 循环模式）通过；`verify_official_closed_loop.ts`（13/30 白名单）通过；xpw.lav 反编译→重编译后状态变量一致（不再"运行出错"）
- **待完善**:
  - 官方 lav 大型程序（6502 模拟器、编译器源码等）的深层 goto/switch 结构恢复（17 个 WARN）
  - 数组索引表达式可读性（`*(&x + (g = 0))` → `x[0]`）
  - xpw 等图形程序文本渲染仍有 ~52 bit 像素级差异（约 0.4%），疑为 TextOut 坐标/字符串细节

---

### CMP-001: 生成的 LAV 在正式 VM 上无法运行
- **状态**: ❌ 待调查
- **模块**: Compiler, Assembler
- **现象**: 编译生成的 .lav 文件在文曲星真机或官方模拟器上无法运行
- **可能原因**:
  - [x] 文件头文档长期误写（`0x08..0x0A` 被误当 entrypoint）
  - [ ] 字节序问题
  - [x] 某些指令 / syscall 实现差异（`SHR`、`rand/srand`、`Getms`、`CheckKey`、`SetPalette` 等）
  - [ ] 内存布局不同
- **调查步骤**:
  1. 对比原始文曲星文件的 hex dump
  2. 检查官方 C VM 的头字段和运行时标志解释
  3. 验证指令编码
- **测试文件**: `examples/boshi.c`（博士失踪记游戏）

---

### VM-002: 栈溢出检查不完整
- **状态**: ❌ 未修复
- **模块**: VM (`src/vm.ts`)
- **现象**: 递归太深时可能破坏内存
- **代码位置**: `push()` 方法
- **修复方案**: 添加栈上限检查

---

## 🟢 P2 - 中优先级（影响体验）

### CMP-002: 结构体支持不完善
- **状态**: ❌ 未修复
- **模块**: Compiler
- **现象**: struct 定义和访问有问题
- **当前状态**: 基本未实现

---

### CMP-003: 浮点数字面量处理不完整
- **状态**: ❌ 未修复
- **模块**: Compiler
- **现象**: 编译时浮点数处理不正确

---

### CMP-004: 复杂表达式解析错误
- **状态**: ❌ 未修复
- **模块**: Compiler
- **现象**: 某些复杂嵌套表达式解析失败

---

### GFX-002: 中文字体渲染问题
- **状态**: ⚠️ 部分修复
- **模块**: GraphicsEngine
- **现象**: 中文显示可能有乱码或位置偏移
- **依赖**: 需要 `fonts.dat` 文件

---

### VM-003: 浮点运算精度差异
- **状态**: ⚠️ 已知
- **模块**: VM
- **现象**: 与原生 LavaX 浮点行为可能有差异
- **原因**: JavaScript 浮点数 vs 原生实现

---

## ✅ 已修复问题

### ~~VM-101: main 函数入口点错误~~
- **状态**: ✅ 已修复 (2026-02-11)
- **修复内容**: 
  - 之前: `CALL main` + `RET`，导致 main 返回到无效地址
  - 现在: `JMP main` + `EXIT`，main 直接作为程序入口

### ~~VM-102: 栈帧计算错误~~
- **状态**: ✅ 已修复 (2026-02-11)
- **修复内容**:
  - 之前: `frameSize = localVarsSize + 5`，未考虑参数空间
  - 现在: `frameSize = 5 + (params.length * 4) + localVarsSize`

### ~~ASM-101: 标签格式错误~~
- **状态**: ✅ 已修复 (2026-02-11)
- **修复内容**:
  - 之前: 标签有尾随空格（如 `L_ELSE_0 : `）
  - 现在: 正确格式（如 `L_ELSE_0:`）

---

## 🎯 修复优先级建议

### 第一阶段：稳定性（立即）
1. VM-001: 栈下溢保护
2. GFX-001: 绘图缓冲区规则

### 第二阶段：功能完整性（本周）
3. DC-001: 反编译器重写
4. CMP-001: LAV 兼容性调查

### 第三阶段：完善（后续）
5. VM-002: 栈溢出保护
6. CMP-002: 结构体支持
7. 其他编译器改进

---

## 🧪 回归测试清单

修复后需要验证的测试用例：
- [ ] `tests/simple_test.ts` - 基础功能
- [ ] `tests/verify_fix.ts` - 修复验证
- [ ] `tests/verify_graphics_rules.ts` - 绘图规则
- [ ] `tests/test_syscalls.ts` - 系统调用
- [ ] `examples/boshi.c` - 完整游戏
- [ ] 闭环测试：源码 → 编译 → 运行 → 反编译 → 编译 → 运行

---
*最后更新：2026-02-14*
