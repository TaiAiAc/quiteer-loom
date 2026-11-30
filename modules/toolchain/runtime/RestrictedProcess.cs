using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;

// WRITE_RESTRICTED performs a second access check on writes. Only the shadow run
// directory has an ACE for the newly generated SID. Reads use the user's normal rights.
public static class RestrictedProcess {
    [StructLayout(LayoutKind.Sequential)]
    struct SidAndAttributes { public IntPtr sid; public uint attributes; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Startup {
        public int size;
        public string reserved, desktop, title;
        public int x, y, xSize, ySize, xChars, yChars, fill, flags;
        public short show, reservedSize;
        public IntPtr reservedData, stdin, stdout, stderr;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo { public IntPtr process, thread; public int pid, tid; }

    [DllImport("advapi32", SetLastError = true)]
    static extern bool CreateRestrictedToken(IntPtr token, uint flags, int disableCount, IntPtr disabled,
        int deleteCount, IntPtr deleted, int restrictCount, ref SidAndAttributes restricted, out IntPtr result);
    [DllImport("advapi32", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessAsUser(IntPtr token, string exe, StringBuilder args,
        IntPtr processAttributes, IntPtr threadAttributes, bool inherit, uint flags, IntPtr env,
        string cwd, ref Startup startup, out ProcessInfo process);
    [DllImport("kernel32")] static extern IntPtr GetStdHandle(int id);
    [DllImport("kernel32")] static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
    [DllImport("kernel32", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr handle, out int code);
    [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);

    public static int Run(string node, string args, string cwd, string sidText) {
        var sid = new SecurityIdentifier(sidText);
        var bytes = new byte[sid.BinaryLength];
        sid.GetBinaryForm(bytes, 0);
        var pin = GCHandle.Alloc(bytes, GCHandleType.Pinned);
        IntPtr restricted = IntPtr.Zero;
        try {
            using (var identity = WindowsIdentity.GetCurrent()) {
                var entry = new SidAndAttributes { sid = pin.AddrOfPinnedObject() };
                if (!CreateRestrictedToken(identity.Token, 9, 0, IntPtr.Zero, 0, IntPtr.Zero, 1, ref entry, out restricted))
                    throw new Win32Exception();
            }
            var startup = new Startup { size = Marshal.SizeOf(typeof(Startup)), flags = 0x100,
                stdin = GetStdHandle(-10), stdout = GetStdHandle(-11), stderr = GetStdHandle(-12) };
            ProcessInfo child;
            if (!CreateProcessAsUser(restricted, node, new StringBuilder(args), IntPtr.Zero, IntPtr.Zero,
                true, 0x08000000, IntPtr.Zero, cwd, ref startup, out child)) throw new Win32Exception();
            try {
                WaitForSingleObject(child.process, 0xffffffff);
                int code;
                if (!GetExitCodeProcess(child.process, out code)) throw new Win32Exception();
                return code;
            } finally { CloseHandle(child.thread); CloseHandle(child.process); }
        } finally { if (restricted != IntPtr.Zero) CloseHandle(restricted); pin.Free(); }
    }
}
