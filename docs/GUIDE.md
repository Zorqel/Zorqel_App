# Zorqel guide

1. [Start](#1-start)
2. [Connections and models](#2-connections-and-models)
3. [Chat](#3-chat)
4. [Tools](#4-tools)
5. [Brain: the first task](#5-brain-the-first-task)
6. [Permissions](#6-permissions)
7. [Changes and undo](#7-changes-and-undo)
8. [Trying out the result](#8-trying-out-the-result)
9. [Rescue mode: when the model is stuck](#9-rescue-mode-when-the-model-is-stuck)
10. [Notes and general lessons](#10-notes-and-general-lessons)
11. [Costs and limits](#11-costs-and-limits)
12. [Privacy](#12-privacy)
13. [Progress page](#13-progress-page)
14. [Problems and answers](#14-problems-and-answers)
15. [Your data: back up, move, remove](#15-your-data-back-up-move-remove)
16. [The sandbox and the setup](#16-the-sandbox-and-the-setup)
17. [Step mode and hand over](#17-step-mode-and-hand-over)
18. [A model that Zorqel runs itself](#18-a-model-that-zorqel-runs-itself)
19. [Using that model from another device](#19-using-that-model-from-another-device)

The replies in the pictures are scripted examples, and so is the graphics card.

## 1. Start

1. Install Zorqel as described in the [README](../README.md#install).
2. Choose **Open settings**, then **Add connection**.
3. Start a chat, or switch to **Brain** at the top left.

You can mix models freely. A good start is one local model for the work and one cloud model as the rescue model.

## 2. Connections and models

![Connections](images/connections.png)

**A local model.** Start your server first (llama.cpp, LM Studio, Ollama or another OpenAI-compatible one). Choose **Local or custom server** and enter its address:

| Server | Usual address |
|---|---|
| llama.cpp | `http://127.0.0.1:8080/v1` |
| LM Studio | `http://127.0.0.1:1234/v1` |
| Ollama | `http://127.0.0.1:11434/v1` |
| Another device at home | `http://192.168.1.20:8080/v1`, with that device's own address |

For another device, the server there must accept connections from the network, and its firewall must allow it. Over `http://`, messages and your key are not encrypted. Zorqel warns about that until you confirm that you reach the server through a VPN.

If your own server has an address on the internet, for example through a tunnel, choose **I do, on my own hardware** when Zorqel asks who runs it. It then counts as local: no spending limit, no cost, and no question before code goes there. Choose **Someone else** for a service that you do not run.

**The context limit** of a local model is read from the running server, because it depends on how the server was started. This works with llama.cpp, LM Studio, Ollama and vLLM. LM Studio and Ollama only report it once the model is loaded.

**A server far away.** **Test** also shows how fast the server answers. Under **Edit > Waiting times** you set how long Zorqel waits for the first answer and during a reply. After a lost connection, Zorqel asks the model again, but commands and edits that already ran are not repeated. If the work was interrupted while a command ran, Zorqel asks before it runs a second time.

**A cloud model.** Choose the provider and paste an API key from its website. Zorqel encrypts it. Subscriptions such as ChatGPT Plus or Claude Pro are not API keys.

**The model list** shows only models for conversations, without old versions and duplicates. **Show all** brings back the rest. **Refresh models** also loads prices and abilities.

**Details** of a model lets you:
- give it **your own name**, such as "Gemma4" for `gemma-4-26B-A4B-it-GGUF:UD-IQ4_XS`. It also changes the name in earlier chats;
- correct what it can do, its context size and its price;
- always show or never show it;
- **check what it supports** with up to three small requests.

**Set up** a model decides how it is used, in Chat and in Brain:

![Setting up a model](images/model-setup.png)

- **Values for each request:** temperature, top P, top K, min P, presence penalty, reasoning level, keeping earlier reasoning, maximum output and the agent context limit. An empty field means "use server value", and Zorqel sends nothing. Cloud providers show only what they accept.
- **Presets** fill in the values from the official pages of Qwen4 35B A3B and Gemma 4 26B A4B.
- **System prompt** for this local model, in Chat, in Brain or both. It comes after Zorqel's own instructions and gives no permission. It is kept when the server is off.
- **Server info** shows what a llama.cpp server says about itself, and which values its last request really used.

Context size, GPU and memory options can only be changed on the device that runs the server. If your agent context limit is higher than the server's, Zorqel warns you and uses the server's.

## 3. Chat

![Chat](images/chat.png)

- **Attach** text, code, PDF files and images with the paper clip, or drop them on the window. Images need a model that can read them. This works in Brain too.
- **Speak** instead of typing: press the microphone, talk, and press it again. The words then stand in the message box, and you send them yourself. Esc throws the recording away. The first time, Zorqel downloads a model for speech (358 MB, or a smaller one with 153 MB). Everything happens on your device, and no recording is kept. You find it again in **Settings > General**.
- **Switch the model** at any time, below the message box.
- **While a model answers**, you see what it does (reading, thinking, writing) and its speed. Afterwards you see how long it took. The live speed is an estimate, because servers report exact counts only at the end.
- **The top right** shows how full the context is, for example `Context 12,400 / 131,072 (9%)`.
- **Point at a text** to see what you can do with it:
  - **Copy** it.
  - **Retry** a reply or **Edit** your message. Earlier versions are kept, and the arrows switch between them.
  - **Quote** it in your next message. Mark a part first to quote only that.
  - **Read aloud** with a voice of Windows, on your device.
  - **Continue in a new chat** from this reply. The old chat stays as it is.

  Beside it you see the tokens, the speed and the time.
- **Preview** shows HTML, SVG and Markdown in a closed-off panel without internet.
- **Projects** group chats and give them shared instructions and files.
- The **⋯** menu of a chat pins, renames, exports or deletes it.

| Key | Action |
|---|---|
| Ctrl+N | New chat or task |
| Ctrl+K | Search chats |
| Ctrl+L | Go to the message box |
| Ctrl+. | Stop |
| Ctrl+, | Settings |
| Ctrl+B | Hide or show the sidebar |

## 4. Tools

![Ready-made tools](images/tools.png)

Tools let a model do things, such as search the web. Open **Settings > Tools** and turn on what you need. Zorqel shows what will run and who made it before the first start.

| Group | Tools |
|---|---|
| Files and code | Files, Git, GitHub (read only), Python, Documents |
| Web | Browser, Chrome DevTools, Web search, Web pages |
| Documentation | Context7, DeepWiki, Microsoft Learn, Hugging Face |
| 3D and images | Blender, ComfyUI |
| Helpers | Memory, Step by step, Time |

- When a model wants to use a tool, choose **Allow** for this one time, or **Always allow**. "Always" covers **all tools of that server**, in every chat and task, also after a restart. If you change what the server runs or its folder, Zorqel asks again.
- **Tools** next to the message box turns servers on and off and sets their permission: **Ask**, **Allow in this chat** (until Zorqel closes) or **Always allow**. Choose **Ask** to take a permission back.
- **Python** runs in a sandbox: no files, no network, no extra packages. It is meant for calculations, text and data.
- **Blender** needs the "MCP for Blender" add-on once: `uvx mcp-for-blender install-addon`. Blender must be open. **ComfyUI** must be installed and running.
- **Turn on only what you need.** Every tool goes along with each message and takes space in the model's context.
- Your own MCP servers can be added below the list: a program on your device or a web address.

Tools work in Chat and in Brain. Online services are not used in local-only projects. In Brain, only the main model can use them, and what they change inside the project folder can be undone like any other change. Changes anywhere else cannot.

## 5. Brain: the first task

Brain works in a folder on your device.

1. Switch to **Brain** and press **+** next to **Project folders**.
2. Choose a folder.
3. Choose the main model. It must support tools, with 16,000 tokens of context or more.
4. Describe the task, for example: *The tests fail. Find out why and fix it.*

To try it safely, use the small project in [samples/failing-test](../samples/failing-test). It needs Node.js.

![Approving a change](images/brain-approval.png)

Before new work, Zorqel asks what the task leaves open, such as the programming language, with a recommendation. Pick an answer, write your own, or press **Let the model decide**. You can turn this off in **Settings > Brain**.

You see the plan, each step and its output. When Brain needs you, a card shows the exact change or command. If you **Deny**, you can say why. The reason is an order for the whole task, and the refused step does not run in another form either.

One task runs at a time. Start a **new task** for a new topic. It begins with an empty context, which helps small models.

**Point at a text** to copy it, quote it or have it read aloud. **Use again** puts your own text back into the message box.

**Attach files** with the paper clip, or drop them on the window. The model reads texts and PDF files, sees pictures if it can, and can save an attached picture in the project, such as a logo. Long texts are cut. Put those into the project folder instead.

An `AGENTS.md` file in the project is given to the model as information. It cannot change Zorqel's rules.

## 6. Permissions

**Change files**, **Run commands** and **Install packages** each have their own permission. Set them with **Always allow** on the approval card, under **Tools** next to the message box, or in the **Project settings**.

| Choice | Meaning |
|---|---|
| Ask (default) | Zorqel asks each time |
| Allow in this task | No questions until the task's permission is taken back or Zorqel closes |
| Always allow | No questions in this project, until you choose "Ask" again. Also covers steps that delete something in the project |

In the project settings you can also list single commands that may run while the rest still asks.

**Internet in the sandbox** is a switch in the same place. **Offline** is the default: commands and tests reach package sites when they install something, and sites that you allow. **Online** opens the whole internet for everything the model starts in this project, for example for tests that need a web service. Your home network, your other files and the keys in Zorqel stay closed. The risk: a harmful package or program could send files of the project away, also `.env` files, or a picture of your screen. Turn it off when you no longer need it.

With "Always allow", a task can run alone. Commands run in the sandbox, so they cannot reach the rest of your device, and Undo brings back changed and deleted files, except large ones and folders such as `node_modules`. Zorqel **still asks** when it notices that a step may read passwords or keys, and when a command may publish something while the sandbox is online. Some things are never possible: reading `.env` files and keys with the read tool, and editing the `.git` folder with the edit tool.

**Install packages** covers packages for this project from sites such as PyPI and npm. With "Always allow" you can start a task and walk away. The packages stay in the project and run only in the sandbox. A harmful package could still send files of the project away while it is installed, so "Ask" is the default. Installing for the whole device, from another address, or together with a risky step always asks.

**Commands run in the sandbox,** also with "Always allow". What that protects and what not is in [section 16](#16-the-sandbox-and-the-setup).

## 7. Changes and undo

![A finished task](images/brain-result.png)

- Click a file to see the difference.
- **Undo all** or **Undo** for one file restores the state before the task, byte for byte, with or without git.
- If you changed the same file yourself, Zorqel keeps your version and asks first.
- **Accept changes** closes the task. After that, Zorqel can no longer undo it.

Undo covers files in the folder. It does not cover `node_modules` and similar folders, links, files over 50 MB, or effects outside the folder such as a database or a pushed commit. The panel lists what is left out. Folders with more than 50,000 files or 2 GB are refused.

If you save a file while a command is running, that change counts as the model's.

**Verified** means that a test or build passed with exactly the final code. If existing tests were changed, or no test really ran, it says "Not verified".

## 8. Trying out the result

When the model has made a program, a game or a website, Zorqel lets it try the result out before the task counts as finished:

1. The model writes down what the task asks for, as a list you can see.
2. Zorqel starts the result unseen and without sound. Your keyboard and mouse stay yours.
3. The model presses keys, clicks, types and takes pictures. While it thinks, the program stands still, so a game is not over before the next key.
4. Each point becomes **met**, **not met** or **not checked**. What is not met goes back to the model.

You see the list and the pictures under **Tried out**. What Zorqel measured itself, such as a crash, is marked as that.

- The main model must be able to read pictures. Otherwise choose another model for it in **Settings > Brain**, or Zorqel says that nobody looked.
- **Know the limit:** "met" is what the model saw. Small models misread pictures. Have a look yourself too.
- Games in full screen or with a controller may not work in the test.

The finished work is in your project folder. **Open folder** at the top right takes you there, and the model says how to start it.

**Pictures and other files from the internet:** the model asks Zorqel, and Zorqel asks you once for each site, unless the project is online. The files are saved in the project, and `SOURCES.md` lists where they are from and their licence, if it is known.

## 9. Rescue mode: when the model is stuck

Press **Add rescue model** and choose a second, usually stronger model. **While the main model makes progress, it is never called and costs nothing.**

Zorqel decides from its records that the main model is stuck:

- the same test still fails after 3 different fixes,
- the same call or the same error comes 3 times,
- 10 minutes of its own working time pass without progress,
- it thinks without end, or says twice that it is finished while tests fail.

Then this happens:

1. Zorqel pauses the main model and writes a short report from its records.
2. The rescue model gets this report once and answers with one new approach. It has no tools and cannot read or change files.
3. The main model starts again with a clean context and this advice. The two models never talk to each other.
4. Only tests and real output decide whether the problem is solved.

If the same problem comes back, there is one more request. After that you decide: hand over the problem to a stronger model, continue alone, or stop. Without a rescue model, the main model gets one hint, and then Zorqel asks you.

**Final check**, off by default: after all tests pass, the rescue model may name requirements that still fail. Each claim needs a test, and only a test that really fails counts.

**Thinking in parts.** With a llama.cpp server, Zorqel ends one stretch of thinking after about 8,000 tokens. The model then writes or acts, with everything it has thought, and thinks again afterwards.

You can change the numbers in **Settings > Brain**. They are simple measurements and cannot find every mistake.

## 10. Notes and general lessons

![Project notes](images/notes.png)

When a test failed before a fix and passes after it, the main model writes a short lesson. You find them under **Notes** in the project.

**They do not fill the context.** A new task starts empty. The model sees how many notes there are of each kind, gets at most three that fit, and can look up a few more itself.

| | Project note | General lesson |
|---|---|---|
| Used in | One project | Every project whose language, framework and system fit |
| May name files and functions | Yes | No. Zorqel refuses names of projects, paths, code and secrets that it recognises |
| Used | At once | Only after you approve it |

- The model that writes a note also suggests its type. Suggestions wait on the right side of the task, under **Suggested notes**.
- You can write, edit, turn off, delete, export and import notes, and **Move** them between the types.
- Each note shows which model wrote it, and which tasks had it and whether they passed. The task screen shows the notes it used.
- A note is set aside when its fix was undone, its files are gone, or it was in more failed than passed tasks (at least two).
- **Settings > Brain** limits how much room notes may take (500 tokens by default).

Notes are only text. Zorqel never trains a model with them. See [PROVIDER_TERMS.md](PROVIDER_TERMS.md).

## 11. Costs and limits

In **Settings > Brain**:

| Limit | Default |
|---|---|
| Per task | $0.50 |
| Per day | $5 |
| Models without a known price, per task | 200,000 tokens |
| Models without a known price, per day | 1,000,000 tokens |

Before each cloud call, Zorqel sets aside the most it can cost. If that does not fit, the call is not made. A local main model then goes on alone, and a cloud main model stops.

Costs are estimates from public prices, and very long requests can cost more. The limits do not cover Chat. **Also set a limit at your provider.**

## 12. Privacy

- Before a project's code first goes to a cloud provider, Zorqel asks and names it.
- **Local only** in the project settings blocks every cloud model there.
- Private addresses, such as another device at home, count as local.
- Secrets that Zorqel recognises are removed from cloud calls in Brain. This is not perfect.

The full list is in [PRIVACY.md](../PRIVACY.md).

## 13. Progress page

It shows how many tasks were **done alone**, which means verified, with a local main model, and without advice from another model. It also shows help requests, loops, cloud cost by month, and how many steps of step mode were finished alone, with help, or by hand over.

**Reset** removes the results of today, this week (from Monday) or all time, also from the longer totals. Zorqel first shows what goes and offers an export. Chats, projects, tasks, notes and spending limits stay.

Every task you start counts, also stopped ones. With few tasks, the percentages say little.

## 14. Problems and answers

| Problem | Try this |
|---|---|
| "The server could not be reached" | Is the server running? Is the address right, with `/v1` at the end? On another device: does its firewall allow the connection? |
| "The provider did not accept the API key" | Copy the key again. Check that it is an API key and that billing is set up. |
| "No room for this cloud call" | Raise the limit in **Settings > Brain**, or wait until tomorrow. |
| The model writes tool calls as text, or does nothing | It may not support tools, or the server needs an option for it. An older llama.cpp needs `--jinja`. |
| The conversation is too long | Start a new task or chat, turn off tools you do not need, or give the server a larger context. |
| The built-in model does not start | Read the message on **Settings > Models**. Close other programs that use the graphics card, or go back to the last settings that worked. With an AMD card, get the newest driver. |
| Another device cannot reach the shared model | Is that device on and awake, and does its Models page say that sharing is on? Did you allow Zorqel when Windows asked about the network? Did the address change? |
| Something went wrong and you want to report it | Press **Export error logs** at the right side of the task, and add the file to an [issue on GitHub](https://github.com/Zorqel/Zorqel_App/issues). It contains errors only: no messages, file names, code, addresses or keys. **Export** at the top saves the whole task instead, with everything in it. |
| Every step of a local model takes minutes | Look at the log. "Read before" should be close to "in". If not, the server reads the whole conversation again, for example because several programs share it. |
| A task is slow to start | A local server may still be loading the model. |
| A tool does not start | Open it in **Settings > Tools** and read the message. Install Node.js or uv if it asks for one, then restart Zorqel. |
| A command fails that works in your terminal | It runs in Windows PowerShell in the sandbox, without your own settings, and without internet unless you switch it to **Online** under **Tools**. Commits and pushes are left to you. |
| "Zorqel cannot run or test anything now" | Open **Settings > Sandbox**. It shows what is missing. Often it is a Windows update. |
| "OpenCode settings on this device would change Zorqel's safety rules" | A file in `C:\ProgramData\opencode` or a company policy changes OpenCode. Zorqel does not start tasks then. |

## 15. Your data: back up, move, remove

Everything is in `%APPDATA%\Zorqel`. Only the built-in model and its engine are in `%LOCALAPPDATA%\Zorqel`, because they are large. You do not have to back them up.

- **Back up:** close Zorqel and copy the folder.
- **Move to another device:** chats, tasks and notes move with the folder. Keys do not, because they are encrypted for your Windows account. Enter them again.
- **Update:** when there is a new version, a button appears in the sidebar. Zorqel downloads it, checks it, closes, and opens again. Your data stays. You can also look in **Settings > General**, or turn the daily look off.
- **Remove:** uninstall Zorqel in Windows. It asks before it deletes your data or tools it got for you.

## 16. The sandbox and the setup

Everything that the model starts runs in a sandbox of Windows, made by Microsoft. It is always used. There is nothing to turn on.

**It needs** Windows 11, version 24H2 or newer, with current updates. If something is missing, Zorqel says what, why, and how to fix it. Until then Brain can write files but runs nothing.

**The first time**, Zorqel tells you that this part of Windows sends diagnostic events to Microsoft. Nothing runs before you have read that.

**Python, Node.js and Git:** when a project needs one that is missing, Zorqel offers to get the official version. You see the size first. Zorqel keeps it in its own folder and changes nothing else on your device.

**It protects:** files outside the project, your network, your keys, the clipboard, your other programs, and your screen from ordinary screenshots.

**It does not protect:** the project folder itself, your screen against a program that is made to attack, and what you start yourself. It is not completely safe. The [README](../README.md#the-sandbox-what-it-protects-and-what-it-does-not) has the full list.

You can change the limits for time, memory and processes in **Settings > Brain**.

## 17. Step mode and hand over

For hard tasks, turn on **Step mode** with the same button and choose a planner, usually a strong model.

- The planner splits the task into small steps with one test command each.
- The main model works on one step at a time. Each step begins with an empty context, so a small model does not lose track.
- The next step starts only when the test passed with the final files. What the model says does not count.
- After two failed tries, the task pauses. You can **hand over** only this step to a stronger model, let it try again with a hint, or stop. After the step, the main model goes on.
- After a hand over, the stronger model suggests a note about what the main model missed.

## 18. A model that Zorqel runs itself

![The page for models](images/models.png)

This is optional. If you have a server of your own, nothing changes for you.

Open **Settings > Models**. Zorqel looks at your graphics card, its driver, the processor, the memory and the disk, and shows for each version whether it fits.

1. Choose a model and a version in the two menus. Each version has an icon for your device: a **green check** when it fits on the graphics card, a **yellow mark** when it shares graphics memory and RAM and is slower, a **red cross** when it does not fit. Larger versions are more exact. The icons are an estimate from your graphics card and memory.
2. Choose where the model goes. The engine always stays on the Windows drive. If you already have exactly the same model files, choose **Use files that I already have**. Zorqel remembers the folder. A version whose files are there says **Downloaded**.
3. Press **Download and load**, or **Load model** when the files are already there. You see the sizes, folders and licences before. The engine is up to 1.2 GB. The models go from 10 GB to about 260 GB.
4. You can pause the download and go on later, also after a restart.

The engine comes first. With an AMD card, it says whether it can use the card before the model is downloaded. At the end, Zorqel tests one answer and one tool call. Then the model is in the lists of Chat and Brain.

- **Memory:** the model leaves the graphics card after 15 minutes without use, and loads again with the next message. That takes about half a minute. You can change the time.
- **Pictures:** the model sees them in Chat and in Brain. The graphics card reads them, which takes some of its memory. You can turn this off under Load settings.
- **Closing the window** while a model is loaded, or while one is being downloaded, does not end Zorqel. It stays next to the clock. Click the icon to open it again, or choose **Quit** there.
- **Load settings:** context, drafting, pictures and more. "Recommended" is a good start. If settings do not fit, one button brings back the last ones that worked.
- **Speed test:** measures your device with the settings you use now.
- **Monitor:** speed, context, graphics memory, temperature. "Not available" means that the engine does not say it.
- **More than one model:** you can install several, but only one is loaded at a time. Choose another installed one in the menus and press **Load model**. Then choose it in Chat and Brain too. Each keeps its own settings.
- **Your own model files:** under **Your own model files**, choose the folder or the .gguf file of a model that is not in the menus, such as a changed version of one of them. All its parts must be in the same folder. Strata says whether it can run it. It is run like the nearest version that Strata knows. Nobody checked such a file, so try it with a few questions first. Models of another kind, such as Gemma, do not work.
- **Delete** removes one model and the files that Zorqel downloaded for it. With the last one, the engine goes too. Your own files stay.

## 19. Using that model from another device

**On the device with the model:** open **Settings > Models**, choose your network under **Share this model**, and press **Turn on sharing**. Windows may ask whether Zorqel may use the network. Allow it for the kind of network you are in, otherwise nobody reaches it. Then copy the address and the key.

**On the other device:** in Zorqel, **Settings > Connections > Add connection > Local or custom server**, with this address and key. Other programs for OpenAI-compatible servers work too.

Other devices reach the model and its monitor, and nothing else: no chats, files, tools or settings.

- While sharing is on, closing the window keeps Zorqel next to the clock. **Quit** there ends it.
- **Keep this device awake** and **Start with Windows** are off until you turn them on. A device that sleeps does not answer.
- The router can give the device a new address. Zorqel then says so. Most routers can keep the address the same.

**In another network.** Zorqel opens no router ports and makes no tunnel. [Tailscale](https://tailscale.com) is the simplest safe way: install it on both devices, and choose it as the network.

If you already have a tunnel of your own, such as Cloudflare Tunnel, let it send to the address and port that Zorqel shows, and enter the tunnel's address with `/v1` at the end on the other device. Three things to know:

- The address may be reachable from the whole internet, and only the key protects the model. Use the random key.
- The provider of the tunnel may be able to read the messages.
- All devices behind it look like one device in the list.

**To check it yourself**, run this from the other device in a copy of the source code. It asks for the key and tries every page:

```powershell
node scripts/share-check.mjs https://your-address/v1
```
