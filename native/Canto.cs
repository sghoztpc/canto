// Canto's own window: a small Windows app that shows the local Canto server in Edge WebView2,
// so Canto runs without a browser. It keeps one window (opening Canto again brings that window
// forward), remembers the window's size and place, and opens links to other sites in the
// default browser.
//
// The window draws its own title bar, as Claude Code's does: the page shows the minimize,
// maximize and close buttons, and its title bar drags the window. The window keeps its normal
// caption and frame styles underneath, so tiling window managers such as komorebi still manage
// it, and Windows snapping and shadows still work.
//
// The window shows at once and the server starts in the background. Waiting for the server
// first left komorebi holding an empty tile for a window that had not appeared yet.
//
// Built by native\build.ps1 with the C# compiler that comes with Windows (C# 5, so no $"" or ?.).
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

static class Program
{
    // The server only listens on 127.0.0.1, and "localhost" can take 2 seconds here (IPv6 first).
    const string HealthUrl = "http://127.0.0.1:4517/manifest.webmanifest";
    const string ActivateEvent = "Canto.App.Activate";

    public static string AppDir { get { return AppDomain.CurrentDomain.BaseDirectory; } }
    public static string DataDir { get { return Path.Combine(AppDir, "data"); } }

    [STAThread]
    static void Main()
    {
        bool first;
        using (var mutex = new Mutex(true, "Canto.App.Single", out first))
        {
            if (!first)
            {
                // Canto is already open: ask that window to come forward.
                EventWaitHandle wake;
                if (EventWaitHandle.TryOpenExisting(ActivateEvent, out wake)) { wake.Set(); wake.Dispose(); }
                return;
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            var form = new MainForm();
            using (var wake = new EventWaitHandle(false, EventResetMode.AutoReset, ActivateEvent))
            {
                var listener = new Thread(() =>
                {
                    while (true)
                    {
                        wake.WaitOne();
                        try { form.BeginInvoke(new Action(form.BringForward)); } catch { return; }
                    }
                });
                listener.IsBackground = true;
                listener.Start();
                Application.Run(form);
            }
        }
    }

    static bool ServerUp()
    {
        try
        {
            var request = (HttpWebRequest)WebRequest.Create(HealthUrl);
            request.Timeout = 2000;
            request.Proxy = null;
            using (var response = (HttpWebResponse)request.GetResponse()) return response.StatusCode == HttpStatusCode.OK;
        }
        catch { return false; }
    }

    // The server keeps running after the window closes, as it did with Brave, so scheduled
    // tasks still run. It logs to data\server.log and data\server-errors.log. Returns null when
    // it is up, or what went wrong.
    public static string StartServer()
    {
        if (ServerUp()) return null;
        Directory.CreateDirectory(DataDir);
        var start = new ProcessStartInfo("cmd.exe", "/d /c node server.js >> data\\server.log 2>> data\\server-errors.log");
        start.WorkingDirectory = AppDir;
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.WindowStyle = ProcessWindowStyle.Hidden;
        try { Process.Start(start); }
        catch (Exception err) { return "Could not run Node.js: " + err.Message; }
        for (int i = 0; i < 60; i++)
        {
            if (ServerUp()) return null;
            Thread.Sleep(250);
        }
        return "The Canto server did not start. See " + Path.Combine(DataDir, "server-errors.log");
    }
}

class MainForm : Form
{
    readonly WebView2 view = new WebView2();
    readonly string placeFile = Path.Combine(Program.DataDir, "window.txt");
    readonly DateTime opened = DateTime.Now;
    bool firstPage = true;

    // The edge the mouse can grab to resize the window. The page covers the rest.
    const int Grip = 4;

    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();

    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct NCCALCSIZE_PARAMS { public RECT Rect0, Rect1, Rect2; public IntPtr Pos; }

    public MainForm()
    {
        Text = "Canto";
        BackColor = Color.FromArgb(17, 17, 20); // Shown for a moment before the page draws.
        // No minimum size: a tiling window manager such as komorebi sets the size, and a
        // minimum would make the window spill over its neighbours.
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
        RestorePlace();
        view.Dock = DockStyle.Fill;
        view.DefaultBackgroundColor = BackColor;
        Controls.Add(view);
        UpdateGrip();
        Load += async (s, e) => await StartView();
        Shown += (s, e) =>
        {
            // A shortcut set to "Run: Minimized" (or a launcher that asks for it) starts the window
            // minimized, and komorebi then drops its tile. Canto always opens as a normal window.
            if (WindowState == FormWindowState.Minimized) { WindowState = FormWindowState.Normal; Log("was started minimized, restored"); }
            // Apply the frame change below, now that the window exists.
            SetWindowPos(Handle, IntPtr.Zero, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0004 | 0x0020); // NOSIZE NOMOVE NOZORDER FRAMECHANGED
            Activate();
        };
        Resize += (s, e) => { UpdateGrip(); PostState(); };
        FormClosing += (s, e) => SavePlace();
        // What happens to the window in its first 30 seconds, in data\window-log.txt, to find out
        // why it sometimes flashes and then is gone under komorebi.
        try { Directory.CreateDirectory(Program.DataDir); File.WriteAllText(logFile, "Canto opened " + opened.ToString("yyyy-MM-dd HH:mm:ss") + "\r\n"); } catch { }
        Shown += (s, e) => Log("shown");
        VisibleChanged += (s, e) => Log("visible=" + Visible);
        Activated += (s, e) => Log("activated");
        Deactivate += (s, e) => Log("deactivated");
        Move += (s, e) => Log("moved");
        Resize += (s, e) => Log("resized");
    }

    readonly string logFile = Path.Combine(Program.DataDir, "window-log.txt");

    public void Log(string what)
    {
        var age = (DateTime.Now - opened).TotalSeconds;
        if (age > 30) return;
        try
        {
            File.AppendAllText(logFile, string.Format("{0,6:0.00}s {1}  state={2} bounds={3},{4} {5}x{6} foreground={7}\r\n",
                age, what, WindowState, Bounds.X, Bounds.Y, Bounds.Width, Bounds.Height, GetForegroundWindow() == Handle));
        }
        catch { }
    }

    // A maximized window has no edge to grab, so the page reaches the screen's edges.
    void UpdateGrip()
    {
        var pad = WindowState == FormWindowState.Maximized ? 0 : Grip;
        if (Padding.All != pad) Padding = new Padding(pad);
    }

    protected override void WndProc(ref Message m)
    {
        const int WM_NCCALCSIZE = 0x0083, WM_NCHITTEST = 0x0084;
        if (m.Msg == WM_NCCALCSIZE && m.WParam != IntPtr.Zero)
        {
            // The client area covers the whole window, so Windows draws no title bar. A maximized
            // window hangs over the screen by its frame width, so pull it back in.
            if (WindowState == FormWindowState.Maximized)
            {
                var p = (NCCALCSIZE_PARAMS)Marshal.PtrToStructure(m.LParam, typeof(NCCALCSIZE_PARAMS));
                int frame = GetSystemMetrics(32) + GetSystemMetrics(92); // SM_CXSIZEFRAME + SM_CXPADDEDBORDER
                p.Rect0.Left += frame; p.Rect0.Top += frame; p.Rect0.Right -= frame; p.Rect0.Bottom -= frame;
                Marshal.StructureToPtr(p, m.LParam, false);
            }
            m.Result = IntPtr.Zero;
            return;
        }
        if (m.Msg == WM_NCHITTEST && WindowState == FormWindowState.Normal)
        {
            base.WndProc(ref m);
            var pt = PointToClient(new Point((short)(m.LParam.ToInt64() & 0xFFFF), (short)((m.LParam.ToInt64() >> 16) & 0xFFFF)));
            bool left = pt.X < Grip, right = pt.X >= ClientSize.Width - Grip, top = pt.Y < Grip, bottom = pt.Y >= ClientSize.Height - Grip;
            int hit = top && left ? 13 : top && right ? 14 : bottom && left ? 16 : bottom && right ? 17
                : left ? 10 : right ? 11 : top ? 12 : bottom ? 15 : 0;
            if (hit != 0) m.Result = (IntPtr)hit;
            return;
        }
        base.WndProc(ref m);
    }

    async Task StartView()
    {
        // The server starts while WebView2 loads, and the window is already on screen.
        var server = Task.Run(() => Program.StartServer());
        try
        {
            // Canto's own browser profile, separate from Brave's, kept with its data.
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Program.DataDir, "webview"));
            await view.EnsureCoreWebView2Async(env);
        }
        catch (Exception err)
        {
            MessageBox.Show("Edge WebView2 could not start: " + err.Message, "Canto", MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
            return;
        }
        var core = view.CoreWebView2;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsZoomControlEnabled = true;
        // The page marks its title bar with "app-region: drag", and WebView2 turns that into the
        // window's caption: drag to move, double-click to maximize, snap layouts on hover.
        try { core.Settings.IsNonClientRegionSupportEnabled = true; } catch { }
        // Links to other sites open in the default browser, not inside Canto.
        core.NewWindowRequested += (s, e) =>
        {
            e.Handled = true;
            OpenOutside(e.Uri);
        };
        core.NavigationStarting += (s, e) =>
        {
            if (!IsCanto(e.Uri)) { e.Cancel = true; OpenOutside(e.Uri); }
        };
        core.NavigationCompleted += (s, e) =>
        {
            PostState();
            if (!firstPage) return;
            firstPage = false;
            // A window that loaded in the background, or that komorebi placed before it painted,
            // comes forward once, as long as Canto was only just opened.
            Log("first page loaded");
            if (GetForegroundWindow() != Handle && (DateTime.Now - opened).TotalSeconds < 20) BringForward();
        };
        core.DocumentTitleChanged += (s, e) => { Text = string.IsNullOrEmpty(core.DocumentTitle) ? "Canto" : core.DocumentTitle; };
        // The page's window buttons.
        core.WebMessageReceived += (s, e) =>
        {
            string message;
            try { message = e.TryGetWebMessageAsString(); } catch { return; }
            if (message == "window:minimize") WindowState = FormWindowState.Minimized;
            else if (message == "window:maximize") WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
            else if (message == "window:close") Close();
            else if (message == "window:state") PostState();
            else if (message == "pick:folder") BeginInvoke(new Action(PickFolder));
        };

        var problem = await server;
        if (problem != null)
        {
            MessageBox.Show(problem, "Canto could not start", MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
            return;
        }
        view.Source = new Uri("http://localhost:4517/");
    }

    // Tells the page whether the window is maximized, so the button shows the right icon.
    void PostState()
    {
        try { if (view.CoreWebView2 != null) view.CoreWebView2.PostWebMessageAsString(WindowState == FormWindowState.Maximized ? "window:maximized" : "window:normal"); } catch { }
    }

    // The Windows "Select folder" window. The page gets "folder:<path>", or "folder:" if it was cancelled.
    void PickFolder()
    {
        string picked = "";
        using (var dialog = new FolderBrowserDialog())
        {
            dialog.Description = "Choose the folder this chat works in";
            dialog.ShowNewFolderButton = true;
            if (dialog.ShowDialog(this) == DialogResult.OK) picked = dialog.SelectedPath;
        }
        try { if (view.CoreWebView2 != null) view.CoreWebView2.PostWebMessageAsString("folder:" + picked); } catch { }
    }

    static bool IsCanto(string uri)
    {
        Uri parsed;
        if (!Uri.TryCreate(uri, UriKind.Absolute, out parsed)) return false;
        if (parsed.Scheme == "about" || parsed.Scheme == "data" || parsed.Scheme == "blob") return true;
        return (parsed.Host == "localhost" || parsed.Host == "127.0.0.1") && parsed.Port == 4517;
    }

    static void OpenOutside(string uri)
    {
        Uri parsed;
        // Only web and mail links leave the app; anything else (file:, javascript:) is dropped.
        if (!Uri.TryCreate(uri, UriKind.Absolute, out parsed)) return;
        if (parsed.Scheme != "http" && parsed.Scheme != "https" && parsed.Scheme != "mailto") return;
        try { Process.Start(new ProcessStartInfo(parsed.AbsoluteUri) { UseShellExecute = true }); } catch { }
    }

    public void BringForward()
    {
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Show();
        Activate();
        TopMost = true; // Windows only lets a window jump forward this way.
        TopMost = false;
    }

    // "x y width height maximized", in a small text file in data.
    void RestorePlace()
    {
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(1180, 820);
        try
        {
            var parts = File.ReadAllText(placeFile).Split(' ');
            var bounds = new Rectangle(int.Parse(parts[0]), int.Parse(parts[1]), int.Parse(parts[2]), int.Parse(parts[3]));
            // Only if it is still on a screen, for example after unplugging a monitor.
            foreach (var screen in Screen.AllScreens)
            {
                if (!screen.WorkingArea.IntersectsWith(bounds)) continue;
                StartPosition = FormStartPosition.Manual;
                Bounds = bounds;
                if (parts.Length > 4 && parts[4] == "1") WindowState = FormWindowState.Maximized;
                break;
            }
        }
        catch { }
    }

    void SavePlace()
    {
        try
        {
            var b = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
            Directory.CreateDirectory(Program.DataDir);
            File.WriteAllText(placeFile, string.Format("{0} {1} {2} {3} {4}", b.X, b.Y, b.Width, b.Height, WindowState == FormWindowState.Maximized ? 1 : 0));
        }
        catch { }
    }
}
