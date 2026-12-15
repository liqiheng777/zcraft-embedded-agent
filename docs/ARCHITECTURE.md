# ZCraft architecture

This document describes how ZCraft is put together. It shows which parts come from the underlying agent SDK, which are third-party tools, and which are implemented in this repository.

## 1. Layers

```mermaid
flowchart LR
  subgraph own["This repository (Apache-2.0)"]
    direction TB
    R["Renderer UI<br/>app/src/renderer"]
    E["Agent engine & policies<br/>app/src/main/engine.js + modules"]
    T["MCP tool server<br/>app/src/main/tools.js"]
    D["Embedded domain modules<br/>codegen · resource · kb · drivers"]
    V["Verification modules<br/>deliverycheck · claims · review · frozen · loopguard"]
    X["Local relay & provider config<br/>privacy.js · ctxedit.js · localcfg.js"]
  end
  subgraph sdk["Underlying SDK (Anthropic terms, installed from npm)"]
    S["Claude Agent SDK<br/>agent loop · Read/Edit/Bash/Grep · sub-agents · hooks · MCP client"]
  end
  subgraph tp["Third-party programs & libraries"]
    TC["GCC / SDCC / arduino-cli / Keil"]
    HW["pyOCD / OpenOCD / GDB / stcgal / sigrok"]
    SA["clang-tidy / Cppcheck"]
    UIlib["Electron · pdf.js · marked · DOMPurify · KaTeX · highlight.js"]
  end
  M[("Model endpoint<br/>Anthropic Messages API")]
  R <--> E
  E --> S
  S --> T --> D
  T --> TC & HW & SA
  S --> X --> M
  E --> V
  R --> UIlib
  classDef o fill:#dbeafe,stroke:#2563eb;
  classDef s fill:#e5e7eb,stroke:#6b7280;
  classDef t fill:#ffedd5,stroke:#ea580c;
  class R,E,T,D,V,X o; class S s; class TC,HW,SA,UIlib t;
```

The SDK supplies a generic agent loop: it calls the model, runs the tools the model asks for, and exposes hooks. Everything that makes the agent **embedded-specific, verifiable and safe** is implemented here and plugs into the SDK through four interfaces:

| SDK interface | What ZCraft connects to it |
|---|---|
| `mcpServers` | An in-process MCP server (`tools.js`, `createSdkMcpServer`) with 80+ domain tools |
| `canUseTool` | Permission cards, scope grants, hardware locks (`permissions.js`, `permexplain.js`, `locks.js`) |
| `hooks` | `PreToolUse`: path isolation, frozen-file protection, repeat-call guard, scope rules. `PostToolUse`: failure routing, budget warnings, evidence capture, loop guard. `Stop`: delivery gates. `SessionStart`: re-injection after compaction |
| `agents` | The read-only `zc-research` sub-agent (search tools only, returns conclusions with sources) |

Model traffic never goes from the SDK straight to the provider. The SDK is pointed at a **local relay** (`privacy.js`) on `127.0.0.1` with a random port and a per-run token. The relay holds the real endpoint and API key, applies context editing (`ctxedit.js`) and forwards the request.

## 2. Life of a request

```mermaid
sequenceDiagram
  participant U as User (UI)
  participant E as Engine
  participant S as Agent SDK
  participant H as ZCraft hooks
  participant T as ZCraft tools
  participant R as Local relay
  participant M as Model endpoint
  U->>E: message (+ images, project)
  E->>E: tier & mode, budgets, project context, reply language
  opt complex task
    E->>E: requirements analysis / architecture plan (isolated sessions)
    E->>E: plan → steps with dependency graph
  end
  E->>S: query(system prompt, MCP server, hooks, agents)
  loop agent turns
    S->>R: /v1/messages
    R->>R: clear stale tool results (context editing)
    R->>M: forward with real key
    M-->>S: assistant turn (tool calls)
    S->>H: PreToolUse (isolation, frozen files, guards)
    S->>E: canUseTool → permission card if needed
    S->>T: run tool (build / flash / serial / …)
    S->>H: PostToolUse (failure routing, evidence, loop guard)
  end
  S->>H: Stop
  H->>H: delivery self-check, claims need evidence, coverage
  H->>H: independent acceptance review (fresh session, frozen criteria)
  H-->>S: block with reasons, or allow
  E-->>U: result, evidence, verification levels
```

When a `Stop` gate blocks, the agent keeps working on the stated reasons. Each gate has a per-turn limit, so the agent cannot loop forever, and the loop guard escalates repeated failures ("back to planning") instead of letting the agent retry the same thing.

## 3. Module map (`app/src/main`)

| Concern | Modules |
|---|---|
| Orchestration | `engine.js` (turn driver), `tier.js` (complexity tiers), `budget.js` (steps / thinking), `modes.js`, `tasks.js` (persistent task records), `taskgraph.js` (step dependencies + evidence gates), `planlog.js` (plan versions, decisions, discarded options), `unattended.js`, `limits.js`, `autonomy.js` |
| Isolated roles | `reqeng.js` (requirements engineering), `archplan.js` (architecture plan + reverse review), `review.js` (acceptance criteria frozen before code is seen, then item-by-item verdicts) |
| Context | `context.js` (project context service), `ctxedit.js` (transport-level clearing of old tool results), `caselib.js` (personal case library), `checkpoint.js`, `snapshots.js`, `docindex.js` |
| Verification | `deliverycheck.js`, `lint.js`, `sdkcheck.js`, `scopecheck.js`, `tautology.js`, `coverage.js`, `claims.js`, `evidence.js`, `frozen.js`, `hosttest.js`, `statictool.js`, `hwcheck.js`, `loopguard.js`, `guard.js`, `failroute.js`, `bugfix.js` |
| Tools | `tools.js` (MCP server), `gccbuild.js`, `c51build.js`, `arduinobuild.js`, `keil.js`, `serial.js`, `serialwatch.js`, `debugsession.js`, `rtt.js`, `logic.js`, `logiccap.js`, `mapfile.js`, `regs.js`, `upload.js` |
| Embedded domain | `resource.js` / `resource-af.js` / `resource-other.js` (pin, clock, DMA solver), `codegen*.js` (HAL / SPL / CAN / bootloader / C51), `kb.js` + `src/kb`, `drivers` (`src/drivers`), `sdkindex` (`src/sdkindex`), `wiring.js`, `schematic.js`, `ioc.js`, `bom.js`, `topics.js` |
| Provider & privacy | `localcfg.js` (presets, encrypted key, endpoint test), `privacy.js` (relay, host redaction), `store.js`, `backup.js` |
| Environment | `deps.js` (toolchain downloads from official releases, SHA-256 verified), `chippacks.js` (chip packs from a user-configured source), `envcheck.js`, `keilfind.js`, `platform.js` |

## 4. Renderer (`app/src/renderer`)

The UI is plain JavaScript and CSS with no framework. All privileged operations go through `preload` to a whitelisted IPC API (`window.zc`). The renderer never sees the API key.

Internationalization (`js/i18n.js`) works at runtime: the DOM is translated from a catalog produced at build time, and user and model content is never touched. See [I18N.md](I18N.md).

## 5. Data & privacy

| Data | Location | Leaves the machine? |
|---|---|---|
| Chats, projects, settings, task records | Electron `userData` folder | No |
| API key | `ai-key.bin` in `userData`, encrypted with `safeStorage` | Only in requests to the endpoint you configured |
| Project files | Your project folder | Only as content the model reads during a task, sent to your endpoint |
| Toolchains, chip packs | `userData/deps`, `userData/packs` | Downloaded on request from official releases or your pack source |

ZCraft has no server component, no telemetry and no update check.
