# Contributing to ZCraft

Thanks for your interest! Bug reports, translation fixes, new chip support and code are all welcome.

## Getting started

```bash
cd app
npm ci
npm start
```

Configure a model endpoint under **Settings → AI API**. For UI or engine work without spending tokens, start the mock model (`node test/mock-llm.js`) and launch with:

```bash
ZCRAFT_AI_BASE_URL=http://127.0.0.1:8100 ZCRAFT_AI_KEY=sk-test ZCRAFT_AI_MODEL=deepseek-flash npm start
```

## Before opening a pull request

- Run the unit tests: `node --test --test-concurrency=1 test/*.test.js`.
- If you changed the UI or the engine, run the affected end-to-end scenario, or all of them with `bash scripts/run-tests.sh`. See [docs/TESTING.md](docs/TESTING.md).
- If you added or changed UI text, run `node scripts/i18n-extract.js`. Then either add the translations to `app/src/renderer/i18n/en.json` / `de.json` by hand, or run `scripts/i18n-translate.js`. Finally run `node scripts/i18n-translate.js build`. See [docs/I18N.md](docs/I18N.md).
- Keep the repository free of secrets and personal data. Never commit API keys, real user chats, `*.db` files or generated chip packs.

## Code style

- Plain CommonJS in the main process and plain browser JavaScript in the renderer. There is no framework and no build step for app code.
- The UI source language is Chinese. Write new UI strings in Chinese and let the i18n pipeline translate them, or add English and German entries yourself.
- Hardware-affecting actions (flashing, serial send, shell) must go through the permission system (`permissions.js`). Never bypass it.
- Verification logic belongs in code, not in prompts. Do not loosen a "the program decides" gate, such as a delivery check, a frozen test or a claim that needs evidence, into a "the model decides" instruction.

## Reporting bugs

Use GitHub Issues. In ZCraft, **Settings → Help and about → Report an issue** collects version and environment details for you to paste. Remove anything private before posting.

## License

By contributing, you agree that your contributions are licensed under the Apache License 2.0.
