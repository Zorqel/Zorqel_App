# Security

## Report a problem

Please report security problems privately: open the **Security** tab of this repository and choose **Report a vulnerability**. Do not open a public issue. Describe what happens, how to repeat it, and your version (Settings, General).

This is a small free project. There is no fixed answer time and no reward. Only the newest version gets fixes.

## What counts

Please report it when:

- a program that the model started reads or changes files outside the project, reaches the internet while the project is Offline and you did not allow it, reaches your home network or this device at any time, sees a key, or stays behind;
- a command runs outside the sandbox;
- a model that only advises, a web page, a repository or a tool's output can change files or run commands without your approval;
- a project can change Zorqel's rules;
- a key appears in a log, an export, the database, or in what a model or OpenCode sees;
- a cloud model gets data from a project that is set to Local only;
- a shared model answers without the key, or another device reaches anything but the model and its monitor;
- the engine of the built-in model reaches the internet, can be reached from another device, or stays behind when Zorqel has ended;
- a page or a program uses the microphone, or a recording leaves the device or is kept;
- a preview or a message can reach the app, your files or the network;
- undo loses or damages a file without saying so.

## Known limits

These are by design and described in the guide:

- A program in the sandbox can change everything in the project folder except `.git`.
- Programs run on a desktop of their own, without the user's windows and screen. This is no lock: a program that wants to can start another one on the normal desktop and copy the screen there.
- When you switch a project to **Online**, everything that the model starts there can use the internet. A harmful program could send away files of the project, also `.env` files, or a copy of the screen. The home network and this device stay closed.
- "Always allow" covers commands that delete or change things in the project. Undo brings back most of it.
- Your own model files are not checked by anybody. They are read by the engine, which does not run in the sandbox. Take them only from a source you trust.
- While package sites are open, a package can send data there, and names of other sites can be looked up.
- The sandbox shares the Windows core with everything else. It is a weaker wall than a virtual machine.
- Recognising risky commands and secrets works with patterns. It is an extra help, not a wall.
- Tool servers for Chat are programs by others. They run with your rights once you turn them on.
- The engine of the built-in model is a program by another project. Zorqel takes only the version that was tested, checks its signature and checksums, and lets it listen on this device only. It does not run in the sandbox.
- Sharing a model is off until you turn it on. In a home network it is not encrypted, so somebody in that network could read the messages and the key. Everybody who can reach the address can try keys. A random key cannot be guessed, an own one perhaps. Zorqel opens no router ports and makes no tunnel. If you make one yourself, its address may be reachable from the whole internet.
- Harmful software under your Windows account can read what Zorqel can read.
- The installer is not signed. Compare the SHA-256 on the release page. An update inside the app is compared with the checksum that GitHub gives. That protects against a broken or changed download, but not if somebody takes over this repository.

How it is built is explained in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/DECISIONS.md](docs/DECISIONS.md).
