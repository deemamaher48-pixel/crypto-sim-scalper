#!/usr/bin/env python3
"""Minimal MT5 relay: cloud /pending -> EA file -> cloud /result. No ledger, no halt."""
import http.client, urllib.parse
import ast, ctypes, json, os, socket, subprocess, sys, threading, time, urllib.request, urllib.error, logging, shutil
from datetime import datetime
from pathlib import Path

BASE = "https://mt-5-x-diab.deema-maher48.workers.dev/api/public/mt5"
if os.name == "nt":  # native Windows VPS
    HOME = Path(os.environ.get("USERPROFILE", "C:/")) / "mt5_bridge"
    FILES = Path(os.environ["APPDATA"]) / "MetaQuotes" / "Terminal" / "Common" / "Files"
else:
    HOME = Path("/home/mt5/bridge")
    FILES = Path("/home/mt5/.wine/drive_c/users/mt5/AppData/Roaming/MetaQuotes/Terminal/Common/Files")
for _d in ("logs", "state"): (HOME / _d).mkdir(parents=True, exist_ok=True)
DONE = HOME / "state" / "simple_done.json"
PENDING_RESULTS = HOME / "state" / "simple_results.json"
DRY = "--dry-run" in sys.argv
# Canonical names only; the EA resolves the broker's real symbol (with or without a suffix such as .INZO).
SYMBOLS = {"XAUUSD": "XAUUSD", "GOLD": "XAUUSD", "XAUUSD.INZO": "XAUUSD",
           "XAGUSD": "XAGUSD", "XAGUSD.INZO": "XAGUSD"}
ACTIONS = {"BUY", "SELL", "CLOSE", "CLOSE_PARTIAL", "BREAKEVEN", "SET_TP"}

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s",
                    handlers=[logging.FileHandler(HOME / "logs" / "relay-simple.log"), logging.StreamHandler()])
log = logging.getLogger("relay")

# Force IPv4 (IPv6 route on this VPS is broken).
_gai = socket.getaddrinfo
socket.getaddrinfo = lambda h, p, f=0, *a, **k: _gai(h, p, socket.AF_INET, *a, **k)

def load_key():
    env = {}
    for line in (HOME / ".env").read_text().splitlines():
        if "=" in line and not line.strip().startswith("#"):
            k, v = line.split("=", 1); env[k.strip()] = v.strip().strip('"').strip("'")
    for name in ("BRIDGE_API_KEY", "MT5_BRIDGE_API_KEY", "CLOUD_BRIDGE_KEY", "API_KEY"):
        if env.get(name): return env[name]
    for k, v in env.items():
        if "KEY" in k and v: return v
    sys.exit("no bridge key in .env")

def update_result(task_id, success, output):
    results = jload(PENDING_RESULTS, {})
    results["vps:" + task_id] = {"task_id": task_id, "success": success, "output": output}
    jsave(PENDING_RESULTS, results)


def supervise_update(parent_pid, task_id):
    """Runs from the old script in a separate process; it can restore that script."""
    target = Path(__file__).resolve()
    staged = target.with_suffix(".new.py")
    backup = target.with_suffix(".py.bak")
    ready = HOME / "state" / ("update_" + task_id + ".ready")
    # Wait for the old relay to exit before touching files or starting another relay.
    kernel = ctypes.windll.kernel32
    kernel.OpenProcess.restype = ctypes.c_void_p
    kernel.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
    kernel.CloseHandle.argtypes = [ctypes.c_void_p]
    handle = kernel.OpenProcess(0x00100000, False, int(parent_pid))
    if handle:
        try:
            if kernel.WaitForSingleObject(handle, 30000) != 0:
                return  # Parent still alive: do not create a duplicate relay.
        finally:
            kernel.CloseHandle(handle)
    child = None
    replaced = False
    try:
        shutil.copy2(target, backup)
        os.replace(staged, target)
        replaced = True
        child = subprocess.Popen([sys.executable, str(target), "--update-ready", task_id],
                                 cwd=str(target.parent), creationflags=0x00000008)
        end = time.monotonic() + 45
        while time.monotonic() < end and child.poll() is None:
            if ready.exists():
                ready.unlink(missing_ok=True)
                return
            time.sleep(0.5)
        raise RuntimeError("النسخة الجديدة ما رجعت تبعت بيانات")
    except Exception as e:
        if child is not None and child.poll() is None:
            child.terminate()
            child.wait(timeout=15)
        if replaced:
            shutil.copy2(backup, target)
        update_result(task_id, False, "رجّعت النسخة السابقة: " + str(e)[:300])
        subprocess.Popen([sys.executable, str(target)], cwd=str(target.parent), creationflags=0x00000008)


KEY = None  # Helper mode must not start trading or load credentials.

_api_lock = threading.Lock()
_api_connection = None

def api(method, path, body=None):
    """Reuse TLS; serialize request/read pairs across the maintenance thread."""
    global _api_connection
    data = json.dumps(body).encode() if body is not None else None
    url = urllib.parse.urlsplit(BASE)
    headers = {"Authorization": "Bearer " + KEY, "Content-Type": "application/json",
               "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36"}
    with _api_lock:
        for attempt in range(2):
            try:
                if _api_connection is None:
                    _api_connection = http.client.HTTPSConnection(url.hostname, url.port, timeout=10)
                _api_connection.request(method, url.path + path, body=data, headers=headers)
                response = _api_connection.getresponse()
                raw = response.read()  # fully drain before another thread reuses it
                status = response.status
                if response.will_close:
                    _api_connection.close(); _api_connection = None
                if status >= 400: return status, {}
                try: return status, json.loads(raw or b"{}")
                except ValueError: return status, {}
            except (OSError, http.client.HTTPException):
                if _api_connection is not None:
                    _api_connection.close(); _api_connection = None
                if attempt: return 0, {}
    return 0, {}

def jload(p, d):
    try: return json.loads(p.read_text())
    except Exception: return d

def jsave(p, v):
    tmp = p.with_suffix(".tmp"); tmp.write_text(json.dumps(v)); os.replace(tmp, p)

def iso(s): return datetime.fromisoformat(s.replace("Z", "+00:00"))

MAX_LOT = 1.50  # transport ceiling; EA and cloud enforce instrument-specific risk
SNAPSHOT = FILES / "snapshot.json"
CANDLES = FILES / "candles.json"
STALE_SEC = 90  # only a real freeze (90s+) counts as disconnected
ACTIVE_STATUS_SEC = 4.0
IDLE_STATUS_SEC = 12.0
WEEKEND_STATUS_SEC = 30.0
CRON_BURST_POLL_SEC = 1.0
ACTIVE_POLL_SEC = 2.0
IDLE_POLL_SEC = 3.5
WEEKEND_POLL_SEC = 15.0
ACTIVE_HOLD_SEC = 60

def market_weekend(now=None):
    t = time.time() if now is None else now
    wd = (int(t // 86400) + 3) % 7; hr = (t % 86400) / 3600
    return wd == 5 or (wd == 6 and hr < 21.5) or (wd == 4 and hr >= 21.5)

def cadence(has_pos=False, active_until=0.0):
    t = time.time()
    if market_weekend(t): return WEEKEND_STATUS_SEC, WEEKEND_POLL_SEC
    active = has_pos or time.monotonic() < active_until
    status = ACTIVE_STATUS_SEC if active else IDLE_STATUS_SEC
    poll = CRON_BURST_POLL_SEC if 2 <= int(t % 60) <= 14 else ACTIVE_POLL_SEC if active else IDLE_POLL_SEC
    return status, poll

def snapshot_mtime():
    def stamp(path):
        try: return path.stat().st_mtime_ns
        except OSError: return 0
    return stamp(SNAPSHOT), stamp(CANDLES)

def status_due(now, last_snap, last_snap_mtime, status_every):
    return now - last_snap >= status_every and (snapshot_mtime() != last_snap_mtime or now - last_snap >= 15)

def parse_res_file(res_path, cid, delete=True):
    kv = dict(l.split("=", 1) for l in res_path.read_text(errors="ignore").splitlines() if "=" in l)
    out = {"command_id": cid, "success": kv.get("success") == "1"}
    if kv.get("ticket", "0").isdigit() and int(kv.get("ticket", "0")) > 0: out["ticket"] = int(kv["ticket"])
    try:
        if float(kv.get("price", 0)) > 0: out["price"] = float(kv["price"])
    except ValueError: pass
    if kv.get("error"): out["error"] = kv["error"][:500]
    if delete: res_path.unlink(missing_ok=True)
    return out

def reap_late_results(outbox, retry_at):
    """Recover acknowledgments only; never resend an EA command."""
    recovered = False
    for res in FILES.glob("res_*.txt"):
        cid = res.name[4:-4]
        try:
            result = parse_res_file(res, cid, delete=False)
            # A cached confirmed success cannot be overwritten by a stale failure.
            if not outbox.get(cid, {}).get("success") or result.get("success"):
                outbox[cid] = result
            jsave(PENDING_RESULTS, outbox)  # durable before deleting the broker reply
            res.unlink(missing_ok=True); retry_at.pop(cid, None)
            log.info("late_res_recovered %s", cid); recovered = True
        except (OSError, ValueError) as e: log.warning("late result %s: %s", cid, e)
    return recovered

def ea_alive():
    try: return time.time() - SNAPSHOT.stat().st_mtime < STALE_SEC
    except OSError: return False

def check(c):
    if c.get("action") not in ACTIONS: return "bad_action"
    if c.get("symbol") not in SYMBOLS: return "bad_symbol"
    if c["action"] in ("BUY", "SELL"):
        if SYMBOLS[c["symbol"]] == "XAGUSD" and c.get("lot") not in (0.01, 0.02): return "silver_lot_0.01_0.02"
        if not c.get("lot") or c["lot"] <= 0 or c["lot"] > MAX_LOT: return "lot_over_max"
        if not c.get("sl") or c["sl"] <= 0: return "sl_required"
    # CLOSE/BREAKEVEN with ticket 0 = all positions on the symbol (EA handles it).
    if c["action"] in ("CLOSE_PARTIAL", "SET_TP") and not c.get("ticket"): return "ticket_required"
    if c["action"] == "SET_TP" and not (c.get("tp") or 0) > 0: return "tp_required"
    return None

def run_ea(c):
    cid = c["command_id"]
    lines = [f"id={cid}", f"action={c['action']}", f"symbol={SYMBOLS[c['symbol']]}",
             f"lot={c.get('lot') or 0}", f"sl={c.get('sl') or 0}", f"tp={c.get('tp') or 0}",
             f"planned_entry={c.get('planned_entry') or 0}", f"sl_pts={c.get('sl_pts') or 0}", f"tp_pts={c.get('tp_pts') or 0}",
             f"ticket={c.get('ticket') or 0}", f"comment={(c.get('comment') or '')[:25]}"]
    cmd, res = FILES / f"cmd_{cid}.txt", FILES / f"res_{cid}.txt"
    tmp = FILES / f"tmp_{cid}.txt"; tmp.write_text("\n".join(lines) + "\n"); os.replace(tmp, cmd)
    for index in range(370):  # 40 x 50ms + 330 x 100ms = 35 seconds
        time.sleep(0.05 if index < 40 else 0.1)
        if res.exists(): return parse_res_file(res, cid)
    if cmd.exists():  # EA never picked it up -> safe, nothing executed
        cmd.unlink(missing_ok=True); return {"command_id": cid, "success": False, "error": "ea_not_running"}
    return {"command_id": cid, "success": False, "error": "ea_timeout_check_mt5"}

# ---------- VPS maintenance (whitelisted tasks only, never arbitrary shell) ----------
SITE = BASE.split("/api/")[0]
VPS_TASKS = {"HEALTH", "LOGS", "RESTART_MT5"}
REMOTE_UPDATE_DISABLED = {"UPDATE_EA", "UPDATE_RELAY", "MEDIA_SETUP"}
TERMINAL_STATE = HOME / "state" / "terminal_path.txt"
STARTED = time.time()
_vps_lock = threading.Lock()
_update_request = None
_bot_tickets = set()
_media_process = None

def start_media_worker():
    """Optional, lower-priority child; never runs in the trade/status thread."""
    global _media_process
    source = Path(__file__).resolve().with_name("media_worker.py")
    if not source.exists() or (_media_process is not None and _media_process.poll() is None): return
    # Dependencies are installed by an explicit owner task, never during trading startup.
    import importlib.util
    if importlib.util.find_spec("PIL") is None or importlib.util.find_spec("imageio_ffmpeg") is None: return
    _media_process = subprocess.Popen([sys.executable, str(source)], cwd=str(source.parent),
        creationflags=(0x00004000 | 0x08000000) if os.name == "nt" else 0)

def task_media_setup():
    """Only fixed media dependencies/asset. No restart, chart capture or trade command."""
    target = Path(__file__).resolve().with_name("media_worker.py")
    req = urllib.request.Request(SITE + "/mt5/media_worker.py?v=" + str(time.time_ns()), headers={
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Accept": "application/octet-stream"})
    with urllib.request.urlopen(req, timeout=20) as r: source = r.read(300_001)
    if not 2000 < len(source) <= 300_000: raise ValueError("ملف الوسائط غير صالح")
    tree = ast.parse(source.decode("utf-8"))
    functions = {n.name for n in tree.body if isinstance(n, ast.FunctionDef)}
    if not {"main", "process_job", "chart_image", "upload_job"} <= functions: raise ValueError("مو ملف وسائط صالح")
    staged = target.with_suffix(".new.py"); staged.write_bytes(source)
    result = subprocess.run([sys.executable, "-m", "pip", "install", "--only-binary=:all:", "--disable-pip-version-check",
        "Pillow>=12.0,<13", "imageio-ffmpeg>=0.6,<0.7"], capture_output=True, timeout=300)
    if result.returncode: staged.unlink(missing_ok=True); return False, "تعذّر تجهيز مكتبات الوسائط؛ التداول ما تغيّر"
    if target.exists(): shutil.copy2(target, target.with_suffix(".py.bak"))
    os.replace(staged, target)
    # A currently running sidecar finishes independently; no MT5/relay termination.
    start_media_worker()
    return True, "تجهّزت مكتبات الصور والفيديو؛ راقبي جاهزيتها بمركز الوسائط. MT5 ما انعاد تشغيله"


def task_update_relay():
    target = Path(__file__).resolve()
    req = urllib.request.Request(SITE + "/mt5/relay_simple.py?v=" + str(time.time_ns()), headers={
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        "Accept": "application/octet-stream"})
    with urllib.request.urlopen(req, timeout=20) as r:
        source = r.read(300_001)
    if not 2000 < len(source) <= 300_000:
        raise ValueError("حجم ملف التحديث غير صالح — النسخة الحالية ما تغيّرت")
    tree = ast.parse(source.decode("utf-8"))
    functions = {n.name for n in tree.body if isinstance(n, ast.FunctionDef)}
    if not {"main", "api", "run_ea", "supervise_update", "task_update_relay"} <= functions:
        raise ValueError("مو ملف ريلي صالح — النسخة الحالية ما تغيّرت")
    staged = target.with_suffix(".new.py")
    staged.write_bytes(source)
    return True, "تم فحص التحديث؛ بانتظار إعادة التشغيل والتحقق من الاتصال"


def maintenance_safe():
    snap = jload(SNAPSHOT, {})
    return ea_alive() and isinstance(snap, dict) and snap.get("connected") is not False and not any(
        int(p.get("ticket", 0)) in _bot_tickets or str(p.get("comment", "")).lower().startswith(("brain", "auto"))
        for p in snap.get("positions", [])) and not any(FILES.glob("cmd_*.txt"))

def ps(cmd, timeout=40):
    cmd = "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; " + cmd  # Arabic text survives the pipe
    r = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", cmd], capture_output=True,
                       text=True, encoding="utf-8", errors="replace", timeout=timeout)
    return (r.stdout or "").strip()

def terminal_path():
    try:
        p = ps("(Get-Process terminal64 -ErrorAction SilentlyContinue | Select-Object -First 1).Path", 15)
        if p and Path(p).exists(): TERMINAL_STATE.write_text(p); return Path(p)
    except Exception: pass
    for c in [TERMINAL_STATE.read_text().strip() if TERMINAL_STATE.exists() else "", os.environ.get("MT5_TERMINAL", ""), "C:/Program Files/MetaTrader 5/terminal64.exe"]:
        if c and Path(c).exists(): return Path(c)
    return None

def data_dir():
    root = Path(os.environ.get("APPDATA", "")) / "MetaQuotes" / "Terminal"
    best = None
    for d in root.glob("*/MQL5"):
        if (d / "Experts").exists():
            score = 2 if any((d / "Experts").rglob("SimpleBridge.mq5")) else 1
            if not best or score > best[0]: best = (score, d)
    return best[1] if best else None

def wait_alive(sec):
    end = time.time() + sec
    while time.time() < end:
        if ea_alive(): return True
        time.sleep(3)
    return False

def restart_mt5():
    exe = terminal_path()
    if not exe: return False, "ما لقيت terminal64.exe"
    subprocess.run(["taskkill", "/IM", "terminal64.exe"], capture_output=True)
    for _ in range(20):
        if "terminal64" not in ps("Get-Process terminal64 -ErrorAction SilentlyContinue | Select -Expand Name", 10): break
        time.sleep(1)
    else:
        subprocess.run(["taskkill", "/F", "/IM", "terminal64.exe"], capture_output=True); time.sleep(3)
    time.sleep(5)  # let the snapshot go stale so the alive check is real
    subprocess.Popen([str(exe)], cwd=str(exe.parent), creationflags=0x00000008)  # DETACHED_PROCESS
    ok = wait_alive(150)
    return ok, ("MT5 رجع اشتغل والإكسبرت عم يبعت بيانات" if ok else "MT5 انفتح بس الإكسبرت ما رجع يبعت خلال 150 ث — افحصي الشارت")

def task_health():
    cpu = ps("[math]::Round((Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average)")
    mem = ps("$o=Get-CimInstance Win32_OperatingSystem; '{0:N1}/{1:N1} GB' -f (($o.TotalVisibleMemorySize-$o.FreePhysicalMemory)/1MB),($o.TotalVisibleMemorySize/1MB)")
    disk = ps("$d=Get-PSDrive C; '{0:N1}' -f ($d.Free/1GB)") + " GB فاضي"
    up = ps("$b=(Get-CimInstance Win32_OperatingSystem).LastBootUpTime; '{0:N1}' -f ((Get-Date)-$b).TotalHours") + " ساعة"
    try: age = int(time.time() - SNAPSHOT.stat().st_mtime)
    except OSError: age = -1
    lines = [f"🧮 المعالج: {cpu}%", f"🧠 الرام: {mem}", f"💽 القرص C: {disk}", f"⏱ تشغيل السيرفر: {up}",
             f"🔁 تشغيل الريلي: {(time.time() - STARTED) / 3600:.1f} ساعة", f"📡 الإكسبرت: {'🟢 حي' if ea_alive() else '🔴 واقف'} (آخر لقطة {age} ث)"]
    return True, "\n".join(lines)

def task_logs():
    d = data_dir()
    if not d: return False, "ما لقيت مجلد بيانات MT5"
    out = []
    for folder, label in ((d / "Logs", "الإكسبرت"), (d.parent / "logs", "المنصة")):
        files = sorted(folder.glob("*.log"), key=lambda f: f.stat().st_mtime) if folder.exists() else []
        if not files: continue
        raw = files[-1].read_bytes()
        txt = raw.decode("utf-16", errors="ignore") if raw[:2] in (b"\xff\xfe", b"\xfe\xff") else raw.decode("utf-8", errors="ignore")
        out.append(f"— {label} ({files[-1].name}) —"); out += [l[-180:] for l in txt.splitlines()[-12:]]
    return (True, "\n".join(out)) if out else (False, "ما في ملفات سجل")

def task_update_ea():
    d, exe = data_dir(), terminal_path()
    if not d or not exe: return False, "ما لقيت MT5 أو مجلد البيانات"
    editor = exe.parent / "metaeditor64.exe"
    if not editor.exists(): return False, "ما لقيت metaeditor64.exe"
    # Public asset hosting rejects Python's default user agent. Keep this download
    # separate from api(): the bridge bearer key must never go to the asset URL.
    req = urllib.request.Request(SITE + "/mt5/SimpleBridge.mq5", headers={
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        "Accept": "application/octet-stream"})
    with urllib.request.urlopen(req, timeout=20) as r: src = r.read()
    if len(src) < 2000 or b"OnTimer" not in src: return False, "الملف المنزّل مو سليم — ما غيّرت شي"
    found = list((d / "Experts").rglob("SimpleBridge.mq5"))
    target = found[0] if found else d / "Experts" / "SimpleBridge.mq5"
    backup = target.with_suffix(".mq5.bak")
    if target.exists(): shutil.copy2(target, backup)
    target.write_bytes(src)
    logf = HOME / "logs" / "compile.log"
    subprocess.run([str(editor), f"/compile:{target}", f"/log:{logf}"], capture_output=True, timeout=120)
    clog = logf.read_bytes().decode("utf-16", errors="ignore") if logf.exists() else ""
    if "0 errors" not in clog and "0 error" not in clog:
        if backup.exists(): shutil.copy2(backup, target)  # old .ex5 stays untouched on a failed compile
        return False, "فشل التجميع — رجّعت النسخة القديمة والبوت ما تأثر\n" + clog[-400:]
    ok, msg = restart_mt5()
    return ok, "✅ تجمّع الإكسبرت الجديد بنجاح\n" + msg

def run_task(t):
    if os.name != "nt": return False, "هالأمر بيشتغل على VPS ويندوز بس"
    try:
        return {"HEALTH": task_health, "LOGS": task_logs, "RESTART_MT5": restart_mt5, "UPDATE_EA": task_update_ea, "MEDIA_SETUP": task_media_setup}[t]()
    except Exception as e:
        return False, f"خطأ: {e}"[:500]

def vps_loop():
    global _update_request
    while True:
        try:
            st, data = api("GET", "/vps-tasks")
            for t in (data.get("tasks", []) if st == 200 else []):
                if t.get("task") in REMOTE_UPDATE_DISABLED:
                    api("POST", "/vps-result", {"task_id": t["task_id"], "success": False, "output": "التحديث عن بُعد معطّل"})
                    continue
                if t.get("task") not in VPS_TASKS: continue
                _bot_tickets.update(int(ticket) for ticket in t.get("bot_tickets", []))
                with _vps_lock:
                    log.info("vps task %s %s", t["task_id"], t["task"])
                    if t["task"] == "UPDATE_RELAY":
                        try:
                            if os.name != "nt" or not maintenance_safe():
                                raise RuntimeError("الصيانة مؤجلة: اتصال غير جاهز أو صفقة بوت أو أمر قيد التنفيذ")
                            ok, out = task_update_relay()
                            _update_request = t["task_id"]
                            while _update_request: time.sleep(1)
                            continue
                        except Exception as e:
                            ok, out = False, str(e)[:500]
                    else:
                        ok, out = run_task(t["task"])
                for _ in range(5):
                    s2, _ = api("POST", "/vps-result", {"task_id": t["task_id"], "success": bool(ok), "output": str(out)[:3400]})
                    if s2 in (200, 400): break
                    time.sleep(3)
        except Exception as e:
            log.warning("vps loop error: %s", e)
        time.sleep(120 if market_weekend() else 60)

def flush_outbox(outbox, retry_at, now):
    """Retry delivery only, never execution; each item waits at least five seconds."""
    for cid, body in list(outbox.items()):
        if now < retry_at.get(cid, float("-inf")): continue
        st, _ = api("POST", "/vps-result" if cid.startswith("vps:") else "/result", body)
        if st in (200, 400, 404):
            outbox.pop(cid); retry_at.pop(cid, None); jsave(PENDING_RESULTS, outbox)
            log.info("result %s -> %s", cid, st)
        else:
            retry_at[cid] = time.monotonic() + 5.0

def main():
    # One relay per VPS: a second copy would deliver every command twice.
    import os as _os, sys as _sys
    if _os.name == "nt" and "--apply-update" not in _sys.argv:
        import ctypes
        globals()["_relay_mutex"] = ctypes.windll.kernel32.CreateMutexW(None, False, "Local\\MT5XDIABRelay")
        if ctypes.windll.kernel32.GetLastError() == 183:
            log.error("another relay_simple is already running - exiting"); return
    FILES.mkdir(parents=True, exist_ok=True)
    done = set(jload(DONE, [])); outbox = jload(PENDING_RESULTS, {}); retry_at = {}
    log.info("relay_simple start dry_run=%s files=%s status_interval=%ss", DRY, FILES, ACTIVE_STATUS_SEC)
    if not DRY: threading.Thread(target=vps_loop, daemon=True).start()  # maintenance never blocks trading loop
    if not DRY:
        try: start_media_worker()
        except Exception as e: log.warning("media startup skipped: %s", str(e)[:200])
    last_snap = float("-inf"); last_snap_mtime = 0; last_candles = 0
    last_poll = float("-inf"); active_until = 0.0; has_pos = False

    ready_task = sys.argv[sys.argv.index("--update-ready") + 1] if "--update-ready" in sys.argv else None
    while True:
        try:
            if _update_request:
                if not maintenance_safe():
                    update_result(_update_request, False, "التحديث مؤجل — ظهرت صفقة بوت أو أمر تداول؛ النسخة الحالية ما تغيّرت")
                    outbox.update(jload(PENDING_RESULTS, {}))
                    globals()["_update_request"] = None
                else:
                    subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "--apply-update", str(os.getpid()), _update_request],
                                     cwd=str(Path(__file__).resolve().parent), creationflags=0x00000008)
                    return  # Supervisor waits for this process to exit.
            if reap_late_results(outbox, retry_at):
                last_snap = float("-inf"); last_snap_mtime = 0
            status_every, poll_every = cadence(has_pos, active_until)
            if status_due(time.monotonic(), last_snap, last_snap_mtime, status_every):  # live balance/positions; stale file = MT5 disconnected
                upload_mtime = snapshot_mtime()
                candle_mtime = last_candles
                snap = jload(SNAPSHOT, None) if SNAPSHOT.exists() else None
                if not ea_alive() or not isinstance(snap, dict):
                    snap = {**(snap if isinstance(snap, dict) else {}), "connected": False, "stale": True}
                else:  # broker candles (Inzo) only when the EA wrote a fresh set
                    try:
                        m = CANDLES.stat().st_mtime
                        if m != last_candles and time.time() - m < STALE_SEC:
                            cd = jload(CANDLES, None)
                            if isinstance(cd, dict): snap["candles"] = cd; candle_mtime = m
                    except OSError: pass
                bot_positions = [p for p in (snap.get("positions") or []) if "brain" in str(p.get("comment", "")).lower()]
                has_pos = bool(bot_positions)
                st, _ = api("POST", "/status", snap)
                if st != 200: log.warning("status HTTP %s", st)
                last_snap = time.monotonic()
                if st == 200:
                    last_snap_mtime = upload_mtime; last_candles = candle_mtime
                if ready_task and st == 200 and snap.get("connected") is not False:
                    update_result(ready_task, True, "الريلي تحدّث ورجع يبعت بيانات؛ MT5 ما انعاد تشغيله")
                    outbox.update(jload(PENDING_RESULTS, {}))
                    (HOME / "state" / ("update_" + ready_task + ".ready")).write_text("ready")
                    ready_task = None
            flush_outbox(outbox, retry_at, time.monotonic())
            if time.monotonic() - last_poll < poll_every:
                time.sleep(0.1); continue
            last_poll = time.monotonic()
            st, data = api("GET", "/pending")
            if st != 200: log.warning("pending HTTP %s", st); time.sleep(5); continue
            now = iso(data["server_time"])
            if data.get("commands"): active_until = time.monotonic() + ACTIVE_HOLD_SEC
            for c in data.get("commands", []):
                cid = c["command_id"]
                if cid in done: continue
                if data.get("emergency_stop") and c.get("action") in ("BUY", "SELL"): continue
                if iso(c["expires_at"]) <= now: continue
                err = check(c)
                if DRY:
                    log.info("DRY would send %s %s %s lot=%s sl=%s tp=%s err=%s", cid, c["action"], c["symbol"], c.get("lot"), c.get("sl"), c.get("tp"), err)
                    done.add(cid); continue
                done.add(cid); jsave(DONE, sorted(done))  # mark first: at-most-once
                result = {"command_id": cid, "success": False, "error": err} if err else run_ea(c)
                if result.get("ticket") and str(c.get("comment", "")).lower().startswith("brain"):
                    _bot_tickets.add(int(result["ticket"]))
                # Protective actions: retry twice if MT5 rejected (e.g. price moved during modify).
                tries = 0
                while not err and not result.get("success") and c["action"] in ("CLOSE", "BREAKEVEN") \
                        and result.get("error") not in ("no_positions", "position_not_found", "ea_not_running") and tries < 2:
                    tries += 1; time.sleep(0.3); result = run_ea(c)
                log.info("executed %s %s -> %s", cid, c["action"], result)
                outbox[cid] = result; jsave(PENDING_RESULTS, outbox)
                st, _ = api("POST", "/result", result)
                last_snap = float("-inf"); last_snap_mtime = 0
                if st in (200, 400, 404): outbox.pop(cid); jsave(PENDING_RESULTS, outbox)
                else: retry_at[cid] = time.monotonic() + 5.0
        except Exception as e:
            log.warning("loop error: %s", e)
        time.sleep(0.1)

if __name__ == "__main__":
    if "--apply-update" in sys.argv:
        i = sys.argv.index("--apply-update")
        supervise_update(sys.argv[i + 1], sys.argv[i + 2])
    else:
        KEY = load_key()
        main()
