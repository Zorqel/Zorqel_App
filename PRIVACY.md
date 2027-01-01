# Privacy

Zorqel has no account, no server of its own and no telemetry. The people who make it receive nothing from you. One part of it, Microsoft's sandbox, sends diagnostic events to Microsoft. See [below](#the-sandbox-and-microsoft).

## What stays on your device

Everything is in `%APPDATA%\Zorqel`:

| What | Where |
|---|---|
| Chats, attachments, tasks, notes, settings | `data\zorqel.db` |
| API keys and tokens | `data\keys.json`, encrypted for your Windows account |
| Earlier versions of files, for undo | `data\versions`, until you accept or undo |
| Brain's own copy of task conversations | `data\engine` |
| Pictures of programs that were tried out | `data\pictures` |
| Packages and temporary files of each project | `data\sandbox` |
| Python, Node.js and Git, if you let Zorqel get them | `data\tools` |

If you install the built-in model, there is a second folder, `%LOCALAPPDATA%\Zorqel`, because it is large:

| What | Where |
|---|---|
| The engine, its settings and its log | `s` |
| The model, unless you chose another drive | `models` |
| The model for voice input. Recordings are never saved | `voice` |

The engine writes no conversations to the disk, and we found none in its log. **Delete** on the Models page removes the engine and its log, and the model files that Zorqel downloaded. Files that you already had are only read and never deleted.

Encryption protects the keys from other users of the device. It does not protect them from harmful software that runs under your own account. The other files are not encrypted.

An update that changes the database first makes a copy next to it (`zorqel.db.before-v…`). You can delete it when the new version works.

## What leaves your device, and when

| When | What | To |
|---|---|---|
| You send a chat message | The conversation, its files, the project's instructions, and the descriptions of tools you turned on | The model you chose |
| A Brain task runs | Your messages, files the models read, changes, command output, notes that fit | The main model, and the planner if you chose one |
| The main model is stuck, and you chose a rescue model | A short report: the task, the failing test, what was tried, and the code it is about | The rescue model |
| A program is tried out | Pictures of its window or page | The main model, or the model you chose for pictures |
| You switch a project to **Online** | Whatever the commands, tests and programs in it send. Zorqel does not see or limit that, except that your home network stays closed | Any web site |
| You turn on voice input | A download request, once. Your voice and its text never go there | Hugging Face |
| The model wants a picture or file from the internet, and you allow it | A request for it, or your search words | The site that Zorqel names, or Wikimedia Commons |
| A command installs packages, and you allow it | The names of the packages | The site of that package system, such as npm or PyPI |
| You let Zorqel get Python, Node.js or Git | A download request | python.org, nodejs.org or GitHub |
| You open the set-up of a local model | Your key and the prompt you type there, to count its tokens | Your own server |
| You install the built-in model | Download requests. The two sites see your internet address | GitHub for the engine, Hugging Face for the model |
| You use the built-in model | Nothing. The engine is started so that it does not use the internet | Nobody |
| You share the model on this device, and another device of yours uses it | The answers to that device, and how the model and the memory of this device are doing. Its messages reach this device, and Zorqel does not store them. The home network does not encrypt this, Tailscale does. If you put a tunnel of your own in between, its provider may be able to read it | The devices that have your key |
| You press Test or Refresh models | Your key | That provider |
| Once a day, unless you turn it off, and when you press **Look for updates** | A request for the newest version of Zorqel. GitHub sees your internet address, as every web site does. Not which version you have, and nothing about you | GitHub |
| You press Download for an update | A download request | GitHub |
| You refresh a cloud connection | A request for a public list. No key, nothing about you | models.dev |
| A model uses a tool | What the tool needs, such as a search text | Depends on the tool. Zorqel names web services before you turn them on |
| You turn on a tool for the first time | A download request | npm, PyPI or the tool's own source |

With a local model, no sharing, no web tools and nothing from the internet in your tasks, only the daily look for updates and the events in the next section leave your network.

## The sandbox and Microsoft

Brain runs commands in Microsoft Execution Containers (MXC). MXC sends diagnostic events to Microsoft, and neither you nor Zorqel can turn that off: that a sandbox started or ended, the kind of error, exit code and duration. According to Microsoft, they contain no commands, file names or output. Zorqel tells you once, before it uses the sandbox for the first time. If you do not agree, Brain can write files but runs nothing. Chat does not use the sandbox.

Programs in the sandbox run on a desktop of their own and do not see your screen. A program that is made to attack can get around that and take a picture. Offline, which is the default, it cannot send it. If you switched the project to **Online**, it could. It could also save the picture in the project folder, and a model that reads the project could then see it.

Before code from a project first goes to a cloud provider, Zorqel asks and names the provider. **Local only** in the project settings blocks all cloud models for that project. Zorqel skips `.env` files and private keys, and removes secrets it recognises from cloud calls in Brain. This is not perfect. In Chat, nothing is removed.

What a provider does with your data is up to its own terms. Free plans often allow the provider to use your content.

## Error logs

**Export error logs** saves a file on your device. Zorqel does not send it anywhere. It is made from lists of known errors, programs and packages, and leaves out everything else: your messages, file names, code, addresses, keys and names. It does contain the version of Windows and Zorqel, the name of the model, and your limits. Have a look at it before you publish it.

## Deleting

Deleting a chat, task or note removes it from the database. The uninstaller asks whether to delete everything else too. What a provider has already received can only be deleted there.
