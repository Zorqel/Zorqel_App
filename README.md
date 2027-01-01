# Zorqel

A free Windows app for chatting and coding with AI models. A model on your own device does the work. When it is stuck, a stronger model gives it one piece of advice.

![Zorqel Brain with a finished task](docs/images/brain-result.png)

- **Chat** with any model, local or cloud, with files, projects and tools.
- **Brain** is a coding agent for a folder on your device. It writes the code, tests it in a sandbox, tries out the result and shows you pictures of it.
- **Built-in models**: Zorqel downloads and runs a model for you, and shares it with your other devices.

Zorqel is open source (MIT). There is no account, no subscription and no telemetry of its own. Use a built-in model, your own model server or an API key.

> **This is a beta.** Expect rough edges. Keep backups or use git for projects that matter.

**[Download](https://github.com/Zorqel/Zorqel_App/releases)** · **[Guide](docs/GUIDE.md)** · [What you need](#what-you-need) · [The sandbox](#the-sandbox-what-it-protects-and-what-it-does-not) · [Honest limits](#honest-limits) · [Changes](CHANGELOG.md)

## Models

### Built-in models

![The page for models](docs/images/models.png)

Open **Settings > Models**, choose a model, and press one button. Zorqel gets the engine [Strata](https://github.com/Niko1221/Strata) and the model, and tests one answer and one tool call. After the download, it works without internet.

- **Nine models with 86 versions:** Qwen4 35B A3B, Qwen3.8 Flash Next, Qwen3.6 35B A3B, Hy4 Flash, Inkling 2 Mini, Ling 3.2 Air, NemoChonk Nano 95B A7B, Muse Glimmer 1.5 30B and DeepSeek V4.1 Flash.
- **See what fits your device.** Green: it fits on the graphics card. Yellow: it shares graphics memory and RAM, and is slower. Red: it does not fit. One version is recommended.
- **Use files you already have.** Zorqel remembers where they are, marks the version as **Downloaded** and loads it with one click.
- **Load your own .gguf file** that is not in the list, such as a changed version of one of these models. Strata says whether it can run it.
- **Load settings:** context, drafting, pictures and expert settings, depending on the model. If they do not fit, one button brings back the last ones that worked.
- **Speed test and monitor:** reading and writing speed, context, graphics memory and temperature, measured on your device.
- **Stays ready.** While a model is loaded, closing the window keeps Zorqel next to the clock. It gives the memory back when nobody uses the model, and loads it again with your next message.

### Share a model with your devices

Turn on sharing, and another Zorqel can use the model of this device, as can any program for OpenAI-compatible servers. It is off by default and always protected by a key. Other devices reach the model and its monitor only, never your chats, files, tools or settings. Zorqel can start with Windows and keep the device awake.

### Your own server or a cloud provider

- **Local servers:** llama.cpp, LM Studio, Ollama and others that are OpenAI-compatible, on this device or another one.
- **Cloud, with your own API key:** Anthropic, OpenAI, Google Gemini, DeepSeek, Mistral and OpenRouter. Keys are encrypted for your Windows account.
- **Settings for each model:** temperature and other values, reasoning level, context limit, a system prompt for local models, and a name of your own. Presets come from the makers' official pages.
- **Prices and abilities** come from a public list, and you can correct them.

## Chat

![Chat](docs/images/chat.png)

- Attach text, code, PDF files and images, also in Brain.
- **Speak instead of typing**, in Chat and Brain. Your voice becomes text on your device, without internet, and nothing is sent by itself.
- Switch the model at any time, also in the middle of a chat.
- Point at a text to copy it, quote it, have it read aloud, retry or edit it, or continue from there in a new chat. Earlier versions are kept.
- Group chats in projects with shared instructions and files.
- Preview HTML, SVG and Markdown in a closed-off panel.
- See what the model does, its speed, and how full the context is.
- Search, pin and rename chats, and export them as Markdown.

## Brain, the coding agent

![Approving a change](docs/images/brain-approval.png)

**You decide**

- **Zorqel asks first** what the task leaves open, such as the programming language, with a recommendation.
- **Permissions** for changing files, running commands and installing packages: ask, allow in this task, or always allow, so a task can run alone. Zorqel still asks before a step that may read passwords or keys.
- **A refusal with a reason** holds for the whole task.
- **Undo** puts every changed file back, with or without git. Your own edits are kept.

**It tests its work**

- **Sandbox.** Everything the model starts runs in a sandbox of Windows, without access to your other files. It is offline, and you can switch a project to **Online** for tests that need the internet.
- **Tries out the result.** Games, programs and websites are started unseen, used with keys and clicks, and checked point by point, with pictures.
- **Verified** is only shown when a test or build passed with the final code.

**It gets help only when it needs it**

- **Rescue mode.** Zorqel notices when the model is stuck: the same error again and again, no progress, endless thinking. Only then it asks a second model for a new approach. While the main model makes progress, that costs nothing.
- **Step mode.** A planner splits a hard task into small steps, each with its own test.
- **Hand over.** Let a stronger model do one step, and the main model goes on.

**It keeps what helped**

- **Project notes.** After a fix that tests confirmed, the model writes a short lesson. Later tasks get the few that fit. General lessons for other projects need your approval.
- **Progress page.** How many tasks were done alone, how often help was needed, and what the cloud cost.

**It keeps costs and data in check**

- **Spending limits** per task and per day. At the limit, cloud calls stop and a local model continues alone.
- **Local only** blocks every cloud model for a project.
- **Pictures and files from the internet** are fetched only after you allow the site or switch the project to Online, and saved with their source and licence.
- **Export error logs** makes a file for a report, without messages, file names, code or keys.

## Tools

![Ready-made tools](docs/images/tools.png)

Ready-made tools for Chat and Brain. They are free, and off until you turn them on:

| | |
|---|---|
| **Files and code** | Files, Git, GitHub (read only), Python, Documents |
| **Web** | Browser, Chrome DevTools, Web search, Web pages |
| **Documentation** | Context7, DeepWiki, Microsoft Learn, Hugging Face |
| **3D and images** | Blender, ComfyUI |
| **Helpers** | Memory, Step by step, Time |

You can add your own MCP servers too. Each one has its own permission.

The replies in the pictures are scripted, and the graphics card is an example. They show no private data, and say nothing about how good a model is.

## What you need

| | |
|---|---|
| **Chat, and Brain that only writes files** | Windows 10 or 11, 64-bit Intel or AMD |
| **Brain that also runs and tests its work** | **Windows 11, version 24H2 or newer, with current updates.** Home is enough. |
| **Space** | About 1 GB. A built-in model needs 10 GB or more, and the largest about 260 GB. Zorqel shows the size first |
| **A model** | A built-in one, your own server, or an API key. For Brain, one that supports tools, with 16,000 tokens of context or more. |

**Built-in models** need a graphics card with 6 GB or more, and a processor with AVX2, which Intel Core has since about 2013 and AMD Ryzen always had. The icons are an estimate from sizes, and not a promise.

| Graphics card | State |
|---|---|
| AMD Radeon RX 7800 XT, 16 GB, with 32 GB of memory | Tested with one version, Qwen4 35B A3B UD-IQ4_XS |
| Other AMD Radeon RX 6600 to 9000 cards | Not tested |
| NVIDIA RTX and GTX 10 or 16 | **Not tested** |
| Intel | Not supported yet |

Without the sandbox, Brain can write files but never runs anything. Zorqel then says what is missing and never runs a command outside instead. Python, Node.js and Git are offered when a project needs them, and only installed after you say yes.

## Install

1. Download `Zorqel-Setup-0.2.1-beta.exe` from the [Releases page](https://github.com/Zorqel/Zorqel_App/releases).
2. Windows will probably warn you: "Windows protected your PC". The installer has no paid signature. Compare its SHA-256 with the one on the release page:
   ```powershell
   Get-FileHash .\Zorqel-Setup-0.2.1-beta.exe
   ```
   If it matches, choose **More info**, then **Run anyway**.
   On devices where **Smart App Control** is on, Windows can block unsigned programs without this choice. Do not turn it off only for Zorqel.
3. Open Zorqel and choose **Open settings**. Add a connection, or open **Models** there for a built-in one.

Later versions show up as a button in the sidebar. Zorqel downloads and checks them, and installs them after your click.

## The sandbox: what it protects, and what it does not

Zorqel uses [Microsoft Execution Containers (MXC)](https://github.com/microsoft/mxc). It is always used and cannot be turned off. **It makes accidents and many attacks much harder. It is not completely safe.** Do not use it to try out software that you believe is harmful.

**What a program that the model starts cannot do.** We tried each of these, and most of them also without the sandbox, to be sure that the attack itself works:

- read or change files outside the project folder and its own temporary folder, also not through links, other spellings of a path, child programs or scripts of the project;
- reach your home network or other programs on your device;
- reach the internet, as long as the project is **Offline**, which is the default. Package sites such as npm and PyPI open only when they are needed, after you allowed it;
- see your API keys or environment variables. Keys, model connections and Zorqel itself stay outside;
- see your windows or take an ordinary picture of your screen;
- change the version data of the project (`.git`), use the clipboard, or press keys in your other programs;
- leave programs, services or scheduled tasks behind, or use more memory, time or processes than you allow.

**What it does not protect:**

- **The project folder itself.** The model works there, so a program can change or delete everything in it, except `.git`. Undo covers most of that, but keep a backup.
- **Your screen, against a real attack.** Programs run on a desktop of their own, where your windows and your screen cannot be seen. That stops ordinary screenshots. A program that is made to attack can go back to your desktop and take a picture. Offline, it cannot send it, but it could save it in the project, where a model may read it. Windows offers no lock against this yet.
- **What you start yourself.** The finished program runs in your normal Windows, with your rights. So do tools and MCP servers that you turn on.
- **Your project, while it is Online.** This is your choice for each project, under **Tools**. A harmful package or program could then send files of the project away, also `.env` files, or a picture of your screen. Your home network, your other files and the keys in Zorqel stay closed. Turn it off when you no longer need it.
- **Data during an installation.** Also offline, a package could send data of the project to a package site while it is open.
- **Mistakes in Windows, in MXC or in Zorqel.** MXC is young. A sandbox shares the Windows core with everything else, so it is a weaker wall than a separate device or a virtual machine.

**A note on Microsoft's telemetry:** MXC sends diagnostic events to Microsoft, and nobody can turn that off: that a sandbox started or ended, the kind of error, exit code and duration. According to Microsoft, they contain no commands, file names or output. Zorqel tells you once, before it uses the sandbox for the first time. Details are in [PRIVACY.md](PRIVACY.md).

## How it works

```text
 Zorqel window  ──►  Zorqel  ──►  model gateway  ──►  your local server
                       │           keys, limits,       or a cloud provider
                       │           privacy rules
                       ├──►  OpenCode  (plans, reads and edits, but asks Zorqel each time)
                       └──►  Sandbox   (commands, tests, programs that are tried out)
```

[OpenCode](https://opencode.ai) does the file work for Brain, unmodified and locked down. It never sees your keys, and it cannot do anything without Zorqel's answer. The rescue model gets a short report and has no tools at all. More in [ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Using what models write

Zorqel does not train, fine-tune or distil models, and it has no function that collects data for that. Project notes are short texts in a database on your device. They are added to a later question as background, and the model itself stays as it is.

We read the official terms of the providers on 28 December 2026 with this in mind. None of the terms we read forbids keeping such notes for your own work. Most of them do forbid using output to train competing models. The details and links are in [PROVIDER_TERMS.md](docs/PROVIDER_TERMS.md). This is our reading and not legal advice.

## Honest limits

- **Models make mistakes.** The model judges its own pictures. "Met" means that it saw what it expected, not that everything is right. "Verified" means that a test passed with the final code.
- **Small models misread pictures** and sometimes click beside a button. On websites Zorqel tells them what a click met, but not in windows.
- **Some programs cannot be tried out**, such as games in full screen, or with a controller.
- **Voice input makes mistakes.** It was tried with few voices so far. Read the text before you send it.
- **Your own model files** are not checked by anybody. Strata may refuse them, or run them badly.
- **Costs are estimates.** Set a limit at your provider as well. Zorqel's limits cover Brain, not Chat.
- **Removing secrets is not perfect.** Zorqel skips `.env` files and keys, and removes secrets it recognises before a cloud call.
- **Small models struggle** with hard coding tasks.
- **Windows only.** Nothing syncs between devices.
- **The built-in models are new.** Of the 86 versions, one has run with Zorqel so far, on one graphics card. Strata is a young project too, and nobody has checked it independently.
- **Tested by one person** on a laptop with Windows 11 Pro and a desktop with Windows 11 Home and an RX 7800 XT, a local model, Google Gemini, OpenAI and DeepSeek. A new Windows without developer tools, Anthropic, Mistral and OpenRouter have not been tried yet.

## Privacy, security, help

- [Privacy](PRIVACY.md): what stays on your device, and what goes where
- [Security](SECURITY.md): how to report a problem privately
- [Questions, ideas and problems](https://github.com/Zorqel/Zorqel_App/issues): open an issue
- [Contributing](CONTRIBUTING.md): build it, test it, change it
- [Changes](CHANGELOG.md)

## Built with

Zorqel would not exist without the work of others. The most important parts:

| Part | What it does in Zorqel | By | Licence |
|---|---|---|---|
| [OpenCode](https://github.com/anomalyco/opencode) | The engine that plans, reads and edits files in Brain. Included unmodified as a program of its own. | The OpenCode project | MIT |
| [Microsoft Execution Containers (MXC)](https://github.com/microsoft/mxc) | The sandbox. Included unmodified. | Microsoft | MIT |
| [Electron](https://github.com/electron/electron) | The window and the browser inside it | OpenJS Foundation and contributors | MIT |
| [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) | Turns speech into text. Included unmodified. Its model, Whisper by OpenAI, is downloaded when you turn on voice input. | The sherpa-onnx project | Apache-2.0 |
| [Strata](https://github.com/Niko1221/Strata) | The engine of the built-in models. Not included: it is downloaded with the first model. | The Strata project | MIT |

All other packages and their full licence texts are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Licence

Zorqel itself is under the [MIT licence](LICENSE).

**The logo is not.** The Zorqel logo and the Z (`build/logo.png`, `build/icon.*`, `src/renderer/src/logo.png`, and pictures of them) are a registered logo of Zorqel Digital. All rights reserved. You may show them when you write about Zorqel. If you publish a changed version of the app, use another name and logo.

Zorqel is an independent project. It is not made, sponsored or approved by any of the companies named here. Their names belong to them.
