# Zorqel architecture

The reasons behind these choices are in [DECISIONS.md](DECISIONS.md).

## Overview

```text
┌──────────────────────── Zorqel (Electron) ─────────────────────────┐
│ Window (React, sandboxed, no Node, strict content policy)          │
│      │ typed messages, every one validated                         │
│ Main process                                                       │
│  ├─ Connections, key vault (Windows encryption)                    │
│  ├─ Chat ── tool servers (MCP)                                     │
│  ├─ Brain ── AgentEngine ── OpenCode adapter                       │
│  │    ├─ rules, snapshots, notes, detector of a stuck model         │
│  │    └─ rescue mode ── one question to a model without tools       │
│  ├─ SQLite with upgrades that are only ever added                  │
│  └─ MODEL GATEWAY ── local servers, cloud providers                │
│        ▲ address on 127.0.0.1, random port and password            │
└────────┼───────────────────────────────────────────────────────────┘
         │ the only model address OpenCode knows
   OpenCode 2.6.7, unmodified, 127.0.0.1 with a random password
```

**The gateway is the central idea.** Every model call passes through one piece of code. So keys never reach OpenCode, its settings or a command, and privacy rules and limits hold for every call.

## Source files

| `src/main/` | Job |
|---|---|
| `index.ts` | Starts everything and connects the window |
| `security.ts` | Content policy, isolated previews, no foreign pages |
| `vault.ts` | Encrypted keys |
| `db.ts` | Database and its upgrades |
| `connections.ts`, `relevance.ts`, `facts.ts`, `prices.ts` | Providers, which models are shown, what they cost and can do |
| `served.ts` | What a local server says about itself |
| `providers/` | Anthropic, and one adapter for all OpenAI-compatible services |
| `gateway.ts` | The single exit for model calls. Adds the user's settings and prompt for the model |
| `share.ts` | The only server that other devices can reach, off by default. Shares the built-in model |
| `chats.ts` | Chat |
| `mcp.ts`, `presets.ts` | Tool servers and the ready-made list |

| `src/main/strata/` | Job |
|---|---|
| `catalog.ts`, `versions.ts` | The models and versions that Zorqel knows, with addresses and checksums |
| `release.ts` | The tested version of Strata, its signed list of packages |
| `download.ts` | Large downloads that go on later, with a checksum |
| `hardware.ts` | What this PC has, and how the model will run |
| `strata.ts` | Gets the model and the engine, starts, stops, unloads and goes back. The only code that runs Strata |
| `load.ts` | Turns the user's load settings into the engine's own, and only those on the list in `src/shared/load.ts` |
| `speed.ts` | The questions of the speed test |
| `monitor.ts` | Reads the engine's numbers about itself and the PC. What is missing stays missing |
| `connect.ts` | Makes the built-in model one of Zorqel's models, and says when memory is short |

| `src/main/brain/` | Job |
|---|---|
| `brain.ts` | Projects, tasks, approvals, and the order in which things may happen |
| `policy.ts` | The only place that decides allow, ask or refuse |
| `checkpoint.ts` | Snapshots, who changed what, undo |
| `engine.ts`, `opencode.ts` | What Brain needs from a coding engine, and the OpenCode adapter |
| `endpoint.ts` | The model address OpenCode sees |
| `calls.ts`, `budget.ts`, `redact.ts` | Rules, limits and secrets for every call of a task |
| `runs.ts` | Reads what a test or build really said, and knows the same test in other words |
| `trouble.ts` | Measures when a model is stuck, what counts as progress, and false claims |
| `rescue.ts` | Rescue mode: the report, the one question, the one message, and the claims of the final check |
| `planner.ts`, `reader.ts` | The planner of step mode, and its read-only access |
| `panel.ts` | What the screen shows next to a task |
| `learning.ts`, `lessons.ts` | Verification, notes, what a general lesson may say, and progress numbers |

`src/renderer/` is the window, `src/shared/` the types and message rules both sides use, and `tools/` the Python sandbox server.

## How the important promises are kept

**Nothing runs without an answer from Zorqel.** OpenCode is told to ask about every tool. If Zorqel is gone, nothing happens, and OpenCode ends itself with every command it started. Before each folder is used, Zorqel reads OpenCode's effective rules back and refuses to start if anything changed them.

**A project cannot change the rules.** OpenCode's project settings and plugins are switched off. `AGENTS.md` is passed on as information.

**The rescue model cannot touch anything.** It gets one text and no tools, and only its words are used. A tool call in its answer is ignored. The planner can read, list and search, and nothing else exists in its code.

**Programs run in the sandbox.** `sandbox/sandbox.ts` builds the rules for each command, and `sandbox/helper.mjs` starts it with Microsoft's MXC in a process of its own with limits. `gate.ts` is the only way to allowed web sites while a project is offline. Online, Windows itself lets everything out except to private addresses (`ONLINE` in `sandbox.ts`, D55). `trial.ts` tries out finished work: `relay.ts` and `site.ts` reach the program or its website without a network, `sandbox/Stage.cs` takes pictures and sends keys, `sandbox/Desk.cs` puts every program on a desktop of its own, and `sandbox/Guard.cs` hides what goes back to the normal one and keeps the test silent. `tryouts.ts` keeps the results, `downloads.ts` gets files from the internet. Keys, models and the engine stay outside. See D30 to D38.

**Speech stays on the device.** `Voice.tsx` records, and `voice.ts` gives the sound to `voice/helper.mjs`, a process of its own without network code. It writes nothing to the disk, and ends when it is not used. See D55.

**The built-in engine stays in its place.** Strata runs in its own process, with a folder of its own as its user folder and nothing of the user's environment. Its list of packages must have the tested checksum and the right signature. It listens on 127.0.0.1 with a key that is new for each start and is only in memory. Zorqel ends only the process it started, and the engine ends itself when Zorqel is gone. A model call loads it when it unloaded itself, but not when the user stopped it. See D41 to D43.

**Other devices reach only the model.** `share.ts` listens on the one network that the user chose. It checks the key before it reads anything else, knows four requests (list, limits, monitor, chat), and builds each chat request anew from allowed parts. The request then takes the normal way through the gateway. See D44.

**The two models never talk.** `rescue.ts` writes the report from records, holds the 300 words, and composes the message. `brain.ts` pauses the main model after its running step, starts a new conversation, and watches the failing command. Only that command, or a verified result, marks a problem as solved.

**Tool servers in Brain.** OpenCode only knows a stand-in tool. The model endpoint swaps it for the real tools, and Zorqel asks, runs them and puts the result in place.

**Undo is exact.** Zorqel stores each file's content by its hash before a task. One changing tool runs at a time, with a look before and after it, so every change has a known author. Restored files are compared with their hash.

**Limits hold for calls at the same time.** The highest possible cost is set aside before a call and corrected after it.

**A finished task is not taken at its word.** Only recorded test and build runs count, and only for exactly the final files. The same holds for every step of step mode.

## Tests

| Kind | What it uses |
|---|---|
| `tests/*.test.ts` | Real services, the real OpenCode, a fake model server |
| `tests/e2e/` | The real window, in development and as a packaged app |
| `tests/screens/` | Takes the pictures for the documentation |

The fake server plays normal replies, tool calls, loops, broken output, slow streams and errors, so tests cost nothing.

## Known risks

| Risk | What is done |
|---|---|
| Commands could damage files or send data | They run in the sandbox. Risky steps still ask. Outside the sandbox only after a question each time |
| OpenCode changes quickly | Exact version and checksum, one adapter, tests against the real program |
| Strata is young and changes quickly | One tested version, signature and checksum, an earlier version to go back to, one place in the code |
| Tool servers are programs by others | Off by default, fixed versions, shown before the first start |
| Provider terms change | [PROVIDER_TERMS.md](PROVIDER_TERMS.md) names the date of each |
