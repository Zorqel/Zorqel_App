# Contributing

Bug reports, ideas and changes are welcome. For anything larger than a small fix, please open an issue first.

## Build it

You need Windows, [Node.js](https://nodejs.org) 24 or newer, and Git. [uv](https://docs.astral.sh/uv/) is needed for one test.

```powershell
npm ci
npm run engine   # downloads Electron and the pinned OpenCode program once, about 250 MB
npm run sandbox  # puts Microsoft's sandbox files in place and compiles Zorqel's helpers
npm run dev      # starts the app
```

| Command | What it does |
|---|---|
| `npm test` | Service tests, with a fake model server and the real OpenCode |
| `npm run build` then `npm run test:app` | Tests the real window |
| `npm run screens` | Takes the pictures for the documentation again |
| `npm run dist` | Makes the installer in `release/` |

Tests that run programs need the sandbox: Windows 11, version 24H2 or newer. `node scripts/can-sandbox.mjs` says whether your device has it. On GitHub, the other tests run when it is missing.

Tests cost nothing: no test calls a real provider. They use their own data folders and never touch an installed Zorqel. Set `ZORQEL_EXE` to test a packaged app. `tests/strata-live.test.ts` runs the real local engine on your graphics card. It is skipped unless you set the variables named at its top.

## Rules

- Never weaken or remove a test to make it pass.
- No placeholder buttons and no invented results. Hide what is not finished.
- Only the main model may edit files or run commands. A model that only advises must not get a function that writes.
- Every model call goes through the gateway. Keys never reach logs, exports, the database or OpenCode.
- No telemetry, and no model training or anything that collects data for it.
- Pin exact versions, and read the current official documentation before using a library or API.
- Write for people who are new to this: short sentences and plain words.
- Database upgrades are only ever added at the end of the list in `src/main/db.ts`.

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the structure, and [docs/DECISIONS.md](docs/DECISIONS.md) for the reasons.

By contributing you agree that your work is published under the MIT licence.
