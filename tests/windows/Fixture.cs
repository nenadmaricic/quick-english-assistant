using System;
using System.Text.Json;
using System.Threading;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Threading;
using System.Runtime.InteropServices;

// Only the test executable has the Teams process name. Drive a disposable
// WPF document with real UI Automation, keyboard input and clipboard APIs.
class Fixture
{
    static readonly string[] clipboardPolicies = { "CanIncludeInClipboardHistory", "CanUploadToCloudClipboard" };
    static bool ClipboardPoliciesPreserved()
    {
        var data = System.Windows.Forms.Clipboard.GetDataObject();
        return Array.TrueForAll(clipboardPolicies, policy =>
            data?.GetData(policy, false) is System.IO.MemoryStream { Length: 4 } bytes &&
            BitConverter.ToInt32(bytes.ToArray()) == 0);
    }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
    static JsonElement Call(object request, Func<IntPtr, bool>? activate = null)
    {
        var reply = Bridge.Execute(JsonSerializer.SerializeToElement(request),
            process => process.Id == Environment.ProcessId, activate);
        return JsonSerializer.SerializeToElement(reply);
    }
    static void Require(bool ok, string name)
    {
        if (!ok) throw new Exception(name);
        Console.WriteLine("Passed " + name);
    }
    [STAThread]
    public static int Main(string[] args)
    {
        bool ci = Environment.GetEnvironmentVariable("GITHUB_ACTIONS") == "true";
        if (!ci && Array.IndexOf(args, "--interactive") < 0) return 2;
        var box = new TextBox { Text = "One draft here" };
        bool policiesDuringPaste = false;
        if (ci) DataObject.AddPastingHandler(box, (_, _) => policiesDuringPaste = ClipboardPoliciesPreserved());
        var window = new Window { Width = 480, Height = 180, Content = box, Topmost = true };
        var app = new Application();
        var dialog = new Window { Width = 320, Height = 120, Topmost = true,
            Content = new TextBox { Text = "Disposable result editor" } };
        var exit = 1;
        var worker = new Thread(() => {
            try {
                Thread.Sleep(600);
                void Ui(Action f) => window.Dispatcher.Invoke(f);
                string Draft() => window.Dispatcher.Invoke(() => box.Text);
                var sourceWindow = window.Dispatcher.Invoke(() => new WindowInteropHelper(window).Handle);
                void OpenDialog()
                {
                    Ui(() => { dialog.Show(); dialog.Activate(); });
                    var handle = dialog.Dispatcher.Invoke(() => new WindowInteropHelper(dialog).Handle);
                    Require(GetForegroundWindow() == handle, "dialog took foreground from source");
                }
                bool ReturnAfterDeniedRequest(IntPtr target)
                {
                    if (target != sourceWindow) throw new Exception("Wrong activation target");
                    Ui(() => {
                        var timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(100) };
                        timer.Tick += (_, _) => { timer.Stop(); dialog.Hide(); window.Activate(); };
                        timer.Start();
                    });
                    return false;
                }
                Ui(() => { window.Activate(); box.Focus(); box.Select(4,5); });
                Thread.Sleep(200);
                var probe = Call(new { op = "probe" });
                Require(probe.TryGetProperty("anchor",out var anchor) && !probe.TryGetProperty("text",out _), "geometry only");
                var corner = anchor.GetProperty("corner");
                Require(corner.ValueKind == JsonValueKind.Object, "toolbar window corner");
                var guard = anchor.GetProperty("id").GetString();
                var selection = Call(new { op = "capture", guard });
                Require(selection.GetProperty("text").GetString() == "draft", "toolbar selection");
                if (ci)
                {
                    var clipboard = new System.Windows.Forms.DataObject();
                    clipboard.SetText("backup");
                    foreach (var policy in clipboardPolicies)
                        clipboard.SetData(policy, false, new System.IO.MemoryStream(BitConverter.GetBytes(0)));
                    System.Windows.Forms.Clipboard.SetDataObject(clipboard, true);
                }
                var priorClipboard = System.Windows.Forms.Clipboard.GetText();
                var replace = Call(new { op = "replace", text = "message", instant = true });
                if(replace.TryGetProperty("error",out var error)) Console.Error.WriteLine(error.GetString());
                Require(!replace.TryGetProperty("error",out _) && Draft() == "One message here", "selection replacement");
                Require(System.Windows.Forms.Clipboard.GetText() == priorClipboard, "clipboard restored");
                if (ci)
                {
                    Require(policiesDuringPaste, "clipboard privacy policies on temporary text");
                    Require(ClipboardPoliciesPreserved(), "clipboard privacy policies restored");
                }
                Ui(() => box.Select(2,0));
                var caretCorner = Call(new { op = "probe" }).GetProperty("anchor").GetProperty("corner");
                Require(caretCorner.GetRawText() == corner.GetRawText(), "stable toolbar with or without a selection");
                var full = Call(new { op = "capture", instant = true });
                Require(full.GetProperty("whole").GetBoolean() && full.GetProperty("text").GetString() == Draft(), "whole draft");
                Ui(() => box.Text = "New draft");
                Require(Call(new { op = "replace", text = "wrong", instant = true }).TryGetProperty("error",out _) && Draft()=="New draft","stale text rejected");
                Ui(() => box.Select(3,0));
                Call(new { op = "capture" });
                OpenDialog();
                var instant = Call(new { op = "replace", text = "wrong", instant = true },
                    _ => throw new Exception("Instant replacement attempted activation"));
                Require(instant.TryGetProperty("error", out _) && GetForegroundWindow() != sourceWindow &&
                    Draft() == "New draft", "instant replacement leaves foreground alone");
                var restored = Call(new { op = "replace", text = "Translation" }, ReturnAfterDeniedRequest);
                Require(!restored.TryGetProperty("error", out _), "wait for foreground after denied request");
                Require(Draft()=="Translation","whole draft replacement");
                foreach (bool finishSelection in new[] { true, false })
                {
                    Ui(() => {
                        box.Text = "Two lines\r\nin the draft";
                        box.Select(2, 0);
                        RoutedEventHandler? onSelect = null;
                        onSelect = (_, _) => {
                            if (box.SelectionLength != box.Text.Length) return;
                            box.SelectionChanged -= onSelect;
                            box.Select(0, 3);
                            if (!finishSelection) return;
                            var timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(200) };
                            timer.Tick += (_, _) => { timer.Stop(); box.SelectAll(); };
                            timer.Start();
                        };
                        box.SelectionChanged += onSelect;
                    });
                    var captured = Call(new { op = "capture" });
                    Require(captured.GetProperty("whole").GetBoolean(), "captured multiline field at caret");
                    var response = Call(new { op = "replace", text = "Checked" });
                    if (finishSelection)
                        Require(!response.TryGetProperty("error", out _) && Draft() == "Checked",
                            "wait for partial selection to cover the whole draft");
                    else
                        Require(response.TryGetProperty("error", out _) && Draft() == "Two lines\r\nin the draft",
                            "refuse persistent partial selection");
                }
                foreach (bool allowSelectAll in new[] { true, false })
                {
                    bool keyboardSelectAll = false;
                    System.Windows.Input.KeyEventHandler onKey = (_, e) => {
                        if (e.Key != System.Windows.Input.Key.A ||
                            System.Windows.Input.Keyboard.Modifiers != System.Windows.Input.ModifierKeys.Control) return;
                        keyboardSelectAll = true;
                        e.Handled = !allowSelectAll;
                    };
                    Ui(() => {
                        System.Windows.Automation.AutomationProperties.SetAutomationId(box, "new-message-fixture");
                        box.Text = "Unsent Teams draft";
                        box.Select(2, 0);
                        RoutedEventHandler? keepCaret = null;
                        keepCaret = (_, _) => {
                            if (box.SelectionLength != box.Text.Length) return;
                            box.SelectionChanged -= keepCaret;
                            box.Select(2, 0);
                        };
                        box.SelectionChanged += keepCaret;
                        box.PreviewKeyDown += onKey;
                    });
                    Call(new { op = "capture" });
                    var response = Call(new { op = "replace", text = "Checked" });
                    Ui(() => box.PreviewKeyDown -= onKey);
                    Require(keyboardSelectAll && (allowSelectAll
                        ? !response.TryGetProperty("error", out _) && Draft() == "Checked"
                        : response.TryGetProperty("error", out _) && Draft() == "Unsent Teams draft"),
                        allowSelectAll ? "Teams recovers when UIA leaves a caret" : "refuse when Teams ignores Select All");
                }
                if (ci)
                {
                    var image = new System.Windows.Forms.DataObject();
                    image.SetData("PNG", false, new System.IO.MemoryStream(new byte[] { 1, 2, 3 }));
                    System.Windows.Forms.Clipboard.SetDataObject(image, true);
                    uint unchangedClipboard = GetClipboardSequenceNumber();
                    Ui(() => box.Select(1, 0));
                    Call(new { op = "capture" });
                    const string translated = "Provera čćž – 🙂";
                    Require(!Call(new { op = "replace", text = translated }).TryGetProperty("error", out _) &&
                        Draft() == translated && unchangedClipboard == GetClipboardSequenceNumber(),
                        "Teams whole line replaced with Unicode while image clipboard stays untouched");
                    Ui(() => box.Select(1, 0));
                    Call(new { op = "capture" });
                    Require(Call(new { op = "replace", text = "Two\nlines" }).TryGetProperty("error", out _) &&
                        Draft() == translated && unchangedClipboard == GetClipboardSequenceNumber(),
                        "literal input never sends a line break");
                    System.Windows.Forms.Clipboard.SetText("backup");
                }
                Ui(() => { box.Text = "One draft here"; box.Select(4, 5); });
                Call(new { op = "capture" });
                OpenDialog();
                Call(new { op = "replace", text = "message" }, ReturnAfterDeniedRequest);
                Require(Draft() == "One message here", "dialog replaces only original selection");
                Ui(() => box.Select(4, 7));
                Call(new { op = "capture" });
                OpenDialog();
                var absent = Call(new { op = "replace", text = "wrong" }, _ => false);
                Require(absent.TryGetProperty("error", out _) && GetForegroundWindow() != sourceWindow &&
                    Draft() == "One message here", "dialog refuses if source never regains foreground");
                Ui(() => box.Select(0, 3));
                var stale = Call(new { op = "replace", text = "wrong" }, ReturnAfterDeniedRequest);
                Require(stale.TryGetProperty("error", out _) && Draft() == "One message here",
                    "selection changed during dialog is refused");
                Require(Call(new { op = "capture", guard }).TryGetProperty("error",out _),"expired toolbar guard");
                exit = 0;
            } catch(Exception e) { Console.Error.WriteLine(e); }
            finally { window.Dispatcher.Invoke(() => app.Shutdown()); }
        });
        worker.SetApartmentState(ApartmentState.STA);
        window.Loaded += (_,_) => worker.Start();
        app.Run(window);
        return exit;
    }
}
