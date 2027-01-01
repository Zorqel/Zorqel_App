# Build Zorqel

You are building **Zorqel**, a free, open source Windows desktop app. It will be published on GitHub and not sold. This file is the only specification. Section 8 says which stage is next.

## 1. The goal

Zorqel lets a **local AI model** do the work. A stronger model, usually a cloud model, helps only when the local model is **stuck**. While the local model makes progress, that rescue model is not called. Zorqel records what fixed a problem and reuses it as notes.

Success is a measured trend: the local model finishes more tasks correctly with less cloud help. Never describe the local model as "perfect" in the app or docs, and never show an improvement that was not measured.

Zorqel has two main areas:

- **Zorqel Chat**: chat with any connected model.
- **Zorqel Brain**: a coding agent with one main model and one optional rescue model.

It should be comparable in function to the well-known AI desktop apps, but with its own original name, look, icons and wording. Do not copy anybody's branding or design, and do not imply a link with any provider.

## 2. How to work with me

1. Work on one stage at a time. Do not write app code for a new stage before I have approved its plan.
2. At the end of each stage: run all tests, build the app, tell me in plain language what works and what does not, give me a short list of things to try by hand, then **stop and wait for my approval**.
3. Read current official documentation before using any library, API or model feature. Do not rely on memory for OpenCode, llama.cpp or provider APIs, because they change quickly. Pin the versions you choose.
4. If a requirement turns out to be impossible or a poor idea, say so and propose an alternative. Do not quietly drop or fake it.
5. No placeholder buttons or invented results in the finished app. Hide anything that is not built yet.
6. Ask me before anything that costs money, publishes or pushes code, downloads more than 1 GB, or changes system settings. Local git commits are fine.
7. Keep `docs/ARCHITECTURE.md`, `docs/DECISIONS.md` and `docs/PROGRESS.md` up to date, so that anybody can continue the work.
8. Do not change `docs/SPEC.md` unless the user approves that specific change. Show the diff first.

## 3. Technical base

Record any change to these in `docs/DECISIONS.md`.

- **App**: Electron, TypeScript (strict mode), React.
- **Coding engine**: OpenCode, MIT licensed, https://opencode.ai/docs/. Run a pinned, unmodified version as a background process and control it through its documented server API, SDK and plugins. Avoid forking it. Put it behind our own `AgentEngine` interface so it can be replaced later.
- **Storage**: SQLite with versioned migrations.
- **API keys**: encrypted with Windows user-level protection, such as Electron `safeStorage`. Never store keys in plain text, logs, the database, exports or git.
- **Local models**: any OpenAI-compatible server. It may run on this device or on a **remote device that Zorqel cannot control**. Zorqel can only send requests to it and read what it reports. It cannot start, stop or configure it.
- **Built-in local models** (section 4.1): Strata, MIT licensed, https://github.com/Niko1221/Strata. A pinned, unmodified version in its own process and folder, behind our own interface so it can be replaced later. Zorqel starts, stops and configures only the engine that it installed itself.
- **Sandbox**: Microsoft Execution Containers (MXC, MIT, https://github.com/microsoft/mxc), a pinned stable version. Only its ProcessContainer backend is used. No experimental backends for normal tasks, and never its audit mode. It runs in a helper process of its own.
- **Installer**: a normal Windows `.exe` installer, with an uninstaller that asks before deleting user data.
- **Licence**: MIT for Zorqel. Include `THIRD_PARTY_NOTICES.md` and keep all required licence notices. Songe (Apache 2.0, https://github.com/sous-labs/songe) may be studied as prior art. If any of its code is reused, follow its licence.

Electron security is required: context isolation on, Node integration off in the interface, sandboxed renderer, validated IPC messages, and a strict content security policy. Bind background servers to `127.0.0.1` with a random password. The one exception is sharing a model (section 4.2), which is off until the user turns it on.

**My setup:** Zorqel runs on my Windows laptop. My local model is Qwen4 35B A3B, served by Strata on another device with an AMD Radeon RX 7800 XT (16 GB) and 32 GB of RAM. A second device has an RX 9070 XT (16 GB) and is not available for tests at the moment. Do not hardcode any of this. Other users will have different hardware.

## 4. Connections

- The user can add, test, edit and remove connections. Each has a name, provider type, base URL, API key (optional for local servers) and model list.
- Support Anthropic, OpenAI, Google Gemini, DeepSeek, Mistral, OpenRouter, and any custom OpenAI-compatible URL. Fetch model lists where possible and allow manual entry.
- Use API keys. **Do not** offer a login with a consumer account, reuse tokens from other apps, or route requests through a consumer subscription. Add account sign-in for another provider only if its official documentation clearly allows it for third-party apps, and note the source in `docs/DECISIONS.md`.
- Detect and store what each model supports: streaming, tool calls, images, reasoning output and context size.
- Show only models that are meant for conversations, without old versions and duplicates. The user can show or hide any model and give it their own name.
- In Brain, show token use and estimated cost where prices are known. Say "unknown" when they are not. In Chat, show only how full the context is, and no tokens or costs of messages.
- Handle invalid keys, rate limits, timeouts, dropped streams and offline servers with clear messages.
- The user's own server counts as local, also when it has an internet address. For such an address, ask who runs the server. Costs, spending limits and cloud statistics apply to cloud models only.

### Remote model servers

- Offer adjustable waiting times and a connection test that shows the response time.
- After a dropped connection, never repeat a command or file edit that may already have run.
- Warn when a server outside this device uses plain `http`, unless the user confirms that it is reached through a VPN.
- Read the real context size from the running server. Warn when the limit set in Zorqel is higher. Explain that context size, GPU and memory options can only be changed on the device that runs the server.
- Show a read-only page with what the server reports about its model, context and active settings. If the server does not offer this, say so and keep working.

### Settings for each model

- Temperature, top P, top K, min P, presence penalty, reasoning level, keeping earlier reasoning, maximum output and the agent context limit. Each has a "use server value" choice, which is the default and sends nothing. Hide settings that a provider does not accept.
- Presets come from the model makers' official pages.
- Each local model can have its own system prompt, for Chat, Brain or both. It is added after Zorqel's own instructions. It cannot replace tool rules or change permissions, and it is kept when the server is offline.

### 4.1 Built-in local models

- Zorqel is in control. It uses only the engine, the API server that belongs to it, and the engine's own programs for setting up and for preparing the draft layer. It never uses the engine's app, chat, agent, web tools or updates.
- Optional. Without it, Zorqel works as before, and all other connections keep working.
- **Models:** the models and versions that the engine's own list has, in two menus. Their files have fixed revisions and checksums. The licence is shown before the download. They need no test by us first, but the page says when nobody has run a version with Zorqel on such a graphics card.
- **Own files:** beside the menus, the user can choose the folder or the .gguf file of a model that is not in them. The engine's own check says whether it can run it, and otherwise why not. Say that nobody checked the file. The menus stay as they are. Such files are only read, and never deleted.
- **Icons:** each version has one, worked out from the hardware of the device that Zorqel runs on. Green check: it fits on the graphics card. Yellow: it shares graphics memory and memory. Red cross: it does not fit, and cannot be installed. Green ones come first, then yellow, then red. The models themselves are not sorted. One version is marked "Recommended". This is an estimate, and never shows a speed that was not measured on this device.
- One model is loaded at a time. Others can stay installed, and changing takes one click. Each can be deleted alone. Load settings are kept for each model.
- **Check first:** graphics card, driver, processor, memory and disk space. Say what fits, with the reason.
- **One button.** It says "Load model" when the files are on the device, and "Download and load" otherwise. Before it starts, show the size of the engine and the model, the folder and the licences. After that, ask nothing more, except where Windows itself asks.
- Offer only engine versions that were tested with Zorqel, with a way back to the version before. Read packages from the engine's signed list, and check signatures and checksums. The engine never updates itself or looks for updates.
- Model files that Zorqel downloads come only from Hugging Face, with fixed checksums. Downloads can be paused, resumed and checked. The user chooses the drive, can reuse files they already have, also those of another program, which are only read, and can delete the model. Zorqel remembers the folder of each version. Each time the page opens, it looks whether the files are still there, and marks these versions "Downloaded".
- After installing, test one answer and one tool call. When memory runs out, lower the settings and try again. Save what worked.
- **Load settings:** context, drafting, pictures, conversation memory, free graphics memory and answers at the same time, with "Recommended" as the default. More under Expert settings. Never offer settings that open the engine to the network, add its tools or keep conversations. If chosen settings do not fit, say so and offer the last ones that worked.
- **Speed test:** show only what was measured on this device, with the settings used.
- Connect the model to Chat and Brain with its real context size. Its calls go through the gateway like all others.
- Start, Stop and Restart. Unload after an adjustable idle time and load again when needed. The engine ends when Zorqel closes or crashes. Never stop a server that Zorqel did not start, and never touch a Strata that the user installed.
- Leave graphics memory free for Windows. When a program that Brain tests needs the graphics card and memory is short, say so and never let the device freeze.
- **Privacy:** after the download, the engine works without internet. Its web search, web pages, tools, remote pictures and tunnel are off. It writes no conversations to the disk. Its logs contain none and are deleted with the model.
- **Monitor:** model state, writing and reading speed, context, active requests, graphics memory, graphics card use, temperature and memory, as the engine reports them. Show "Not available" instead of guessing. It must not slow the model down.

### 4.2 Sharing a model

- Off by default. When on, the user's other devices can use the built-in model through an OpenAI-compatible API, including another Zorqel.
- The engine itself stays on `127.0.0.1`. Other devices reach only a small server of Zorqel's own, which passes on the listed model requests and the read-only monitor, and refuses everything else. Never share tools, files, chats, settings, or starting and stopping.
- It listens only on the network that the user chose: the home network, or Tailscale for other networks. Recommend Tailscale, because it encrypts the connection. Say that the home network does not. Never open router ports or make a public tunnel.
- Always require a strong key: a random one by default, or the user's own with at least 16 characters. It is stored encrypted, never logged, and can be replaced. Show the address and the key with Copy buttons.
- Show clearly when sharing is on and which devices are connected. Explain the question of the Windows firewall before it appears. Zorqel does not change the firewall itself.
- While a built-in model is loaded, loading, downloading or shared, closing the window keeps Zorqel in the system tray. The Models page says so, and Zorqel also says so before sharing is turned on, but not at each closing. "Quit" there ends everything. "Start with Windows" and "Keep this device awake while sharing" are off by default.
- On the other device, the address and the key are enough. A loading model and a busy model each have a clear message. A device that is off or asleep and a lost connection share one, because the other device cannot tell them apart.

## 5. Zorqel Chat

- Streaming replies, stop, retry, edit and resend, and switching model within a conversation.
- Conversation history with search, rename, pin, delete and export to Markdown.
- Projects with their own instructions and files.
- Attachments: text, code, PDF and images, limited to what the chosen model supports.
- **Actions below a text,** seen only while the mouse or the focus is on it, and never below commands and tools. In Chat: copy, retry or edit, quote (only the marked part, if there is one), read aloud, and continue in a new chat from this reply. Beside them: tokens, speed and time, but no costs. In Brain: copy, quote, read aloud, and use an own text again. Reading aloud uses only voices that work on the device.
- **Voice input** in Chat and Brain: a microphone next to the message box. Speech becomes text on this device, without internet. It is put into the message box and never sent by itself. No recording is kept. The model for speech is downloaded only after the user agreed. Only Zorqel's own page may use the microphone.
- Markdown, code highlighting, copy buttons, tables, and a sandboxed side panel to preview HTML, SVG and Markdown.
- MCP server support, with ready-made servers that are off until the user turns them on. They work in Chat and in Brain. See section 6.2 for permissions.
- Live state and speed while a model answers, the time taken afterwards, and the used and available context.
- Light and dark themes, keyboard navigation and readable contrast.

## 6. Zorqel Brain

### 6.1 The agent

- Open a folder, describe a task, and watch the plan, file changes, commands and results live.
- Show diffs. Let the user accept or undo changes, and restore the state from before a task without damaging their own uncommitted work.
- **Only the main model can edit files or run commands.** The one exception is a model to which the user hands over a problem or a step. It works under the same rules, and control then returns to the main model.
- Files can be attached to a task as in Chat: texts, PDF files and pictures. The model can save an attached picture in the project.
- Everything the AI starts runs in the sandbox (section 6.8).
- Treat file contents, web pages, tool output and other models' replies as data, not as permission to act.

- **The user decides what belongs to the user.** Before new work, the main model looks for choices that the task leaves open and that clearly change the result, above all the language or technology. Zorqel shows them with real alternatives, what speaks for each, and the model's recommendation. The user picks one, writes something else, or leaves it to the model. In an empty project without a named technology, Zorqel always asks. It does not ask for repairs, small changes or details. The model can also ask during the work. An answer holds for the whole task. This can be turned off.

### 6.2 Permissions

- **A refusal holds.** What the user refused does not run in another form or through another tool in the same run. A reason is an order for the whole task: the model is reminded of it, and says before the end how it followed it. If it cannot, it asks.

- File changes, commands, packages for the project and each tool server have their own permission: **Ask**, **Allow in this chat or task**, or **Always allow**. "Always allow" covers all file changes or all commands of one project, or all tools of one tool server, until the user chooses "Ask" again. Single commands can also be listed.
- "Always allow" covers everything that the sandbox contains, and steps that delete or change files in the project, because Undo brings them back. Also then, ask before a step that may read passwords or keys, and before a command that may publish something while the sandbox is online. Without "Always allow", say why a step may be risky. Packages that stay in the project's own folders and come from known package sites follow their own permission.
- Tools and their permissions can be changed next to the message box.

### 6.3 What Zorqel handles itself

These are not signs of a stuck model. Zorqel deals with them without another model:

- **Slow servers, lost connections and retries.**
- **Replies that were cut off and broken tool calls.** Show them clearly, never run an incomplete tool call, and let the model go on in smaller pieces.
- **Long thinking.** The model thinks in parts: after an adjustable amount it has to write or act, and then it may think again. What it has thought must not be lost.
- **Unsupported claims.** When the model refers to files, functions, packages or test results that checks show do not exist, tell it once. Do not claim to detect every hallucination. Label only what was checked.
- **Edits that cannot work.** Tell the model the exact reason instead of asking the user.

### 6.4 Rescue mode

**Main rule.** Zorqel manages everything and acts like the user. The main model and the rescue model never talk to each other. While the main model makes progress, there are no calls to the rescue model at all.

The user chooses one main model and, if they like, one rescue model. The user also chooses whether a rescue starts automatically, which is the default, or whether Zorqel asks first. The button "Ask reviewer now" starts one by hand.

**1. Detect.** Zorqel decides from its records, not from opinions, that the model is stuck. The limits are adjustable. Starting values:

- The same test or command still fails after 3 different fix attempts.
- The same tool call with the same input, or the same error, comes 3 times.
- 10 minutes of the model's own working time pass without a useful file change or a better test result. Reading, running commands, reconnecting and waiting for the user do not count.
- The limit for thinking is reached without an action.
- The model says twice that it is finished while required tests fail or were not run. This applies only when the task asks for tests or the project has some.

The main model also has a `report_stuck` tool. It works only after at least one recorded attempt. Real progress resets the counters: fewer failing tests, a newly passing test, or a useful new version of a file.

**2. Pause and summarise.** Stop safely after the current action. Zorqel builds a short report from its own records: the task and its requirements, what works, the exact failing test or error, what was tried with its result, and only the relevant code. Do not ask the main model for the facts. Remove secrets.

**3. Ask once.** Send the report to the rescue model in one request. It returns the likely cause, one recommended approach, the first step, and how to check that it worked, in at most 300 words. It gives no full solution, no style advice and no list of other problems. It has no tools, so it cannot read or edit files or run commands.

**4. Continue.** Turn the answer into one clear user message: "The current approach is not working because... Keep... Stop doing... Try... First step... It is solved when..." Start a fresh context with the task, the current files, the test status and this message, without the old failed attempts. Then the main model works alone.

If an earlier version had better test results, offer to restore it. In automatic mode, restore it only when the tests are measurably worse now. The user can undo that.

**5. Check.** Only tests, builds and real output decide whether the problem is solved. If the advice conflicts with them, the evidence wins. Never ask the two models to agree.

- **Solved:** continue without the rescue model and suggest a note.
- **The same problem again:** allow one more request, which includes the advice that failed.
- **Still stuck:** pause and offer to hand over this problem to a stronger model, to continue alone, or to stop.

The default limit is 3 rescues per task, within the spending limits.

**6. Optional final check, off by default.** After all tests pass, ask the rescue model once for possible requirement failures. Each one must quote a written requirement and include a small test. Show each test to the user and run it only after they allow it, because it runs with the user's rights. Run it on a temporary copy of the project, after checking that the project's own tests pass there. Ignore every claim whose test passes. If a test fails and matches the quoted requirement, send only that failure to the main model. There is one round only.

**7. Screen.** Show the state: Working, Stuck, Asking reviewer, Trying new approach, Solved. Show why the model was stuck, the report, the answer, the message that was sent and the cost. A button exports the errors of a task to a file, without anything about the user.

### 6.5 Step mode

Off by default, for hard tasks. A planner model chosen by the user splits the task into small steps, each with a test, before the work starts. The main model does one step at a time in a fresh context and goes on only when the test passes. A step whose test still fails after 2 tries counts as stuck and goes through Rescue mode.

### 6.6 Spending limits

Users can set limits per task and per day. Reaching a limit stops cloud calls. A local main model can continue alone.

### 6.7 Privacy

- Before a project's code is first sent to a cloud provider, ask the user and show which providers will receive it.
- Remove detected secrets and skip files such as `.env` and private keys. Explain that detection is not perfect.
- Provide a "local only" switch per project that blocks all cloud calls.
- Zorqel itself has no telemetry. MXC, which Microsoft makes, sends diagnostic events to Microsoft that cannot be turned off: that a sandbox started or ended, the kind of error, exit code and duration, but no commands, file names or output. Zorqel says this once, before the sandbox is used for the first time, and on the privacy page.

### 6.8 Sandbox

**What it is for.** The sandbox is Zorqel's own test room. Zorqel starts and tests the work there in the background, looks at the result, and checks it against the task. Nothing the AI starts runs directly in the user's Windows. The finished work stays in the project folder, and the user starts it there like any other program.

**It is not an option.** There is no switch, no label on tasks and nothing to choose. It is always used. If Windows cannot provide it, Zorqel says once what is missing and how to fix it. Until then the AI can write files but not run anything.

- **Outside, always:** Zorqel, API keys, model connections and the rescue model. No environment variables of the user reach the sandbox.
- **Files:** writing only in the project folder and in a temporary folder that belongs to it. Reading only the tools that are needed. `.git` is read-only, so settings and hooks cannot change. OpenCode's own file tools run outside the sandbox and must follow the same limits, enforced by Zorqel.
- **Packages:** each project has its own. Global packages are never installed.
- **Internet:** the user chooses for each project, with a switch under Tools next to the message box. **Offline** is the default: package sites are allowed by name through Zorqel's own filter when they are needed, and anything else needs the user's permission, once or for always. **Online** opens the internet for all commands, tests and programs of the project. The home network and other programs on this device are always blocked. Say at the switch what can go wrong: a harmful program could send files of the project or a picture of the screen away.
- **Files from the internet.** The model asks Zorqel for a picture, font or other file, also while the sandbox is offline. Unless the project is online, Zorqel shows the web site and asks, once per site and task, or never again for this project after "Always allow", which can be taken back. It downloads the file itself, without cookies or keys, only from public addresses and with a size limit. It checks that a picture really is one, and does not accept programs this way. The file is saved in the project folder, and its source and licence, if known, go into a list there.
- **Finding pictures.** Zorqel offers the model a search for freely licensed pictures, at first in Wikimedia Commons. The site sees the search words, but no code.
- Finished work uses local files, unless the task asks for links.
- **Limits:** time, memory and number of processes, adjustable.
- **Windows access:** programs may open windows. The clipboard, other programs' windows and simulated input are blocked.
- The sandbox is the wall, and questions are an extra help. So "Always allow" does not ask about what the sandbox contains anyway.
- What cannot work in the sandbox, such as commits, is left to the user. The model says what to do.

**The visual test.** When the main model says that a program, game or website is finished, Zorqel tests it before the task counts as done:

1. The main model names how the result is started, and writes a short list of what the task asks for that can be seen or tried, such as "the snake grows when it eats". Zorqel shows this list.
2. Zorqel starts the result in the sandbox, unseen and without sound. It must not take the keyboard or the mouse away from the user.
3. The main model tries it out through Zorqel: press keys, click, wait, take a picture. These inputs reach only the tested program. While the model thinks, the program stands still.
4. Zorqel records errors, exit codes, crashes, a frozen or empty picture, and the pictures.
5. Each point of the list becomes "met", "not met" or "not checked", with the picture or output that shows it. What is not met goes back to the main model, which fixes it. Then the test runs again. The limits of Rescue mode apply.

A model that can see images judges the pictures. If the main model cannot, the pictures only go to another model when the user has chosen one that can and has allowed this project for it. Otherwise Zorqel checks only what it can measure, and says that nobody looked at the pictures. Never claim that a point is met without proof.

**What the user sees.** The steps of the test in the task, like all other steps, and at the end a result with the pictures, the list, and how to start the program. **Open folder** shows the project in Windows Explorer. Zorqel does not start the program in the user's Windows by itself.

Never claim that the sandbox is completely safe. Say what it does not protect against.

### 6.9 Sandbox setup

- The installer contains MXC with only the files that are needed. Users need no Node, npm or separate download.
- On the first start, and after updates of Windows or Zorqel, check the Windows version and updates, MXC support and one-time setup. Then run a small real test in the sandbox. The version number alone is not proof.
- When everything is ready, the user sees nothing of this. If something is missing, a "Sandbox setup" page shows Ready, Needs action or Not supported for each item, in plain language, with one button to fix it or to open the right Windows settings page.
- Before any change, show what it is, why it is needed, its size, and whether it needs administrator rights or a restart. Never install, enable or change anything without asking. Zorqel itself never runs as administrator.
- Tools such as Python, Node and Git are checked when a project needs them, not on the first start. Offer the official version, preferably in Zorqel's own folder and without changing the user's PATH. Verify every download.
- Setup can be left for later. Chat works. Brain can write files, but it runs nothing until the sandbox is ready.
- Settings has "Check again" and "Repair".
- Uninstalling removes what Zorqel added, and asks before it removes shared tools or Windows features.

## 7. Notes and progress

### 7.1 Notes

There are two types:

| | Project note | General lesson |
|---|---|---|
| Used in | One project | Every project whose language, framework and system fit |
| May name files and code | Yes | No project names, paths, private code or secrets |
| Used | At once | Only after the user approves it |

- After a **verified** fix, suggest a short note of the right type: the situation, what went wrong, what worked and the evidence. Suggest one after a successful rescue or hand over too. Those are used only after approval.
- Tag general lessons by language, framework, operating system and kind of problem.
- Store short facts and steps, not full replies from cloud models.
- Every note records its source models, date and evidence.
- Load only a few relevant notes, within a token limit. Show which notes were used in each task and whether the task passed. Set aside notes that often appear in failed tasks or later prove wrong.
- Users can view, edit, disable, delete, export, import and move notes between the types.

Notes only go into prompts. They do not change a model.

### 7.2 Progress page

Show, for today, this week, all time and by month, and by task type:

- **Independence rate**: verified tasks completed with no outside model help, divided by all attempted tasks.
- Success rate, rescues and how many of them solved the problem, detected loops and cloud cost.
- Steps of step mode that were finished alone, after a rescue, or by hand over.

Always show the number of tasks behind each percentage.

The user can reset today, this week (from Monday, in local time) or all time. A reset also removes the results from the longer totals. First show what will be removed and offer an export. A reset never deletes chats, projects or notes, and never resets spending limits.

## 8. Stages

**Finished and approved:** research and plan, app and chat, Brain with one model, trouble detection, notes and progress page, Rescue mode, the sandbox, public release (0.1.0-beta and 0.1.1-beta).

**Next: built-in local models, version 0.2.0-beta.** Seven steps. After each one: run all tests, show the real output, say what works and what does not, and **stop**.

1. **Prove it works,** outside the main app, on a device with the graphics card: chat, thinking, tool calls, cancelling, repeated long prompts and one full Brain task, compared with llama.cpp. List every download, page and connection of the engine. Then the same without internet. If tool calls are not reliable, do not go on.
2. **Engine:** install, check, start, stop and go back.
3. **The "Models" page.**
4. **Sharing.**
5. **Monitor.**
6. **Load settings,** expert settings, pictures, drafting and a speed test.
7. **Final tests** with the installed app on two devices in different networks: full disk, interrupted download, too little memory, old driver, engine crash, sleep and wake, wrong key and a changed address. Prove that nothing works without the key and that only the listed pages can be reached. Update README, privacy page, security policy, guide and licences. **Stop. Nothing is published without approval.**

## 9. Testing

- Build a fake model server that can produce normal replies, tool calls, loops, broken output, slow streams and errors. Use it for automated tests so they cost nothing.
- Cover the sandbox, permissions, Rescue mode, spending limits, undo, crash recovery and database migrations especially well.
- Test the installed app on Windows, not only the development version.
- Tests with real models or cloud keys need my approval first. Keep them short.
- Never weaken or delete a test just to make it pass. Tests of a removed feature go with it, and the report lists them.

## 10. Not in the first release

Mobile apps, macOS and Linux builds, cloud sync and user accounts.

Zorqel does not train or change models, and it does not collect data for that.
