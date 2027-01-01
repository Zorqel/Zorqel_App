# Zorqel

A free Windows app where a model on your own device does the work. When it is stuck, a stronger model gives it one piece of advice.

![Zorqel Brain with a finished task](docs/images/brain-result.png)

- **Zorqel Chat**: talk to any connected model, local or cloud. With files, projects, search and tools.
- **A model on your device with one click**: new in this beta, for graphics cards with 16 GB. Your other devices can use it too.
- **Zorqel Brain**: a coding agent for a folder on your device. It writes the code, tests it in a sandbox, looks at the result and shows you pictures of it.

Zorqel is free and open source (MIT). There is no account, no subscription and no telemetry of its own. You bring your own local model or API key.

> **This is a beta.** Expect rough edges. Keep backups or use git for projects that matter.

## What it does

| | |
|---|---|
| **Any model** | llama.cpp, LM Studio, Ollama and other OpenAI-compatible servers. Anthropic, OpenAI, Google Gemini, DeepSeek, Mistral and OpenRouter with your own key. |
| **Built-in local model** | Zorqel can install and run a model itself, with the engine [Strata](https://github.com/Niko1221/Strata). Nine models with 86 versions, each with an icon that says whether it fits on your device. After the download it works without internet. You can share it with your own devices, protected by a key. |
| **You decide** | Before new work, Zorqel asks what the task leaves open, such as the programming language. A refusal with a reason holds for the whole task. |
| **Tests in a sandbox** | Everything the model starts runs in a sandbox of Windows. Games, programs and websites are started unseen, used with keys and clicks, and checked point by point. |
| **Rescue mode** | Zorqel notices when the model is stuck: the same error again and again, no progress, endless thinking. Only then it asks the rescue model, once, for a new approach. |
| **Undo** | One click puts every changed file back, with or without git. Your own edits are kept. |
| **Spending limits** | Per task and per day. At the limit, cloud calls stop and a local model continues alone. |
| **Step mode** | A planner splits a hard task into small tested steps. |
| **Project notes** | After a fix that tests confirmed, the model writes a short lesson. Later tasks get the few that fit. |
| **Ready-made tools** | Files, Git, browser, web search, Python, Blender, ComfyUI and more. All free, and off until you turn them on. |

![Approving a change](docs/images/brain-approval.png)

The replies in these pictures are scripted, so that they show no private data. They say nothing about how good a model is.

## What you need

| | |
|---|---|
| **Chat, and Brain that only writes files** | Windows 10 or 11, 64-bit Intel or AMD |
| **Brain that also runs and tests its work** | **Windows 11, version 24H2 or newer, with current updates.** Home is enough. |
| **Space** | About 1 GB. With a built-in model, 15 to 60 GB more, depending on the model |
| **A model** | The built-in one, your own server, or an API key. For Brain, one that supports tools, with 16,000 tokens of context or more. |

**For a built-in model** (optional), Zorqel looks at your graphics card and memory. A green check means that a version fits on the card, a yellow mark that it shares graphics memory and RAM, a red cross that it does not fit. This is an estimate from sizes.

| Graphics card | State |
|---|---|
| AMD Radeon RX 7800 XT, 16 GB, with 32 GB of memory | Tested with one model, Qwen4 35B A3B UD-IQ4_XS |
| Other AMD Radeon RX 6600 to 9000 cards | Not tested |
| NVIDIA RTX and GTX 10 or 16 | **Not tested** |
| Intel | Not supported yet |

The processor needs AVX2, which Intel Core has since about 2013 and AMD Ryzen always had.

Without the sandbox, Brain can write files but never runs anything. Zorqel then says what is missing and never runs a command outside instead. Python, Node.js and Git are offered when a project needs them, and only installed after you say yes.

## Install

1. Download `Zorqel-Setup-0.2.0-beta.exe` from the Releases page.
2. Windows will probably warn you: "Windows protected your device". The installer has no paid signature. Compare its SHA-256 with the one on the release page:
   ```powershell
   Get-FileHash .\Zorqel-Setup-0.2.0-beta.exe
   ```
   If it matches, choose **More info**, then **Run anyway**.
   On devices where **Smart App Control** is on, Windows can block unsigned programs without this choice. Do not turn it off only for Zorqel.
3. Open Zorqel, choose **Open settings**, and add a connection. For the built-in model, open **Models** there.

**[Read the full guide](docs/GUIDE.md)**

## The sandbox: what it protects, and what it does not

Zorqel uses [Microsoft Execution Containers (MXC)](https://github.com/microsoft/mxc). It is always used and cannot be turned off. **It makes accidents and many attacks much harder. It is not completely safe.** Do not use it to try out software that you believe is harmful.

**What a program that the model starts cannot do.** We tried each of these, and most of them also without the sandbox, to be sure that the attack itself works:

- read or change files outside the project folder and its own temporary folder, also not through links, other spellings of a path, child programs or scripts of the project;
- reach the internet, your home network or other programs on your device. Package sites such as npm and PyPI open only when they are needed, after you allowed it;
- see your API keys or environment variables. Keys, model connections and Zorqel itself stay outside;
- see your windows or take an ordinary picture of your screen;
- change the version data of the project (`.git`), use the clipboard, or press keys in your other programs;
- leave programs, services or scheduled tasks behind, or use more memory, time or processes than you allow.

**What it does not protect:**

- **The project folder itself.** The model works there, so a program can change or delete everything in it, except `.git`. Undo covers most of that, but keep a backup.
- **Your screen, against a real attack.** Programs run on a desktop of their own, where your windows and your screen cannot be seen. That stops ordinary screenshots. A program that is made to attack can go back to your desktop and take a picture. It has no internet to send it, but it could save it in the project, where a model may read it. Windows offers no lock against this yet.
- **What you start yourself.** The finished program runs in your normal Windows, with your rights. So do tools and MCP servers that you turn on.
- **Data during an installation.** While package sites are open, a package could send data of the project there.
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
- **Costs are estimates.** Set a limit at your provider as well. Zorqel's limits cover Brain, not Chat.
- **Removing secrets is not perfect.** Zorqel skips `.env` files and keys, and removes secrets it recognises before a cloud call.
- **Small models struggle** with hard coding tasks.
- **Windows only.** Nothing syncs between devices.
- **The built-in model is new.** Of the 86 versions, one has run with Zorqel so far, on one graphics card. Strata is a young project too, and nobody has checked it independently.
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
| [Strata](https://github.com/Niko1221/Strata) | The engine of the built-in model. Not included: it is downloaded when you install the model. | The Strata project | MIT |

All other packages and their full licence texts are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Licence

Zorqel itself is under the [MIT licence](LICENSE).

**The logo is not.** The Zorqel logo and the Z (`build/logo.png`, `build/icon.*`, `src/renderer/src/logo.png`, and pictures of them) are a registered logo of Zorqel Digital. All rights reserved. You may show them when you write about Zorqel. If you publish a changed version of the app, use another name and logo.

Zorqel is an independent project. It is not made, sponsored or approved by any of the companies named here. Their names belong to them.
