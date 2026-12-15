<div align="center">

<img src="brand/icon-256.png" width="96" alt="ZCraft logo">

# ZCraft

**An open-source, local-first AI agent for embedded development, from requirement to verified firmware on real hardware.**

English · [简体中文](README.zh-CN.md) · [Deutsch](README.de.md)

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux-lightgrey)
![Electron](https://img.shields.io/badge/Electron-45-47848F)
![UI](https://img.shields.io/badge/UI-中文%20%7C%20English%20%7C%20Deutsch-success)

</div>

---

ZCraft is a desktop agent for microcontroller projects (STM32, GD32, 8051/STC, Arduino/AVR, ESP32). You describe what the board should do. ZCraft plans the work, writes the code, builds it with a real toolchain, flashes the chip, reads the serial port and checks the result. It does not call a task finished until there is evidence that it works.

It runs entirely on your machine. There is no ZCraft server, no account, no telemetry and no update channel. You bring your own model endpoint (any **Anthropic Messages-compatible** API: DeepSeek, Kimi, GLM, Anthropic, or your own gateway), and your API key is stored encrypted on your device.

> **Why this is not just an API wrapper.** The language model is one component. Most of the code base (≈30 k lines of main-process JavaScript, ≈10 k lines of UI, 80+ domain tools, ~500 unit tests, 39 end-to-end scenarios) is the engineering around it. That code decides **what** the model may do, **when** a result counts as done, **how much** context it sees, and **how** its output is checked against compilers, hardware and frozen acceptance criteria.

<p align="center">
  <img src="docs/images/agent-task-en.png" width="860" alt="ZCraft finishing a real task: blink an LED on STM32F103, built with the bundled GCC toolchain">
  <br><sub>A real run against DeepSeek: the agent wrote and built the firmware. Its report says plainly that flashing was not requested, so the on-board result is still <i>not verified</i>.</sub>
</p>

<p align="center">
  <img src="docs/images/home-zh.png" width="420" alt="Chinese UI"> <img src="docs/images/settings-de.png" width="420" alt="German UI, AI endpoint settings">
</p>

## Highlights

| Area | What ZCraft implements itself |
|---|---|
| **Agent orchestration** | Task tiering (simple questions skip the full pipeline), step and thinking budgets, mode routing (consult / develop / debug), plan → step split with a **dependency graph and evidence gates**, persistent task records, unattended mode, and a "stop when stuck" loop guard that escalates instead of repeating. |
| **Multi-role agents** | A main development agent plus a **read-only research sub-agent** (search only, returns conclusions with sources). **Isolated sessions** handle requirements analysis, architecture design and acceptance review. The reviewer sees only the original requirement, writes acceptance criteria that are frozen before the code is shown, then checks the final code item by item and runs a reverse review. |
| **Context management** | A unified project context (hardware profile, decisions, memory) and **context editing at the transport layer**, which clears stale tool results before they reach the model. Auto-compaction re-injects the turn state and the user's original request, visible context usage drives manual or automatic resets, and plan steps run in fresh sessions with explicit hand-over. |
| **Tool integration** | An in-process MCP server with **80+ embedded-domain tools**: Keil / GCC / SDCC / Arduino builds, pyOCD / OpenOCD / stcgal flashing, a serial monitor with automated assertions, GDB debugging, SEGGER RTT, logic-analyzer capture and protocol decoding (UART / I²C / SPI / CAN), map-file analysis, register snapshots, timer / baud / clock / ADC calculators, and datasheet search. |
| **Automated verification** | A pre-delivery self-check that runs entirely in code: lint, SDK semantics, scope check ("only touch what you were asked to"), tautological-test detection, and requirement coverage. A **"no claim without evidence"** rule, an evidence center, frozen tests the agent cannot edit, host-side unit tests, clang-tidy / Cppcheck, and a hardware loop: build → flash → serial check. |
| **Embedded knowledge in code** | An STM32F1 **resource solver** (clock tree, pin remap and DMA tables from RM0008), peripheral code generators (HAL, SPL, CAN, bootloader, C51), a chip / module knowledge base, an 18-driver library, an SDK symbol index (STM32 HAL, Zephyr, ESP-IDF, FreeRTOS), and wiring and schematic consistency checks. |
| **Model-provider abstraction** | Any Anthropic Messages-compatible endpoint with presets. A **local relay** keeps the real key in the main process: the agent only sees a random localhost address and a per-run token. Vision goes through the configured model. |
| **Safety & permissions** | Permission cards per action category (file edit / shell / build / flash / serial send); flashing is never granted permanently. Hardware locks, path isolation (the agent cannot read ZCraft's own data or install directory), checkpoints with one-click undo, and redaction in exports. |
| **Internationalization** | The UI is available in Chinese, English and German. A build-time extractor parses every UI string with an AST and runtime DOM translation is driven by the catalog, while user and model content is never translated. Model replies follow the UI language. |

## Architecture

```mermaid
flowchart TB
  subgraph UI["Renderer · own code"]
    chat["Chat & task timeline"]
    panels["Work panels<br/>files · serial · logic analyzer · debug · docs"]
    i18n["Runtime i18n<br/>zh-CN · en · de"]
  end

  subgraph MAIN["Main process · own code"]
    engine["Agent engine<br/>tiering · budgets · modes · plan/step graph"]
    roles["Isolated roles<br/>requirements · architecture · acceptance review"]
    ctx["Context management<br/>project context · compaction hand-over"]
    verify["Verification<br/>delivery self-check · evidence · frozen tests · loop guard"]
    tools["MCP tool server<br/>80+ embedded tools"]
    domain["Embedded domain<br/>resource solver · codegen · KB · drivers · SDK index"]
    perm["Permissions & isolation<br/>cards · hardware locks · checkpoints"]
    relay["Local relay<br/>key isolation · context editing"]
    cfg["Provider config<br/>presets · encrypted key"]
  end

  subgraph SDK["Underlying SDK · third party"]
    agentsdk["Claude Agent SDK<br/>agent loop · built-in file/shell tools · sub-agents · hooks · MCP"]
  end

  subgraph EXT["Third-party components (invoked as separate programs or bundled libraries)"]
    tc["Toolchains<br/>arm-none-eabi-gcc · SDCC · arduino-cli · Keil MDK (user-installed)"]
    hw["Hardware tools<br/>pyOCD · OpenOCD · GDB · stcgal · sigrok-cli"]
    sa["Static analysis<br/>clang-tidy · Cppcheck"]
    libs["Vendor libraries<br/>STM32 HAL · CMSIS · pdf.js · 7-Zip · Electron"]
  end

  LLM[("Your model endpoint<br/>Anthropic Messages-compatible")]

  UI <-->|"IPC, whitelisted"| MAIN
  engine --> agentsdk
  agentsdk -->|"hooks, permission callback"| engine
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

**Blue:** developed in this repository. **Grey:** the underlying agent SDK. **Orange:** third-party tools and libraries. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the module map and the request lifecycle.

### What comes from where

| Layer | Provided by | Notes |
|---|---|---|
| Agent loop, built-in Read/Edit/Bash tools, sub-agent runtime, hook API | [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk) (Anthropic) | Installed from npm. It is **not** part of this repository and is governed by Anthropic's own terms. |
| Everything listed under *Highlights* | **This repository** | Apache-2.0 |
| Compilers, flashers, debuggers, analyzers | GNU Arm (xPack), SDCC, arduino-cli, pyOCD, OpenOCD, GDB, stcgal, sigrok, clang-tidy, Cppcheck, Keil MDK | Called as separate programs; downloaded from their official releases on demand, or detected if already installed. |
| UI libraries | Electron, marked, DOMPurify, highlight.js, KaTeX, pdf.js, jsdiff | See [NOTICE](NOTICE). |

## Quick start

**Requirements:** Node.js 20+ and Git. Windows 10/11 x64 is the primary target and Linux works for development. A board and a debug probe are optional: everything up to flashing works without hardware.

```bash
git clone https://github.com/liqiheng777/zcraft-embedded-agent.git
cd zcraft-embedded-agent/app
npm ci
npm start
```

On first launch, open **Settings → AI API** and do three things:

1. Pick a preset (DeepSeek, Kimi, GLM, Anthropic) or *Custom*.
2. Enter the base URL, model name and your API key. The key is encrypted with the OS keychain (Electron `safeStorage`) and never leaves your machine except in requests to the endpoint you configured.
3. Click **Save and test connection**.

**Build a Windows installer:** `npm run dist:win` (inside `app/`).

### Chip packs

STM32F1 support is built in. Other families (STM32F0/F4/G0, GD32, 8051, Arduino AVR, ESP32, the official example library, the debug tools) are installed as **chip packs**. ZCraft does not host them. Instead you can either:

- generate them yourself from the vendors' official sources with `node scripts/build-packs.js`, then point **Settings → Development environment → Chip support pack source** at the output folder, or
- point that setting at any HTTP(S) location where you host the generated `.7z` files.

Every pack is verified by SHA-256 before installation. Details: [docs/CHIP_PACKS.md](docs/CHIP_PACKS.md).

## Testing

```bash
bash scripts/run-tests.sh          # unit tests + all Electron end-to-end scenarios
node --test --test-concurrency=1 test/*.test.js   # unit tests only
```

The end-to-end suite drives the real Electron app under Xvfb against a **deterministic mock LLM** (`test/mock-llm.js`), so it needs neither network access nor an API key. Hardware-loop scenarios run compiled firmware on a **QEMU virtual board** wired to a virtual serial port. See [docs/TESTING.md](docs/TESTING.md).

## Repository layout

```
app/                Electron application (package.json, build config)
  src/main/         main process: agent engine, tools, verification, domain modules
  src/renderer/     UI (plain JS + CSS, no framework), i18n catalogs
  src/preload/      IPC whitelist
  src/kb/           chip & module knowledge base
  src/drivers/      driver library (sensor / display / motor drivers)
  src/packs/        built-in STM32F1 pack, C51 headers
  src/sdkindex/     compressed SDK symbol indexes
  src/templates/    project templates
scripts/            build, pack generation, i18n extraction & translation, test runner
test/               unit tests, e2e scenarios, mock LLM, virtual board, fixtures
installer/          NSIS installer script
brand/              icons
docs/               architecture, chip packs, i18n, testing
```

## Internationalization

Switch the language in **Settings → Appearance and input → 语言 / Language / Sprache** (Auto / 简体中文 / English / Deutsch). Chinese is the source language. English and German catalogs are generated by `scripts/i18n-extract.js` and `scripts/i18n-translate.js` and can be corrected by hand in `app/src/renderer/i18n/*.json`. See [docs/I18N.md](docs/I18N.md).

## Privacy

- No ZCraft server, no account, no telemetry, no automatic updates.
- Chats, projects and settings stay in the local user-data folder. Backups exclude the API key.
- Network traffic goes only to the model endpoint you configure, the pack source you configure, and the official toolchain release pages when you choose to install a tool.

## Status & limitations

- The UI is designed for Chinese first. English and German translations are machine-generated and reviewed in spot checks, so corrections are welcome.
- Only Anthropic Messages-compatible endpoints are supported, not the OpenAI Chat Completions format.
- Hardware support is deepest for STM32F1. Other families rely on packs and have fewer generators.
- A model can still be wrong. The verification layers reduce this risk but do not prove correctness.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

ZCraft is licensed under the [Apache License 2.0](LICENSE). Third-party components keep their own licenses (see [NOTICE](NOTICE)). The Claude Agent SDK is a separate dependency under Anthropic's terms and is not covered by this license.
