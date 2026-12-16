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
    bold = "C:/Windows/Fonts/segoeuib.ttf" if os.name == "nt" else "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
    regular = "C:/Windows/Fonts/segoeui.ttf" if os.name == "nt" else "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
    def font(size, b=False):
        try: return ImageFont.truetype(bold if b else regular, size)
        except OSError: return ImageFont.load_default()
    W, H = 1600, 1000; CL, CR, CT, CB = 40, 1360, 140, 780
    im = Image.new("RGB", (W, H), PALETTE["bg"]); d = ImageDraw.Draw(im)
    side = context.get("side", "-"); closing = event not in ("snapshot", "entry", "tracking")
    pnl = float(context.get("profit") or 0)
    d.text((40, 24), "MT5 X DIAB", font=font(34, True), fill=PALETTE["text"])
    tag = {"entry": "ENTRY", "partial": "PARTIAL CLOSE", "tp": "TARGET HIT", "close": "CLOSED", "tracking": "LIVE", "snapshot": "SNAPSHOT"}.get(event, event.upper())
    d.text((40, 76), f"{symbol}  |  {str(context.get('strategy', 'live')).upper()}  |  {side}  |  {tag}", font=font(24, True), fill=PALETTE["gold"])
    d.text((1180, 34), time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime()), font=font(20), fill=PALETTE["muted"])
    if closing:
        col = PALETTE["up"] if pnl >= 0 else PALETTE["down"]
        label = ("TP HIT  " if event == "tp" else "STOP HIT  " if pnl < 0 else "") + f"{pnl:+.2f} $"
        tw = d.textlength(label, font=font(44, True))
        d.rounded_rectangle((W-tw-80, 66, W-40, 128), radius=14, fill=col)
        d.text((W-tw-60, 70), label, font=font(44, True), fill="#0b1013")
    if base is not None:
        original = Image.open(base).convert("RGB"); k = min((W-80)/original.width, (CB-CT)/original.height); original = original.resize((max(1, int(original.width*k)), max(1, int(original.height*k))), Image.LANCZOS)
        im.paste(original, (40, CT))
    else:
        if len(bars) < 3: raise ValueError("شموع الوسيط غير كافية للصورة")
        bars = bars[-36:]
        exit_px = context.get("price") if closing else None
        levels = [(k, context.get(k)) for k in ("tp", "entry", "sl")] + ([("exit", exit_px)] if exit_px else [])
        levels = [(k, float(v)) for k, v in levels if isinstance(v, (int, float)) and v > 0]
        values = [x for b in bars for x in b[2:4]] + [v for _, v in levels]
        low, high = min(values), max(values); pad = max((high-low)*.08, .001); low -= pad; high += pad
        y = lambda px: CB - (px-low)/(high-low)*(CB-CT)
        prec = 3 if symbol == "XAGUSD" else 2
        for n in range(7):
            px = low + (high-low)*n/6; yy = y(px)
            d.line((CL, yy, CR, yy), fill=PALETTE["grid"])
            d.text((CR+10, yy-13), f"{px:.{prec}f}", font=font(22, True), fill=PALETTE["muted"])
        ent = dict(levels).get("entry"); tp = dict(levels).get("tp"); sl = dict(levels).get("sl")
        # Shaded profit (entry->TP) and risk (entry->SL) zones, MT5 position-tool style.
        overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0)); o = ImageDraw.Draw(overlay)
        if ent and tp: o.rectangle((CL, min(y(ent), y(tp)), CR, max(y(ent), y(tp))), fill=(57, 214, 161, 38))
        if ent and sl: o.rectangle((CL, min(y(ent), y(sl)), CR, max(y(ent), y(sl))), fill=(239, 113, 129, 38))
        im.paste(Image.alpha_composite(im.convert("RGBA"), overlay).convert("RGB")); d = ImageDraw.Draw(im)
        step = (CR-CL)/len(bars)
        for i, b in enumerate(bars):
            x = CL+(i+.5)*step; col = PALETTE["up"] if b[4] >= b[1] else PALETTE["down"]
            d.line((x, y(b[2]), x, y(b[3])), fill=col, width=3)
            top, bot = min(y(b[1]), y(b[4])), max(y(b[1]), y(b[4]))
            d.rectangle((x-max(2, step*.32), top, x+max(2, step*.32), max(bot, top+1)), fill=col)
        names = {"tp": ("TP", "target"), "entry": ("ENTRY", "gold"), "sl": ("SL", "down"), "exit": ("EXIT", "text")}
        for k, v in levels:
            name, role = names[k]; yy = y(v)
            for xx in range(CL, CR, 18): d.line((xx, yy, xx+10, yy), fill=PALETTE[role], width=3)
            label = f" {name} {v:.{prec}f} "; tw = d.textlength(label, font=font(26, True))
            d.rounded_rectangle((CR-tw-8, yy-20, CR, yy+20), radius=8, fill=PALETTE[role])
            d.text((CR-tw-4, yy-16), label, font=font(26, True), fill="#0b1013")
        if exit_px:
            xx, yy = CL+(len(bars)-.5)*step, y(float(exit_px))
            ring = PALETTE["up"] if pnl >= 0 else PALETTE["down"]
            d.ellipse((xx-16, yy-16, xx+16, yy+16), outline=ring, width=5)
            d.text((xx-150, yy-56), "TARGET HIT" if event == "tp" else "STOP HIT" if pnl < 0 else "EXIT", font=font(26, True), fill=ring)
    d.rectangle((0, 810, W, H), fill=PALETTE["panel"])
    d.text((40, 828), f"TICKET {context.get('ticket', '-')}    {side}    LOT {context.get('lot', '-')}", font=font(28, True), fill=PALETTE["text"])
    d.text((40, 878), f"ENTRY {context.get('entry', '-')}     SL {context.get('sl', '-')}     TP {context.get('tp', '-')}" + (f"     EXIT {context.get('price')}" if closing else ""), font=font(24), fill=PALETTE["text"])
    if closing:
        d.text((40, 930), f"RESULT  {pnl:+.2f} USD  (broker deal)", font=font(30, True), fill=PALETTE["up"] if pnl >= 0 else PALETTE["down"])
    else:
        d.text((40, 934), f"{source}  |  read-only receipt", font=font(20), fill=PALETTE["muted"])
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
    cmd = [imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-threads", "1", "-framerate", str(max(2, len(frames)/4)), "-i", str(output.parent / "frame_%03d.png")]
    if audio: cmd += ["-i", str(audio)]
    cmd += ["-c:v", "libx264", "-threads", "1", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-vf", "tpad=stop_mode=clone:stop_duration=2,scale=1280:800", "-crf", "20", "-t", "6", "-movflags", "+faststart"]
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
    request_id = str(uuid.uuid4()); symbol = {"XAUUSD": "XAUUSD", "XAGUSD": "XAGUSD"}[job["symbol"]]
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
            time.sleep(45)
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
        time.sleep(120 if relay.market_weekend() else 60)

if __name__ == "__main__": main()
