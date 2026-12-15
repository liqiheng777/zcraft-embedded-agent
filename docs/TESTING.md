# Testing

ZCraft has two test layers. Neither needs network access or an API key.

| Layer | Location | Runner | Count |
|---|---|---|---|
| Unit / integration | `test/*.test.js` | `node --test` | ~500 tests in 55 files |
| End-to-end | `test/e2e*.js` | real Electron app under Xvfb, driven via `webContents.executeJavaScript` | 39 scenarios |

```bash
bash scripts/run-tests.sh [log-dir]                 # everything; summary in <log-dir>/summary.txt
node --test --test-concurrency=1 test/*.test.js     # unit tests only
cd app && xvfb-run -a npx electron --no-sandbox ../test/e2e-1310.js   # one scenario
```

## Mock LLM

`test/mock-llm.js` is a deterministic Anthropic Messages API server on port 8100. It speaks the streaming protocol (SSE, tool-use blocks), and it recognizes scenario keywords in the conversation. Based on these it plays scripted agent behavior, such as calling `gcc_build`, asking a hardware question or writing a file, and it reacts to the actual tool results it receives. E2E scenarios point the app at it via environment variables:

```js
process.env.ZCRAFT_AI_BASE_URL = 'http://127.0.0.1:8100';
process.env.ZCRAFT_AI_KEY = 'sk-test';
process.env.ZCRAFT_AI_MODEL = 'deepseek-flash';
process.env.ZCRAFT_LANG = 'zh-CN';   // assertions are written against the Chinese UI
```

This exercises the full stack: the real Claude Agent SDK, the real hooks, the permission cards, the tools and the toolchains. Only the model is replaced.

## Virtual hardware

The hardware-loop scenarios (`e2e-hwloop`, `e2e-1130`, `e2e-1140`) use `test/vboard/vboard.py`. It runs compiled firmware on **QEMU** (`stm32vldiscovery`, Cortex-M3) and connects USART1 to a virtual serial port. A fake `pyocd` "flashes" by restarting QEMU with the new image. ZCraft then opens the virtual port exactly as it would open a USB-serial adapter, so the whole build → flash → serial → verify loop runs without a board. A `sigrok-cli` stand-in replays generated logic-analyzer captures.

## Optional tools

Tests that need a missing tool skip themselves. For full coverage on Linux, install the following:

- `arm-none-eabi-gcc` (xPack 14.2.1 recommended), `qemu-system-arm`, `socat`, `python3`, `7z`
- `sdcc` and `arduino-cli`, or set `ZC_SDCC` / `ZC_ARDUINO`
- chip packs for pack tests: `ZC_PACKS=<dir with .7z>`, `ZCRAFT_PACK_SOURCE=<pack source>`, `ZCRAFT_PACKS_DIR=<unpacked dev packs>` (see [CHIP_PACKS.md](CHIP_PACKS.md))
- standard-peripheral libraries for code-generator compile tests: `ZC_STDLIB`, `ZC_STLIB` (`scripts/fetch-stdlib.sh`)

`scripts/fetch-test-tools.sh` downloads the toolchains and sources used by the reference test environment from their official GitHub releases.
