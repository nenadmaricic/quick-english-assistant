using System;
using System.Text.Json;
using System.Threading;
using System.Windows;
using System.Windows.Controls;

// Only the test executable has the Teams process name. Drive a disposable
// WPF document with real UI Automation, keyboard input and clipboard APIs.
class Fixture
{
    static JsonElement Call(object request)
    {
        var reply = Bridge.Execute(JsonSerializer.SerializeToElement(request),
            process => process.Id == Environment.ProcessId);
        return JsonSerializer.SerializeToElement(reply);
    }
    static void Require(bool ok, string name)
    {
        if (!ok) throw new Exception(name);
        Console.WriteLine("Passed " + name);
    }
    [STAThread]
    public static int Main()
    {
        if (Environment.GetEnvironmentVariable("GITHUB_ACTIONS") != "true") return 2;
        var box = new TextBox { Text = "One draft here" };
        var window = new Window { Width = 480, Height = 180, Content = box, Topmost = true };
        var app = new Application();
        var exit = 1;
        var worker = new Thread(() => {
            try {
                Thread.Sleep(600);
                void Ui(Action f) => window.Dispatcher.Invoke(f);
                string Draft() => window.Dispatcher.Invoke(() => box.Text);
                Ui(() => { window.Activate(); box.Focus(); box.Select(4,5); });
                Thread.Sleep(200);
                var probe = Call(new { op = "probe" });
                Require(probe.TryGetProperty("anchor",out var anchor) && !probe.TryGetProperty("text",out _), "geometry only");
                var corner = anchor.GetProperty("corner");
                Require(corner.ValueKind == JsonValueKind.Object, "toolbar window corner");
                var guard = anchor.GetProperty("id").GetString();
                var selection = Call(new { op = "capture", guard });
                Require(selection.GetProperty("text").GetString() == "draft", "toolbar selection");
                System.Windows.Forms.Clipboard.SetText("backup");
                var replace = Call(new { op = "replace", text = "message", instant = true });
                if(replace.TryGetProperty("error",out var error)) Console.Error.WriteLine(error.GetString());
                Require(!replace.TryGetProperty("error",out _) && Draft() == "One message here", "selection replacement");
                Require(System.Windows.Forms.Clipboard.GetText() == "backup", "clipboard restored");
                Ui(() => box.Select(2,0));
                var caretCorner = Call(new { op = "probe" }).GetProperty("anchor").GetProperty("corner");
                Require(caretCorner.GetRawText() == corner.GetRawText(), "stable toolbar with or without a selection");
                var full = Call(new { op = "capture", instant = true });
                Require(full.GetProperty("whole").GetBoolean() && full.GetProperty("text").GetString() == Draft(), "whole draft");
                Ui(() => box.Text = "New draft");
                Require(Call(new { op = "replace", text = "wrong", instant = true }).TryGetProperty("error",out _) && Draft()=="New draft","stale text rejected");
                Ui(() => box.Select(3,0));
                Call(new { op = "capture" });
                Call(new { op = "replace", text = "Translation" });
                Require(Draft()=="Translation","whole draft replacement");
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
