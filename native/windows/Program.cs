using System;
using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Runtime.InteropServices;
using System.Windows.Automation;
using System.Windows.Automation.Text;
using System.Windows.Forms;

class Bridge
{
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
    [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
    [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] items, int size);
    [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int infoClass, out int info, int length, out int size);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    static bool StandardProcess(Process process)
    {
        const int TokenElevation = 20;
        if (!OpenProcessToken(process.Handle, 8, out var token)) return false;
        try { return GetTokenInformation(token, TokenElevation, out int elevated, 4, out _) && elevated == 0; }
        finally { CloseHandle(token); }
    }
    // Native x64 INPUT union is 32 bytes and begins at offset 8.
    [StructLayout(LayoutKind.Explicit, Size = 40)]
    struct Input
    {
        [FieldOffset(0)] public uint type;
        [FieldOffset(8)] public ushort key;
        [FieldOffset(12)] public uint flags;
        public Input(ushort code, bool up = false) { type = 1; key = code; flags = up ? 2u : 0u; }
    }
    static IntPtr hwnd;
    static AutomationElement? element;
    static TextPatternRange? range;
    static string original = "";
    static object Error(string reason) => new { error = reason };
    static void Clear() { hwnd = IntPtr.Zero; element = null; range = null; original = ""; }
    static TextPatternRange? Selection(AutomationElement? field)
    {
        if (field == null || field.Current.IsPassword || !field.Current.IsEnabled ||
           !field.TryGetCurrentPattern(TextPattern.Pattern, out var p)) return null;
        var ranges = ((TextPattern)p).GetSelection();
        return ranges.Length == 1 ? ranges[0] : null;
    }
    static bool Same()
    {
        if (hwnd == IntPtr.Zero || GetForegroundWindow() != hwnd || range == null || element == null) return false;
        var focus = AutomationElement.FocusedElement;
        if (focus == null || !Automation.Compare(element, focus)) return false;
        var current = Selection(focus);
        return current != null && range.Compare(current) && current.GetText(-1) == original;
    }
    static bool Paste(string text)
    {
        var before = GetClipboardSequenceNumber();
        var backup = new DataObject();
        var old = Clipboard.GetDataObject();
        bool empty = true;
        if (old != null) foreach (var name in old.GetFormats(false))
            {
                if (name == "Locale" || name == "OEMText") continue;
                if (name != "Text" && name != "UnicodeText" && name != "HTML Format" && name != "Rich Text") return false;
                if (old.GetData(name, false) is not string value) return false;
                backup.SetData(name, false, value);
                empty = false;
            }
        if (old != null && empty && old.GetFormats(false).Length > 0) return false;
        if (!Same() || before != GetClipboardSequenceNumber()) return false;
        Clipboard.SetText(text, TextDataFormat.UnicodeText);
        var owned = GetClipboardSequenceNumber();
        try
        {
            foreach (int key in new[] { 16, 17, 18, 91, 92 }) if (GetAsyncKeyState(key) < 0) return false;
            if (!Same() || owned != GetClipboardSequenceNumber() || GetForegroundWindow() != hwnd) return false;
            Input[] keys = { new(17), new(86), new(86, true), new(17, true) };
            uint sent = SendInput(4, keys, Marshal.SizeOf<Input>());
            if (sent > 0 && sent < 4) SendInput(2, new Input[] { new(86, true), new(17, true) }, Marshal.SizeOf<Input>());
            Thread.Sleep(600);
            return sent == 4;
        }
        finally
        {
            if (owned == GetClipboardSequenceNumber())
            {
                if (empty) Clipboard.Clear(); else Clipboard.SetDataObject(backup, true);
            }
        }
    }
    static object Execute(JsonElement request)
    {
        string? op = request.GetProperty("op").GetString();
        if (op == "clear") { Clear(); return new { }; }
        if (op == "capture")
        {
            Clear();
            hwnd = GetForegroundWindow();
            GetWindowThreadProcessId(hwnd, out int pid);
            using var process = Process.GetProcessById(pid);
            if (!StandardProcess(process)) return Error("Elevated or protected window. Use manual copy and paste.");
            element = AutomationElement.FocusedElement;
            range = Selection(element)?.Clone();
            if (range == null || (original = range.GetText(-1)).Length == 0) return Error("No accessible selection. Paste your text here.");
            return new { text = original, source = process.ProcessName, replace = Same() };
        }
        if (op != "replace" || hwnd == IntPtr.Zero || !SetForegroundWindow(hwnd)) return Error("Cannot restore focus. Use Copy.");
        Thread.Sleep(150);
        if (!Same()) return Error("Selection changed. Use Copy or select again.");
        string? text = request.GetProperty("text").GetString();
        if (string.IsNullOrEmpty(text) || !Paste(text)) return Error("Paste unavailable. Check the source and use Copy.");
        Clear();
        return new { };
    }
    [STAThread]
    static void Main()
    {
        Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false);
        while (Console.ReadLine() is string line)
        {
            try
            {
                using var doc = JsonDocument.Parse(line);
                Console.WriteLine(JsonSerializer.Serialize(Execute(doc.RootElement)));
            }
            catch
            {
                Clear();
                Console.WriteLine(JsonSerializer.Serialize(Error("Windows automation unavailable. Check the source and use manual copy and paste.")));
            }
        }
    }
}
