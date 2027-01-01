# Progress

**The public version is 0.2.1-beta.** Before it were 0.2.0-beta, 0.1.1-beta and 0.1.0-beta. Private test builds had numbers up to 0.6.0.

| Part | State |
|---|---|
| App and chat | Done |
| Brain with one model, trouble detection, notes and progress page | Done |
| Training models | Dropped for good (D16) |
| Rescue mode (D26 to D29) | Done |
| Sandbox: in Brain with the visual test (D30 to D34), setup (D35), final tests (D37), own desktop (D38) | Done |
| Public release 0.1.0-beta | Done |
| 0.1.1-beta: first reports, packages, error log, updates (D39) | Done |
| 0.2.0-beta: built-in local models with Strata (D40, SPEC 4.1, 4.2 and 8) | Steps 1 to 6 are done and approved (D41 to D46). Step 7, the final tests: the owner reports that all tests by hand passed (D49 to D51). Then the owner asked for all models of Strata: built (D52, D53), with remembered folders (D54). Published on 2027-01-01 Where the code and the specification differ: D47, with the answers in D48 |
| 0.2.1-beta: files and voice in the message box, fewer questions, the internet switch, own model files, actions below a text (D55, D56) | Done. The owner tested it by hand |

Commands are in [CONTRIBUTING.md](../CONTRIBUTING.md). The reasons behind everything are in [DECISIONS.md](DECISIONS.md).

## Tested by hand

- With real models: a local Qwen4 35B A3B, Google Gemini, OpenAI and DeepSeek. Chat, coding tasks, undo, refusals with a reason, notes, rescue by hand and automatic, the final check, hand over, and trying out a website, a Windows program and a game.
- Updating from one private build to the next, on one laptop with Windows 11 Pro.

## Not tested

- An update from one published version to the next.
- A new Windows without developer tools (steps in [CLEAN_WINDOWS.md](CLEAN_WINDOWS.md)) and Windows Home.
- Trying out games with a controller, in full screen or from large game engines. Programs made with WPF are only visible in the test when they draw without the graphics card.
- Step mode with real models. The tests use scripted ones, so they prove the rules and not the quality of the plan.
- Real keys of Anthropic, Mistral and OpenRouter.
- Reading the context limit from a real LM Studio, Ollama or vLLM. The answers were taken from their documentation.
- The GitHub tool, which needs a token.
- A PC without Git for Windows, very large projects, and screen readers.
- An AMD driver or a processor that is really too old. The check was tested with invented ones (D48).
- All built-in models except Qwen4 UD-IQ4_XS (D53). None of the others has run with the real engine yet.
- Voice input with many voices and languages. Reading aloud with other voices than those of Windows in English and French.
- Strata on other graphics cards. The built-in model with pictures at the recommended context: memory and speed. Its newer draft layer, and drafting in very long conversations.
- The built-in model: the whole download of 32 GB, a real second version to go back from, lower settings after a real lack of memory, a really full disk, another drive, and the installed app with its uninstaller. The tests use a fake engine for most of these.
- Sharing and its monitor: a second device, the question of the Windows firewall, Tailscale, a PC that goes to sleep, and "Start with Windows", which only the installed app has. The tests stay on one PC.

## Known and not repaired

- When only the end of a long text changes, Strata may read all of it again (D41).
- Trying out a program: a click on an entry of a drop-down list made with tkinter is sometimes missed. The test for it fails in about one of three runs, also in 0.2.0-beta. The model can use the arrow keys instead.
- `rescue-limits`, `parallel` and `sandbox` each have a test with a time limit that a busy PC can miss. Run the file alone before you look for a mistake.

## Good to know for the work

- Tests take longer with the sandbox. Run them in parts at the same time, for example `npx vitest run --shard=1/4`, and the window tests by file.
- The packaging tool leaves out folders named `node_modules`. Always run `tests/e2e/sandbox.e2e.ts` with the packaged app (`ZORQEL_EXE`).
- A model's own tests prove little. Check important results with separate tests.
- An attack that is "blocked" may only be broken. Run it once without the sandbox too.
- Tests with real models: small tasks, a time limit, and permission first. Never read `keys.json`.

## Ideas for later

- Let models open tool servers only when they need them, to save context.
- Prices of models that cost more for very long requests.
- A signed installer.
- The packages used only for building have open notices about slow patterns (`npm audit`). None are in the app. Check again at each release.
