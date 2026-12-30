# Security

## Report a problem

Please report security problems privately: open the **Security** tab of this repository and choose **Report a vulnerability**. Do not open a public issue. Describe what happens, how to repeat it, and your version (Settings, General).

This is a small free project. There is no fixed answer time and no reward. Only the newest version gets fixes.

## What counts

Please report it when:

- a program that the model started reads or changes files outside the project, reaches the network without your permission, sees a key, or stays behind;
- a command runs outside the sandbox;
- a model that only advises, a web page, a repository or a tool's output can change files or run commands without your approval;
- a project can change Zorqel's rules;
- a key appears in a log, an export, the database, or in what a model or OpenCode sees;
- a cloud model gets data from a project that is set to Local only;
- a preview or a message can reach the app, your files or the network;
- undo loses or damages a file without saying so.

## Known limits

These are by design and described in the guide:

- A program in the sandbox can change everything in the project folder except `.git`.
- Programs run on a desktop of their own, without the user's windows and screen. This is no lock: a program that wants to can start another one on the normal desktop and copy the screen there.
- While package sites are open, a package can send data there, and names of other sites can be looked up.
- The sandbox shares the Windows core with everything else. It is a weaker wall than a virtual machine.
- Recognising risky commands and secrets works with patterns. It is an extra help, not a wall.
- Tool servers for Chat are programs by others. They run with your rights once you turn them on.
- Harmful software under your Windows account can read what Zorqel can read.
- The installer is not signed. Compare the SHA-256 on the release page. An update inside the app is compared with the checksum that GitHub gives. That protects against a broken or changed download, but not if somebody takes over this repository.

How it is built is explained in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/DECISIONS.md](docs/DECISIONS.md).
