<div align="center">

<img src="brand/icon-256.png" width="96" alt="ZCraft logo">

# ZCraft

**开源、本地优先的嵌入式开发 AI 智能体：从一句需求，到在真实硬件上验证通过的固件。**

[English](README.md) · 简体中文 · [Deutsch](README.de.md)

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux-lightgrey)
![Electron](https://img.shields.io/badge/Electron-45-47848F)
![UI](https://img.shields.io/badge/UI-中文%20%7C%20English%20%7C%20Deutsch-success)

</div>

---

ZCraft 是面向单片机项目（STM32、GD32、51/STC、Arduino/AVR、ESP32）的桌面智能体。你说清楚板子要做什么，ZCraft 会规划任务、写代码，并用真实工具链编译。随后它下载到芯片、读取串口、核对结果。**没有证据证明能用，它就不会说"完成了"。**

它完全在你的电脑上运行：没有 ZCraft 服务器，没有账号、遥测和在线更新。模型接口由你自己提供，任何**兼容 Anthropic Messages 协议**的接口都可以，比如 DeepSeek、Kimi、智谱 GLM、Anthropic 或自建网关。API Key 加密保存在本机。

> **这不是一个"API 套壳"项目。** 大模型只是其中一个部件。代码库的主体是围绕模型的工程：主进程约 3 万行 JavaScript，界面约 1 万行，另有 80 多个嵌入式领域工具、约 500 个单元测试和 39 个端到端场景。这些代码决定模型**能做什么**、结果**什么时候才算完成**、模型**能看到多少上下文**，并决定**怎样**用编译器、硬件和冻结的验收标准去检验它的产出。

<p align="center">
  <img src="docs/images/agent-task-en.png" width="860" alt="ZCraft 完成一个真实任务：STM32F103 点灯，用内置 GCC 编译">
  <br><sub>接 DeepSeek 的一次真实运行：智能体写好并编译了固件。因为用户没有要求下载，报告里如实写明"上板运行：未验证"。</sub>
</p>

<p align="center">
  <img src="docs/images/home-zh.png" width="420" alt="中文界面"> <img src="docs/images/settings-de.png" width="420" alt="德语界面：AI 接口设置">
</p>

## 核心能力

| 方向 | ZCraft 自己实现的部分 |
|---|---|
| **智能体编排** | 任务分级（简单问题不走完整流程）、步数与思考深度预算、模式路由（咨询 / 开发 / 调试）。还有"方案 → 分步"拆分，配**依赖图和证据门禁**。此外有持久化任务记录、无人值守模式和防原地打转机制：卡住时升级处理，不重复尝试。 |
| **多角色协作** | 主开发智能体负责实现，另有**只读调研子智能体**，只能查、不能改，只带回结论和出处。需求分析、架构设计、独立验收都在**相互隔离的会话**里进行。验收方只看用户原始需求，先写验收清单并冻结，再逐项核对最终代码，并做反向审查。 |
| **上下文管理** | 统一的项目上下文，包括硬件档案、决策和记忆。在**传输层做上下文编辑**，旧的工具结果在发给模型前就被清理。自动压缩后重新注入本轮状态和用户原始要求。上下文用量可视化，支持手动或自动整理；分步任务在新会话中执行，并显式交接前面步骤的结果。 |
| **工具集成** | 进程内 MCP 服务器，提供 **80 多个嵌入式工具**，覆盖以下几类：<br>· 编译：Keil、GCC、SDCC、Arduino<br>· 下载：pyOCD、OpenOCD、stcgal<br>· 串口与调试：带自动断言的串口助手、GDB 在线调试、SEGGER RTT<br>· 逻辑分析仪：采集与协议解码（UART / I²C / SPI / CAN）<br>· 分析：map 文件分析、寄存器快照<br>· 计算器：定时器、波特率、时钟、ADC<br>· 资料：芯片手册检索 |
| **自动化验证** | 交付前自检完全由程序执行：代码检查、SDK 语义检查、改动范围检查（"只改该改的地方"）、同义反复测试识别、需求覆盖核对。另有"**没有证据不准说完成**"规则、证据中心、智能体无法修改的冻结测试、主机端单元测试和 clang-tidy / Cppcheck 静态分析，以及"编译 → 下载 → 串口核对"的硬件闭环。 |
| **嵌入式知识落在代码里** | STM32F1 **硬件资源求解器**，时钟树、引脚重映射、DMA 请求表依据 RM0008 实现。外设代码生成器覆盖 HAL、标准库、CAN、Bootloader 和 C51。另有芯片 / 模块知识库、18 个驱动的驱动库、SDK 符号索引（STM32 HAL、Zephyr、ESP-IDF、FreeRTOS），以及接线与原理图一致性检查。 |
| **模型接口抽象** | 支持任意兼容 Anthropic Messages 协议的接口，并内置预设。**本机中转**让真实 Key 只留在主进程：智能体看到的只是随机的 localhost 地址和本次运行的随机口令。识图也走你配置的模型。 |
| **安全与授权** | 按操作类别弹出授权卡片，类别包括修改文件、执行命令、编译、下载到芯片、串口发送，其中烧录永远不能长期授权。另有硬件锁、路径隔离（智能体读不到 ZCraft 自己的数据和安装目录）、检查点一键撤销，以及导出内容脱敏。 |
| **国际化** | 界面支持中文、英文、德语。构建时用语法树提取全部界面文字，运行时按词表翻译 DOM，用户和模型写的内容不会被翻译。模型回复语言跟随界面语言。 |

## 架构

```mermaid
flowchart TB
  subgraph UI["界面（渲染进程）· 自研"]
    chat["对话与任务时间线"]
    panels["工作面板<br/>文件 · 串口 · 逻辑分析 · 调试 · 文档"]
    i18n["运行时多语言<br/>中文 · English · Deutsch"]
  end

  subgraph MAIN["主进程 · 自研"]
    engine["智能体引擎<br/>分级 · 预算 · 模式 · 分步依赖图"]
    roles["隔离角色<br/>需求 · 架构 · 独立验收"]
    ctx["上下文管理<br/>项目上下文 · 压缩交接"]
    verify["验证层<br/>交付自检 · 证据 · 冻结测试 · 防打转"]
    tools["MCP 工具服务器<br/>80+ 嵌入式工具"]
    domain["嵌入式领域<br/>资源求解 · 代码生成 · 知识库 · 驱动 · SDK 索引"]
    perm["授权与隔离<br/>授权卡片 · 硬件锁 · 检查点"]
    relay["本机中转<br/>Key 隔离 · 上下文编辑"]
    cfg["接口配置<br/>预设 · 加密 Key"]
  end

  subgraph SDK["底层 SDK · 第三方"]
    agentsdk["Claude Agent SDK<br/>智能体循环 · 内置文件/命令工具 · 子智能体 · Hooks · MCP"]
  end

  subgraph EXT["第三方组件（以独立程序调用或作为库打包）"]
    tc["工具链<br/>arm-none-eabi-gcc · SDCC · arduino-cli · Keil MDK（用户自装）"]
    hw["硬件工具<br/>pyOCD · OpenOCD · GDB · stcgal · sigrok-cli"]
    sa["静态分析<br/>clang-tidy · Cppcheck"]
    libs["厂商与界面库<br/>STM32 HAL · CMSIS · pdf.js · 7-Zip · Electron"]
  end

  LLM[("你的模型接口<br/>兼容 Anthropic Messages")]

  UI <-->|"IPC，白名单"| MAIN
  engine --> agentsdk
  agentsdk -->|"Hooks、授权回调"| engine
  agentsdk --> tools
  tools --> domain
  tools --> tc & hw & sa
  domain --> libs
  agentsdk -->|HTTP| relay --> LLM
  roles --> agentsdk
  cfg --> relay

  classDef own fill:#dbeafe,stroke:#2563eb,color:#0f172a;
  classDef sdk fill:#e5e7eb,stroke:#6b7280,color:#111827;
  classDef ext fill:#ffedd5,stroke:#ea580c,color:#111827;
  class chat,panels,i18n,engine,roles,ctx,verify,tools,domain,perm,relay,cfg own;
  class agentsdk sdk;
  class tc,hw,sa,libs ext;
```

**蓝色**是本仓库自研，**灰色**是底层智能体 SDK，**橙色**是第三方工具和库。模块地图和一次请求的完整流程见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

### 各部分来源

| 层 | 提供方 | 说明 |
|---|---|---|
| 智能体循环、内置 Read/Edit/Bash 工具、子智能体运行时、Hook 接口 | [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk)（Anthropic） | 从 npm 安装，**不包含**在本仓库中，使用受 Anthropic 自己的条款约束 |
| "核心能力"里列出的全部内容 | **本仓库** | Apache-2.0 |
| 编译器、下载器、调试器、分析工具 | GNU Arm（xPack）、SDCC、arduino-cli、pyOCD、OpenOCD、GDB、stcgal、sigrok、clang-tidy、Cppcheck、Keil MDK | 以独立程序调用，按需从官方发布页下载，或检测本机已安装的版本 |
| 界面库 | Electron、marked、DOMPurify、highlight.js、KaTeX、pdf.js、jsdiff | 见 [NOTICE](NOTICE) |

## 快速开始

**环境要求：** 需要 Node.js 20+ 和 Git。主要支持 Windows 10/11 x64，Linux 可用于开发。开发板和调试器不是必需的：下载之前的所有环节，没有硬件也能运行。

```bash
git clone https://github.com/liqiheng777/zcraft-embedded-agent.git
cd zcraft-embedded-agent/app
npm ci
npm start
```

首次启动后，打开 **设置 → AI 接口**，按以下三步填写：

1. 选择预设（DeepSeek、Kimi、GLM、Anthropic）或"自定义"。
2. 填写接口地址、模型名和 API Key。Key 用系统钥匙串（Electron `safeStorage`）加密保存，只会随请求发往你配置的接口。
3. 点击 **保存并测试连接**。

**打包 Windows 安装程序：** 在 `app/` 目录里运行 `npm run dist:win`。

### 芯片适配包

内置支持 STM32F1。其他系列以**适配包**形式安装，包括 STM32F0/F4/G0、GD32、51 单片机、Arduino AVR、ESP32、官方例程库和调试工具包。ZCraft 不托管这些包，你可以任选一种方式：

- 用 `node scripts/build-packs.js` 从厂商官方源码自己生成，再在 **设置 → 开发环境 → 适配包来源** 里填输出文件夹；
- 把生成的 `.7z` 放到任意 HTTP(S) 地址，把这个地址填进"适配包来源"。

每个适配包安装前都会校验 SHA-256。详见 [docs/CHIP_PACKS.md](docs/CHIP_PACKS.md)。

## 测试

```bash
bash scripts/run-tests.sh          # 单元测试 + 全部 Electron 端到端场景
node --test --test-concurrency=1 test/*.test.js   # 只跑单元测试
```

端到端测试在 Xvfb 下驱动真实的 Electron 程序，配合**确定性的模拟大模型**（`test/mock-llm.js`），不需要联网，也不需要 API Key。硬件闭环场景把编译出的固件放进 **QEMU 虚拟开发板**运行，串口接到虚拟串口。详见 [docs/TESTING.md](docs/TESTING.md)。

## 目录结构

```
app/                Electron 应用（package.json、打包配置）
  src/main/         主进程：智能体引擎、工具、验证、领域模块
  src/renderer/     界面（原生 JS + CSS，无框架）、多语言词表
  src/preload/      IPC 白名单
  src/kb/           芯片与模块知识库
  src/drivers/      驱动库（传感器 / 显示 / 电机）
  src/packs/        内置 STM32F1 适配包、C51 头文件
  src/sdkindex/     压缩的 SDK 符号索引
  src/templates/    工程模板
scripts/            构建、适配包生成、多语言提取与翻译、测试脚本
test/               单元测试、端到端场景、模拟大模型、虚拟开发板、测试素材
installer/          NSIS 安装脚本
brand/              图标
docs/               架构、适配包、多语言、测试文档
```

## 多语言

在 **设置 → 外观与输入 → 语言 / Language / Sprache** 里切换，可选自动 / 简体中文 / English / Deutsch。界面源语言是中文。英文和德文词表由 `scripts/i18n-extract.js` 和 `scripts/i18n-translate.js` 生成，可以在 `app/src/renderer/i18n/*.json` 里手工修正。详见 [docs/I18N.md](docs/I18N.md)。

## 隐私

- 没有 ZCraft 服务器，没有账号、遥测和自动更新。
- 对话、项目和设置都保存在本机用户数据目录，备份不包含 API Key。
- 只会访问三类网络地址：你配置的模型接口、你配置的适配包来源，以及你主动安装工具时对应工具的官方发布页。

## 现状与局限

- 界面以中文为先。英文和德文是机器翻译后抽查校对的，欢迎指正。
- 目前只支持兼容 Anthropic Messages 协议的接口，不支持 OpenAI Chat Completions 格式。
- STM32F1 的支持最深入，其他系列依赖适配包，代码生成器也更少。
- 模型仍然可能出错。多层验证能降低风险，但不等于证明正确。

## 参与贡献

欢迎提交 Issue 和 Pull Request，见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 许可证

ZCraft 以 [Apache License 2.0](LICENSE) 开源。第三方组件保留各自的许可证（见 [NOTICE](NOTICE)）。Claude Agent SDK 是独立的依赖，受 Anthropic 条款约束，不在本许可证范围内。
