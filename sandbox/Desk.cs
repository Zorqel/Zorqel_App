// The first program in every sandbox. It starts the real one on the desktop that the helper made for it, where no window and no picture of the
// user is. MXC itself can only start programs on the user's desktop. This is a help against accidents: a program that wants to can go back.
// Usage: zorqel-desk.exe <desktop> <command line, unchanged>
using System;
using System.Runtime.InteropServices;
using System.Text;

static class Desk {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Startup { public int Size; public string R, Desktop, Title; public int X, Y, W, H, CX, CY, Fill, Flags; public short Show, R2; public IntPtr R3, In, Out, Err; }
    [StructLayout(LayoutKind.Sequential)] struct Started { public IntPtr Process, Thread; public int ProcessId, ThreadId; }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcess(string app, StringBuilder line, IntPtr a, IntPtr b, bool inherit, int flags, IntPtr env, string folder, ref Startup s, out Started p);
    [DllImport("kernel32.dll")] static extern int WaitForSingleObject(IntPtr handle, int ms);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process, out int code);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int which);

    /// The rest of a command line after its first part.
    static string Rest(string line) { line = line.TrimStart(); int end = line.StartsWith("\"") ? line.IndexOf('"', 1) + 1 : line.IndexOf(' '); return end < 1 ? "" : line.Substring(end).TrimStart(); }

    static int Main(string[] a) {
        if (a.Length < 2) return 1;
        var s = new Startup { Desktop = "WinSta0\\" + a[0], Flags = 0x100, In = GetStdHandle(-10), Out = GetStdHandle(-11), Err = GetStdHandle(-12) }; s.Size = Marshal.SizeOf(s);
        Started p;
        if (!CreateProcess(null, new StringBuilder(Rest(Rest(Environment.CommandLine))), IntPtr.Zero, IntPtr.Zero, true, 0, IntPtr.Zero, null, ref s, out p)) { Console.Error.WriteLine("The sandbox could not start the program on its own desktop (" + Marshal.GetLastWin32Error() + ")."); return 1; }
        WaitForSingleObject(p.Process, -1);
        int code; GetExitCodeProcess(p.Process, out code); return code;
    }
}
