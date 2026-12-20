using System;
using System.Diagnostics;
using System.IO;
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
    [StructLayout(LayoutKind.Sequential)]
    struct WindowRect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out WindowRect rect);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(uint processId);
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
        [FieldOffset(10)] public ushort scan;
        [FieldOffset(12)] public uint flags;
        public Input(ushort code, bool up = false) { type = 1; key = code; flags = up ? 2u : 0u; }
    }
    static IntPtr hwnd;
    static AutomationElement? element;
    static TextPatternRange? range;
    static bool whole;
    static bool teamsComposer;
    static string original = "";
    static object Error(string reason) => new { error = reason };
    static void Clear() { whole = teamsComposer = false; hwnd = IntPtr.Zero; element = null; range = null; original = ""; }
    // An editor can return either no ranges or a single caret for no selection.
    // Multiple ranges are a real selection and must never expand to the document.
    static bool TrySelection(AutomationElement? field, out TextPatternRange? selected)
    {
        selected = null;
        if (field == null || field.Current.IsPassword || !field.Current.IsEnabled ||
           !field.TryGetCurrentPattern(TextPattern.Pattern, out var p)) return false;
        var ranges = ((TextPattern)p).GetSelection();
        if (ranges.Length > 1) return false;
        if (ranges.Length == 1) selected = ranges[0].Clone();
        return true;
    }
    static bool Empty(TextPatternRange? selected) => selected == null ||
        selected.CompareEndpoints(TextPatternRangeEndpoint.Start, selected, TextPatternRangeEndpoint.End) == 0;
    static bool Same()
    {
        if (hwnd == IntPtr.Zero || GetForegroundWindow() != hwnd || element == null) return false;
        var focus = AutomationElement.FocusedElement;
        if (focus == null || !Automation.Compare(element, focus) || !TrySelection(focus, out var current)) return false;
        if (whole)
        {
            if (EditableDraft()?.GetText(20001) != original) return false;
            if (Empty(range)) return Empty(current);
        }
        return range != null && current != null && range.Compare(current) && current.GetText(20001) == original;
    }
    static TextPatternRange? EditableDraft()
    {
        if (element == null || element.Current.IsPassword || !element.Current.IsEnabled ||
            !element.TryGetCurrentPattern(TextPattern.Pattern, out var pattern)) return null;
        var type = element.Current.ControlType;
        if (type != ControlType.Edit && type != ControlType.Document) return null;
        var draft = ((TextPattern)pattern).DocumentRange;
        // A read-only or mixed document may be a transcript, not the compose box.
        var readOnly = draft.GetAttributeValue(TextPattern.IsReadOnlyAttribute);
        if (readOnly is false) return draft;
        if (type == ControlType.Edit && readOnly == AutomationElement.NotSupported &&
            element.TryGetCurrentPattern(ValuePattern.Pattern, out var value) &&
            !((ValuePattern)value).Current.IsReadOnly) return draft;
        return null;
    }
    static bool SameBoundary(TextPatternRange selected, TextPatternRange document, TextPatternRangeEndpoint endpoint)
    {
        int order = selected.CompareEndpoints(endpoint, document, endpoint);
        if (order == 0) return true;
        // WebView2 can map the same visible caret to either side of an empty
        // accessibility boundary. Reject differences containing text or objects.
        var gap = selected.Clone();
        gap.MoveEndpointByRange(TextPatternRangeEndpoint.Start, order < 0 ? selected : document, endpoint);
        gap.MoveEndpointByRange(TextPatternRangeEndpoint.End, order < 0 ? document : selected, endpoint);
        return gap.GetText(1).Length == 0 && gap.GetChildren().Length == 0;
    }
    static bool ModifiersReleased() =>
        GetAsyncKeyState(16) >= 0 && GetAsyncKeyState(17) >= 0 && GetAsyncKeyState(18) >= 0 &&
        GetAsyncKeyState(91) >= 0 && GetAsyncKeyState(92) >= 0;

    static bool ControlKey(ushort key)
    {
        if (!ModifiersReleased() || GetForegroundWindow() != hwnd) return false;
        Input[] keys = { new(17), new(key), new(key, true), new(17, true) };
        uint sent = SendInput(4, keys, Marshal.SizeOf<Input>());
        if (sent > 0 && sent < 4) SendInput(2, new Input[] { new(key, true), new(17, true) }, Marshal.SizeOf<Input>());
        return sent == 4;
    }
    static bool WaitForWholeSelection()
    {
        // Selection and document ranges are live. A nonempty intermediate
        // selection does not mean the editor has finished applying Select().
        var timer = Stopwatch.StartNew();
        do
        {
            var focus = AutomationElement.FocusedElement;
            if (GetForegroundWindow() != hwnd || focus == null || !Automation.Compare(element, focus) ||
                !TrySelection(focus, out var selected)) return false;
            var document = EditableDraft();
            if (document == null || document.GetText(20001) != original) return false;
            if (selected != null && selected.GetText(20001) == original &&
                SameBoundary(selected, document, TextPatternRangeEndpoint.Start) &&
                SameBoundary(selected, document, TextPatternRangeEndpoint.End))
            {
                range = selected;
                return true;
            }
            Thread.Sleep(15);
        } while (timer.ElapsedMilliseconds < 750);
        return false;
    }
    static bool SelectWholeDraft()
    {
        var document = EditableDraft();
        if (document == null || document.GetText(20001) != original) return false;
        document.Select();
        if (WaitForWholeSelection()) return true;
        // Teams can retain a caret even after UIA Select returns. Re-enter the
        // unchanged composer through its own editing commands. A user selection
        // or a different target invalidates the captured caret.
        if (!teamsComposer || !Same() || !ControlKey(0x23)) return false; // Ctrl+End
        var timer = Stopwatch.StartNew();
        do
        {
            if (!Same()) return false;
            var currentDocument = EditableDraft();
            if (currentDocument != null && TrySelection(element, out var caret) && caret != null &&
                Empty(caret) && SameBoundary(caret, currentDocument, TextPatternRangeEndpoint.End))
                return Same() && ControlKey(0x41) && WaitForWholeSelection(); // Ctrl+A
            Thread.Sleep(15);
        } while (timer.ElapsedMilliseconds < 300);
        return false;
    }
    static bool EnterWholeLine(string text)
    {
        // VK_PACKET supplies literal UTF-16. Only use it for a single line:
        // control characters and line breaks must never become Teams shortcuts.
        if (!teamsComposer || !whole || text.Length > 20000 ||
            Array.Exists(text.ToCharArray(), c => char.IsControl(c) || c is '\u2028' or '\u2029')) return false;
        var keys = new Input[text.Length * 2];
        for (int i = 0; i < text.Length; i++)
        {
            keys[2 * i] = new Input { type = 1, scan = text[i], flags = 4 };
            keys[2 * i + 1] = new Input { type = 1, scan = text[i], flags = 6 };
        }
        if (!Same() || !ModifiersReleased() || GetForegroundWindow() != hwnd) return false;
        uint sent = SendInput((uint)keys.Length, keys, Marshal.SizeOf<Input>());
        if (sent == 0) return false;
        var timer = Stopwatch.StartNew();
        do
        {
            if (GetForegroundWindow() != hwnd || !Automation.Compare(element, AutomationElement.FocusedElement)) break;
            if (EditableDraft()?.GetText(20001) == text) return true;
            Thread.Sleep(20);
        } while (timer.ElapsedMilliseconds < 800);
        return false;
    }
    static bool Paste(string text)
    {
        static bool Refuse(string reason)
        {
            Console.Error.WriteLine("Paste cancelled: " + reason);
            return false;
        }
        var before = GetClipboardSequenceNumber();
        var backup = new DataObject();
        var replacement = new DataObject();
        replacement.SetText(text, TextDataFormat.UnicodeText);
        var old = Clipboard.GetDataObject();
        bool empty = true;
        var formats = old?.GetFormats(false) ?? Array.Empty<string>();
        // An image or file clipboard must survive Replace without rendering or
        // serializing it. Teams accepts literal input for a verified whole line.
        if (Array.Exists(formats, name => name != "Locale" && name != "OEMText" &&
            name != "CanIncludeInClipboardHistory" && name != "CanUploadToCloudClipboard" &&
            name != "Text" && name != "UnicodeText" && name != DataFormats.StringFormat &&
            name != "HTML Format" && name != "Rich Text")) return EnterWholeLine(text);
        if (old != null) foreach (var name in formats)
            {
                if (name == "Locale" || name == "OEMText") continue;
                // Windows and clipboard managers can attach these DWORD policies
                // to plain text. Keep them on the temporary paste and the backup.
                if (name == "CanIncludeInClipboardHistory" || name == "CanUploadToCloudClipboard")
                {
                    if (old.GetData(name, false) is not MemoryStream { Length: 4 } policy)
                        return Refuse("unsupported clipboard policy");
                    var bytes = policy.ToArray();
                    backup.SetData(name, false, new MemoryStream(bytes));
                    replacement.SetData(name, false, new MemoryStream(bytes));
                    empty = false;
                    continue;
                }
                // WinForms plain text can advertise System.String alongside UnicodeText.
                if (old.GetData(name, false) is not string value) return Refuse("non-text data");
                backup.SetData(name, false, value);
                empty = false;
            }
        if (old != null && empty && old.GetFormats(false).Length > 0) return Refuse("cannot preserve clipboard");
        if (!Same()) return Refuse("target changed");
        if (before != GetClipboardSequenceNumber()) return Refuse("clipboard changed");
        Clipboard.SetDataObject(replacement, true);
        var owned = GetClipboardSequenceNumber();
        try
        {
            foreach (int key in new[] { 16, 17, 18, 91, 92 }) if (GetAsyncKeyState(key) < 0) return Refuse("modifier pressed");
            if (!Same() || owned != GetClipboardSequenceNumber() || GetForegroundWindow() != hwnd) return Refuse("target or clipboard changed");
            Input[] keys = { new(17), new(86), new(86, true), new(17, true) };
            uint sent = SendInput(4, keys, Marshal.SizeOf<Input>());
            if (sent > 0 && sent < 4) SendInput(2, new Input[] { new(86, true), new(17, true) }, Marshal.SizeOf<Input>());
            Thread.Sleep(600);
            return sent == 4 || Refuse("keyboard input failed");
        }
        finally
        {
            if (owned == GetClipboardSequenceNumber())
            {
                if (empty) Clipboard.Clear(); else Clipboard.SetDataObject(backup, true);
            }
        }
    }
    static string? anchorId;
    static bool ToolbarAllowed(string name) =>
        name.Equals("ms-teams", StringComparison.OrdinalIgnoreCase) ||
        name.Equals("Teams", StringComparison.OrdinalIgnoreCase);
    delegate void ForegroundCallback(IntPtr hook, uint evt, IntPtr window, int obj, int child, uint thread, uint time);
    [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint first, uint last, IntPtr module,
        ForegroundCallback callback, uint processId, uint threadId, uint flags);
    static bool watching;
    static bool? lastTeams;
    static void ReportForeground()
    {
        bool active = false;
        try
        {
            GetWindowThreadProcessId(GetForegroundWindow(), out int pid);
            using var process = Process.GetProcessById(pid);
            active = ToolbarAllowed(process.ProcessName);
        }
        catch { /* The window may already have closed. */ }
        if (lastTeams == active) return;
        lastTeams = active;
        Console.WriteLine(JsonSerializer.Serialize(new { teamsActive = active }));
    }
    static void WatchForeground()
    {
        if (watching) return;
        watching = true;
        // Out-of-context callbacks need a message loop. Keep UI Automation
        // and clipboard operations on their original STA thread.
        new Thread(() => {
            const uint Foreground = 3;
            ForegroundCallback callback = (_, _, _, _, _, _, _) => ReportForeground();
            if (SetWinEventHook(Foreground, Foreground, IntPtr.Zero, callback, 0, 0, 0) == IntPtr.Zero) return;
            ReportForeground();
            Application.Run();
            GC.KeepAlive(callback);
        }) { IsBackground = true }.Start();
    }
    static object Probe(string? previous)
    {
        // Query only range geometry and control metadata, never draft text.
        if (element == null) return new { };
        bool editor = EditableDraft() != null;
        if (Empty(range) && !editor) return new { };
        var rect = element.Current.BoundingRectangle;
        // Use the stable composer bounds even if UIA exposes a moving caret.
        if ((!editor || rect.IsEmpty || rect.Height <= 0) && range?.GetBoundingRectangles() is { Length: > 0 } bounds)
            rect = bounds[^1];
        if (rect.IsEmpty || rect.Height <= 0 || GetForegroundWindow() != hwnd) return new { };
        var corner = GetWindowRect(hwnd, out var window) && window.Right > window.Left && window.Bottom > window.Top
            ? new { x = window.Right, y = window.Bottom } : null;
        anchorId = previous ?? Guid.NewGuid().ToString();
        return new { anchor = new { id = anchorId, x = rect.X, y = rect.Y,
            width = rect.Width, height = rect.Height, corner } };
    }
    internal static object Execute(JsonElement request, Func<Process, bool> allowed, Func<IntPtr, bool>? activate = null)
    {
        string? op = request.GetProperty("op").GetString();
        bool instant = request.TryGetProperty("instant", out var mode) && mode.GetBoolean();
        if (op == "clear") { Clear(); return new { }; }
        if (op == "capture" || op == "probe")
        {
            if (op == "probe" || instant) WatchForeground();
            var previous = anchorId;
            var priorWindow = hwnd;
            var priorField = element;
            var priorRange = range;
            anchorId = null;
            Clear();
            hwnd = GetForegroundWindow();
            GetWindowThreadProcessId(hwnd, out int pid);
            using var process = Process.GetProcessById(pid);
            // Check the foreground window owner before querying UI Automation, including on click.
            bool fromToolbar = request.TryGetProperty("guard", out var guard);
            if ((op == "probe" || fromToolbar || instant) && !ToolbarAllowed(process.ProcessName))
            {
                if (op == "probe") return new { };
                return Error("Switch back to Teams and choose the action again.");
            }
            if (!allowed(process)) return Error("Elevated or protected window. Use manual copy and paste.");
            element = AutomationElement.FocusedElement;
            if (!TrySelection(element, out range)) return Error("Select one passage or paste your text here.");
            bool same = previous != null && hwnd == priorWindow && priorField != null &&
                Automation.Compare(element, priorField) &&
                (range == null ? priorRange == null : priorRange != null && range.Compare(priorRange));
            if (op == "probe") return Probe(same ? previous : null);
            if (fromToolbar && (!same || previous != guard.GetString()))
                return Error("Focus or selection changed. Choose the action again.");
            if (instant && EditableDraft() == null) return Error("Focus an editable Teams draft.");
            whole = Empty(range);
            teamsComposer = ToolbarAllowed(process.ProcessName) && element?.Current.ControlType == ControlType.Edit &&
                element.Current.AutomationId.StartsWith("new-message-", StringComparison.Ordinal);
            original = (whole ? EditableDraft() : range)?.GetText(20001) ?? "";
            if (original.Length == 0) return Error("Select text or open an editable draft.");
            return new { text = original, source = process.ProcessName, whole, replace = Same() };
        }
        if (op != "replace" || hwnd == IntPtr.Zero) return Error("Cannot restore focus. Use Copy.");
        if (GetForegroundWindow() != hwnd)
        {
            if (instant) return Error("Cannot restore focus. Use Copy.");
            // Hiding Electron can return focus asynchronously even if Windows
            // denies this helper's activation request. Observe the actual HWND.
            (activate ?? SetForegroundWindow)(hwnd);
            for (int attempt = 0; attempt < 50 && GetForegroundWindow() != hwnd; attempt++)
                Thread.Sleep(20);
            if (GetForegroundWindow() != hwnd) return Error("Cannot restore focus. Use Copy.");
        }
        for (int attempt = 0; attempt < 50 && GetForegroundWindow() == hwnd &&
            (GetAsyncKeyState(16) < 0 || GetAsyncKeyState(17) < 0); attempt++)
            Thread.Sleep(20);
        if (!Same()) return Error("Selection changed. Use Copy or select again.");
        if (whole && !SelectWholeDraft()) return Error("Couldn't verify the whole draft selection. Use Copy.");
        string? text = request.GetProperty("text").GetString();
        if (string.IsNullOrEmpty(text) || !Paste(text)) return Error("Paste unavailable. Check the source and use Copy.");
        Clear();
        return new { };
    }
    [STAThread]
    static void Main(string[] args)
    {
        if (args.Length > 0)
        {
            GetWindowThreadProcessId(GetForegroundWindow(), out int foregroundPid);
            bool granted = args.Length == 3 && args[0] == "--allow-foreground" &&
                uint.TryParse(args[1], out uint bridgePid) && bridgePid is > 0 and < uint.MaxValue &&
                int.TryParse(args[2], out int editorPid) && foregroundPid == editorPid &&
                AllowSetForegroundWindow(bridgePid);
            Environment.ExitCode = granted ? 0 : 1;
            return;
        }
        Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false);
        while (Console.ReadLine() is string line)
        {
            try
            {
                using var doc = JsonDocument.Parse(line);
                Console.WriteLine(JsonSerializer.Serialize(Execute(doc.RootElement, StandardProcess)));
            }
            catch
            {
                Clear();
                Console.WriteLine(JsonSerializer.Serialize(Error("Windows automation unavailable. Check the source and use manual copy and paste.")));
            }
        }
    }
}
