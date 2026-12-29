// Runs outside the sandbox, next to the helper, while a program is tested. It touches only windows and sound of programs in the
// helper's own job, which are the tested program and its children. They stay unseen and silent, and the user keeps the keyboard.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

static class Guard {
    delegate void Hook(IntPtr hook, uint what, IntPtr window, int kind, int child, uint thread, uint time);
    [StructLayout(LayoutKind.Sequential)] struct Message { public IntPtr Window; public uint What; public IntPtr W, L; public uint Time; public int X, Y; }
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr window, out int id);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr window, int index, int value);
    delegate bool Each(IntPtr window, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr data);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool GetLayeredWindowAttributes(IntPtr window, out int key, out byte alpha, out int flags);
    [DllImport("user32.dll")] static extern bool SetLayeredWindowAttributes(IntPtr window, int key, byte alpha, int flags);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool on);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint from, uint to, IntPtr module, Hook hook, int process, int thread, uint flags);
    [DllImport("user32.dll")] static extern int GetMessage(out Message m, IntPtr window, uint from, uint to);
    [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr job, int kind, IntPtr data, int size, IntPtr used);

    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int id);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("ntdll.dll")] static extern int NtSuspendProcess(IntPtr process);
    [DllImport("ntdll.dll")] static extern int NtResumeProcess(IntPtr process);

    /// The tested program stands still while the model looks at its picture. The relay goes on, because it brings the next key.
    static readonly HashSet<int> Still = new HashSet<int>();
    static void Pause(bool on) {
        foreach (int id in on ? new List<int>(Tested()) : new List<int>(Still)) {
            if (on) { if (Still.Contains(id)) continue; string name; try { name = Process.GetProcessById(id).ProcessName; } catch { continue; } if (name == "zorqel-relay" || name == "zorqel-desk" || name == "conhost") continue; }
            var h = OpenProcess(0x0800, false, id); if (h == IntPtr.Zero) { Still.Remove(id); continue; }
            if (on) { if (NtSuspendProcess(h) == 0) Still.Add(id); } else { NtResumeProcess(h); Still.Remove(id); }
            CloseHandle(h);
        }
    }

    /// Some programs set the look of their windows again right after they appear, as tkinter does for lists that fold out.
    static void Watch() {
        for (;; Thread.Sleep(15)) try {
            HashSet<int> ids = null;
            EnumWindows((w, d) => {
                // Only the time of this look counts, so the list of programs is read once.
                if (!IsWindowVisible(w)) return true;
                if (ids == null) ids = Tested();
                int id; GetWindowThreadProcessId(w, out id); int key, flags; byte alpha;
                if (ids.Contains(id) && !(GetLayeredWindowAttributes(w, out key, out alpha, out flags) && alpha <= 1)) lock (Known) Hide(w);
                return true;
            }, IntPtr.Zero);
        } catch { }
    }

    static int helper;
    static readonly HashSet<IntPtr> Known = new HashSet<IntPtr>();
    static IntPtr users;
    static Hook made, active;

    static HashSet<int> Tested() {
        const int Room = 1024; int size = 8 + 8 * Room; var data = Marshal.AllocHGlobal(size); var found = new HashSet<int>();
        try {
            if (QueryInformationJobObject(IntPtr.Zero, 3, data, size, IntPtr.Zero)) for (int i = 0, n = Marshal.ReadInt32(data, 4); i < n; i++) found.Add((int)Marshal.ReadInt64(data, 8 + 8 * i));
            found.Remove(helper); found.Remove(Process.GetCurrentProcess().Id);
            return found;
        } finally { Marshal.FreeHGlobal(data); }
    }
    static bool Ours(IntPtr w) { int id; GetWindowThreadProcessId(w, out id); return Tested().Contains(id); }

    /// Fully transparent, not in the task bar and not there for the mouse. Windows goes on drawing it, so pictures stay live.
    static void Hide(IntPtr w) {
        const int Style = 0x80000 | 0x20 | 0x80 | 0x8000000;
        int now = GetWindowLong(w, -20);
        if ((now & Style) != Style || (now & 0x40000) != 0) SetWindowLong(w, -20, (now | Style) & ~0x40000);
        SetLayeredWindowAttributes(w, 0, 0, 2);
        if (Known.Add(w)) SetWindowPos(w, (IntPtr)1, 0, 0, 0, 0, 0x1 | 0x2 | 0x10);
    }

    /// Some programs make themselves the active window. The user's own window gets the keyboard back at once.
    static void GiveBack(IntPtr w) {
        lock (Known) Hide(w);
        if (users == IntPtr.Zero || !IsWindow(users)) return;
        int id; uint me = GetCurrentThreadId(), its = (uint)GetWindowThreadProcessId(w, out id);
        // Only the active program may choose the next active window, so this joins it for a moment.
        for (int i = 0; i < 20 && Ours(GetForegroundWindow()); i++) {
            bool joined = AttachThreadInput(me, its, true);
            SetForegroundWindow(users);
            if (joined) AttachThreadInput(me, its, false);
            if (Ours(GetForegroundWindow())) Thread.Sleep(5);
        }
    }

    static void Main(string[] a) {
        helper = int.Parse(a[0]);
        users = GetForegroundWindow();
        made = (h, what, w, kind, child, thread, time) => { if (kind == 0 && child == 0 && w != IntPtr.Zero && (GetWindowLong(w, -16) & 0x40000000) == 0 && Ours(w)) lock (Known) Hide(w); };
        active = (h, what, w, kind, child, thread, time) => { if (w == IntPtr.Zero) return; if (Ours(w)) GiveBack(w); else users = w; };
        SetWinEventHook(0x8000, 0x8002, IntPtr.Zero, made, 0, 0, 2);
        SetWinEventHook(3, 3, IntPtr.Zero, active, 0, 0, 2);
        Mute.Start(Tested);
        var orders = new Thread(() => { string line; while ((line = Console.ReadLine()) != null) try { Pause(line == "pause"); } catch { } });
        orders.IsBackground = true; orders.Start();
        var watch = new Thread(Watch); watch.IsBackground = true; watch.Start();
        Console.WriteLine("ready");
        Message m; while (GetMessage(out m, IntPtr.Zero, 0, 0) > 0) { }
    }
}
