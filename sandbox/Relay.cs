// Runs inside the sandbox as the parent of the user's program. The program has no network, so this passes the bytes of
// its website through standard input and output. Frames: type (1 byte), channel (4), length (4), data. Big endian.
// To the app: L log, O connected, D data, E end, X exit code, W window, I picture, A done. From the app: O open a port, D data, E end, K a key,
// T text, C a click, I a picture.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

static class Relay {
    static readonly Stream Out = Console.OpenStandardOutput(), In = Console.OpenStandardInput();
    static readonly Dictionary<int, TcpClient> Open = new Dictionary<int, TcpClient>();

    static void Send(char type, int id, byte[] data, int length) {
        var head = new byte[] { (byte)type, (byte)(id >> 24), (byte)(id >> 16), (byte)(id >> 8), (byte)id, (byte)(length >> 24), (byte)(length >> 16), (byte)(length >> 8), (byte)length };
        lock (Out) { Out.Write(head, 0, 9); Out.Write(data, 0, length); Out.Flush(); }
    }
    static void Send(char type, int id, string text) { var b = Encoding.UTF8.GetBytes(text); Send(type, id, b, b.Length); }

    static byte[] Read(int count) {
        var b = new byte[count];
        for (int at = 0; at < count;) { int n = In.Read(b, at, count - at); if (n <= 0) return null; at += n; }
        return b;
    }
    static int Number(byte[] b, int at) { return b[at] << 24 | b[at + 1] << 16 | b[at + 2] << 8 | b[at + 3]; }

    static void Pump(Stream from, Action<byte[], int> to) {
        var t = new Thread(() => { var b = new byte[32768]; try { int n; while ((n = from.Read(b, 0, b.Length)) > 0) to(b, n); } catch { } });
        t.IsBackground = true; t.Start();
    }

    static void Connect(int id, int port) {
        TcpClient c = null;
        foreach (var address in new[] { IPAddress.Loopback, IPAddress.IPv6Loopback }) {
            try { c = new TcpClient(address.AddressFamily); c.Connect(address, port); c.NoDelay = true; break; } catch { c = null; }
        }
        if (c == null) { Send('E', id, ""); return; }
        lock (Open) Open[id] = c;
        Send('O', id, "");
        var b = new byte[32768];
        try { int n; var s = c.GetStream(); while ((n = s.Read(b, 0, b.Length)) > 0) Send('D', id, b, n); } catch { }
        lock (Open) Open.Remove(id);
        c.Close();
        Send('E', id, "");
    }

    [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr job, int kind, IntPtr data, int size, IntPtr used);

    /// The programs of this sandbox, without this one. The console host of Windows and the starter in Desk.cs do not count.
    static HashSet<int> Others() {
        const int Room = 1024; int own = Process.GetCurrentProcess().Id, size = 8 + 8 * Room; var data = Marshal.AllocHGlobal(size); var found = new HashSet<int>();
        try {
            if (!QueryInformationJobObject(IntPtr.Zero, 3, data, size, IntPtr.Zero)) return found;
            for (int i = 0, n = Marshal.ReadInt32(data, 4); i < n; i++) { int id = (int)Marshal.ReadInt64(data, 8 + 8 * i); if (id != own) found.Add(id); }
            return found;
        } finally { Marshal.FreeHGlobal(data); }
    }
    static bool Working() { foreach (int id in Others()) try { string name = Process.GetProcessById(id).ProcessName.ToLowerInvariant(); if (name != "conhost" && name != "zorqel-desk") return true; } catch { } return false; }

    static readonly object Hands = new object();
    /// One thing after the other, as a person would do it.
    static void Do(char what, int id, string text) {
        ThreadPool.QueueUserWorkItem((_) => { lock (Hands) {
            try {
                if (what == 'I') { var png = Stage.Picture(int.Parse(text)); Send('I', id, png, png.Length); return; }
                var n = text.Split(' '); bool ok = what == 'K' ? Stage.Key(int.Parse(n[0]), int.Parse(n[1])) : what == 'C' ? Stage.Click(int.Parse(n[0]), int.Parse(n[1])) : Stage.Write(text);
                Send('A', id, ok ? "ok" : "no window");
            } catch (Exception e) { Send('A', id, e.Message); }
        } });
    }

    static int Main() {
        // Everything after this program's own name is the command, unchanged.
        string line = Environment.CommandLine; int end = line.StartsWith("\"") ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
        string command = line.Substring(end).TrimStart(); int cut = command.StartsWith("\"") ? command.IndexOf('"', 1) + 1 : command.IndexOf(' ');
        var info = new ProcessStartInfo(command.Substring(0, cut).Trim('"'), command.Substring(cut).TrimStart()) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, RedirectStandardInput = true };
        Stage.Start(Others);
        var watch = new Thread(() => { string last = ""; for (;;) { Thread.Sleep(150); string now; try { now = Stage.State(); } catch { continue; } if (now != last) { last = now; Send('W', 0, now); } } });
        watch.IsBackground = true; watch.Start();
        Process child;
        try { child = Process.Start(info); } catch (Exception e) { Send('L', 1, e.Message); Send('X', 0, "1"); return 1; }
        child.StandardInput.Close();
        Pump(child.StandardOutput.BaseStream, (b, n) => Send('L', 0, b, n));
        Pump(child.StandardError.BaseStream, (b, n) => Send('L', 1, b, n));
        var input = new Thread(() => {
            for (;;) {
                var head = Read(9); if (head == null) return;
                int id = Number(head, 1); var data = Read(Number(head, 5)); if (data == null) return;
                if (head[0] == 'O') { int port = int.Parse(Encoding.ASCII.GetString(data)); var t = new Thread(() => Connect(id, port), 262144); t.IsBackground = true; t.Start(); continue; }
                if ("KTCI".IndexOf((char)head[0]) >= 0) { Do((char)head[0], id, Encoding.UTF8.GetString(data)); continue; }
                TcpClient c; lock (Open) Open.TryGetValue(id, out c);
                if (c == null) continue;
                try { if (head[0] == 'D') c.GetStream().Write(data, 0, data.Length); else c.Client.Shutdown(SocketShutdown.Send); } catch { }
            }
        });
        input.IsBackground = true; input.Start();
        child.WaitForExit();
        // PowerShell does not wait for programs with a window, and the sandbox closes when this program ends.
        while (Working()) Thread.Sleep(300);
        Thread.Sleep(150);
        Send('X', 0, child.ExitCode.ToString());
        return child.ExitCode;
    }
}
