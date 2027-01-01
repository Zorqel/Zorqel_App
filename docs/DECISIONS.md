# Decisions

All sources were checked on 2026-12-27 unless noted. "Tested" means run on the development laptop against the real program with a fake model. "Documented" means read, not tested.

## D1. OpenCode 2.6.7, unmodified

V2 is the current line. V1 stopped at 1.19.6 on 2026-11-17, and V2 uses different names for permissions, tools and packages.

- Repository: `anomalyco/opencode`, MIT licence, native Windows x64 build.
- File: `opencode-windows-x64.zip`, 131 MB (273 MB unpacked).
- SHA-256: `f0714eb89b2dc8390b75f1a739f7ac6bd1a873b046db6673672dd9d8d939f1c2`, matching GitHub's published digest.
- Client: `@opencode/client` 2.6.7.
- The Rust version (`cli-rs`) is a preview. Not used.

Sources: [releases](https://github.com/anomalyco/opencode/releases), [client](https://opencode.ai/docs/build/client), [API](https://opencode.ai/docs/build/api), [plugin hooks](https://opencode.ai/docs/build/plugins/server/), [permissions](https://opencode.ai/docs/permissions), [policies](https://opencode.ai/docs/policies), [snapshots](https://opencode.ai/docs/snapshots)

### Test results

| Check | Result |
|---|---|
| Starts natively on Windows | Yes, ready in 0.5 to 1.1 s |
| Listens on 127.0.0.1 only | Yes |
| No password or wrong password | Refused (401) |
| Reviewer tries write, edit, patch, shell, subagent | All refused, files unchanged. The tools are not offered to the model. |
| Same write by a normal agent (control) | Works, so the test is valid |
| Reviewer reads outside the project | Refused |
| Reviewer reads `.env` | **Allowed** with a simple "allow read" rule; refused after adding an `.env` deny rule |
| Repo's own config loosens the reviewer | **Succeeded**: the reviewer wrote a file |
| Repo's own plugin runs when the folder is opened | **Yes, it ran** |
| Both of the above with `OPENCODE_DISABLE_PROJECT_CONFIG=1` | Blocked |
| Session-level deny against the same repo config | Blocked |
| Provider not on our list | No call was made, but no error was seen in the events either |
| Pause by permission request | Held, continued after approval |
| Pause by our plugin | Held for 4 s with 0 files written, then all 4 written |
| Interrupt, then continue | Stopped, no late writes, continued with a new message |
| Undo in git, with the user's uncommitted line | Exact restore |
| Undo without git | **Did nothing** |
| Undo after shell edits | Tracked and new files restored; **git-ignored file not restored** |

`OPENCODE_DISABLE_PROJECT_CONFIG` is now in the official documentation. It also hides `AGENTS.md`, so Zorqel passes that file on itself, marked as information that cannot give permission.

## D2. All model calls go through a Zorqel gateway

One place for keys, local-only, budgets, redaction and source tracking. OpenCode was tested with a local OpenAI-compatible address as its only provider, which is how the gateway will appear to it.

## D3. Reviewers run outside OpenCode

OpenCode's rules worked in our tests, but they depend on configuration being right. A review runner with no write function does not.

## D4. Own checkpoints for undo

See the test results above. OpenCode's documentation also calls its snapshots a convenience and not a backup.

## D5. App versions

Pinned exactly in `package.json`: Electron 45.8.2 (Node 24.24), React 19.3.1, TypeScript 7.1.2, Vite 8.4.6, electron-vite 6.0.0, electron-builder 26.18.0, Zod 4.6.7, Vitest 5.1.2, Playwright 1.66.1, MCP SDK 1.32.3. Tested together in Stage 1: they build, package and run as an installed app.

- **Changed in Stage 1: SQLite comes from Node's built-in `node:sqlite`**, not better-sqlite3. It was tested inside Electron 45.8.2, including full-text search. This removes the only native module from the installer.
- Also used: `@anthropic-ai/sdk` 1.25.0, marked, DOMPurify, highlight.js and pdf.js.
- npm blocks install scripts, so `package.json` allows only Electron's.
- `npm audit` lists 8 issues (7 moderate, 1 high), checked 2026-12-27. All are in packages used only while building; none are in the app. The offered fix for 7 of them is an older electron-builder, so nothing was changed. Check again before release.

## D6. Training permission defaults

A safety aid, not legal advice. The wording below is a summary; open the link for the terms.

| Route | Default | What the official terms say |
|---|---|---|
| Anthropic API | Not allowed | Usage policy bars using outputs to train an AI model without prior authorisation. [Policy](https://www.anthropic.com/legal/aup), [commercial terms D.4](https://www.anthropic.com/legal/commercial-terms) |
| OpenAI API | Not allowed | Output may not be used to develop competing models; narrow exceptions do not cover this use. [Services agreement](https://openai.com/policies/services-agreement/) |
| Google Gemini API | Not allowed | Service may not be used to develop competing models. [Terms](https://ai.google.dev/gemini-api/terms) |
| DeepSeek API | **Allowed** | Outputs may be used for training other models, with distillation named. Effective 2026-04-29. [Terms](https://cdn.deepseek.com/policies/en-US/deepseek-open-platform-terms-of-service.html) |
| Mistral API | Unknown | The only training limit found covers image outputs. Text outputs are not expressly permitted or barred. Effective 2026-09-25. [Terms](https://legal.mistral.ai/terms/commercial-terms-of-service) |
| Kimi API | Not allowed | Bars developing models that may compete, without authorisation. Updated 2026-07-30. [Terms](https://platform.kimi.ai/docs/agreement/modeluse) |
| Qwen Cloud (Alibaba Model Studio) | Not allowed | Bars using output to train or develop competing products. [Terms](https://www.alibabacloud.com/help/en/legal/latest/alibaba-cloud-international-website-product-terms-of-service-v-3-8-0) |
| Z.ai API | Not allowed | Bars using generated content to train or fine-tune external models. [Terms](https://docs.z.ai/legal-agreement/terms-of-use) |
| OpenRouter | Unknown, per model | Each model's own terms apply. `enforce_distillable_text` exists and limits routing to models whose author enabled distillation. [Routing](https://openrouter.ai/docs/guides/routing/provider-selection), [terms](https://openrouter.ai/terms) |
| Self-hosted | Unknown until confirmed | Depends on the model licence |

- Qwen running on the user's own PC and Qwen Cloud are different routes. The Qwen4 35B A3B files are [Apache 2.0](https://huggingface.co/Qwen/Qwen4-35B-A3B/blob/main/LICENSE).
- Google requires paid Gemini service when an app is offered to users in the EEA, Switzerland or the UK. The connection screen should mention this.
- No account sign-in is offered for any provider.

## D7. Training route (documented, not tested)

This laptop has no AMD graphics card, so nothing here has been run.

- Unsloth says it supports the RX 6000 to 9000 series on Windows and Linux, and its installer sets up AMD's Windows PyTorch. [AMD guide](https://unsloth.ai/docs/get-started/install/amd)
- The manual steps on that page are for Linux, and Unsloth's Windows page gives no AMD-specific steps. We need a route that can be pinned and repeated, not a "latest" installer script.
- AMD lists the RX 9070 XT for PyTorch 2.9 on Windows with Python 3.12, but says the full ROCm stack is not yet supported on Windows. [AMD matrix](https://rocm.docs.amd.com/projects/radeon-ryzen/en/latest/docs/compatibility/compatibilityrad/windows/windows_compatibility.html)
- Unsloth can train a LoRA on a GGUF file. It claims Qwen4 35B at `UD-Q4_K_XL` needs 8 GB of graphics memory with at least 32 GB RAM, by moving layers to RAM and disk. [GGUF training](https://unsloth.ai/docs/get-started/fine-tuning-llms-guide/gguf-training)
- **Conflicting evidence on the same page:** its test table lists the RX 9060 XT 16 GB as "does not fit" for Qwen4 35B, even at the much smaller `UD-IQ1_S`. That card trained a 27B and a 26B model. The RX 9070 XT is not in the table. The only AMD Windows result listed is for the Radeon 8060S.
- Songe, which does something similar, lists AMD training for Linux only. [README](https://github.com/sous-labs/songe)

Judgement: a small model on your card looks likely. Qwen4 35B is possible but uncertain. WSL2 or Linux is the fallback, compared only if Windows fails.

## D8. Songe is prior art only

Apache 2.0. No code reused. If that changes, its licence and notices are added first.

## D9. Provider connections (Stage 1)

- **Two adapters.** Anthropic uses its official SDK. All others use one adapter for the OpenAI chat completions format, including Gemini's compatible endpoint.
- **Only the key typed by the user is used.** The Anthropic SDK can otherwise find environment variables and sign-ins of other apps, so the key is passed explicitly and the other route is switched off.
- **No account sign-in for any provider.** Only API keys.
- **No automatic switch to another Claude model after a refusal.** Anthropic offers this. It is off because it would change the user's chosen model and blur which source influenced a task. The refusal is shown instead.
- **A saved key is never sent to a new server.** Changing the address or provider requires entering the key again. It also resets the model list and training permissions.
- **The training rule follows the address, not the label.** A "custom" connection to a known provider gets that provider's rule.
- **Cost is an estimate, or "unknown".** Built-in prices are from 2026-12-27. DeepSeek's higher peak price is always used, so its estimate can be too high.
- Google requires its paid service for apps offered to users in the EEA, Switzerland or the UK. The connection screen says so.

## D10. Chat safety (Stage 1)

- Keys are in a separate encrypted file, not in the database. Windows encryption protects them from other users, not from harmful software under the same account.
- HTML from a model is shown as text. Remote images are not loaded, because loading one can leak information.
- Previews run in an isolated frame without network, storage or access to the app.
- PDFs are read inside the sandboxed window. Scans without text are refused with an explanation; there is no text recognition.
- MCP tools always ask first. "Allow for this chat" ends when Zorqel closes, and is void if the server changes the tool's description. Only local programs and Streamable HTTP servers are supported. Servers that need a browser sign-in are not.
- Deleted chats are also removed from the search index and overwritten in the database file.
- Debugging switches (`RunAsNode`, `NODE_OPTIONS`, `--inspect`) are off in the released app.

## D11. Brain with one model (Stage 2)

**Permissions**

- OpenCode is told to ask about every tool, and Zorqel's own tested code answers. If Zorqel is gone, nothing runs.
- OpenCode's effective rules and plugins are read back before each folder is used. If company policy or a file in `C:\ProgramData\opencode` changed them, the task does not start.
- Three modes: ask everything, edit freely, edit freely plus an exact command list. Deleting, reaching outside, installing, pushing, network use, system changes and reading secrets always ask, even for listed commands.
- **Limit:** Zorqel recognises these from the text of a command. It cannot see what a script does, and commands are not sandboxed. The app says so.
- OpenCode did not notice `echo x > C:\other\file`, so Zorqel checks paths in commands itself.
- `.git` can never be edited with the edit tool. Secret files can never be read with the read tool, and searches skip them. OpenCode's own search did show `.env` contents. The search note is always the same, because "one match was hidden" would let a model guess a secret piece by piece.

**Undo**

- A change counts as the model's only if it happened while one of its tools ran. If the user saves a file during a long command, that change is counted as the model's. This cannot be told apart.
- After a crash in the middle of a command, new changes are marked as uncertain and undo asks first.
- Not covered: `node_modules`, `.git`, virtual environments and similar folders, links, files over 50 MB. Folders above 50,000 files or 2 GB are refused. The app lists what is left out.
- A folder can have one open task. Its changes must be accepted or undone before the next task there.

**Models and privacy**

- Private network addresses count as local. Everything else is cloud and needs consent once per project, connection and server address.
- Consent and local-only are checked again on every call.
- A passing server problem is retried three times. OpenCode alone would retry forever.
- Reasoning is sent back to the provider unchanged inside a tool loop. For Claude, reasoning from before the last user message is left out.
- Commands get the user's normal environment, including any passwords stored in environment variables, as in any terminal.

**Engine**

- `opencode.exe` is installed with the app (the installer grew from 114 to 219 MB) and its checksum is verified before the first start. It downloads nothing: this was tested with the network blocked.
- OpenCode keeps its own copy of task conversations in Zorqel's data folder. Deleting a task removes it there too.

## D12. Reviewers, trouble and limits (Stage 3)

**Reviewers**

- A reviewer runs in Zorqel, not in OpenCode. Its code offers list, read, search and "hand in". A test also checks that this code imports nothing that can write or run.
- They look after the plan, after 3 edits, after a failed command, and before a task with changes counts as finished. A task without changes gets no final review, to save cost.
- The final review can send the main model back at most twice. If a blocking finding is still there, the user is asked to decide.
- **A blocking finding must be proven.** The reviewer has to quote the file or real command output, and Zorqel looks for that quote. Without it the finding becomes a warning and does not pause anything. This is how evidence ranks above votes. The quote proves that the text exists, not that the conclusion is right, and the app says so.
- A blocking finding holds the main model's next step. All steps are refused until the model has read why.
- Other notes are added to the next tool result. They are stored, so the model sees the same conversation each time.
- Each review is tied to the file versions it started with. If the main model edits the file meanwhile, the finding is dropped.

**Help**

- Three requests, counted from the user's last message, so a user who gives a hint does not get a blocked task. Two rounds: alone, then seeing the others' answers. With one reviewer there is only one round.
- OpenCode does not ask permission for tools that plugins add. Ours ask themselves, with the documented `ctx.permission.assert`.

**Trouble**

- Running the same tests again after a change is not a loop. The same edit again and again is.
- "No progress" needs a failing test or build. Without one there is nothing to measure.
- With reviewers, trouble leads to a help request. Without them, the model gets one hint, and the second time the task stops with an explanation.
- An unsupported claim goes back to the model once. If it stays, the user is told, and the final reviewers see it. No separate help request is made for it.
- Checked claims: passing tests, file names, function names, and imports in JavaScript and TypeScript. Nothing else is checked, and the app does not say otherwise.

**Limits**

- Defaults: $0.50 per task and $5 per day. Models without a known price count against 200,000 and 1,000,000 tokens.
- The highest possible cost is set aside before each call, and the reply length is capped to fit, so parallel calls cannot pass a limit together. Costs are estimates; the provider's bill decides.
- Only Brain is covered, not Chat. Deleting a task does not reset the day.

**Undo bugs from Stage 2, fixed here**

- A file that a virus scanner locked for a moment during the first snapshot was left out of undo. Zorqel now tries again for about 1.6 seconds.
- A cleanup could delete copies that a task starting at that moment had just stored. The two can no longer overlap.
- If a copy cannot be stored, the task stops.

## D13. Notes, eligibility and progress (Stage 4)

**Who may teach**

- One rule: the local main model itself, or a route marked Allowed. A local model with permission Unknown may be the main model, because the specification names "the local model itself". A second local model needs Allowed.
- The rule is in the program and in the database. A trigger refuses an example from any task that breaks it, and a saved example cannot be changed. Export checks each example's own history again.
- Permission is copied at the moment of each call. Later changes in Settings do not change old tasks.
- Notes carry their sources. Using one copies them to the task, so editing or deleting the note hides nothing.
- Teaching mode refuses other models before a call is made. It is chosen per task and cannot be changed later. It only appears when the user turns on collecting examples, which is off by default.
- **Limits:** Zorqel cannot know who wrote code, `AGENTS.md` or text that was already there or that the user pastes.

**What counts as verified**

- Only recorded test and build runs count, not what a model or the user says. The last run of every test command must have passed, with exactly the final version of the changed files.
- Runs that found no tests, or that could hide a failure (`|| true`, pipes), do not count unless the output shows passing tests.
- If existing test files were changed, the result is not verified.

**Notes**

- Only from a fix where the same command failed before and passed after. The main model writes three short fields. A useless answer gives no note.
- A note is given at the start of a task, or with the first failing command, when it shares at least two meaningful words. At most 3 notes and 2,000 characters per task.
- A note is set aside when its fix was undone, its files are gone, or it was used in two failed tasks and no successful one. The user can turn it on again.

**Examples**

- Saved when the user accepts a verified Teaching task: the first message and the files before and after. Later messages and reviewers' advice are left out, because they can hold hints.
- Secrets and personal data that are recognised are removed. If the new code itself holds some, nothing is saved.
- Near copies are refused (80% of three-word groups in common), and one project can give at most 50.

**Progress**

- "Done alone" (independence rate) means verified, with a local main model, and no advice or finding of a reviewer reached it. It is divided by all tasks that were started. Notes may have helped.
- Numbers are kept without any text when a task is deleted. Tasks from before 0.4 are not counted, because nothing recorded whether they were verified.

**Fixed on the way:** the engine could ask for the next step before Zorqel had processed the last result, so notes sometimes came one step late. The endpoint now waits for it.

Gemini prices are built in, from Google's price page on 2026-12-27.

## D14. Requests after Stage 4 (0.5.0)

**Tool approval in Chat.** The choice is now "Allow once" or "Always allow this tool". "Always" holds in every chat and after a restart, for exactly this tool: if its name, description, input or server changes, Zorqel asks again. It can be taken back in Settings, under Tools. This replaces "Allow for this chat" (D10).

**Which models are shown.** Only models for conversations, without older versions and duplicates. The provider's own list decides where it says something (Mistral, OpenRouter). Otherwise rules on the names decide, plus the official deprecation pages of OpenAI, Anthropic and Google from 2026-12-27. New models appear by themselves. Models on a private address are never called old, and models the user typed in are never hidden. The user can always show or hide a model. OpenRouter models older than 9 months are left out.

**Ready-made tool servers.** 17 free ones, off until the user turns them on. Zorqel does not include them: `npx`, `uvx` or a web address starts them, at a fixed version. Before the first start, Zorqel shows the command or address, the maker and any warning. They work in Chat, not in Brain.

- All except GitHub were started with these commands on 2026-12-27. GitHub needs a token, so only its address was checked.
- **Left out:** Pydantic's "run Python" server, because its makers retired it as unsafe. Desktop Commander, because it reports its installation. The SQLite server, because it is no longer maintained.
- **Blender:** Blender's own server is not used, because its site refuses automatic downloads and it has no package. The community server is used, with its usage reports turned off.
- Node.js 24 and uv are not included. Zorqel says when one is missing.

## D15. First training proof (Stage 5)

- `training/proof/` is a separate kit for the test PC. No training screens are built until it works.
- It uses AMD's PyTorch 2.11.0 for ROCm 7.13 on gfx1201, which Unsloth's own Windows installer also picks, Unsloth 2026.12.16 and 85 packages with checksums. The installer script itself is not used, because it cannot be pinned.
- It trains in 16 bits. AMD's guide says 4-bit loading (bitsandbytes) is not well supported on Windows, while Unsloth says it is. This matters for Qwen4 35B and is tested later.
- Pass: the adapter loads in a new process and answers at least 6 of 8 made-up facts that the base model gets wrong.

## D16. No training (2026-12-28)

The owner dropped Stage 5 for good, because other programs already do this. Improvement comes from reviewers and project notes only. Since D26, `docs/SPEC.md` no longer contains it either. Removed in 0.6.0: Teaching mode, example collection, the training permissions (D6), the eligibility rules (D13) and `training/proof/` (D15). The upgrade deletes their data. The copy of the old database that every upgrade makes (`zorqel.db.before-v6`) still holds it.

## D17. Note search and model facts (0.6.0)

**Notes do not fill the context.** At the start of a task the model sees only how many notes there are of each kind, for example "tests (3), database (2)". It gets at most three fitting notes without asking (2,000 characters), and can look up more with the tool `search_notes`: up to 5 per search (3,000 characters) and 12 per task. The automatic part stays, because small models often forget to use a tool. A note is also found when its file or that file's test is named.

**Prices and abilities.** Most providers do not report them. "Refresh models" on a cloud connection now also loads the public list of [models.dev](https://models.dev) (MIT licence), and only fills in what the provider does not say. Values the user typed stay.

- Only the whole list is fetched, without a key or anything about the user, at most once an hour. Local servers never cause a request. If it fails, the model list still works.
- For DeepSeek the higher price for busy hours is kept, so limits hold.
- Some models cost more for very long requests. models.dev lists this, but Zorqel uses the basic price.

## D18. Public release 0.1.0-beta

- **Python tool.** Runs in [Monty](https://github.com/pydantic/monty) 1.7.0, a sandbox by Pydantic without files, network or other programs, through a small server of our own in `tools/`. It replaces the retired server that D14 left out. Limits: 10 seconds and 256 MB per call, no extra packages. Work on real Python projects belongs in Brain.
- **Own names for models.** Shown everywhere, also in earlier chats. The provider still gets the real name.
- **Provider terms** were read again on 2026-12-28 with project notes in mind: [PROVIDER_TERMS.md](PROVIDER_TERMS.md). None of the terms we read forbids them, and only DeepSeek's clearly allow such use. The documents say so, and that this is not legal advice.
- **Screenshots** use a clean data folder and replies written by hand (`npm run screens`). The README says that they do not show what a model can do.
- **GitHub checks** test, build and keep the installer with the run. They publish nothing. Actions are pinned to exact commits.
- The repository and its history were searched for keys: only made-up test values were found.

## D19. Own servers, permissions and measurements (0.1.0-beta)

Asked for by the owner after trying the first build.

- **What counts as cloud.** Before, every address outside a private network did, so the owner's own server behind an internet address got spending limits and cloud statistics. Now built-in providers are always cloud, and private addresses never are. For a custom server on the internet, the user says who runs it, because Zorqel cannot know. Without an answer it counts as cloud. Custom servers from before this change count as the user's own. The upgrade also corrects their old tasks.
- **"Always allow" covers a whole tool server** instead of one tool (this replaces that part of D14). The price: if a server later changes what a tool does, Zorqel no longer notices. It asks again when the user changes the program, address or folder. Ready-made servers have fixed versions.
- **In Brain, "Always allow" covers all changes to files, or all commands, of one project.** Risky steps still ask, as the specification demands. The list of exact commands stays as a narrower choice.
- **Tool servers also work in Brain.** The engine knows one stand-in tool, `use_tool`. Zorqel's model endpoint shows the model the real tools instead and swaps the names, and Zorqel runs them itself. So the engine stays unmodified, and tools can change during a task. Online services are left out of local-only projects.
- **Context limit.** Read from the running server: llama.cpp `/props`, LM Studio `/api/v1/models`, Ollama `/api/ps`, or `context_length` and `max_model_len` in the model list. The size a model was trained with is never shown as the limit.
- **Speed.** Counted from the pieces that arrive, over the last 4 seconds, marked with ≈. The final value uses the server's own token count. Time spent waiting for the user is left out.

## D20. Settings per model (0.1.0-beta)

Asked for by the owner. Sources read on 2026-12-28: the model cards of [Qwen4-35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B) and [Gemma 4](https://ai.google.dev/gemma/docs/core/model_card_4), and the [llama.cpp server documentation](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md).

- **One place.** The gateway adds the values as the last step before a request leaves, so they hold for Chat, Brain and OpenCode. A missing value is not sent. On own servers Zorqel also no longer sends its former output limit of up to 16,384 tokens.
- **Reasoning.** Local servers get `chat_template_kwargs`. Qwen4's own code rejects some pairs of `enable_thinking` and `reasoning_effort`, so only one is sent. Gemma 4 has a switch and no levels.
- **Presence penalty** was not on the owner's list. It was added because Qwen's values for work without thinking need it.
- **Server info** asks with `autoload=false` and skips `/slots` when the model sleeps, because only `/props` is documented as not waking it. Prompts in `/slots` are not read.
- **The user's prompt** goes to the main model only. Reviewers and planners have fixed jobs.
- **After a lost connection.** A tool call reaches the engine only when the whole reply arrived, so asking the model again cannot repeat one. Steps that were running when work stopped are marked, and a second run always asks. In Chat, Retry goes on from the results of tools that ran.

## D21. General lessons and resets (0.1.0-beta)

- Both types are in one table. Without a project, a note is a general lesson.
- **The check for private parts** looks for project names, paths, file names, addresses, code, secrets, and names that one of the projects defines. It is a filter and not a proof, so every general lesson also needs the user's approval, imported ones too.
- **Failed tasks.** A note is set aside after at least two failures and more failures than successes. Turning it on again starts a new count.
- **Resets** delete rows from the statistics and remember only the tasks' numbers, so that undoing or continuing a task does not bring them back. Spending has its own table, which is not touched.

## D22. Step mode (0.1.0-beta)

- Each step is a new OpenCode session. The old one is deleted.
- **A step passes** only when its own command ran after the step began, passed, and no file changed since. The planner is told to choose a command that fails before the step. Zorqel does not check that part.
- A model that takes over a step works under the same rules and permissions as the main model.
- OpenCode asks again by itself when a reply is empty. Zorqel puts a short marker in place of a cut-off reply, so that it notices and can say what happened.

## D23. Design review (0.1.0-beta)

- **The lock is code** (`design.ts`) and is asked before permissions and again right before a step runs. During the review itself, the main model's turn has ended, so it cannot act at all.
- **Commands:** nobody can tell from its text what a command changes. So only a short list of commands that show something may run, without redirects, variables or substitutions. Tests and builds wait, because they can write files.
- **The reviewer's instruction** is the owner's text, unchanged. A finding without an example of the failure or without a test is sent back to the reviewer.
- **Answers** come through a tool, so they can be checked one by one. "Fixed" counts only if the named section changed. "Disagree" needs an explanation. Whether it convinces is for the reviewer, and in the end for the user.
- **A new blocking finding in round 2** gets an answer from the main model and then goes to the user, because no third round follows.
- **Important change:** new or removed headings, six or more changed words, numbers, or words such as "not" and "must". Smaller corrections do not cost a new review.
- Design reviews are on by default. The setting and the button next to the message box turn them off.
- **Several steps in one reply** (found by the owner with a real model). When one permission is refused, OpenCode ends every other open question of the session. A task then failed with "Permission request not found". A refusal now waits until the other steps of the same reply are finished, and each refused step keeps its own reason. The same holds when the user denies one of several steps.
- **Tools that only read**, such as "list directory", may run before the approval if a ready-made server marks them as reading only. Those servers have fixed versions. The same mark from other servers is not believed.

## D24. Long thinking (0.1.0-beta)

Found by the owner: a local model on a hard task was stopped after 20,000 tokens of thinking, again and again. OpenCode forgets the thinking of a stopped reply, so each time the model began from zero and ran into the same limit.

- **The thinking is kept.** llama.cpp can end the thinking of a running reply (`reasoning_control` and `/v1/chat/completions/control`). Then the same reply goes on with everything in it. If that is not possible, or does not work within 30 seconds, the reply is stopped and Zorqel gives the thinking back with the next message. A long one is shortened in the middle to about a quarter of the free context. The same happens after the user stops a task or a connection breaks.
- **Higher limits:** 60,000 tokens and 60 minutes instead of 20,000 and 10, and at most 60% of the free context. The upgrade raises the old standard values and keeps others.
- **Going in circles is measured.** When the same 200 letters come back four times, the thinking ends early. That is a better sign of a stuck model than time.
- **Reviewers** are asked only when it happens twice without any action in between. Long thinking alone is not a problem they can solve.
- `reasoning_control` is documented by llama.cpp but was only tested against the fake server.

## D25. What the live test with real providers showed (2026-12-28)

The owner asked for a live test with their own server and keys.

- **OpenAI uses the Responses interface now.** gpt-6-luna refuses tools together with reasoning in Chat Completions, and OpenAI's [model page](https://developers.openai.com/api/docs/models/gpt-6-luna) says so. `store` is off, so OpenAI keeps no copy for later calls, and the encrypted reasoning goes back and forth.
- **Reviewers may write 40,000 tokens** instead of 16,000. DeepSeek needed more than 16,000 for thinking alone. When a reply is still cut off, the reviewer is asked once more with little thinking.
- **Errors keep the provider's own words**, in the review and in a log of all calls in the task screen. Keys are removed. The log shows numbers and errors, no contents.
- **Thinking in parts.** With llama.cpp, a stretch of thinking ends after 8,000 tokens and the same reply goes on. Tested on the owner's server (build 13710). Other servers have no such control, so there only the higher limit of D24 holds.
- **The list of tools stays the same during a task.** It stands at the beginning of every request. When it changed, the local server had to read the whole conversation again, at about 250 tokens per second. The tools of the design review are therefore always listed and answer "nothing to do now" when they do not fit.
- **No summary in the background.** OpenCode starts to write a summary 60,000 tokens before the context is full, next to the real work. On a local server with one slot, both requests read the whole conversation, push each other out of the memory, and the real work waited for minutes. `compaction.background` is off, so a summary is written only when it is needed.
- **Signs of life.** A tunnel such as Cloudflare ends a request without any answer after about 100 seconds (error 524). Zorqel asks llama.cpp for `return_progress` and frequent pings, so the connection stays open while the server reads, and the screen shows how far it is.
- **Edits that cannot work** no longer ask the user. When the text to replace is missing or not unique, the model gets that reason at once.
- **Steps on the same file** are done one after the other by OpenCode. A refusal that waited for them (D23) could therefore wait forever. It now goes out after a short silence, and an edit that cannot work is simply left to fail.
- **Doubles:** the same problem from two reviewers becomes one finding with both explanations. The limit was chosen with the 38 findings of this test.
- **How long it took:** the reviewers found real mistakes in the design of a crash-safe queue, for example a job number that was used twice. Two rounds with three cloud reviewers cost about $0.12. With a local model at 50 to 60 tokens per second, answering 38 findings took well over an hour. For ordinary tasks one reviewer is enough.

## D26. Rescue mode, and an updated specification (2026-12-28)

Decided by the owner after using the reviewers.

**Rescue mode replaces live reviews (D12) and the design review (D23).**

- **Why:** the main model and the reviewers kept each other busy, and simple tasks did not get finished. A live test showed the same. A small counter module needed 26 minutes and two rounds of review until its design was approved, before any code. Almost the same task without reviewers took 30 to 116 seconds in nine runs, and every result passed separate checks.
- **What replaces them:** Zorqel decides from its records that the model is stuck, asks one model once, and gives the main model one message in a fresh context. Tests decide, not the models.
- **Working time, not clock time,** counts for "10 minutes without progress". A slow server must not look like a stuck model.
- **"Finished without tests"** counts only when the task asks for tests or the project has some. Otherwise every question would look stuck.
- **`report_stuck`** needs at least one recorded attempt, so that a small model does not give up at once.
- **The final check** runs code that another model wrote. A temporary copy protects the project but not the PC, so the user sees and allows each test.
- **Step mode stays,** off by default. Its failed steps go through Rescue mode.

**The specification.** `docs/SPEC.md` is the only one. The owner approved updating it, because it still described dropped features next to newer decisions. The original is in git (commit `19594ce`). New rule: it changes only when the user approves that specific change and has seen the diff. The numbers of sections and stages in older decisions refer to the original.

**Also added, because the owner had approved it earlier:** remote model servers that Zorqel cannot control, own servers count as local (D19), settings and system prompt per model (D20), general lessons and resets (D21), step mode (D22), thinking in parts and the log (D24, D25), permissions per project and tool server, own names for models and shorter lists. Removed: fine-tuning, Teaching mode and training permissions (D16).

**Found while building it**

- **Changes do not reset the count of failed fixes,** only better test results do. Otherwise three fixes could never be counted. A new version of a file resets the clock and the loop counters.
- **A slow server:** the clock also needs about 200 tokens per minute before it counts. Pauses between pieces of a reply count for at most ten seconds.
- **The pause waits for the running step,** and then ends the turn. A model call that the engine starts in that moment is held back, because its answer would be thrown away.
- **"Finished" now needs tests** when the task asks for them or the project has some and code was changed. The model is told once, and the second time it counts as stuck. A question to the user is no such claim, and neither is it one when the user denied the test command.
- **No tools means none:** the rescue model answers with a small JSON text. The request goes out a second time only when nothing of an answer arrived.
- **The best version** is compared with the same command only, and a run that broke down is never "best". Files the user changed are not restored. The versions before a restore are kept, so it can be taken back.
- **Without a rescue model** the main model gets one hint, and after that the user is asked.
- **The final check** runs commands through OpenCode's own shell in a copy without `.git`, secrets and links, up to 1 GB. The project's own tests must pass there first. A test that cannot start proves nothing and is not used.

## D27. A false alarm in the owner's first real test (2026-12-28)

The owner gave the same hard task (a crash-safe database in Python) to two projects. In one of them Zorqel called the model stuck three times, although all 16 tests had passed before the first rescue. Two rescues and two hand overs followed, about 12 minutes and $0.25.

- **Why:** Windows PowerShell 5.1 ends with exit code 1 when a program writes to the error stream and the command has `2>&1`. Python's unittest always writes there. Zorqel also compared commands letter by letter, so later runs in other words did not count. And the report held the old error, so the rescue model gave advice for problems that were already solved.
- **Reading a result (`runs.ts`):** the exit code decides, with one exception. PowerShell's own error mark together with a complete summary and no failure counts as passed. An exit code that the model prints is read. A command that hides its result proves nothing, neither good nor bad.
- **The same test in other words** has one name, without redirections, shortening pipes and options for more text.
- **A second look:** before anybody is asked, Zorqel runs the failing test again itself when files changed since, or when the model says that it is finished. Only tests and builds that already ran in this task with permission, in the project folder, and without anything risky.
- **No old errors** in a report or a fresh start: an error counts only for the files it was measured with.
- **Looking at files is no test run.** `ls tests` or `python -c "import unittest..."` counted as one. That could even have made a task "verified".
- **The tests now use PowerShell,** as the installed app does. Started from Git Bash, the engine took Bash, so this problem never showed.
- **Not solved by this:** both databases passed their own tests and could still lose data. Tests that a model writes for its own code prove only what they test.

## D28. Weak spots in everyday use (2026-12-28)

The owner asked for improvements beyond the case of D27. Ten suspicions were written as tests first. Seven were real.

- **A follow-up question** in a task with failing tests was treated as "finished without tests". Tests are now needed only when files changed since the message, or when the message asks for them. What tests said before stays true while nothing changes. "Do not run the tests" is respected.
- **`2>&1` at the end of a command is removed** before it runs, because errors are shown anyway. So builds that write progress to the error stream no longer look like failures. A redirection into a file, or before a pipe, stays.
- **Zorqel runs a test again itself** at the end when it only has to run once more. That saves a round of the slow model. It never does so when the user wants to be asked before every command. The second look of D27 follows the same rule now.
- **A missing test tool** no longer hides that another test run passed.
- **Notes** are about the last failure before the pass, with the change that solved it. Slips such as a missing import make no note.
- **"Verified"** now says that tests show only what they check. The owner's three databases were all verified, and all three broke rules that their tests did not cover.
- **Export:** a whole task can be saved as a text file, with secrets removed.
- **The shell** is named in the instructions, because models lost turns with `&&` and `<<`, which Windows PowerShell does not know.
- **Chat shows no tokens and no costs** of messages, also for cloud models. The owner asked for it. The context stays visible, and Brain keeps its costs because of the spending limits.

## D29. Rescue mode and the final check with real models (2026-12-28)

Tested with the owner's Qwen4 35B A3B and gpt-6-luna, five small tasks, on a separate copy of the app data. Everything together cost less than one cent.

**It works:** a rescue by hand and one that started by itself, the second request with the failed advice, the question to the user after that, and a final check that found a real flaw, proved it in a copy and had it fixed.

**Changed because of what was seen**

- **Needless questions:** `for b in d:` in Python code was taken for drive D:, so Zorqel asked although "Always allow" was on.
- **What the user says comes first:** after the final check the model was told to add the new test, although the task forbade new tests.
- **The report** now includes files that the task names. Before, a report without a failing test left them out.
- **"1 tests pass"** was said about a test that had failed. Python's "Ran 1 test" counts failed ones too.
- **Waiting:** when a step still runs, the screen says that Zorqel waits for it.
- **Tricks:** one task had two tests that contradict each other. The model returned a number that equals both, and the task was "verified". The instructions forbid that now and ask for a question to the user. This is an instruction, not a check: Zorqel cannot recognise every trick.
- **Notes** need more in common with a task than the language and everyday words.

## D30. Sandbox, step 1: proof (2026-12-29)

Tested outside the app with MXC 1.3.0 (Microsoft's signed npm package) on Windows 11 Pro 26H2, build 26300.10251, and Electron 45.8.2. Nothing is built into Zorqel yet.

- **Works:** the support check, commands (about 0.1 s to start), Python, Node, PowerShell, project environments, pip and npm, unittest, pytest and node:test, compiling and using a Windows app, and an OpenGL game with the graphics card, sound and keys sent by a script.
- **Blocked:** reading Documents, the user folder, other projects and Zorqel's keys, key protection file and database, also through `..`, links and child processes. Writing anywhere outside. Internet, home network, WMI, Explorer, scheduled tasks, other processes, the clipboard, autostart.
- **A helper process** (Electron `utilityProcess`) is the place for MXC. The SDK also works in the main process, but MXC has no limits for memory and processes on Windows. Zorqel puts the helper into a Windows job object, and everything it starts inherits the limits. Tested with 500 MB and 12 processes.
- **Rules learnt:** UI must be allowed (`ui.disable: false`), or Node, PowerShell and OpenSSL do not start. The project's `.git` must be read-only and not "denied", because a denied folder could still be renamed. `enumeratePaths` is recursive and shows the names of private files, so it is not used. Node gets `--preserve-symlinks` instead when a project lies in the user folder. The temporary folder that Windows sets does not exist, so TEMP has to be set inside.
- **Websites:** allowing localhost (`hostLoopback`) also opens every other program on this PC to the sandbox, and a deny rule does not stop that. So the network stays off, and a relay inside passes the bytes through the program's input and output.
- **Package sites:** a filter on 127.0.0.1 allows sites by name. While it is on, names can still be looked up, which could carry small amounts of data out.
- **Size:** about 13 MB on disk and 4 MB in the installer.
- **Telemetry.** Official MXC builds send diagnostic events to Microsoft (start, end, kind of error, exit code, duration) that no setting turns off. Microsoft documents building without them. The owner decided on 2026-12-29: the official, signed build, and Zorqel tells its users.

## D31. Sandbox, step 2: built into Brain (2026-12-29)

- **Zorqel runs every command itself.** The engine's own command tool is refused for good, and formatters and language servers are off, because they would start programs outside. Zorqel's tool is called `command` inside the engine, since the engine hides every tool whose name is refused. The model still sees `shell`. When Zorqel has run the command, the engine only gets the result, the same way as for tool servers (D11).
- **One helper process for each program**, with its own Windows job: memory, number of processes, and everything ends with the helper. After a crash of Zorqel no JavaScript runs in the helper any more, so Windows ends it (`RegisterWaitForSingleObject` on the parent). The old crash test found this.
- **Never outside by itself.** Without a sandbox, or when it fails, Zorqel asks for each command and says why. "Always allow" does not cover this. What Zorqel runs by itself, such as repeating a test, does not run at all then. The button "Run outside sandbox" opens a question of Windows itself, which no page and no model can answer.
- **Changed behaviour:** file tools that reach outside the project were a question before. With the sandbox they are refused, because a command cannot do it either. Without the sandbox it is still a question.
- **Internet:** the model names sites in the `internet` field and the user is asked each time. Package sites open only for commands that get packages. The filter looks a name up once and refuses addresses of the home network.
- **Preview:** the website keeps its normal address. A proxy with a random password on 127.0.0.1 leads it through the relay into the sandbox. Other sites are refused until the user allows them for this run. The page has a session of its own, without access to Zorqel.
- **Ports** are read by the helper outside, because Windows does not tell a sandboxed program. **Window programs:** the relay waits for them, because PowerShell does not.
- **Reset** removes Zorqel's folder for the project, `node_modules` next to a `package.json`, and the known parts of Python environments. Nothing that is in git, nothing through links, and own files in such a folder stay.
- **The support check** uses the library that is shipped anyway. The one in the SDK's documentation needs another 13 MB program. The older kind of MXC sandbox, which changes file permissions, is not used.
- **Costs:** about 0.4 s more for each command (0.75 s instead of 0.37 s) and 2.8 MB more in the installer.
- **Limits that are known:** names can be looked up while package sites are open. Links cannot be created inside, so pnpm and npm workspaces may not work. Tool servers run outside the sandbox, as before. A `.git` that a program makes in a subfolder is not protected. A program that needs the internet while it runs has to run outside.

## D32. The sandbox is Zorqel's own test room (2026-12-29)

The owner tested D31 and corrected the idea: the sandbox is no option and no place where the user runs things. It is where Zorqel tests its work. This replaces the parts of D31 about Run, Preview, Reset, labels and "Run outside sandbox". Nothing runs outside any more, also not after a question. Without a sandbox the model can only write files.

- **The visual test:** `start_test`, `use_test` and `finish_test`. Work that is meant to be seen does not count as finished before it was tried out with the present files. Zorqel asks the model twice, and then says openly that nobody tried it. "Not met" and problems that Zorqel measured itself go back to the model, with the limits of Rescue mode. A point without proof counts as not checked.
- **Unseen programs:** `zorqel-guard.exe` runs outside, next to the helper, because Windows lets no sandboxed program watch windows or change volumes. It makes the windows of the tested program fully transparent, gives the keyboard back to the window the user had, and mutes the program. Tried and dropped: windows far outside the screen (Windows freezes their pictures), a desktop of its own (refused in the sandbox), disabled windows (still became active). `Stage.cs` in the sandbox takes the pictures and sends keys and clicks, only to windows of the test.
- **Websites** open in a browser window that is never shown, with a session of its own for each test.
- **Pictures** follow a tool result as a message of their own, because not every provider takes them inside. The beginning of a conversation never changes, so a local server does not read it again. At most 30 for each task, 1024 pixels wide.
- **Who looks:** the main model, or a model chosen in Settings, or nobody, and then Zorqel says so.
- **Files from the internet:** `get_file` and `find_pictures`. Zorqel downloads, checks what the file really is, and writes source and licence into `SOURCES.md`. Commands like curl and Invoke-WebRequest often fail in the sandbox, so this is also more reliable. Wikimedia's search was overloaded during the work, so pictures are also found by their category.
- **Alternatives to MXC,** which the owner offered: Windows Sandbox and virtual machines show a window of their own or need gigabytes, administrator rights and Windows Pro. Docker and WSL cannot run Windows programs with a window. Playwright knows only websites.
- **Known limits:** games that read the keyboard directly from the hardware (raw input, DirectInput) or need a controller may not react to the keys of the test. Full screen games were not tested. A window that takes the keyboard gives it back after some hundredths of a second.

## D33. The user decides, and a refusal is an order (2026-12-29)

The owner's tasks Test1 and Test2 with a local model showed three faults of Zorqel, read from the records:

- **It never asked.** "Create the snake game" became a web page, because the model preferred that. Now a new task starts with one short call that looks for choices that belong to the user, with alternatives and a recommendation. In an empty project without a named technology Zorqel asks by itself when the model does not. Repairs, tests and follow-ups are left out. The model can also ask during the work (`ask_user`). Answers are kept with the task and are part of every later prompt and report.
- **A refusal was one message among many.** The user denied headless Chrome with "Use only the tools you have", and the model started Chrome again three times through `start_test`. Now a refused program is refused in every form for the rest of the run, without asking the user again, and all browsers count as one. The reason is an order: the model hears it again with the next results, and must say before the end how it followed it.
- **The tested game went on while the model was thinking.** The snake was dead before each next key, the model took this for a fault of the test and spent five minutes on ways around it. Now the program stands still between two calls: web pages get a clock that Zorqel can stop (`clock.ts`), and programs with a window are suspended by the guard. Sound and web workers of a page are not stopped.
- Also: `resize` for narrow screens, which the model had tried to reach through Chrome. A finished visual test counts as a test in the summary. New test files and notes do not make a visual test out of date. "Always allow" for web sites holds for the project and can be taken back in its settings. The window no longer scrolls into an empty area.

## D34. Faults from the second round of the owner's tests (2026-12-29)

- **Always allow and open questions.** A model asks for several pictures in one reply, so several questions are open before the first answer. An answer for a web site now also settles the open ones about the same sites, "Allow" for this task and "Always allow" for the project.
- **Tests that were not recognised.** `test_snake.py` was no test, because an underscore counts as a letter. Now the name is read with parts, and a program that prints results line by line (PASS, FAIL) is a test run whatever it is called. Showing a file with old results is none. Settings before a test, such as `$env:X='1';`, do not hide its result.
- **Tests nobody asked for.** The questions and answers of D33 were read as the user's words, and one of them said "test sandbox". Only what the user wrote counts now.
- **No endless asking.** After two requests without a recognised test, Zorqel says that it does not know, and ends the task as not verified.
- **Clicks** landed where the user's real mouse was in programs that use SDL, such as Pygame. Moving and clicking now arrive together.
- **A program that stood still** counted as hung for some moments afterwards. Zorqel waits until it has caught up.
- **A folder named "Microsoft"** appeared in projects. PowerShell made it for its cache, because Windows knows no user folder in the sandbox. The cache now has its own place outside the project.

## D35. Sandbox, step 3: first-run setup (2026-12-29)

- **One notice, then silence.** Microsoft's sandbox reports to Microsoft that it ran, so it does not run at all before the user has read that once, also not for the check. After it a real test runs at every start, in half a second. The user sees the setup page only when something is missing. It also says when Windows or Zorqel changed since the last good test.
- **The real test decides,** not the version number. The number is only used to explain what is missing: Windows 11 24H2 or 25H2 with revision 9278, 26H2 with 9550, 26H1 with 2804 (Microsoft's documentation).
- **One-time setup** is not needed for this kind of MXC sandbox, and no administrator rights. The page says so.
- **Tools when they are needed.** Before a command with Python, Node or Git runs on a PC without it, Zorqel offers the official version with source, size and what happens. Python comes complete from python.org (3.13.17, 31 MB), because the smaller package from nuget.org has no tkinter. Node.js 26.15.1 LTS comes from nodejs.org (41 MB), Git 2.56.1.2 from Git for Windows (53 MB). Sizes and SHA-256 are fixed in `toolbox.ts`, and nothing is unpacked before both fit. A lost connection goes on where it stopped. They live in `data/tools`, without a change to PATH. What the user installed comes first.
- **tkinter** did not work in the sandbox when Python lies in the user folder, because Tcl looks at every parent folder. `TCL_LIBRARY` and `TK_LIBRARY` with the long form of the path solve it, and the user folder stays closed.
- **The report** holds states and versions. Paths outside of Windows, the user's name and keys are removed.
- **Uninstalling** always removes Zorqel's test files. It asks about the tools, because a `.venv` made with them stops working, and about chats and keys. Zorqel changes no features of Windows, so there is nothing to turn back. The lines were rehearsed on a made-up folder with every combination of answers.
- **Not tested:** a PC without the needed updates, Windows Home, and a clean Windows. That belongs to step 5.

## D36. Sandbox, step 4: the clean test (2026-12-29)

- **What it is.** The button "Clean test" in Brain starts a finished program (.exe), an installer (.msi or .exe) or a page on a new Windows, in Windows Sandbox. It is a check for the user at the end, and no model uses it.
- **In and out.** The folder of the program is copied, without packages of the development, `.git`, links and files that usually hold keys. It is shared read-only. A second folder leads out, for the result and up to six pictures. The network, clipboard, microphone, camera and printers are off. What comes out was written by a program under test, so sizes, form, links and pictures are checked before anything is used.
- **The script inside** (`clean/guest.ts`) starts the program, notes windows, exit code, new programs and errors that Windows wrote down, takes pictures, and shuts the clean Windows down. It is tested for real, but in Zorqel's own sandbox and without its pictures.
- **Only one at a time.** Windows allows one Windows Sandbox. One that was open before is never closed. Zorqel ends only what it started, first by a shutdown from inside, then with `wsb stop`, then by process number.
- **Turning it on** happens only after the button, with Microsoft's own tool (`dism`) and the question of Windows. Zorqel itself never gets administrator rights and never restarts the PC. The program that should be tested is remembered, and after a real restart (the start time of Windows moved by more than a minute) Zorqel offers to continue. The uninstaller offers to turn the feature off again, only when Zorqel turned it on.
- **Windows Home** does not have the feature, so the button is not there.
- **Not tested: a real run in Windows Sandbox.** It is turned off on the owner's PC, and turning it on needs administrator rights and a restart. Until then nobody knows how long the start takes there, whether the new version from the Store behaves like the old one, and whether the pictures come out right.

## D37. Sandbox, step 5: final tests (2026-12-29)

- **Escape tests** (`tests/escape.test.ts`, one more in `tests/e2e/sandbox.e2e.ts` through the whole app). Each attack also runs without the sandbox on made-up files and must work there, otherwise "blocked" could mean that the attack is broken. It was: one of the first 15 was. The exceptions are scheduled tasks, services, registry and start-up folder, which would change the PC. For simulated keys a listener outside decides, because Windows reports success also for keys it throws away.
- **Found: a program in the sandbox can copy the screen** with BitBlt. MXC has no setting against it. A desktop of its own, made by the helper, does stop it, but MXC starts programs on the normal desktop, and a program that was moved can go back with one line. So it would help against accidents and not against an attack. Not built, written into README, SECURITY and PRIVACY. Never copy from a window's or the screen's device context in `Stage.cs`: for windows that are not composed, it returns what the user has open behind them.
- **Found with the owner's model: clicks did nothing in tkinter programs.** tkinter asks Windows whether the button is held and which window lies under it. Zorqel now shares the input state with the program for the click, and for the release moves the unseen window far off screen, where it can be found. Measured: 14 of 14 for a list and a button.
- **Found: lists that fold out were not hidden,** because tkinter sets the look of such windows again after they appear. The guard now looks at all windows of the test every 15 ms. A flash of a few hundredths of a second is possible.
- **Lists, menus and messages are in the picture.** Windows does not print the lists of tkinter, so the picture says that a list is open and which keys choose.
- **On websites, Zorqel says what a click met** and lists buttons and fields with their place. The model had taken a miss for a broken button and wanted to install another test tool.
- **The human language.** The model asked an English user in Dutch and German, and the program then spoke it too. The rule now stands last in the questions, and in the rules for the work.
- **Three small projects** with Qwen4 35B A3B, one try each with the final version, one sentence as the task: website 1.1 minutes, 5 of 5 points met. Unit converter with tkinter 1.8 minutes, 4 of 4 met, 19 tests. Breakout 2.2 minutes, 5 of 5 met, 8 tests. Tests and the converter ran in the sandbox. Website and game are pages, which open in the unseen browser. The test found a real mistake in the game, which the model then fixed. Before the fixes, the website was stopped after 5.8 minutes without a result. Three tasks are no measurement of how good a model is.
- **The installed app:** the installer was unpacked into a folder of its own and is identical to the build that the window tests use. It was not run as an installer, because that would have replaced the owner's Zorqel.
- **Not done: a new Windows.** The steps are in `docs/CLEAN_WINDOWS.md`.

## D38. A desktop of its own, and the number 0.1.0-beta (2026-12-29)

- **Programs in the sandbox run on a desktop of their own.** The helper makes it, outside, with a random name. The first program inside, `Desk.cs`, starts the real one there, because MXC can only start programs on the user's desktop. There, the screen cannot be copied and no window of the user is found. If the desktop cannot be made, nothing runs.
- **It is no lock.** A program can start another one on the normal desktop again. MXC has no setting against that, and the rights of the user's desktop are not changed for it. The guard stays on the normal desktop, so a window that goes back there is still hidden. README, SECURITY and PRIVACY say this.
- **Windows of a test are no longer made transparent.** They are not on the user's desktop at all. So lists that fold out are drawn now, which corrects D37.
- **Compared on both desktops:** tkinter, pygame and OpenGL look the same. WPF shows an empty picture on both, unless the program draws without the graphics card. Zorqel tells the model that.
- **The number.** The owner decided that the first public version is 0.1.0-beta.
- **GitHub's machines** may not have the sandbox. The check asks first, and says openly when tests that need it did not run.
- **Licences.** OpenCode's download for Windows has no list of the packages inside it. So Zorqel adds OpenCode's own list from the source of the same version, and the licences of Bun and ripgrep. Update them together with OpenCode.

## D39. Version 0.1.1-beta: the first reports (2026-12-30)

- **Programs that ask for a key** hung until the time limit, because their input stayed open and nobody can type. The input of a command is closed now. A program under test in a window or as a website has its own way in and is not touched.
- **Packages have a permission of their own.** Before the sandbox, every installation asked, also with "Always allow". Now packages that stay in the project and come from the known sites follow their own permission, with "Ask" as the default. Checked by a list of package managers and against options that lead elsewhere (`-g`, `--prefix`, `--index-url`, addresses). Risk that stays: while the sites are open, a harmful package could send files of the project there.
- **The error log is made from lists of what may be in it,** not of what must not. Only known programs, kinds of errors, messages and packages appear. A test plants private data in every place that reaches it.
- **Updates.** Zorqel's own small updater instead of `electron-updater`, because it needs one request, one download and one check. It asks GitHub for the newest release once a day, which can be turned off, compares name, address, size and SHA-256, and installs only after a click, when no task runs and everything is closed. The checksum comes from GitHub as well, so it is no protection against somebody who controls the repository. A signature would be.
- **The logo** is the owner's registered one. Only its Z is used, cut out and not redrawn. It is not under the MIT licence, and README says so. Without the sidebar, a narrow strip with the logo and the button stays, so it can always be shown again, and it shows when Brain waits for an answer.
- **The clean test (D36) is gone.** The owner found two sandboxes with similar names confusing, and nobody had ever run it in a real Windows Sandbox. MXC is the only sandbox now. The uninstaller still offers to turn Windows Sandbox off again where 0.1.0 turned it on. "Copy report" in the sandbox settings is gone too. What it was good for, the parts that do not work, is in the error log.
- **Not tested:** a real update from one published version to the next. That is possible only with the version after this one.

## D40. Built-in local models with Strata: the plan (2026-12-31)

From reading the documents and code of Strata 0.2.47 (engine 0.1.99). Nothing was run yet. Step 1 has to prove it.

- **Zorqel is in control.** Of Strata, only the engine and its API server are used, and its command line for setting up, starting and stopping. Not its app, chat, agent, tools, tunnel or updates. OpenCode stays the engine of Brain. Strata does the work of llama.cpp, which is another job.
- **Other devices never reach Strata's server.** It also has pages for settings, loading and tools, and no switch was found that removes them all. A small server of Zorqel's own passes on the model API and the monitor only.
- **Strata reports itself in `/props` like llama.cpp,** but its server has no `/v1/chat/completions/control`. Zorqel would take it for llama.cpp, fail to end long thinking, and interrupt the model instead. Strata must be recognised on its own and use its `reasoning_budget_tokens`.
- **To turn off:** the automatic engine update of `strata launch` (`STRATA_NO_AUTO_UPDATE=1`), the daily look for updates (`STRATA_UPDATE_CHECK=0`), and the clean-up of left engines, which could meet a Strata of the user (`STRATA_KEEP_LEFTOVERS=1`).
- **Conversations on the disk.** For Qwen4, the server turns on a lasting cache on the SSD by itself. `--conversation-spill-mib 0` should prevent it.
- **Model files** are downloaded by Zorqel. Strata's own setting "Hugging Face" still falls back to ModelScope.
- **The server may repair tool calls or ask the model again without telling** (`tool_call_recovery`, `tool_markup_retry`). Compare with and without.
- **Graphics memory** can only be given back in part on NVIDIA cards. Unloading does not help while Brain tests a program, because the model is needed for the test. So memory is kept free from the start.
- **Risk:** the project is three months old, had 15 releases in two weeks and no outside security audit. Only its newest version gets fixes.

## D41. Strata, step 1: proof (2026-12-31)

Strata 0.2.47 (engine 0.1.99) as a separate copy, on Windows 11 Home with a Radeon RX 7800 XT and 32 GB RAM. Model: Qwen4 35B A3B UD-IQ4_XS, context 131,072. One PC and few runs, so the speeds are only hints. No code of Zorqel was changed.

**It works.** Chat, thinking, tool calls, cancelling, long prompts and whole Brain tasks run through Zorqel's gateway. The signature of the feed and the checksums of both packages were checked, and a changed feed was refused.

| | Strata, without draft layer | llama.cpp b13710 (Vulkan), with draft layer |
|---|---|---|
| Graphics memory in use | 14.3 GB | 13.7 GB |
| Reading 13,794 / 48,166 tokens | 5.5 s / 19.0 s | 12.1 s / 43.4 s |
| The same text again | 0.07 to 0.09 s | 0.14 to 0.15 s |
| Same text, other question at the end | 5.4 s / 5.7 s | 0.7 s / 0.7 s |
| Writing, 700 tokens | about 98 tokens/s | about 62 tokens/s |
| Tool calls, repairs off | 64 of 64 | 14 of 16 |
| Tool calls, repairs on | 15 of 16 | not available |
| Brain task, result 7 of 7 each time | 86 s and 47 s | 229 s |

- **The comparison is not even.** llama.cpp had its draft layer, Strata did not (1.7 GB more to download). The context was 128,000 for llama.cpp. Its usual start settings here did not fit into the graphics memory, and with a smaller cache it wrote about 3 tokens/s. The table shows it with `--n-cpu-moe 20` instead. Somebody who tunes it may get more.
- **The missed tool calls** were valid calls in which the model used `onclick` and not the `<script>` it was asked for. That is the model, in both programs.
- **Repairs can stay off** (`tool_call_recovery`, `tool_markup_retry`). They were not needed.
- **Weak spot:** when only the end of a long text changes, Strata read all of 13,794 tokens again, and 13,763 of 48,166. llama.cpp read about 500. Agents mostly add to the end, where it works well.
- **Thinking** ends with `reasoning_budget_tokens` (limit 150, stopped at 166, then answered). `/v1/chat/completions/control` is 404, as expected.

**How Zorqel must start it**

- `strata serve --profile <own file> --offline`, not `strata launch`. Ready after 35 to 39 s. `launch` removes `STRATA_NO_ACQUIRE` by itself.
- **Name the exact model.** With only the family, `launch` ignored it and chose another model of 74 GB.
- **The plan does not show every download.** It said 0 GB and then fetched the draft layer (1.7 GB), also from ModelScope. It was stopped at 32 MB. `--mtp off` prevents it.
- **`--conversation-spill-mib 0` does not exist in this engine.** Without a setting, a normal stop wrote 3.2 GB of conversations to the disk. `conversation_spill_persist: false` in the profile prevents it: nothing was written after unloading, a normal stop or a hard kill.
- **`STRATA_EXIT_WITH_PARENT=1`.** When the program that started it was killed, all of Strata was gone within 2 s, and the graphics memory was free. The same after killing the server.
- Folders of its own, through the user folders in its environment. It otherwise writes marks into every Strata it finds. 45,501 files of the user's own Strata, llama.cpp and model were the same before and after.
- `/unload` frees the graphics memory in 1.6 s, `/load` takes 29 s.

**Safety and privacy**

- It listens on 127.0.0.1 only. Without the key, only `/` (a page) and `/health` answer. With it, also `/config`, `/settings`, `/mcp`, `/slots`, `/metrics`, `/v1/telemetry`, `/status` and `/v1/messages`. So Zorqel's own server for other devices stays necessary.
- No text of conversations was found in its logs.
- With `--offline`, no connection to the internet was seen, and none reached a local proxy that wrote down every request. Then the firewall blocked all programs of the test copy and wrote down every blocked connection. Starting, chat, thinking, tool calls (16 of 16), a long prompt and a Brain task worked as before. Strata made **no attempt** to reach the internet: the only blocked one was the check that the block works. The Brain task passed all 7 checks, but ended waiting for permission to delete a sample file, which the test script does not give.
- `/v1/telemetry` works for AMD on Windows: load, temperature, power, memory.

**Downloads for this:** Strata's control program 64 MB and engine 862 MB (GitHub, 1.6 GB unpacked, with AMD's ROCm parts under MIT and similar licences).

**Rights.** Most of this ran with administrator rights, which was noticed late. Starting, chat, thinking, tool calls, one long prompt and killing the starter were repeated without them, with the same results. So was a Brain task, in the test without internet.

**Zorqel's own tests on this PC.** All 38 window tests pass. Of the 383 others, three failed, none because of Strata:

- "version data can be read": only with administrator rights, because Git then sees another owner of the folder. It passes without them.
- "no way into the network": a mistake in the test. Newer Python versions show the program line in their error message, and the test looks for a word in it. With a word that cannot be shown that way, it passes, so the connection was blocked. The test needs a fix.
- "clicks where the model points": fails every time here. Zorqel reports an empty picture, and the window of this test is empty. Why it passed on the other PC is not known.

## D42. Strata, step 2: the engine inside Zorqel (2026-12-31)

Built without a page, so nothing of it is visible yet. The page and the download of the model are step 3.

- **Only a tested version.** Zorqel knows the checksum of the list of packages and the project's public key. Both must be right, then the checksum of each package. A new Strata needs a new Zorqel.
- **One folder for each version,** in the local (not roaming) user data, with everything that version writes. It is about 2.3 GB. That makes going back a change of one line, and removing is complete. The path must be short, because Strata's own reach 198 letters.
- **Strata prepares itself:** `setup.py --no-start` with the packages from a local folder. It needs `STRATA_CONTROL_INSTALL=1`, otherwise it looks for `pip`. Its usual ways to the internet lead nowhere.
- **The key** goes to Strata in its environment (`STRATA_API_KEY`), not in the profile. So it is never on the disk. Zorqel refuses an engine that answers without it.
- **Installed only when it works.** After the first start, one answer and one tool call must succeed. Until then the version before stays in use.
- **Too little memory:** three lower steps (more graphics memory left free, then a context of 65,536 and 32,768). What worked is remembered.
- **Thinking:** Strata takes a limit only at the start of a request, so Brain sends the size of one thinking part each time.
- **What a PC can do:** only a card with 16 GB and a PC with 32 GB were measured. The other limits are careful estimates, and every card except the RX 7800 XT is "not tested". Intel cards are left out for now.
- **Not in this step:** unloading after an idle time (step 3, with its setting).

**On the real card,** without administrator rights: installing from the packages of step 1 and the first start took 174 s, a later start 34 to 35 s, a stop 0.5 s. A thinking limit of 200 tokens held, and the model still answered. One small Brain task was done in 31 s, with its own tests passing. After a hard crash of the program that started it, everything was gone within 1.5 s. It had no connection to other computers. One run each, so these are hints.

**The two failing tests of D41 are repaired.** Both were mistakes in the tests. One looked for a word that newer Python shows in its error message. The other used a window that was really empty.

## D43. Strata, step 3: the "Local models" page (2026-12-31)

- **The model** comes from one fixed revision on Hugging Face, with the checksums that Hugging Face publishes for it. A download can be paused and goes on after a restart, or when no data came for a minute. Only a file with the right checksum gets its real name.
- **Files the user already has** are only read. Zorqel compares their full checksum once, and again when their size or time changed. Another version of the model is refused, because nobody tested it.
- **Deleting** never touches files that Zorqel did not download. For a download to a place of the user's choice, Zorqel makes a folder "Zorqel models" there, so nothing else is in it.
- **The model may be on another drive, the engine not.** Its paths must stay short. The folder is now `Zorqel\s`, which leaves room for Windows account names of up to 19 letters. With a longer one, the page says so and Install is off.
- **Unloading** after 15 minutes without use, or 5, 30, 60 or never. The next message loads it again and waits for it. It does not unload during an answer or a Brain task. After the user's own Stop it stays off, also after a restart. Looking at a model never loads it.
- **The real context size** is read again after each load, because it can be smaller when memory was short.
- **Too little memory for a test in Brain:** below 1 GB of free memory the test is not started, below 2 GB, or 0.5 GB of graphics memory, there is a note. These limits are guesses.
- **Stop, Restart, Go back and Delete** wait until no Brain task runs.
- **The uninstaller** asks about the model and the engine. A model on another drive stays, and it says so.
- **Not possible:** a percentage while Strata prepares the model. It reports none, so the page only says that it takes a few minutes.

**On the real card,** without administrator rights, in a test copy started through the page: checking the user's 32 GB took 43 s, and both full checksums were right. Downloading the engine (926 MB) took 82 s, preparing the model 165 s, and the first load 38 s, so 5.6 minutes in all. Stop and Start worked. It unloaded after the idle time, and a new message got its answer after 35 s, with the loading. While loaded, about 12 GB of memory were free, and the card had 14.3 GB in use, against 0.7 GB before and after. The user's model files were not changed. One run each, so these are hints.

**From the real Hugging Face:** 123 MB, paused, Zorqel closed and opened, 63 MB more, then deleted. The whole model was not downloaded, because that is 32 GB.

## D44. Strata, step 4: sharing the model (2026-12-31)

- **A small server of Zorqel's own.** The engine stays on 127.0.0.1. Other devices can ask for the list with the one model, for its limits, and for a chat. Everything else gets "not shared", also with the right key.
- **Each chat request is built anew** from the parts that a chat needs. Unknown parts are left out. Tools are only descriptions that the other device runs itself. Pictures must be inside the request, because an address would make this PC load it.
- **It listens on one address,** the one of the chosen network, never on all. Addresses that the internet can reach are not offered. When the address changes, it moves along and says so. When the network is gone, it waits.
- **The key** has 256 random bits, is stored encrypted, and is only shown when the user asks. It is checked before anything else is read. Each wrong key makes the next answer slower, up to 5 seconds. A new key ends running answers too.
- **Limits:** four requests at a time, because the engine answers one after the other. The others are told to try again. 32 MB for each request.
- **The user's own Stop counts.** A request from another device loads a model that unloaded itself, but not one that the user stopped.
- **The port** is 8484, or the one that the user enters. If another program uses it, the page says so and offers another one. It does not change by itself, because the other devices have it saved.
- **The tray** only has an icon while sharing is on. Then closing the window hides it. "Quit" ends everything, after the usual question when a Brain task runs.
- **Start with Windows** is only in the installed app. A copy with a data folder of its own does not offer it, because Windows would start it with the normal folder. It starts without a window only while sharing is on. The uninstaller removes it.
- **Not encrypted at home.** The page says so before sharing is turned on. A certificate of our own would only add warnings that people learn to click away, so Tailscale is the recommended way, as the specification says.
- **Tailscale was not tried.** Its network is found by its name. The owner decided not to install it for this step.
- **The read-only monitor** for other devices came with step 5 (D45).
- **An own port and an own key,** as the owner wanted. A random key stays the normal choice. An own one needs 16 characters, 8 of them different, because everyone in the network can try keys.
- **The tray** shows Zorqel's logo from its own file. Asking Windows for the picture of the program gave a general one. There is no message any more when the window closes. The question before sharing is turned on still says that Zorqel stays.
- **Found by the owner: files that were already there were not used.** "Download them" is selected first, and a folder chosen there was only the place for a new download. Now Zorqel looks for the model in each chosen folder and a little below it, also in the folders of Hugging Face, and uses it. If it is not there, the page says so at once.

**On the real card,** without administrator rights, on one PC: a second Zorqel read the context of 131,072 tokens, got its answer and made a tool call. The first sign of an answer came after 0.17 s through sharing and 0.04 s directly. With three requests at once, one of which was cancelled after 3 s, the other two were done 0.6 to 0.7 s later. Two runs each, so these are hints.

## D45. Strata, step 5: the monitor (2026-12-31)

- **Where:** on the page Local models. On another Zorqel, in the setup of the shared model, next to "Server info".
- **Only what the engine says.** Its page `/v1/telemetry` has state, speeds, context, requests, graphics memory, card use, temperature and memory. A missing value is "Not available". While nothing runs there is no speed, so the page shows the one of the last answer and says so.
- **Two limits of the engine.** When it begins to read a long text, it gives no speed at first. It also did not count a waiting request, so Zorqel counts the waiting ones itself.
- **Looking costs nothing.** The page reads every 2 seconds and only while it is visible. The engine is asked at most once a second, no matter how many look. A look never loads the model and never keeps it loaded.
- **For other devices** there is one more page, with the key: the same numbers and nothing else. No texts, folders, addresses or keys. It only reads.
- **Other servers** are asked at most once a minute whether they have such a page. Cloud providers never are.
- **Messages on the other device.** While the model loads, the chat says so. A busy own server is no longer called a provider that limits requests. A PC that is off or asleep, and a lost connection, had their messages before.
- **Mistake found:** the warning before a test in Brain never saw the graphics memory, because the real engine reports it in another place than expected. The fake engine in the tests had the same mistake. Both now follow what the real one answered.

**On the real card,** without administrator rights: 14.3 of 16.0 GB of graphics memory, 99% use and 55 °C while writing, and a second Zorqel saw the same. Five answers of 600 tokens each: 92.8 tokens/s without looking and 93.2 with it (92.2 to 93.2, and 92.8 to 93.6), so no difference could be measured. A sleeping PC and a second device were not tried.

## D46. Strata, step 6: load settings, pictures, drafting and the speed test (2026-12-31)

The owner asked for this step after step 5. The final tests are step 7 now. The page is called "Models".

- **One list** in `src/shared/load.ts` has every setting that can be changed. The fields, the search, the JSON view and the check all use it, so the JSON view can do nothing that the fields cannot. An empty value is "Recommended".
- **Never offered,** because it would break Zorqel's rules: the engine's address, key and allowed websites, its MCP tools, its monitor that keeps prompts, its own browser window, and writing conversations to the disk. **Not needed:** several models at once (there is one), loading with the first request (it does that already), other names for the model (sharing accepts any), and a settings file to open (the JSON view does the same).
- **Drafting costs no download.** The draft layer is inside the model file, and Strata's own tool copies it out in some seconds (0.6 GB). Strata's setup would download 1.7 GB, because it wants a newer one from December 7. That one was not tried.
- **Drafting is on by default,** with 3 tokens ahead. When its part cannot be made, the model runs without it and the page says so.
- **Pictures are off by default,** because their part is another 0.84 GB. It is used when it lies next to the model files or one folder above, and downloaded otherwise, from the same fixed revision with a checksum. A file of the user is only read.
- **Memory.** Settings that the user just chose are not changed: if they do not fit, the start fails, and one button brings back the last ones that worked. On a later start Zorqel still lowers them by itself, but now it says what is less. "Save and reload" tries the full ones again.
- **Speed test:** five short questions through the gateway, with the engine's own numbers. Code and text are apart, because drafting helps them differently. The last eight results stay with their settings.
- **Mistakes found while testing:** stopping during a speed test left the engine running, and a message during "Save and reload" got a wrong error.

**On the real card,** without administrator rights, in tokens per second. Each line is one speed test, in this order:

| Drafting | Writes code | Writes text | Reads |
|---|---|---|---|
| Off | 88 | 90 | 2,259 |
| 3 ahead | 130 | 115 | 2,389 |
| 2 ahead | 116 | 110 | 2,381 |
| 4 ahead | 123 | 119 | 2,380 |
| Off | 91 | 89 | 2,339 |
| 3 ahead | 122 | 121 | 2,373 |

These are short answers. Drafting in very long conversations was not measured. Pictures, a smaller and a larger context, the memory formats fp16 and q4_0, more free graphics memory, two answers at once, a thinking limit and own sampling values each reached the engine and worked. A real lack of memory was not provoked.

## D47. Where the code and the specification differ (2026-12-31)

Compared after step 6: sections 4.1, 4.2 and 8 of the specification with the code. `SPEC.md` is unchanged. Nothing here was changed in the code either.

**The owner asked for these, but the words in `SPEC.md` still wait for a yes**

| Specification | Code |
|---|---|
| 4.2: always a strong random key | A random key is the normal choice. The user can also enter an own one with at least 16 characters (D44) |
| 4.2: closing the window keeps Zorqel in the tray, "and Zorqel says so" | It says so once, before sharing is turned on. The message at each closing was removed (D44) |
| 4.1: nothing about load settings, pictures, drafting or a speed test | They are built (D46) |
| 8: six steps, and a page called "Local models" | Seven steps, and the page is called "Models". The final tests are step 7 (D46) |

**Decided while building, and never put to the owner as a difference from the specification**

| Specification | Code |
|---|---|
| 4.1: check the driver and the processor first | Only the driver of NVIDIA cards is checked. The driver of AMD cards and the processor are not |
| 4.1: when memory runs out, lower the settings and try again | Not for settings that the user just saved. Those fail with a message, and one button brings back the last ones that worked. All other starts lower them (D46) |
| 4.1: the user chooses the drive | Only for the model. The engine stays in the user's local folder, because its paths must be short (D43) |
| 4.2: a clear message each for a sleeping PC and a lost connection | One message for both: the PC may be off or asleep, or the network is not connected. The other device cannot tell them apart |
| 4.1: only the engine and its API server are used | Also its command line for setting up, and its tool that copies the draft layer out of the model file (D42, D46). Not its app, chat, agent or updates |

**Not done yet, and part of the final tests:** README, guide, security policy and notices do not mention the built-in model. The privacy page mentions sharing, but not the downloads of the model and the engine, or the folder they are in.

**A mistake that is known and not repaired.** After "Save and reload" the page still says "Ready" for a moment, while the old engine ends. A click on Delete in that moment is refused with "The built-in model is busy", and works a little later. Nothing is lost. The reason was read in the code and not proven with a test: `configure` in `strata.ts` saves the new settings before it sets the state to "starting". The window test "deletes the engine and the files it downloaded" can fail because of it, when many tests run at once. It failed once like this, and passed when its file ran alone.

## D48. Processor and AMD driver are checked, and the owner's answers to D47 (2026-12-31)

Back on the laptop. The owner approved the changes of `SPEC.md` in the first table of D47, and answered the second one:

- **Driver and processor:** add the check. Done, see below.
- **Settings the user just saved are not lowered:** stays. `SPEC.md` 4.1 now says so.
- **One message for a sleeping PC and a lost connection, and Strata's set-up programs:** the app stays as it is. The owner approved new words for `SPEC.md` 4.1 and 4.2, so nothing from D47 is open any more.

**Processor.** Strata's finished engine needs AVX2, FMA and F16C, and ends at once without them (its INSTALL page). Windows is asked for AVX2 (`IsProcessorFeaturePresent`), through PowerShell and once per start of Zorqel. Without AVX2 there is no installation. Windows cannot be asked for the other two this way, but Intel and AMD brought them no later than AVX2. When Windows gives no usable answer, the page says so and does not refuse.

**AMD driver.** Strata's signed list names an oldest driver for NVIDIA and none for AMD, and no official number was found from AMD. So Zorqel does not refuse an AMD driver. An older one than 32.0.32031.5009, the one of step 1, gets a warning. A card that runs with Windows' basic driver is told to install a real one.

**What this cannot do:** say for sure that an AMD driver works. D49 adds that.

Tested with invented PCs, and the question to Windows on two real parts: the laptop's processor, which has AVX2, and its list of graphics cards. An old driver and an old processor were not tried for real.

**The known mistake of D47 is repaired.** After "Save and reload" the page said "Ready" until the old engine had ended, and Delete was refused. A new test proved the cause before the repair. The window test that failed because of it was not changed.

## D49. Final tests, the part on the laptop (2026-12-31)

- **The engine is downloaded before the model,** and its own program (`strata-device.exe --list-devices`) says whether it can use the AMD card. For this model, Strata's set-up uses that answer only to number the cards, and goes on when there is none (read in its source at 0.2.47). So a bad driver would have shown up only at the first start, after 32 GB. Zorqel stops only when the answer is clear. Model files that the user already has are still checked first, because that costs no download. **Not tried with the real program yet,** only with the lines from its source.
- **A sign of life while another device waits.** Cloudflare ends a request that gets no answer for 125 seconds. Loading the model and reading a long text can take that long together. Zorqel now sends a comment every 15 seconds until the first word. An error after that comes as a part of the answer, which Zorqel understands.
- **A tunnel of the user's own is allowed.** The owner has one, so Tailscale is not part of the tests. Zorqel still makes none and opens no ports. Behind a tunnel, all devices have one address. Wrong keys from there slow each other down, but the right key never waits.
- **`scripts/share-check.mjs`** proves from another device that nothing answers without the key, and only the shared pages with it. It asks for the key and never shows it.
- README, guide, privacy page, security policy, notices and changes describe the built-in model. The version is 0.2.0-beta.
- **Clicks in tested programs hit the wrong place now and then.** The movement and the click are two messages. When the program woke up between them, Windows told it that the real mouse is elsewhere, and the click counted there. Its window thread now stands still while both are placed. The test for it failed in 2 of 5 runs before and in none of 10 after. This was in 0.1.1-beta too.
- **Expectations of tests that changed with the app:** an error inside an answer of an own server is worded as for an own server (D45), the engine is downloaded before the model, and a refused file of the user must cause no download at all.

## D50. Pictures are on by default (2026-12-31)

The owner wanted this. It replaces "off by default" in D46.

- "Recommended" now means that the graphics card reads pictures. Their part (0.84 GB) belongs to the installation, and its size is shown before. A file that is already next to the model is used, but only with the right checksum.
- When memory is short, the processor reads them, before drafting is given up. The page says so.
- When only this part cannot be downloaded, the model is installed without it, and the page says why there are no pictures. Zorqel does not download it by itself at a later start.
- **Not measured yet:** how much graphics memory it takes with the recommended context, and whether answers get slower. On the real card it ran only with a smaller context (D46).

## D51. The tests by hand, and the name of the publisher (2026-12-31)

- The owner went through the steps for the PC with the RX 7800 XT and the laptop, and reported that all tests passed. The way between the two networks was a tunnel of the owner's own. The numbers for pictures on the graphics card (D50) were not reported yet. Tailscale, a real old driver and a changed address were not part of it.
- Windows shows "Zorqel Digital" as the publisher. The licence names it too.

## D52. Several built-in models (2026-12-31)

Built on the laptop with a fake engine. **None of the new models has run for real yet.**

- **One list,** `src/main/strata/catalog.ts`: five kinds of model with 16 versions. Addresses have fixed revisions. Sizes and checksums are those of Hugging Face, and the same as the ones Strata 0.2.47 expects.
- **Only what ran is offered.** Each version names the graphics cards it ran on (`ran`). Without one it stays hidden. `--untested-models` shows them all, to try them. `tests/strata-models.test.ts` is the real test: an answer, eight tool calls, a picture, the speed test and a small task in Brain. After it passed, the card is entered in the list.
- **Four engines.** Each kind of model needs its own package. Qwen3.6 and Ornith use Strata's general engine, whose newest package comes from an earlier release of the project. The signed list names it, and Zorqel takes addresses only from that project. Strata's set-up does not install that one, so Zorqel uses `strata components install-file`, which checks the signature again.
- **One is loaded at a time.** Each installed model has its own files, load settings, speed results and entry in the lists of Chat and Brain. Only the one in use is offered there. A chat that still names another one gets a clear message, and the model is not changed behind the user's back.
- **While another one is installed,** the one in use goes on answering until its memory is needed. If the new one fails, the old one is loaded again.
- **Shared files.** Versions of Qwen4 have an 11.5 GB file in common. On the same drive it gets a second name instead of a second download. Deleting one model never deletes a file that another one uses. The engine is only deleted with the last model.
- **The estimate:** a version runs well when it fits on the card as a whole with some GB of room, or when card and memory together have 12 GB more than its size. Qwen3.6 and Ornith keep a full copy in the normal memory, so they need more of it. Muse Glimmer is slow as soon as a part of it is not on the card. Recommended is the version that ran on such a card, otherwise the largest that runs well. The limits are Strata's planning numbers and D41, not measurements.
- **Privacy.** On NVIDIA cards, Inkling's engine keeps conversations on the disk by default (up to 8 GB, read in its source). Zorqel always turns that off (`conversation_cache_gb: 0`), and the real test looks for such files.
- **Settings** differ from engine to engine, so each model shows only its own. For Qwen3.6 and Ornith, Zorqel keeps the conversation in fp16 and not in fp32, which is half of the graphics memory.
- **An installation from before** is taken over as it is. Nothing is downloaded or prepared again.
- **Left out:** Qwen3.8 Flash Next, NemoChonk, Hy4 Flash, Ling and DeepSeek. They are too large for the PCs we can test on.

## D53. All models are listed, with an icon for the PC (2026-12-31)

The owner wants the same models and versions as in Strata, without a test first. This replaces "only what ran is offered", the switch `--untested-models`, the names of the levels and the recommendation of D52.

- **The list:** nine models with 86 versions, in `src/main/strata/versions.ts`. It was made from the lists of Strata 0.2.47 and the pages of Hugging Face, with fixed revisions. The checksums agree wherever Strata has them (it has none for DeepSeek). It is part of the app, so it is there at once and nothing is asked on the internet.
- **The icon** is worked out on each PC from its graphics card and memory, like in other apps of this kind: from sizes. Green: the version and 3 GB more fit on the graphics card (4 GB for Muse Glimmer). Yellow: it shares graphics memory and memory, and 8 GB are left (14 GB for Flash Next). Red: it does not fit, and cannot be installed. Tables that the engine reads from the disk do not count.
- **The order:** green, yellow, red, and in each part the more exact ones first. Only for versions. The models keep the order of Strata.
- **Recommended:** a version that ran on such a card, then the largest green one, then the largest yellow one with 4 GB to spare.
- **The large models** (Flash Next, Hy4, Ling, NemoChonk, DeepSeek) are prepared as Strata's set-up decides, with pictures. Zorqel only changes the context and the settings for answers. Flash Next runs without drafting, because that part would have to be fetched from the makers and converted. Ling is stored in two pieces, which Zorqel puts together.
- **Only Qwen4 UD-IQ4_XS ran with the real engine.** For all others, the page says so before the installation. If one does not start, the model before goes on.
- **Left out:** changed versions of other people, the NVFP4 packs of Flash Next, which Strata's set-up does not take from a folder, and Strata's own Compact, Balanced and Ultra for Qwen4.

## D54. Zorqel remembers where the model files are (2027-01-01)

Asked for by the owner, after the example of Strata: a version whose files are on the PC says "Downloaded", and one click loads it.

- **The folders** are in `model-folders.json`, with the settings and not with the engine. So they outlive deleting the engine, a model without its files, and an uninstall that keeps the settings. A folder is remembered when the user chooses it, and when an installation begins.
- **Whether the files are there** is looked up each time the page opens, by name and size: in the remembered folder, in Zorqel's own folder for the model, and in the remembered folders of other models. Other places are not searched. The checksum is still checked before loading, once for each file as long as it does not change.
- **The button** says "Load model" when the files are there, and "Download and load" otherwise, with what is still to be downloaded. An installed model whose files are gone says "Files missing".
- **Deleting:** files that Zorqel downloaded stay its own after the model was deleted without them, and can be deleted later. Files of the user are only read, as before.
- **The engine is shown with its own number,** such as "Strata engine 0.1.99", and not with the one of the Strata app (0.2.47). The general engine has 0.1.98 for AMD and 0.1.97 for NVIDIA, and only these are accepted.
- **"Device" instead of "PC"** in the app, the installer and the public documents, as the owner asked. These notes and the texts of earlier versions stay as they were written.
- **The tray also holds Zorqel while a model is loaded,** is being loaded or downloaded, and not only while sharing is on (this replaces D43 and D44 in this point). The owner expected that: deleting the last model had turned sharing off, and then closing the window ended Zorqel. When the model is unloaded while there is no window, the icon stays, because it is the only way back.
- **Models that Strata cannot run** (such as Gemma 4) could run with llama.cpp. The owner put this off to a later version.

## D55. Files and voice in the message box, fewer questions, an internet switch and own model files (2027-01-01)

All five were asked for by the owner.

**"Always allow" really is always.** Until now, a command that only looked risky was asked about each time, also with "Always allow". The list matched `$( )` and a backtick, which are in most PowerShell commands. Commands run only in the sandbox, so deleting, installing, settings, paths outside and hidden commands stay in the project or do not work at all. They are covered now. What is left to ask: a step that may read passwords or keys, because they would go to the model, and a command that may publish something while the sandbox is online. Changes to files are covered too, also deleting, because Undo brings them back. This replaces the sentence "The sandbox is a second wall and not a reason to ask less".

**Internet in the sandbox.** A switch for each project, in Tools and in the project settings. Off by default.

- Online, MXC lets everything out except to private addresses (`ONLINE` in `sandbox.ts`), and `hostLoopback` closes this device. Tested with the real sandbox: web sites, direct connections and a test server inside the sandbox work. This device, its address in the home network and the router, also its DNS, are closed. Without the deny rules, the router was open.
- The address 127.0.0.0/8 must not be in the deny rules. Otherwise programs in the sandbox cannot reach their own test server.
- Web pages that are tried out may load from the internet too, through the same check for private addresses.
- Names of sites are not asked about while it is online. Offline, a site can be allowed for always.
- The risk is said where the switch is: a harmful package could send files of the project away.

**Files in Brain.** The same as in Chat. Texts go to the model with the task, as far as a quarter of its context. Pictures are added when a request leaves Zorqel, so OpenCode does not have to know them. The mark in the text only works for files of the same task. `get_file` with `attachment:NAME` saves an attached picture in the project.

**Voice input.** Speech becomes text on the device, and nothing is sent by itself.

- sherpa-onnx 2.0.4 (Apache 2.0) with Whisper by OpenAI (MIT), in a process of its own. Compared with whisper.cpp: the same text, about four times faster here (2.2 s and 9 s for 7 seconds of speech with the same model), and it needs no Visual C++ runtime, which a new Windows lacks.
- The model is downloaded only after a click: 358 MB, or 153 MB for the smaller one. Measured with a voice of Windows, 45 seconds of English: 126 of 129 words the same as in the text, with both sizes. The rest was "10" for "ten" and "colors". This says little about real voices and microphones.
- Whisper hears at most 30 seconds, so longer recordings are cut where it is quiet. In silence it invents words, so a silent recording is refused.
- Zorqel's page may use the microphone, and nothing else may. The recording is never written to the disk.

**Own model files.** The menus stay as they are. Beside them, the user can choose a .gguf file.

- Strata's own command `scan` says whether it can run it, for a file or a folder. It knows files by size and header and not by name, and it says which file plays which role. Only when it finds nothing, `models import --plan` is asked, which knows some more kinds. At first only the second one was used, and it refused a changed model that Strata's own window accepted (found by the owner). Only Strata's control program is needed for that (64 MB).
- .strata files of Qwen4 are refused. They have to fit completely on an AMD card, and their way to start is not built in.
- The set-up gets the file with `--custom-label`, which Strata has for this, and runs it like the nearest build it knows. Qwen4 also needs `--gguf-file` for each part.
- Checksums are not known, so nobody can say whether the file is what it claims to be. The page says that.
- A changed Qwen4 in two parts was prepared to the end by the real set-up of Strata 0.2.47, with the headers of real files and a pretended RX 7800 XT. The owner then ran such a model on the real card.

## D56. Actions below a text (2027-01-01)

Asked for by the owner, after the examples of Strata and another app.

- **Seen only while the mouse or the focus is on the text.** The place is kept, so nothing moves. On a touch screen they are always there. Nothing stands below commands, tools and thinking.
- **Chat:** Copy, Retry or Edit, Quote, Read aloud, and Continue in a new chat. Then tokens, speed and the date. Costs are not shown, and "took" stays at the side, as the owner wanted before.
- **Brain:** Copy, Quote and Read aloud, and Use again for the user's own texts.
- **Quote** takes only the marked part, if something is marked.
- **Read aloud** uses the voices of Windows, and only those that work on the device (`localService`). Others could send the text to a server. Code is left out. The language is guessed from common words, to choose a voice. Without a voice, the button is not there.
- **Continue in a new chat** copies the conversation up to that reply, with its files. Both chats are then independent.
