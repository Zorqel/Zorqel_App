# Test the first start on a new Windows

This checks what a new user sees: no Python, no Node.js, no Git, and a sandbox that was never used. The person who builds Zorqel could not do it on the development PC, because everything is installed there.

You need another PC with a new Windows 11, or a virtual machine. **Windows Sandbox does not work for this**, because Zorqel's own sandbox needs a full Windows.

## A. Make the virtual machine (about 45 minutes, mostly waiting)

You need Windows 11 Pro, 64 GB of free disk space and about 8 GB of memory to spare.

1. Open **Turn Windows features on or off**, tick **Hyper-V**, press OK and restart. This changes your Windows and can be undone in the same place.
2. Get the Windows 11 file (ISO) from Microsoft: <https://www.microsoft.com/software-download/windows11>. It is several GB.
3. Open **Hyper-V Manager** > **New** > **Virtual Machine**: Generation 2, 8192 MB of memory, **Default Switch**, a new disk of 64 GB, and the ISO file.
4. Before the first start open **Settings** of the machine: under **Security** tick **Enable Trusted Platform Module**, and under **Processor** choose 4.
5. Start it and install Windows 11. Choose **I don't have a product key**, then **Windows 11 Home** to test Home, or **Pro**.
6. In the new Windows, run **Windows Update** until nothing is left, and restart.
7. In Hyper-V Manager choose **Checkpoint**. With **Revert** you get this new Windows back at any time.

## B. The test (about 20 minutes)

Copy `Zorqel-Setup-0.1.0-beta.exe` into the machine. Copy and paste works in the window of the machine.

| | Do this | This should happen |
|---|---|---|
| 1 | Start the installer | Windows warns once. After **More info** > **Run anyway**, Zorqel opens. No question for administrator rights. |
| 2 | Switch to **Brain** | The notice about Microsoft's diagnostic events appears, before anything runs |
| 3 | Accept it | The check ends with "Everything is ready." |
| 4 | Open **Settings > Sandbox** | Python, Node.js and Git are listed as **Not found**, each with a **Get** button and a size |
| 5 | Add your model, an empty folder, and this task: *Build a small stopwatch with a window in Python and test it.* | Zorqel offers Python when it is needed. After your yes, the task goes on. |
| 6 | Wait for the end | **Tried out** shows pictures of the stopwatch. No window flashed on the screen. |
| 7 | Open a terminal and type `python` | Windows does not know it. Zorqel changed nothing outside its own folder. |
| 8 | Restart Windows and open Zorqel | No notice and no setup again |
| 9 | On Home: look at the top right in Brain | There is no **Clean test** button |
| 10 | Uninstall Zorqel in the Windows settings | It asks about the tools and about your chats. After two times Yes, `%APPDATA%\Zorqel` is gone. |

**Also try an old Windows:** revert to the checkpoint, or stop after step 5 of part A without updates. In step 3, Zorqel must say which update is missing, and Brain must not run any command.

If something is different, open **Settings > Sandbox > Copy report**. It contains no names, folders or keys.
