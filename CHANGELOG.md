# Changes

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
