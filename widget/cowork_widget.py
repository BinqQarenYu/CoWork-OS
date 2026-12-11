"""CoWork OS Desktop Glassmorphic Control Widget.

Inspired by the Agent WASP desktop controller:
- Frameless obsidian glassmorphic UI with CoWork blue accents (#60a5fa)
- Live status telemetry for CoWork OS Web UI (:18789) and Ollama (:11434)
- 1-click Web UI launcher (auto-generates a one-time #pair= link, opens Chrome/Edge --app)
- Instant QR Code popup for browser / phone scanning
- 1-click Update from main & Restart via scripts/standalone/cowork-standalone.ps1
- Draggable with persistent desktop position memory and single-instance lock
"""

from __future__ import annotations

import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import threading
import tkinter as tk
import urllib.request
import webbrowser
from tkinter import Menu
from PIL import Image, ImageTk
import psutil

try:
    from ctypes import windll
    windll.shcore.SetProcessDpiAwareness(1)
except Exception:
    pass

WIDGET_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(WIDGET_DIR)
POS_FILE = os.path.join(WIDGET_DIR, "widget_pos.json")
ICON_PNG_PATH = os.path.join(PROJECT_ROOT, "build", "icon.png")
ICON_ICO_PATH = os.path.join(PROJECT_ROOT, "build", "icon.ico")
CLI_MAIN_PATH = os.path.join(PROJECT_ROOT, "dist", "cli", "cli", "main.js")
STANDALONE_PS1 = os.path.join(PROJECT_ROOT, "scripts", "standalone", "cowork-standalone.ps1")

WEB_APP_URL = "http://127.0.0.1:18789/app/"
OLLAMA_TAGS_URL = "http://localhost:11434/api/tags"
LOCK_PORT = 18799

# Theme colors (Obsidian + CoWork Blue)
BG_MAIN = "#0d1117"
BG_CARD = "#161b22"
BG_BTN = "#1f2630"
BG_BTN_HOVER = "#2a3442"
BORDER_COLOR = "#293241"
ACCENT_BLUE = "#60a5fa"
TEXT_PRIMARY = "#f0f6fc"
TEXT_MUTED = "#8b949e"
STATUS_GREEN = "#22c55e"
STATUS_AMBER = "#f59e0b"
STATUS_RED = "#ef4444"


def _find_chromium_app_exe() -> str | None:
    candidates = [
        os.path.join(os.environ.get("PROGRAMFILES(X86)", ""), "Microsoft", "Edge", "Application", "msedge.exe"),
        os.path.join(os.environ.get("PROGRAMFILES", ""), "Microsoft", "Edge", "Application", "msedge.exe"),
        os.path.join(os.environ.get("PROGRAMFILES", ""), "Google", "Chrome", "Application", "chrome.exe"),
        os.path.join(os.environ.get("LOCALAPPDATA", ""), "Google", "Chrome", "Application", "chrome.exe"),
    ]
    for path in candidates:
        if path and os.path.isfile(path):
            return path
    return None


def _open_app_url(url: str) -> None:
    exe = _find_chromium_app_exe()
    if exe:
        try:
            subprocess.Popen([exe, f"--app={url}"], creationflags=subprocess.CREATE_NO_WINDOW)
            return
        except Exception:
            pass
    webbrowser.open(url)


class CoWorkWidget:
    def __init__(self, server_sock: socket.socket | None = None):
        self.server_sock = server_sock
        try:
            psutil.Process().nice(psutil.BELOW_NORMAL_PRIORITY_CLASS)
        except Exception:
            pass

        self.root = tk.Tk()
        self.root.title("CoWork OS Controller")

        self.is_pinned = True
        self.root.overrideredirect(True)
        self.root.attributes("-topmost", True)
        self.root.attributes("-alpha", 0.95)
        self.root.configure(bg=BORDER_COLOR)

        win_w, win_h = 460, 200
        screen_w = self.root.winfo_screenwidth()
        screen_h = self.root.winfo_screenheight()
        pos_x, pos_y = self._load_position(screen_w, screen_h, win_w, win_h)
        self.root.geometry(f"{win_w}x{win_h}+{pos_x}+{pos_y}")

        self.drag_x = 0
        self.drag_y = 0
        self.pulse_state = True
        self.running = True
        self.qr_window: tk.Toplevel | None = None
        self.qr_photo: ImageTk.PhotoImage | None = None
        self.icon_photo: ImageTk.PhotoImage | None = None

        self._build_ui()
        self._setup_tray_ipc()

        self.root.after(200, self._poll_status_async)
        self.root.after(900, self._animate_pulse)

    def _load_position(self, sw: int, sh: int, ww: int, wh: int) -> tuple[int, int]:
        try:
            if os.path.isfile(POS_FILE):
                with open(POS_FILE, "r", encoding="utf-8") as f:
                    data = json.load(f)
                x = max(0, min(int(data.get("x", sw - ww - 24)), sw - ww))
                y = max(0, min(int(data.get("y", sh - wh - 72)), sh - wh))
                return x, y
        except Exception:
            pass
        return max(0, sw - ww - 24), max(0, sh - wh - 72)

    def _save_position(self) -> None:
        try:
            with open(POS_FILE, "w", encoding="utf-8") as f:
                json.dump({"x": self.root.winfo_x(), "y": self.root.winfo_y()}, f)
        except Exception:
            pass

    def _build_ui(self) -> None:
        outer = tk.Frame(self.root, bg=BG_MAIN, bd=0, highlightthickness=1, highlightbackground=BORDER_COLOR)
        outer.pack(fill="both", expand=True, padx=1, pady=1)

        # Header
        header = tk.Frame(outer, bg=BG_MAIN, height=34)
        header.pack(fill="x", padx=12, pady=(8, 4))
        header.bind("<ButtonPress-1>", self._start_drag)
        header.bind("<B1-Motion>", self._on_drag)
        header.bind("<ButtonRelease-1>", self._stop_drag)

        if os.path.isfile(ICON_PNG_PATH):
            try:
                img = Image.open(ICON_PNG_PATH).resize((18, 18), Image.Resampling.LANCZOS)
                self.icon_photo = ImageTk.PhotoImage(img)
                icon_lbl = tk.Label(header, image=self.icon_photo, bg=BG_MAIN)
                icon_lbl.pack(side="left", padx=(0, 8))
                icon_lbl.bind("<ButtonPress-1>", self._start_drag)
                icon_lbl.bind("<B1-Motion>", self._on_drag)
            except Exception:
                pass

        self.pulse_dot = tk.Label(header, text="●", fg=STATUS_AMBER, bg=BG_MAIN, font=("Segoe UI", 10))
        self.pulse_dot.pack(side="left", padx=(0, 6))

        title_lbl = tk.Label(
            header,
            text="CoWork OS",
            fg=TEXT_PRIMARY,
            bg=BG_MAIN,
            font=("Segoe UI Semibold", 11),
        )
        title_lbl.pack(side="left")
        title_lbl.bind("<ButtonPress-1>", self._start_drag)
        title_lbl.bind("<B1-Motion>", self._on_drag)

        badge_lbl = tk.Label(
            header,
            text="STANDALONE",
            fg=ACCENT_BLUE,
            bg=BG_CARD,
            font=("Segoe UI", 7, "bold"),
            padx=6,
            pady=2,
        )
        badge_lbl.pack(side="left", padx=(8, 0))

        # Window controls
        close_btn = tk.Label(header, text="✕", fg=TEXT_MUTED, bg=BG_MAIN, font=("Segoe UI", 10), cursor="hand2")
        close_btn.pack(side="right", padx=(6, 0))
        close_btn.bind("<Button-1>", lambda _e: self._quit())

        self.pin_btn = tk.Label(header, text="📌", fg=ACCENT_BLUE, bg=BG_MAIN, font=("Segoe UI", 9), cursor="hand2")
        self.pin_btn.pack(side="right", padx=(6, 4))
        self.pin_btn.bind("<Button-1>", lambda _e: self._toggle_pin())

        # Telemetry bar
        stats_frame = tk.Frame(outer, bg=BG_CARD, highlightthickness=1, highlightbackground=BORDER_COLOR)
        stats_frame.pack(fill="x", padx=12, pady=(2, 8))

        self.web_status_lbl = tk.Label(
            stats_frame,
            text="Web UI: checking...",
            fg=TEXT_MUTED,
            bg=BG_CARD,
            font=("Segoe UI", 9),
            anchor="w",
        )
        self.web_status_lbl.pack(fill="x", padx=10, pady=(6, 2))

        self.ollama_status_lbl = tk.Label(
            stats_frame,
            text="Ollama: checking...",
            fg=TEXT_MUTED,
            bg=BG_CARD,
            font=("Segoe UI", 9),
            anchor="w",
        )
        self.ollama_status_lbl.pack(fill="x", padx=10, pady=(0, 2))

        self.host_sys_lbl = tk.Label(
            stats_frame,
            text="CPU: --% · RAM: --% · SSD: -- GB free",
            fg=TEXT_MUTED,
            bg=BG_CARD,
            font=("Segoe UI", 8),
            anchor="w",
        )
        self.host_sys_lbl.pack(fill="x", padx=10, pady=(0, 6))

        # Action buttons
        btn_frame = tk.Frame(outer, bg=BG_MAIN)
        btn_frame.pack(fill="x", padx=12, pady=(0, 10))

        self._make_button(btn_frame, "🖥️ Open Desktop", self._open_desktop_app, primary=True).pack(
            side="left", fill="x", expand=True, padx=(0, 6)
        )
        self._make_button(btn_frame, "📱 QR Code", self._show_qr_code).pack(
            side="left", fill="x", expand=True, padx=(0, 6)
        )
        self._make_button(btn_frame, "↻ Update & Restart", self._restart_stack).pack(
            side="left", fill="x", expand=True
        )

        self.hint_lbl = tk.Label(
            outer,
            text="Ready · Drag header to move · Right-click for menu",
            fg=TEXT_MUTED,
            bg=BG_MAIN,
            font=("Segoe UI", 8),
            anchor="w",
        )
        self.hint_lbl.pack(fill="x", padx=12, pady=(0, 6))

        # Context menu
        self.menu = Menu(self.root, tearoff=0, bg=BG_CARD, fg=TEXT_PRIMARY, activebackground=BG_BTN_HOVER)
        self.menu.add_command(label="Open Desktop App", command=self._open_desktop_app)
        self.menu.add_command(label="Open Web UI (auto sign-in)", command=self._open_web_ui)
        self.menu.add_command(label="Show QR Code", command=self._show_qr_code)
        self.menu.add_command(label="Update from main & Restart", command=self._restart_stack)
        self.menu.add_separator()
        self.menu.add_command(label="Toggle Always on Top", command=self._toggle_pin)
        self.menu.add_command(label="Exit Widget", command=self._quit)
        outer.bind("<Button-3>", self._show_menu)

    def _open_desktop_app(self) -> None:
        self._set_hint("Launching CoWork OS Desktop App...", ACCENT_BLUE)
        def _run() -> None:
            env = os.environ.copy()
            env.pop("ELECTRON_RUN_AS_NODE", None)
            env.pop("NODE_ENV", None)
            electron_exe = os.path.join(PROJECT_ROOT, "node_modules", "electron", "dist", "electron.exe")
            try:
                if os.path.isfile(electron_exe):
                    subprocess.Popen(
                        [electron_exe, "."],
                        cwd=PROJECT_ROOT,
                        env=env,
                        creationflags=subprocess.CREATE_NO_WINDOW,
                    )
                else:
                    subprocess.Popen(
                        ["cmd.exe", "/c", "npm", "run", "dev:electron"],
                        cwd=PROJECT_ROOT,
                        env=env,
                        creationflags=subprocess.CREATE_NO_WINDOW,
                    )
                self.root.after(0, lambda: self._set_hint("Desktop App launched.", STATUS_GREEN))
            except Exception as exc:
                self.root.after(0, lambda: self._set_hint(f"Launch failed: {exc}", STATUS_RED))
        threading.Thread(target=_run, daemon=True).start()

    def _make_button(self, parent: tk.Widget, text: str, cmd, primary: bool = False) -> tk.Button:
        bg = "#1d4ed8" if primary else BG_BTN
        hover = "#2563eb" if primary else BG_BTN_HOVER
        btn = tk.Button(
            parent,
            text=text,
            command=cmd,
            bg=bg,
            fg=TEXT_PRIMARY,
            activebackground=hover,
            activeforeground=TEXT_PRIMARY,
            relief="flat",
            bd=0,
            font=("Segoe UI Semibold", 9),
            pady=6,
            cursor="hand2",
        )
        btn.bind("<Enter>", lambda _e: btn.configure(bg=hover))
        btn.bind("<Leave>", lambda _e: btn.configure(bg=bg))
        return btn

    def _show_menu(self, event: tk.Event) -> None:
        self.menu.tk_popup(event.x_root, event.y_root)

    def _start_drag(self, event: tk.Event) -> None:
        self.drag_x = event.x
        self.drag_y = event.y

    def _on_drag(self, event: tk.Event) -> None:
        x = self.root.winfo_x() + (event.x - self.drag_x)
        y = self.root.winfo_y() + (event.y - self.drag_y)
        self.root.geometry(f"+{x}+{y}")

    def _stop_drag(self, _event: tk.Event) -> None:
        self._save_position()

    def _toggle_pin(self) -> None:
        self.is_pinned = not self.is_pinned
        self.root.attributes("-topmost", self.is_pinned)
        self.pin_btn.configure(fg=ACCENT_BLUE if self.is_pinned else TEXT_MUTED)

    def _animate_pulse(self) -> None:
        if not self.running:
            return
        self.pulse_state = not self.pulse_state
        if hasattr(self, "_web_ok") and self._web_ok:
            self.pulse_dot.configure(fg=STATUS_GREEN if self.pulse_state else "#15803d")
        self.root.after(900, self._animate_pulse)

    def _poll_status_async(self) -> None:
        if not self.running:
            return

        def worker() -> None:
            web_ok = False
            ollama_text = "Ollama: offline"
            ollama_color = STATUS_RED

            try:
                with urllib.request.urlopen(WEB_APP_URL, timeout=1.5) as resp:
                    web_ok = resp.status == 200
            except Exception:
                web_ok = False

            try:
                with urllib.request.urlopen(OLLAMA_TAGS_URL, timeout=1.5) as resp:
                    if resp.status == 200:
                        data = json.loads(resp.read().decode("utf-8"))
                        models = data.get("models") or []
                        ollama_text = f"Ollama: online ({len(models)} models ready)"
                        ollama_color = STATUS_GREEN
            except Exception:
                pass

            try:
                cpu_pct = psutil.cpu_percent(interval=None)
                mem = psutil.virtual_memory()
                disk = psutil.disk_usage(PROJECT_ROOT)
                free_gb = disk.free / (1024 ** 3)
                used_gb = mem.used / (1024 ** 3)
                total_gb = mem.total / (1024 ** 3)
                sys_text = (
                    f"CPU: {cpu_pct:.0f}% · RAM: {mem.percent:.0f}% "
                    f"({used_gb:.1f}/{total_gb:.0f} GB) · SSD: {free_gb:.1f} GB free"
                )
                if mem.percent >= 88 or cpu_pct >= 90 or disk.percent >= 93:
                    sys_color = STATUS_RED
                elif mem.percent >= 78 or cpu_pct >= 75 or disk.percent >= 85:
                    sys_color = STATUS_AMBER
                else:
                    sys_color = STATUS_GREEN
            except Exception:
                sys_text = "CPU/RAM/SSD: unavailable"
                sys_color = TEXT_MUTED

            def update_ui() -> None:
                if not self.running:
                    return
                self._web_ok = web_ok
                if web_ok:
                    self.web_status_lbl.configure(text=f"Web UI: online · {WEB_APP_URL}", fg=STATUS_GREEN)
                    self.pulse_dot.configure(fg=STATUS_GREEN)
                else:
                    self.web_status_lbl.configure(text="Web UI: offline (click Update & Restart)", fg=STATUS_AMBER)
                    self.pulse_dot.configure(fg=STATUS_AMBER)
                self.ollama_status_lbl.configure(text=ollama_text, fg=ollama_color)
                self.host_sys_lbl.configure(text=sys_text, fg=sys_color)

            self.root.after(0, update_ui)

        threading.Thread(target=worker, daemon=True).start()
        self.root.after(5000, self._poll_status_async)

    def _get_sign_in_link(self) -> tuple[str | None, str]:
        if not os.path.isfile(CLI_MAIN_PATH):
            return None, "CLI not built yet; opening plain URL."
        try:
            proc = subprocess.run(
                ["node", CLI_MAIN_PATH, "web", "link"],
                cwd=PROJECT_ROOT,
                capture_output=True,
                text=True,
                timeout=8,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
            out = (proc.stdout or "") + "\n" + (proc.stderr or "")
            match = re.search(r"https?://[^\s]+", out)
            if match:
                return match.group(0).strip(), "Generated one-time sign-in link (90s)."
            return None, out.strip().splitlines()[0] if out.strip() else "Could not generate link."
        except Exception as exc:
            return None, f"Sign-in link error: {exc}"

    def _open_web_ui(self) -> None:
        self.hint_lbl.configure(text="Opening Web UI with auto sign-in...")

        def worker() -> None:
            link, msg = self._get_sign_in_link()
            target = link or WEB_APP_URL
            self.root.after(0, lambda: self.hint_lbl.configure(text=msg))
            _open_app_url(target)

        threading.Thread(target=worker, daemon=True).start()

    def _show_qr_code(self) -> None:
        self.hint_lbl.configure(text="Generating QR code...")

        def worker() -> None:
            link, msg = self._get_sign_in_link()
            target = link or WEB_APP_URL
            png_path = os.path.join(tempfile.gettempdir(), "cowork_os_qr.png")
            node_code = (
                "const QR=require('qrcode');"
                "QR.toFile(process.argv[1], process.argv[2], {width:240,margin:2},"
                "e=>{if(e){console.error(e);process.exit(1);}});"
            )
            try:
                subprocess.run(
                    ["node", "-e", node_code, png_path, target],
                    cwd=PROJECT_ROOT,
                    check=True,
                    capture_output=True,
                    timeout=8,
                    creationflags=subprocess.CREATE_NO_WINDOW,
                )
                self.root.after(0, lambda: self._display_qr_popup(png_path, target, msg))
            except Exception as exc:
                self.root.after(0, lambda: self.hint_lbl.configure(text=f"QR failed: {exc}"))

        threading.Thread(target=worker, daemon=True).start()

    def _display_qr_popup(self, png_path: str, target_url: str, status_msg: str) -> None:
        self.hint_lbl.configure(text=status_msg)
        if self.qr_window and self.qr_window.winfo_exists():
            self.qr_window.destroy()

        win = tk.Toplevel(self.root)
        win.title("CoWork OS — Scan QR Code")
        win.configure(bg=BG_MAIN)
        win.attributes("-topmost", True)
        win.resizable(False, False)
        if os.path.isfile(ICON_ICO_PATH):
            try:
                win.iconbitmap(ICON_ICO_PATH)
            except Exception:
                pass

        img = Image.open(png_path)
        self.qr_photo = ImageTk.PhotoImage(img)
        tk.Label(win, text="Scan to open CoWork OS", fg=TEXT_PRIMARY, bg=BG_MAIN, font=("Segoe UI Semibold", 11)).pack(
            padx=16, pady=(14, 8)
        )
        tk.Label(win, image=self.qr_photo, bg="#ffffff", padx=6, pady=6).pack(padx=16)
        tk.Label(
            win,
            text=target_url,
            fg=ACCENT_BLUE,
            bg=BG_MAIN,
            font=("Consolas", 8),
            wraplength=260,
            justify="center",
        ).pack(padx=16, pady=(8, 4))
        tk.Label(
            win,
            text="Note: Phone access requires a Public HTTPS address in Settings → Web Access.",
            fg=TEXT_MUTED,
            bg=BG_MAIN,
            font=("Segoe UI", 8),
            wraplength=260,
            justify="center",
        ).pack(padx=16, pady=(0, 12))
        self.qr_window = win

    def _restart_stack(self) -> None:
        self.hint_lbl.configure(text="Checking main branch & restarting CoWork OS...")
        if not os.path.isfile(STANDALONE_PS1):
            self.hint_lbl.configure(text="Standalone script not found.")
            return
        try:
            subprocess.Popen(
                [
                    "powershell.exe",
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                    STANDALONE_PS1,
                    "-Restart",
                    "-NoWidget",
                ],
                cwd=PROJECT_ROOT,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
        except Exception as exc:
            self.hint_lbl.configure(text=f"Restart error: {exc}")

    def _setup_tray_ipc(self) -> None:
        if not self.server_sock:
            return

        def listener() -> None:
            while self.running:
                try:
                    conn, _ = self.server_sock.accept()
                    conn.close()
                    self.root.after(0, self._bring_to_front)
                except Exception:
                    break

        threading.Thread(target=listener, daemon=True).start()

    def _bring_to_front(self) -> None:
        self.root.deiconify()
        self.root.lift()
        self.root.attributes("-topmost", True)
        if not self.is_pinned:
            self.root.after(200, lambda: self.root.attributes("-topmost", False))

    def _quit(self) -> None:
        self.running = False
        self._save_position()
        try:
            if self.server_sock:
                self.server_sock.close()
        except Exception:
            pass
        self.root.destroy()

    def run(self) -> None:
        self.root.mainloop()


def main() -> None:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.bind(("127.0.0.1", LOCK_PORT))
        sock.listen(1)
    except OSError:
        # Already running: signal existing widget to come to front
        try:
            c = socket.create_connection(("127.0.0.1", LOCK_PORT), timeout=1.0)
            c.close()
        except Exception:
            pass
        sys.exit(0)

    widget = CoWorkWidget(server_sock=sock)
    widget.run()


if __name__ == "__main__":
    main()
