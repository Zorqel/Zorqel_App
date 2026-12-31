// Runs inside the sandbox. Takes pictures of the tested program's windows and passes keys and clicks to them, and only to them.
// The user's own keyboard and mouse are never used. Guard.cs keeps the windows unseen.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

static class Stage {
    delegate bool Each(IntPtr window, IntPtr data);
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct Spot { public int X, Y; }
    [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr data);
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr window, out int id);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsHungAppWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Rect r);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect r);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref Spot p);
    [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr window, ref Spot p);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Each each, IntPtr data);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint what, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint kind);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool on);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr window, int index, int value);
    [DllImport("user32.dll")] static extern bool SetLayeredWindowAttributes(IntPtr window, int key, byte alpha, int flags);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("user32.dll")] static extern bool GetKeyboardState(byte[] keys);
    [DllImport("user32.dll")] static extern bool SetKeyboardState(byte[] keys);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll")] static extern IntPtr OpenThread(uint rights, bool inherit, uint id);
    [DllImport("kernel32.dll")] static extern int SuspendThread(IntPtr thread);
    [DllImport("kernel32.dll")] static extern int ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern IntPtr GetWindowDpiAwarenessContext(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);

    static Func<HashSet<int>> own;

    static string Text(IntPtr w) { var s = new StringBuilder(200); GetWindowText(w, s, 200); return s.ToString(); }
    static string Class(IntPtr w) { var s = new StringBuilder(100); GetClassName(w, s, 100); return s.ToString(); }

    public static void Start(Func<HashSet<int>> processes) { own = processes; SetProcessDPIAware(); }

    /// Other windows that are open now, such as lists that fold out, menus and messages. The largest first, because small ones lie on top.
    static readonly List<IntPtr> Others = new List<IntPtr>();
    /// What the newest picture shows, from the inner corner of the main window.
    static Rectangle view;

    /// The program's main window: the largest visible one.
    static IntPtr Main_() {
        IntPtr best = IntPtr.Zero; long size = 0; var ids = own(); var all = new List<KeyValuePair<long, IntPtr>>();
        EnumWindows((w, d) => {
            int id; GetWindowThreadProcessId(w, out id);
            if (!ids.Contains(id) || !IsWindowVisible(w) || Class(w) == "ConsoleWindowClass" || Class(w) == "PseudoConsoleWindow") return true;
            Rect r; GetWindowRect(w, out r); long a = (long)(r.Right - r.Left) * (r.Bottom - r.Top);
            if (a > size && a > 900) { size = a; best = w; }
            if (a > 100) all.Add(new KeyValuePair<long, IntPtr>(a, w));
            return true;
        }, IntPtr.Zero);
        all.Sort((a, b) => b.Key.CompareTo(a.Key)); Others.Clear(); foreach (var o in all) if (o.Value != best && Others.Count < 8) Others.Add(o.Value);
        // Windows scales old programs. From here on, sizes and places count as the program itself sees them.
        if (best != IntPtr.Zero) try { SetThreadDpiAwarenessContext(GetWindowDpiAwarenessContext(best)); } catch (EntryPointNotFoundException) { }
        return best;
    }

    /// Title, inner size, and whether it still reacts. Empty without a window.
    public static string State() {
        var w = Main_(); if (w == IntPtr.Zero) return "";
        Rect c; GetClientRect(w, out c);
        return c.Right + "\t" + c.Bottom + "\t" + (IsHungAppWindow(w) ? "hung" : "ok") + "\t" + Text(w);
    }

    /// The inside of the window as PNG, at most `limit` pixels wide or high.
    public static byte[] Picture(int limit) {
        var w = Main_(); if (w == IntPtr.Zero) return new byte[0];
        Rect all, c; GetWindowRect(w, out all); GetClientRect(w, out c); var at = new Spot(); ClientToScreen(w, ref at);
        if (c.Right < 1 || c.Bottom < 1) return new byte[0];
        view = new Rectangle(0, 0, c.Right, c.Bottom);
        foreach (var o in Others) { Rect r; if (GetWindowRect(o, out r)) view = Rectangle.Union(view, new Rectangle(r.Left - at.X, r.Top - at.Y, r.Right - r.Left, r.Bottom - r.Top)); }
        if (Others.Count > 0) return Together(w, all, at, limit);
        using (var full = new Bitmap(all.Right - all.Left, all.Bottom - all.Top, PixelFormat.Format32bppRgb)) {
            Print(w, full);
            double f = Math.Min(1.0, (double)limit / Math.Max(c.Right, c.Bottom));
            using (var small = new Bitmap(Math.Max(1, (int)(c.Right * f)), Math.Max(1, (int)(c.Bottom * f)), PixelFormat.Format24bppRgb)) {
                using (var g = Graphics.FromImage(small)) { g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic; g.DrawImage(full, new Rectangle(0, 0, small.Width, small.Height), new Rectangle(at.X - all.Left, at.Y - all.Top, c.Right, c.Bottom), GraphicsUnit.Pixel); }
                using (var m = new MemoryStream()) { small.Save(m, ImageFormat.Png); return m.ToArray(); }
            }
        }
    }

    /// Windows does not print some short-lived windows, such as lists of tkinter that fold out. Never copy them from the screen instead:
    /// there, what the user has open behind them would be in the picture.
    static void Say(Bitmap b) { using (var g = Graphics.FromImage(b)) using (var font = new Font("Segoe UI", 11, GraphicsUnit.Pixel)) { g.Clear(Color.LightYellow); g.DrawString("(Open list, not drawn. Down, Up, Enter to choose)", font, Brushes.Black, new RectangleF(2, 2, b.Width - 4, b.Height - 4)); } }
    static bool Black(Bitmap b) { for (int y = 0; y < b.Height; y += 3) for (int x = 0; x < b.Width; x += 3) if ((b.GetPixel(x, y).ToArgb() & 0xffffff) != 0) return false; return true; }
    static void Print(IntPtr w, Bitmap to) { using (var g = Graphics.FromImage(to)) { var dc = g.GetHdc(); PrintWindow(w, dc, 2); g.ReleaseHdc(dc); } }
    /// The main window with everything that is open over or next to it.
    static byte[] Together(IntPtr w, Rect all, Spot at, int limit) {
        if (view.Width > 8000 || view.Height > 8000) return new byte[0];
        double f = Math.Min(1.0, (double)limit / Math.Max(view.Width, view.Height));
        using (var whole = new Bitmap(view.Width, view.Height, PixelFormat.Format24bppRgb)) using (var g = Graphics.FromImage(whole)) {
            g.Clear(Color.Gray);
            var list = new List<IntPtr>(Others); list.Insert(0, w);
            foreach (var o in list) {
                Rect r; if (!GetWindowRect(o, out r) || r.Right <= r.Left || r.Bottom <= r.Top) continue;
                using (var one = new Bitmap(r.Right - r.Left, r.Bottom - r.Top, PixelFormat.Format32bppRgb)) { Print(o, one); if (Black(one)) Say(one); g.DrawImageUnscaled(one, r.Left - at.X - view.X, r.Top - at.Y - view.Y); }
            }
            using (var small = new Bitmap(Math.Max(1, (int)(view.Width * f)), Math.Max(1, (int)(view.Height * f)), PixelFormat.Format24bppRgb)) {
                using (var s = Graphics.FromImage(small)) { s.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic; s.DrawImage(whole, 0, 0, small.Width, small.Height); }
                using (var m = new MemoryStream()) { small.Save(m, ImageFormat.Png); return m.ToArray(); }
            }
        }
    }
    /// A message that is open gets the keys, because the window behind it waits for it.
    static IntPtr Front(IntPtr w) { foreach (var o in Others) if (Class(o) == "#32770") return o; return w; }

    static IntPtr KeyData(int key, bool up) { uint scan = MapVirtualKey((uint)key, 0); bool far = key >= 33 && key <= 46; return unchecked((IntPtr)(int)(1 | scan << 16 | (far ? 1u << 24 : 0) | (up ? 3u << 30 : 0))); }
    /// The program believes that it is active, but Windows keeps the user's own window active.
    static void Wake(IntPtr w) { PostMessage(w, 0x0006, (IntPtr)1, IntPtr.Zero); PostMessage(w, 0x0007, IntPtr.Zero, IntPtr.Zero); }
    /// The smallest visible control at this place, and the place inside of it.
    static IntPtr Inner(IntPtr w, ref Spot p) {
        var at = p; ClientToScreen(w, ref at); IntPtr best = w; long size = long.MaxValue;
        EnumChildWindows(w, (c, d) => {
            Rect r; if (!IsWindowVisible(c) || !GetWindowRect(c, out r) || at.X < r.Left || at.X >= r.Right || at.Y < r.Top || at.Y >= r.Bottom) return true;
            long a = (long)(r.Right - r.Left) * (r.Bottom - r.Top); if (a <= size) { size = a; best = c; }
            return true;
        }, IntPtr.Zero);
        if (best != w) { p = at; ScreenToClient(best, ref p); }
        return best;
    }

    public static bool Key(int key, int ms) {
        var w = Main_(); if (w == IntPtr.Zero) return false;
        w = Front(w); Wake(w); PostMessage(w, 0x100, (IntPtr)key, KeyData(key, false)); Thread.Sleep(Math.Max(30, ms)); PostMessage(w, 0x101, (IntPtr)key, KeyData(key, true));
        return true;
    }
    public static bool Write(string text) {
        var w = Main_(); if (w == IntPtr.Zero) return false;
        Wake(w); foreach (char c in text) { PostMessage(last == IntPtr.Zero ? w : last, 0x102, (IntPtr)c, (IntPtr)1); Thread.Sleep(15); }
        return true;
    }
    /// tkinter asks Windows which window lies under the held mouse. That is never one which nobody sees and the mouse passes through.
    /// So for a moment it stands far outside of every screen, where nothing else lies and the user cannot click.
    class Away {
        readonly IntPtr w; Rect home; int look; bool on;
        public Away(IntPtr window) { w = window; }
        public void Go() { on = true; GetWindowRect(w, out home); look = GetWindowLong(w, -20); SetWindowPos(w, IntPtr.Zero, -30000, -30000, 0, 0, 0x1 | 0x4 | 0x10); SetWindowLong(w, -20, look & ~0x20); SetLayeredWindowAttributes(w, 0, 1, 2); }
        public void Back() { if (!on) return; SetLayeredWindowAttributes(w, 0, 0, 2); SetWindowLong(w, -20, look); SetWindowPos(w, IntPtr.Zero, home.Left, home.Top, 0, 0, 0x1 | 0x4 | 0x10); }
    }
    static void Held(bool down) { var keys = new byte[256]; GetKeyboardState(keys); keys[1] = (byte)(down ? 0x80 : 0); SetKeyboardState(keys); }
    static IntPtr last;
    /// Places the movement and the click while the window's thread stands still. If it woke up in between, Windows would tell it first that
    /// the real mouse is elsewhere, and the click would count there.
    static void Press(uint thread, IntPtr at) {
        var t = OpenThread(0x2, false, thread); bool still = t != IntPtr.Zero && SuspendThread(t) >= 0;
        try { PostMessage(last, 0x200, IntPtr.Zero, at); PostMessage(last, 0x201, (IntPtr)1, at); }
        finally { if (still) ResumeThread(t); if (t != IntPtr.Zero) CloseHandle(t); }
    }
    /// x and y in parts of a thousand of the inside of the window, so the size of the picture does not matter.
    public static bool Click(int x, int y) {
        var w = Main_(); if (w == IntPtr.Zero) return false;
        Rect c; GetClientRect(w, out c); if (view.Width < 1) view = new Rectangle(0, 0, c.Right, c.Bottom);
        var p = new Spot { X = view.X + view.Width * x / 1000, Y = view.Y + view.Height * y / 1000 };
        // The smallest window that is open at this place gets the click.
        for (int i = Others.Count - 1; i >= 0; i--) {
            var s = p; ClientToScreen(w, ref s); Rect r; if (!GetWindowRect(Others[i], out r) || s.X < r.Left || s.X >= r.Right || s.Y < r.Top || s.Y >= r.Bottom) continue;
            w = Others[i]; ScreenToClient(w, ref s); p = s; break;
        }
        int open = Others.Count; bool main = !Others.Contains(w); Wake(w); last = Inner(w, ref p); var at = (IntPtr)(p.Y << 16 | p.X & 0xffff);
        // Buttons of Windows ask which window lies under the mouse. That is never ours, so they are pressed directly.
        // Those of tkinter have the same name, but only know a real click.
        if (Class(last).ToUpperInvariant().Contains("BUTTON") && Class(w) != "TkTopLevel") { PostMessage(last, 0xF5, IntPtr.Zero, IntPtr.Zero); return true; }
        var near = (IntPtr)(Math.Max(0, p.Y - 1) << 16 | p.X & 0xffff); bool tk = Class(w) == "TkTopLevel"; var away = new Away(w);
        // Game libraries look up the user's real mouse as soon as they notice that it is elsewhere. So the place and the click arrive together.
        Thread.Sleep(30);
        // Some programs, such as those with tkinter, ask Windows whether the button is held. This answers yes, only for the program under test.
        int none; uint me = GetCurrentThreadId(), its = (uint)GetWindowThreadProcessId(last, out none); bool joined = !IsHungAppWindow(w) && AttachThreadInput(me, its, true);
        try {
            // A list that folded out holds the mouse from the start. The main window only does so once the button is down, and has to open lists at the right place.
            if (joined && tk && !main) { away.Go(); Thread.Sleep(30); }
            if (joined) Held(true);
            Press(its, at);
            // Windows sometimes sets the button back when the user moves the real mouse. So it is held down again until tkinter has seen it.
            for (int i = 0; i < 6; i++) { Thread.Sleep(10); if (joined && tk) { Held(true); PostMessage(last, 0x200, (IntPtr)1, i % 2 == 0 ? near : at); } }
            // Windows has told it about the user's real mouse by now, so the pointer first comes back, still held.
            if (joined && tk && main && Main_() != IntPtr.Zero && Others.Count == open) away.Go();
            // Lists go by movement, and one pixel is enough. Windows may still tell about the real mouse, so the last word comes several times and quickly.
            if (tk) { Thread.Sleep(10); for (int i = 0; i < 12; i++) { PostMessage(last, 0x200, (IntPtr)1, i % 2 == 0 ? near : at); if (i > 5) Thread.Sleep(1); } }
            else PostMessage(last, 0x200, (IntPtr)1, at);
            if (joined) { Thread.Sleep(tk ? 1 : 15); Held(false); }
            PostMessage(last, 0x202, IntPtr.Zero, at); Thread.Sleep(30);
        } finally { away.Back(); if (joined) AttachThreadInput(me, its, false); }
        return true;
    }
}
