#!/usr/bin/env python3
"""Read-only media sidecar. No trading methods, tokens to Telegram or desktop capture."""
import json, math, os, subprocess, threading, time, uuid, wave, urllib.request, urllib.error
from pathlib import Path

VERSION = "1.0"
MAX_FRAMES = 60
MAX_BYTES = 15 * 1024 * 1024
PALETTE = {"bg": "#11181c", "panel": "#1d282e", "text": "#edf2f4", "muted": "#99aab2", "grid": "#304047", "up": "#39d6a1", "down": "#ef7181", "gold": "#efcd73", "target": "#68b9ef"}

def read_json(path, default):
    try: return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError): return default

def write_json(path, value):
    tmp = path.with_suffix(".tmp"); tmp.write_text(json.dumps(value), encoding="utf-8"); os.replace(tmp, path)

def closed_bars(frames, timeframe, now):
    duration = {"m1": 60, "m5": 300, "m15": 900, "h1": 3600}[timeframe]
    return [b for b in frames.get(timeframe, []) if isinstance(b, list) and len(b) >= 5 and all(isinstance(x, (int, float)) and math.isfinite(x) for x in b[:5]) and b[0] + duration <= now][-70:]

def chart_image(bars, context, symbol, event, source="BROKER CANDLES", base=None):
    from PIL import Image, ImageDraw, ImageFont
    font_path = "C:/Windows/Fonts/segoeui.ttf" if os.name == "nt" else "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
    def font(size):
        try: return ImageFont.truetype(font_path, size)
        except OSError: return ImageFont.load_default()
    im = Image.new("RGB", (1280, 900), PALETTE["bg"]); d = ImageDraw.Draw(im)
    d.text((32, 20), "MT5 X DIAB", font=font(28), fill=PALETTE["text"])
    d.text((32, 64), f"{symbol}  /  {context.get('strategy', 'LIVE')}  /  {event.upper()}", font=font(19), fill=PALETTE["gold"])
    d.text((820, 30), time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime()), font=font(17), fill=PALETTE["muted"])
    if base is not None:
        original = Image.open(base).convert("RGB"); original.thumbnail((1216, 565))
        im.paste(original, (32, 115))
    else:
        if len(bars) < 3: raise ValueError("شموع الوسيط غير كافية للصورة")
        values = [x for b in bars for x in b[2:4]]
        for key in ("entry", "sl", "tp"):
            value = context.get(key)
            if isinstance(value, (int, float)) and value > 0: values.append(value)
        low, high = min(values), max(values); pad = max((high-low)*.1, .001); low -= pad; high += pad
        y = lambda px: 650 - (px-low)/(high-low)*510
        step = 1100/len(bars)
        for n in range(6):
            px = low + (high-low)*n/5; yy = y(px)
            d.line((45, yy, 1140, yy), fill=PALETTE["grid"])
            d.text((1150, yy-10), f"{px:.3f}", font=font(15), fill=PALETTE["muted"])
        # Candle-only FVG candidates; never claim these are the strategy's traded zone.
        for i in range(max(2, len(bars)-12), len(bars)):
            a, b = bars[i-2], bars[i]
            gap = (a[2], b[3]) if b[3] > a[2] else (b[2], a[3]) if b[2] < a[3] else None
            if gap:
                d.rectangle((45+(i-2)*step, y(gap[1]), 1140, y(gap[0])), outline=PALETTE["grid"])
        for i, b in enumerate(bars):
            x = 45+(i+.5)*step; col = PALETTE["up"] if b[4] >= b[1] else PALETTE["down"]
            d.line((x, y(b[2]), x, y(b[3])), fill=col, width=1)
            d.rectangle((x-max(2,step*.28), min(y(b[1]), y(b[4])), x+max(2,step*.28), max(y(b[1]), y(b[4]))), fill=col)
        leg = bars[-12:]; lo = min(b[3] for b in leg); hi = max(b[2] for b in leg)
        for i, ratio in enumerate((.382, .5, .618, .786)):
            level = hi-(hi-lo)*ratio if context.get("side") != "SELL" else lo+(hi-lo)*ratio
            d.line((850, y(level), 1135, y(level)), fill=PALETTE["muted"])
            d.text((810+i*100, 104), f"Fib {ratio:.3f}", font=font(13), fill=PALETTE["muted"])
        for key, role in (("entry", "gold"), ("sl", "down"), ("tp", "target")):
            px = context.get(key)
            if isinstance(px, (int, float)) and px > 0:
                d.line((45, y(px), 1140, y(px)), fill=PALETTE[role], width=2)
                d.text((55, y(px)-22), f"{key.upper()} {px:.3f}", font=font(16), fill=PALETTE[role])
    d.rectangle((0, 700, 1280, 900), fill=PALETTE["panel"])
    d.text((32, 718), f"{source}  |  CLOSED BARS  |  FIB / FVG: VISUAL GUIDES ONLY", font=font(15), fill=PALETTE["muted"])
    d.text((32, 755), f"TICKET {context.get('ticket', '-')}     {context.get('side', '-')}     LOT {context.get('lot', '-')}", font=font(23), fill=PALETTE["text"])
    d.text((32, 797), f"ENTRY {context.get('entry', '-')}     SL {context.get('sl', '-')}     TP {context.get('tp', '-')}", font=font(19), fill=PALETTE["text"])
    if event not in ("snapshot", "entry"):
        pnl = float(context.get("profit", 0)); d.text((32, 840), f"BROKER DEAL NET {pnl:+.2f} USD  |  NOT FLOATING PROFIT", font=font(20), fill=PALETTE["up"] if pnl >= 0 else PALETTE["down"])
    else: d.text((32, 840), "READ-ONLY TRADE RECEIPT  /  NO CHANGES TO ORDERS", font=font(17), fill=PALETTE["muted"])
    return im

def sound_file(path, event):
    rate = 22050
    frequencies = (523, 659, 784) if event in ("tp", "partial") else (440, 554) if event == "entry" else (392, 330)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
        for freq in frequencies:
            samples = bytearray()
            for n in range(int(rate*.2)):
                envelope = math.sin(math.pi*n/(rate*.2))
                value = int(6500*envelope*math.sin(2*math.pi*freq*n/rate))
                samples.extend(value.to_bytes(2, "little", signed=True))
            w.writeframes(samples)

def video_file(frames, output, audio=None):
    import imageio_ffmpeg
    cmd = [imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-threads", "1", "-framerate", str(max(1, len(frames)/5)), "-i", str(output.parent / "frame_%03d.png")]
    if audio: cmd += ["-i", str(audio)]
    cmd += ["-c:v", "libx264", "-threads", "1", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-vf", "scale=960:674", "-t", "5", "-movflags", "+faststart"]
    if audio: cmd += ["-c:a", "aac", "-af", "apad"]
    cmd += [str(output)]
    r = subprocess.run(cmd, capture_output=True, timeout=45)
    if r.returncode or not output.exists(): raise RuntimeError("تعذّر تجهيز فيديو الصفقة")
    if output.stat().st_size > MAX_BYTES: raise ValueError("الفيديو تجاوز الحد المسموح")

def upload_job(api_base, key, job_id, chart, video=None):
    boundary = "media" + uuid.uuid4().hex; body = bytearray()
    def field(name, value):
        body.extend(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode())
    field("id", job_id)
    for name, path, mime in (("chart", chart, "image/png"), ("video", video, "video/mp4")):
        if path is None: continue
        data = path.read_bytes()
        if len(data) > MAX_BYTES: raise ValueError("حجم الوسائط كبير")
        body.extend(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"{path.name}\"\r\nContent-Type: {mime}\r\n\r\n".encode()); body.extend(data); body.extend(b"\r\n")
    body.extend(f"--{boundary}--\r\n".encode())
    req = urllib.request.Request(api_base + "/media", data=bytes(body), headers={"Authorization": "Bearer " + key, "Content-Type": "multipart/form-data; boundary=" + boundary})
    try:
        with urllib.request.urlopen(req, timeout=60) as r: return r.status
    except urllib.error.HTTPError as e: return e.code

def ea_picture(files, job, context, folder):
    request_id = str(uuid.uuid4()); symbol = {"XAUUSD": "XAUUSD.INZO", "XAGUSD": "XAGUSD.INZO"}[job["symbol"]]
    target = files / ("media_shot_" + request_id + ".png")
    req = files / ("media_req_" + request_id + ".txt")
    lines = ["id=" + request_id, "symbol=" + symbol, "strategy=" + str(context.get("strategy", "scalp"))]
    for k in ("entry", "sl", "tp"): lines.append(k + "=" + str(context.get(k) or 0))
    tmp = req.with_suffix(".tmp"); tmp.write_text("\n".join(lines) + "\n"); os.replace(tmp, req)
    end = time.monotonic() + 8
    while time.monotonic() < end:
        if target.exists() and target.stat().st_size > 100:
            dest = folder / "mt5.png"; dest.write_bytes(target.read_bytes()); target.unlink(missing_ok=True); req.unlink(missing_ok=True); return dest
        time.sleep(.2)
    req.unlink(missing_ok=True); return None

def process_job(job, settings, files, root, api_base, key):
    import shutil
    job_id = str(uuid.UUID(job["id"])); folder = root / job_id; folder.mkdir(exist_ok=True)
    context = dict(job.get("context", {})); context["ticket"] = job.get("ticket", "-")
    frame_key = {"swing": "h1", "scalp": "m5", "momentum": "m15"}.get(context.get("strategy"), "m5")
    frames = read_json(files / "candles.json", {}).get(job["symbol"], {})
    now = time.time(); age = now - float(frames.get("candles_at", 0))/1000
    if not 0 <= age <= 180: raise ValueError("شموع الوسيط قديمة — ما انبعتت صورة مضللة")
    bars = closed_bars(frames, frame_key, now)
    original = ea_picture(files, job, context, folder) if (files / "media_capable.txt").exists() else None
    image = chart_image(bars, context, job["symbol"], job["event"], "MT5 CHART CAPTURE" if original else "RENDERED BROKER CANDLES", original)
    chart = folder / "chart.png"; image.save(chart)
    if chart.stat().st_size > 2*1024*1024: raise ValueError("الصورة تجاوزت حد الحجم")
    video = None; note = "تم إرسال صورة الشارت وبطاقة الصفقة"
    if settings.get("video_enabled") and job["event"] != "snapshot":
        try:
            ticket_dir = root / ("ticket_" + str(int(job["ticket"]))); ticket_dir.mkdir(exist_ok=True)
            history = sorted(ticket_dir.glob("*.png"))[-MAX_FRAMES:]
            # Real collected frames, not invented ticks or synthetic price interpolation.
            if not history:
                for i, n in enumerate(range(max(3, len(bars)-5), len(bars)+1)):
                    chart_image(bars[:n], context, job["symbol"], job["event"], "PRE-ENTRY BROKER BAR REPLAY").save(folder / f"frame_{i:03d}.png")
                history = sorted(folder.glob("frame_*.png"))
            history = history + [chart]
            if len(history) < 5: history = history + [chart]*(5-len(history))
            for i, source in enumerate(history):
                dest = folder / f"frame_{i:03d}.png"
                if source != dest: shutil.copy2(source, dest)
            sound = folder / "sound.wav" if settings.get("audio_enabled") else None
            if sound: sound_file(sound, job["event"])
            video = folder / "trade.mp4"; video_file(history, video, sound)
            note = "تم إرسال صورة وبطاقة وفيديو ضمن مجموعة واحدة" + (" مع صوت" if sound else "")
        except Exception:
            video = None; note += "؛ الفيديو تعذّر تجهيزه"
    status = upload_job(api_base, key, job_id, chart, video)
    if status != 200: raise RuntimeError(f"إرسال الوسائط غير مؤكد ({status}) — لا إعادة تلقائية لمنع التكرار")
    if job["event"] in ("close", "tp") and job.get("ticket"):
        shutil.rmtree(root / ("ticket_" + str(int(job["ticket"]))), ignore_errors=True)
    return note

def capture_open(files, root, known):
    # Only tickets previously accepted by the cloud are eligible for a replay.
    snap = read_json(files / "snapshot.json", {}); candles = read_json(files / "candles.json", {})
    for p in snap.get("positions", []):
        ticket = str(p.get("ticket")); meta = known.get(ticket)
        if not meta: continue
        folder = root / ("ticket_" + str(int(ticket))); folder.mkdir(exist_ok=True)
        existing = sorted(folder.glob("*.png"))
        if existing and time.time()-existing[-1].stat().st_mtime < 60: continue
        f = candles.get(meta["symbol"], {})
        if not 0 <= time.time()-float(f.get("candles_at", 0))/1000 <= 180: continue
        tf = {"swing": "h1", "scalp": "m5", "momentum": "m15"}.get(meta.get("strategy"), "m5")
        context = {**meta, "entry": p.get("price_open"), "sl": p.get("sl"), "tp": p.get("tp"), "ticket": ticket, "lot": p.get("volume")}
        try: chart_image(closed_bars(f, tf, time.time()), context, meta["symbol"], "tracking").save(folder / f"{int(time.time())}.png")
        except Exception: continue
        for old in existing[:-MAX_FRAMES+1]: old.unlink(missing_ok=True)

def main():
    import relay_simple as relay
    relay.KEY = relay.load_key()
    # Single read-only process per VPS, independent of relay's execution loop.
    if os.name == "nt":
        import ctypes
        ctypes.windll.kernel32.CreateMutexW(None, False, "Local\\MT5XDIABMedia")
        if ctypes.windll.kernel32.GetLastError() == 183: return
    root = relay.HOME / "media"; root.mkdir(exist_ok=True)
    known_file = root / "known.json"; known = read_json(known_file, {})
    settings = {}; outbox = read_json(root / "completions.json", {})
    def heartbeat():
        while True:
            try:
                import PIL, imageio_ffmpeg
                capable = relay.ea_alive() and (relay.FILES / "media_capable.txt").exists()
                relay.api("POST", "/media", {"op": "heartbeat", "capabilities": {"renderer": True, "video": Path(imageio_ffmpeg.get_ffmpeg_exe()).exists(), "ea_capture": capable, "version": VERSION}})
            except Exception: pass
            time.sleep(15)
    threading.Thread(target=heartbeat, daemon=True).start()
    while True:
        try:
            # Persistent broker event files survive restarts. Never upload arbitrary files.
            for f in sorted(relay.FILES.glob("media_event_*.json"))[:10]:
                event = read_json(f, {})
                if not event: continue
                status, _ = relay.api("POST", "/media", {"op": "event", **event})
                if status == 200:
                    f.unlink(missing_ok=True)
                elif status in (400, 410) or time.time()-f.stat().st_mtime > 1800: f.unlink(missing_ok=True)
            for jid, body in list(outbox.items()):
                status, _ = relay.api("POST", "/media", body)
                if status in (200, 409, 410): outbox.pop(jid); write_json(root / "completions.json", outbox)
            status, data = relay.api("GET", "/media")
            if status == 200:
                settings = data.get("settings", {})
                for job in data.get("jobs", []):
                    if job.get("ticket"):
                        known[str(job["ticket"])] = {**job.get("context", {}), "symbol": job["symbol"]}
                    try: note = process_job(job, settings, relay.FILES, root, relay.BASE, relay.KEY); success = True
                    except Exception as e: note = str(e)[:500]; success = False
                    outbox[job["id"]] = {"op": "complete", "id": job["id"], "success": success, "output": note}
                    write_json(root / "completions.json", outbox)
                    if job["event"] in ("close", "tp"): known.pop(str(job.get("ticket")), None)
            write_json(known_file, known)
            if settings.get("enabled") and settings.get("video_enabled"): capture_open(relay.FILES, root, known)
            # Disk bounds: retain only recent job folders, plus bounded active ticket frames.
            import shutil
            for folder in root.iterdir():
                if folder.is_dir() and time.time()-folder.stat().st_mtime > 86400: shutil.rmtree(folder, ignore_errors=True)
        except Exception as e: relay.log.warning("media worker: %s", str(e)[:200])
        time.sleep(5)

if __name__ == "__main__": main()