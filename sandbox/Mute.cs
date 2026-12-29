// Turns the sound of the tested program off. Windows keeps one volume for each program, and only those of this sandbox are changed.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

static class Mute {
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class Devices { }
    [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IDevices { int _0(); [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IDevice device); }
    [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IDevice { [PreserveSig] int Activate(ref Guid id, int context, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
    [Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IManager { int _0(); int _1(); [PreserveSig] int GetSessionEnumerator(out ISessions sessions); }
    [Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface ISessions { [PreserveSig] int GetCount(out int count); [PreserveSig] int GetSession(int index, out ISession session); }
    [Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface ISession { int _0(); int _1(); int _2(); int _3(); int _4(); int _5(); int _6(); int _7(); int _8(); int _9(); int _10(); [PreserveSig] int GetProcessId(out int id); }
    [Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IVolume { int _0(); int _1(); [PreserveSig] int SetMute(bool mute, ref Guid context); }

    public static void Start(Func<HashSet<int>> own) {
        var t = new Thread(() => {
            try {
                IDevice device; if (((IDevices)new Devices()).GetDefaultAudioEndpoint(0, 1, out device) != 0) return; // No speakers, no sound.
                var id = typeof(IManager).GUID; object o; int r = device.Activate(ref id, 23, IntPtr.Zero, out o); if (r != 0) return;
                var none = Guid.Empty;
                for (;; Thread.Sleep(5)) {
                    ISessions all; int count; if (((IManager)o).GetSessionEnumerator(out all) != 0 || all.GetCount(out count) != 0) continue;
                    HashSet<int> ids = null;
                    for (int i = 0; i < count; i++) { ISession s; int p; if (all.GetSession(i, out s) != 0 || s.GetProcessId(out p) < 0) continue; if ((ids ?? (ids = own())).Contains(p)) ((IVolume)s).SetMute(true, ref none); }
                }
            } catch { /* Without sound control the test still works. */ }
        });
        t.IsBackground = true; t.SetApartmentState(ApartmentState.MTA); t.Start();
    }
}
