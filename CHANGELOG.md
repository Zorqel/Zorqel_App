# Changes

## 0.2.1-beta

- **Attach files in Brain:** texts, PDF files and pictures, as in Chat. The model can save an attached picture in the project.
- **Voice input** in Chat and Brain. Press the microphone and speak. Your voice becomes text on your device and is not sent or kept. The model for speech is downloaded once, after you say yes.
- **Online or Offline:** a switch under Tools in Brain, and in the project settings, opens the internet for the commands, tests and programs of a project. Offline stays the default. Read what it means before you turn it on: [README](README.md#the-sandbox-what-it-protects-and-what-it-does-not).
- **"Always allow" asks less.** Commands that the sandbox contains anyway, and steps that delete something in the project, are covered now. Zorqel still asks before a step that may read passwords or keys, and before it may publish something online.
- **Web sites can be allowed for always,** also for commands.
- **Your own model files:** load a model that is not in the menus from its folder or .gguf file, if Strata can run it.
- **Actions below a text:** point at a reply or at your own message to copy it, quote it, have it read aloud, retry or edit it, or continue from there in a new chat. Tokens and speed stand beside it.

## 0.2.0-beta

- **A model that Zorqel runs itself.** Settings has a new page, **Models**. It checks your device, and shows nine models with 86 versions. An icon says whether a version fits on your graphics card, shares graphics memory and RAM, or does not fit. One button downloads and loads it, with the engine Strata. Zorqel remembers where the files of each version are, and marks those that are there as **Downloaded**. After the download it works without internet. So far, Qwen4 35B A3B UD-IQ4_XS ran on a Radeon RX 7800 XT. The other versions and NVIDIA cards are not tested, and Intel cards are not supported yet.
- **Load settings** for it: context, drafting, pictures, expert settings, and a speed test on your own device.
- **Share it with your devices.** Another Zorqel, or any program for OpenAI-compatible servers, can use it with a key. Off until you turn it on.
- **Next to the clock:** while a model is loaded, downloaded or shared, Zorqel goes on when you close the window. "Quit" there ends it.
- **Monitor:** speed, context, graphics memory and temperature, also from the other device.
- The uninstaller asks whether to delete the model and its engine.
- **Repaired:** when Zorqel tried out a program, a click sometimes landed where your own mouse was.
- All connections you already have work as before.

## 0.1.1-beta

- **Update from the app.** A button in the sidebar shows a new version. Zorqel downloads and checks it, and installs it after your click. If you have 0.1.0-beta, get this version from the release page one last time.
- **"Always allow" for packages.** Installing packages for a project has its own permission, so a task can run while you are away.
- **Export error logs** replaces the list of model calls in Brain. The file has errors only, and nothing private, so you can add it to a report.
- **The Zorqel logo** is in the app now, and the sidebar can be hidden with a button or Ctrl+B.
- **No more waiting for a key.** A program that asked for Enter or some text waited until the time limit for commands, 10 minutes by default. Now it ends at once. Thanks to j4jstyle for the report.
- pip and npm give up at once when the package sites are closed, and the model is told how to install packages.
- **Removed:** the Clean test in Windows Sandbox, and "Copy report" in the sandbox settings. If you turned on Windows Sandbox only for the Clean test, you can turn it off under "Turn Windows features on or off". Zorqel's own sandbox does not need it.

## 0.1.0-beta

The first public version. Earlier numbers, up to 0.6.0, were private test builds. It can be installed over them.

**Chat**

- Local and cloud models, with files, projects, search, export and previews.
- Ready-made tools and your own MCP servers, with a permission for each. All are off until you turn them on.
- Settings and a system prompt for each model, your own names for models, and prices and abilities from models.dev.

**Brain**

- A coding agent for a folder on your PC, with approvals, exact undo, local-only projects and spending limits.
- **Zorqel asks first** what a task leaves open, with alternatives and a recommendation. A refusal with a reason holds for the whole task.
- **Sandbox.** Everything that the model starts runs in Microsoft's MXC sandbox: no internet, no files outside the project, a desktop of its own, and limits for time, memory and processes. It needs Windows 11 24H2 or newer. Without it, Brain writes files but runs nothing.
- **Zorqel tries out the result.** Programs, games and websites are started unseen, used with keys and clicks, and checked point by point, with pictures.
- **Rescue mode.** A second model is only asked when the main model is stuck, and only gives advice.
- **Step mode** splits a hard task into small tested steps.
- **Pictures and files from the internet**, after you allow the site, saved in the project with their source and licence.
- Project notes, general lessons that you approve, and a progress page.

**Setup**

- Shown only when something is missing. It can get Python, Node.js and Git, after you say yes.
- **Clean test** of finished programs in Windows Sandbox, on Windows Pro, Enterprise and Education.
- The uninstaller asks before it removes tools or turns off a Windows feature.

Known gaps: Windows only, not signed, no sync, no automatic updates. The Clean test has never run in a real Windows Sandbox, and the setup never on a new Windows. More in [README.md](README.md#honest-limits).
