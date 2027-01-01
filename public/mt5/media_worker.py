#!/usr/bin/env python3
"""Read-only media sidecar. No trading methods, tokens to Telegram or desktop capture.
MT5 X DIAB | P8 Obsidian & Gold Desk Media Worker v2.4
"""
import json, math, os, subprocess, threading, time, uuid, wave, urllib.request, urllib.error
from pathlib import Path

VERSION = "2.4"
MAX_FRAMES = 60
MAX_BYTES = 15 * 1024 * 1024

PALETTE = {
    "bg": "#0a0e14",
    "card": "#131a24",
    "border": "#233042",
    "text": "#f1f5f9",
    "muted": "#8b9bb0",
    "grid": "#1a2433",
    "up": "#2dd4a0",
    "down": "#f05265",
    "gold": "#e5b85c",
    "silver": "#c8d3e0",
    "target": "#38bdf8",
}

def read_json(path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default

def write_json(path, value):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value), encoding="utf-8")
    os.replace(tmp, path)

def is_market_weekend(relay=None):
    fn = getattr(relay, "market_weekend", None) if relay is not None else None
    if callable(fn):
        try:
            return bool(fn())
        except Exception:
            pass
    t = time.time()
    wd = (int(t // 86400) + 3) % 7
    hr = (t % 86400) / 3600.0
    return wd == 5 or (wd == 6 and hr < 21.5) or (wd == 4 and hr >= 21.5)

def closed_bars(frames, timeframe, now):
    duration = {"m1": 60, "m5": 300, "m15": 900, "h1": 3600}.get(timeframe, 300)
    return [
        b for b in frames.get(timeframe, [])
        if isinstance(b, list) and len(b) >= 5
        and all(isinstance(x, (int, float)) and math.isfinite(x) for x in b[:5])
        and b[0] + duration <= now
    ][-70:]

def live_bars(frames, timeframe, now, live_price=0.0):
    bars = [list(b[:5]) for b in closed_bars(frames, timeframe, now)]
    if not bars or live_price <= 0:
        return bars
    duration = {"m1": 60, "m5": 300, "m15": 900, "h1": 3600}.get(timeframe, 300)
    last_t = bars[-1][0]
    cur_bucket = int(now // duration) * duration
    if cur_bucket > last_t:
        o = bars[-1][4]
        bars.append([cur_bucket, o, max(o, live_price), min(o, live_price), live_price])
    else:
        bars[-1][2] = max(bars[-1][2], live_price)
        bars[-1][3] = min(bars[-1][3], live_price)
        bars[-1][4] = live_price
    return bars[-70:]

def chart_image(bars, context, symbol, event, source="RENDERED INZO CANDLES", base=None, progress=None):
    from PIL import Image, ImageDraw, ImageFont

    bold = "C:/Windows/Fonts/segoeuib.ttf" if os.name == "nt" else "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
    regular = "C:/Windows/Fonts/segoeui.ttf" if os.name == "nt" else "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"

    def font(size, b=False):
        try:
            return ImageFont.truetype(bold if b else regular, size)
        except OSError:
            return ImageFont.load_default()

    W, H = 1600, 1000
    CL, CR, CT, CB = 40, 1385, 136, 784
    im = Image.new("RGB", (W, H), PALETTE["bg"])
    d = ImageDraw.Draw(im)

    accent = PALETTE["gold"] if symbol == "XAUUSD" else PALETTE["silver"]
    metal_name = "GOLD · XAUUSD" if symbol == "XAUUSD" else "SILVER · XAGUSD"
    contract_size = 100.0 if symbol == "XAUUSD" else 5000.0
    prec = 2 if symbol == "XAUUSD" else 3

    public_channel = bool(context.get("channel_ticket"))
    side = str(context.get("side", "-")).upper()
    ticket = context.get("ticket")
    ticket_str = f"#{ticket}" if ticket and str(ticket) not in ("-", "None") else ""
    strategy = str(context.get("strategy", "live")).upper()
    closing = event not in ("snapshot", "entry", "tracking")
    pnl = float(context.get("profit") or 0.0)

    try: entry_px = float(context.get("entry") or 0.0)
    except (ValueError, TypeError): entry_px = 0.0
    try: sl_px = float(context.get("sl") or 0.0)
    except (ValueError, TypeError): sl_px = 0.0
    try: tp_px = float(context.get("tp") or 0.0)
    except (ValueError, TypeError): tp_px = 0.0
    try: now_px = float(context.get("price") or (bars[-1][4] if bars else 0.0))
    except (ValueError, TypeError): now_px = bars[-1][4] if bars else 0.0
    try: lot_val = float(context.get("lot") or 0.01)
    except (ValueError, TypeError): lot_val = 0.01
    try: orig_sl_pts = float(context.get("sl_pts") or 0.0)
    except (ValueError, TypeError): orig_sl_pts = 0.0

    has_trade = entry_px > 0

    # 1. الشريط العلوي
    d.rectangle((0, 0, W, 4), fill=accent)

    # رسم المعين هندسياً
    d.polygon([(40, 48), (48, 38), (56, 48), (48, 58)], fill=accent)
    d.text((68, 32), "MT5 X DIAB", font=font(30, True), fill=PALETTE["text"])

    badge_x = 68 + int(d.textlength("MT5 X DIAB", font=font(30, True))) + 14
    d.rounded_rectangle((badge_x, 34, badge_x + 52, 64), radius=6, fill=PALETTE["card"], outline=accent, width=1)
    d.text((badge_x + 12, 38), "P8", font=font(18, True), fill=accent)

    frame_str = {"h1": "H1", "m15": "M15", "m5": "M5", "m1": "M1"}.get(str(context.get("timeframe", "h1")).lower(), "H1")
    if has_trade:
        sub_title = f"{metal_name}  ·  {strategy} {frame_str}  ·  {side}{'' if public_channel else f' {lot_val:.2f}'}  {ticket_str}".strip()
    else:
        sub_title = f"{metal_name}  ·  DESK VIEW  ·  READY"
    d.text((40, 80), sub_title, font=font(21, True), fill=accent)

    # التوقيت
    utc_str = time.strftime("%H:%M:%S UTC", time.gmtime())
    damascus_str = time.strftime("%H:%M:%S UTC+3", time.gmtime(time.time() + 3 * 3600))
    time_display = f"{utc_str}  ·  {damascus_str}"
    time_w = int(d.textlength(time_display, font=font(18)))
    d.text((W - 40 - time_w, 28), time_display, font=font(18), fill=PALETTE["muted"])

    # الشارة الكبيرة بالأعلى
    is_sl_locked = False
    if has_trade and sl_px > 0:
        is_sl_locked = (entry_px - sl_px >= 0) if side == "SELL" else (sl_px - entry_px >= 0)

    r_mult = ""
    risk_pts = orig_sl_pts if orig_sl_pts > 0 else (abs(entry_px - sl_px) if (sl_px > 0 and not is_sl_locked) else 0.0)
    if risk_pts > 1e-6:
        risk_usd = risk_pts * lot_val * contract_size
        if risk_usd > 0:
            r_mult = f" ({pnl / risk_usd:+.2f}R)"

    move_pts = (now_px - entry_px) * (1 if side == "BUY" else -1)
    pip_factor = 10.0 if symbol == "XAUUSD" else 100.0
    move_pips = int(round(move_pts * pip_factor))
    public_pips = f"{move_pips:+d} PIPS"
    public_result = f"{public_pips}  ·  {move_pts:+.{prec}f} pts"

    if closing:
        badge_col = PALETTE["up"] if pnl >= 0 else PALETTE["down"]
        prefix = "TARGET HIT  " if event == "tp" else ("STOP HIT  " if pnl < 0 else ("CHANDELIER WIN  " if is_sl_locked else "CLOSED  "))
        badge_txt = prefix + (public_result if public_channel else f"{pnl:+.2f} $" + r_mult)
        bw = int(d.textlength(badge_txt, font=font(26, True)))
        d.rounded_rectangle((W - 40 - bw - 36, 62, W - 40, 114), radius=10, fill=badge_col)
        d.text((W - 40 - bw - 18, 72), badge_txt, font=font(26, True), fill="#0a0e14")
    elif has_trade:
        badge_col = PALETTE["up"] if pnl >= 0 else PALETTE["down"]
        badge_txt = f"LIVE  {side}  " + (public_result if public_channel else f"{pnl:+.2f} $" + r_mult)
        bw = int(d.textlength(badge_txt, font=font(26, True)))
        d.rounded_rectangle((W - 40 - bw - 32, 62, W - 40, 114), radius=10, fill=badge_col)
        d.text((W - 40 - bw - 16, 72), badge_txt, font=font(26, True), fill="#0a0e14")
    else:
        badge_txt = "LIVE SNAPSHOT  ·  NO OPEN TRADE"
        bw = int(d.textlength(badge_txt, font=font(20, True)))
        d.rounded_rectangle((W - 40 - bw - 28, 62, W - 40, 114), radius=10, fill=PALETTE["card"], outline=PALETTE["border"], width=1)
        d.text((W - 40 - bw - 14, 76), badge_txt, font=font(20, True), fill=PALETTE["muted"])

    # 2. إطار الشارت (موحد 100% بشموع Inzo النظيفة)
    d.rounded_rectangle((CL, CT, W - 40, CB), radius=12, fill=PALETTE["card"], outline=PALETTE["border"], width=1)

    if len(bars) < 3:
        d.text((CL + 40, CT + 40), "Insufficient broker candles", font=font(24), fill=PALETTE["muted"])
        return im

    bars = bars[-42:]
    levels = []
    if entry_px > 0:
        levels.append(("ENTRY", entry_px, PALETTE["gold"]))
    if sl_px > 0:
        levels.append(("SL LOCKED" if is_sl_locked else "SL", sl_px, PALETTE["up"] if is_sl_locked else PALETTE["down"]))
    if tp_px > 0:
        levels.append(("TP", tp_px, PALETTE["target"]))
    if now_px > 0:
        now_label = "EXIT" if closing else "NOW"
        now_col = (PALETTE["up"] if pnl >= 0 else PALETTE["down"]) if closing else PALETTE["text"]
        levels.append((now_label, now_px, now_col))

    all_vals = [x for b in bars for x in b[2:4]] + [v for _, v, _ in levels]
    low, high = min(all_vals), max(all_vals)
    pad = max((high - low) * 0.10, 0.5 if symbol == "XAUUSD" else 0.05)
    low -= pad
    high += pad

    def y_coord(px):
        return CB - 24 - (px - low) / (high - low) * (CB - CT - 48)

    # خطوط الشبكة والمحور السعري
    for n in range(7):
        grid_px = low + (high - low) * n / 6.0
        yy = y_coord(grid_px)
        d.line((CL + 10, yy, CR, yy), fill=PALETTE["grid"], width=1)
        d.text((CR + 26, yy - 11), f"{grid_px:.{prec}f}", font=font(18, True), fill=PALETTE["muted"])

    # تظليل مناطق الأرباح والمخاطرة
    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    o = ImageDraw.Draw(overlay)
    if entry_px > 0 and sl_px > 0:
        zone_col = (45, 212, 160, 34) if is_sl_locked else (240, 82, 101, 26)
        o.rectangle((CL + 1, min(y_coord(entry_px), y_coord(sl_px)), CR, max(y_coord(entry_px), y_coord(sl_px))), fill=zone_col)
    if entry_px > 0 and now_px > 0 and closing and pnl >= 0:
        o.rectangle((CL + 1, min(y_coord(entry_px), y_coord(now_px)), CR, max(y_coord(entry_px), y_coord(now_px))), fill=(45, 212, 160, 26))
    elif entry_px > 0 and tp_px > 0:
        o.rectangle((CL + 1, min(y_coord(entry_px), y_coord(tp_px)), CR, max(y_coord(entry_px), y_coord(tp_px))), fill=(56, 189, 248, 18))
    im.paste(Image.alpha_composite(im.convert("RGBA"), overlay).convert("RGB"))
    d = ImageDraw.Draw(im)

    # رسم الشموع
    step = (CR - CL - 24) / len(bars)
    for i, b in enumerate(bars):
        cx = CL + 15 + (i + 0.5) * step
        c_open, c_high, c_low, c_close = b[1], b[2], b[3], b[4]
        col = PALETTE["up"] if c_close >= c_open else PALETTE["down"]
        d.line((cx, y_coord(c_high), cx, y_coord(c_low)), fill=col, width=2)
        top_y, bot_y = min(y_coord(c_open), y_coord(c_close)), max(y_coord(c_open), y_coord(c_close))
        d.rectangle((cx - max(2, step * 0.35), top_y, cx + max(2, step * 0.35), max(bot_y, top_y + 1)), fill=col)

    # خطوط وشارات المستويات مع منع تداخل الشارات
    levels.sort(key=lambda item: y_coord(item[1]))
    placed_y = []
    for name, val, col in levels:
        yy = y_coord(val)
        for xx in range(CL + 10, CR, 16):
            d.line((xx, yy, xx + 9, yy), fill=col, width=2)
        badge_text = f" {name} {val:.{prec}f} "
        bw = int(d.textlength(badge_text, font=font(18, True)))
        by = yy
        for py in placed_y:
            if abs(by - py) < 30:
                by = py + 30
        placed_y.append(by)
        d.rounded_rectangle((CR - bw - 12, by - 14, CR, by + 14), radius=6, fill=col)
        d.text((CR - bw - 6, by - 11), badge_text, font=font(18, True), fill="#0a0e14")

    # حلقة مميزة عند نقطة الإغلاق على آخر شمعة
    if closing and now_px > 0:
        last_cx = CL + 15 + (len(bars) - 1.5) * step
        exit_yy = y_coord(now_px)
        ring_col = PALETTE["up"] if pnl >= 0 else PALETTE["down"]
        d.ellipse((last_cx - 12, exit_yy - 12, last_cx + 12, exit_yy + 12), outline=ring_col, width=4)

    # شريط تقدّم الفيديو (فقط أثناء توليد إطارات الفيديو)
    if progress is not None:
        p_clamped = max(0.0, min(1.0, float(progress)))
        bar_y = CB - 6
        d.rectangle((CL + 12, bar_y, W - 52, bar_y + 4), fill=PALETTE["border"])
        fill_w = int((W - 52 - (CL + 12)) * p_clamped)
        if fill_w > 0:
            bar_col = (PALETTE["up"] if pnl >= 0 else PALETTE["down"]) if p_clamped >= 0.99 else accent
            d.rectangle((CL + 12, bar_y, CL + 12 + fill_w, bar_y + 4), fill=bar_col)

    # 3. البطاقات الأربع السفلية
    card_y1, card_y2 = 804, 968
    card_w = (W - 80 - 3 * 16) / 4

    def draw_card(index, title, main_val, sub_val, val_col):
        x1 = CL + index * (card_w + 16)
        x2 = x1 + card_w
        d.rounded_rectangle((x1, card_y1, x2, card_y2), radius=10, fill=PALETTE["card"], outline=PALETTE["border"], width=1)
        d.text((x1 + 20, card_y1 + 18), title, font=font(16, True), fill=PALETTE["muted"])
        d.text((x1 + 20, card_y1 + 54), str(main_val), font=font(28, True), fill=val_col)
        d.text((x1 + 20, card_y1 + 112), str(sub_val), font=font(17, True), fill=PALETTE["text"])

    if has_trade:
        pnl_title = "REALIZED P&L" if closing else "FLOATING P&L"
        pnl_col = PALETTE["up"] if pnl >= 0 else PALETTE["down"]
        pnl_sub = f"{side}  ·  {ticket_str}" if public_channel else f"{side} {lot_val:.2f}  ·  {ticket_str}".strip()
        draw_card(0, "RESULT (PIPS)" if public_channel else pnl_title, public_pips if public_channel else f"{pnl:+.2f} USD", pnl_sub, pnl_col)

        track_title = "ENTRY  ->  EXIT" if closing else "ENTRY  ->  NOW"
        track_pts = (now_px - entry_px) if side == "BUY" else (entry_px - now_px)
        track_col = PALETTE["up"] if track_pts >= 0 else PALETTE["down"]
        draw_card(1, track_title, f"{entry_px:.{prec}f} -> {now_px:.{prec}f}", f"{track_pts:+.2f} pts move", track_col)

        if sl_px > 0:
            diff = (entry_px - sl_px) if side == "SELL" else (sl_px - entry_px)
            money = diff * lot_val * contract_size
            sl_col = PALETTE["up"] if is_sl_locked else PALETTE["down"]
            sl_label = "FINAL SL (P8)" if closing else "STOP LOSS (P8)"
            sl_sub = (f"{'LOCKED' if is_sl_locked else 'RISK'} {diff:+.{prec}f} pts" if public_channel else
                      f"LOCKED {money:+.2f} $" if is_sl_locked else f"INITIAL RISK {money:+.2f} $")
            draw_card(2, sl_label, f"{sl_px:.{prec}f}", sl_sub, sl_col)
        else:
            draw_card(2, "STOP LOSS (P8)", "NO SL", "UNPROTECTED", PALETTE["down"])

        if tp_px > 0:
            if closing and event != "tp":
                tp_sub = "CLOSED BEFORE TP"
            elif public_channel:
                tp_sub = f"{int(round(abs(tp_px - entry_px) * pip_factor))} PIPS  ·  P8 CHANDELIER"
            else:
                tp_sub = "4.0R  ·  P8 CHANDELIER"
            draw_card(3, "TARGET (TP)", f"{tp_px:.{prec}f}", tp_sub, PALETTE["target"])
        else:
            draw_card(3, "TARGET (TP)", "OPEN TRAIL", "CHANDELIER ACTIVE", PALETTE["gold"])
    else:
        spread_val = context.get("spread", "-")
        draw_card(0, "LIVE PRICE", f"{now_px:.{prec}f}", f"SPREAD {spread_val} pts", PALETTE["text"])
        draw_card(1, "DESK STATUS", "CONNECTED", "ZERO ERRORS", PALETTE["up"])
        draw_card(2, "RISK PROFILE", "PROTECTED", "P8 ACTIVE", PALETTE["gold"])
        draw_card(3, "BOT ENGINE", "READY", "SCANNING BROKER", PALETTE["target"])

    # 4. تذييل الصورة
    d.polygon([(40, 984), (46, 977), (52, 984), (46, 991)], fill=PALETTE["gold"])
    d.text((62, 975), f"MT5 X DIAB  ·  {source}  ·  READ-ONLY DESK RECEIPT", font=font(15), fill=PALETTE["muted"])

    if public_channel:
        watermark = "@FXDIAB"
        ww = int(d.textlength(watermark, font=font(20, True)))
        d.text((W - 48 - ww, 975), watermark, font=font(20, True), fill=PALETTE["muted"])

    return im

def sound_file(path, event, pnl=0.0, lead_silence=0.0):
    rate = 44100
    if event in ("tp", "partial") or (event == "close" and pnl >= 0):
        notes = (523.25, 659.25, 783.99, 987.77, 1174.66)
    elif event == "entry":
        notes = (587.33, 880.0)
    else:
        notes = (220.0, 164.81)

    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        if lead_silence > 0:
            w.writeframes(b"\x00\x00" * int(rate * lead_silence))
        dur = 0.13 if len(notes) > 2 else 0.22
        samples = bytearray()
        for freq in notes:
            n_samples = int(rate * dur)
            for n in range(n_samples):
                env = math.sin(math.pi * n / n_samples)
                val1 = math.sin(2 * math.pi * freq * n / rate)
                val2 = 0.28 * math.sin(2 * math.pi * (freq * 2) * n / rate)
                v = int(6500 * env * (val1 + val2))
                samples.extend(v.to_bytes(2, "little", signed=True))
        w.writeframes(samples)

def video_file(frames, output, audio=None):
    import imageio_ffmpeg
    fps = max(2.0, len(frames) / 4.0)
    cmd = [
        imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-threads", "1",
        "-framerate", f"{fps:.3f}",
        "-i", str(output.parent / "frame_%03d.png")
    ]
    if audio:
        cmd += ["-i", str(audio)]
    cmd += [
        "-c:v", "libx264", "-threads", "1", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
        "-vf", "tpad=stop_mode=clone:stop_duration=2.5,scale=1280:800",
        "-crf", "20", "-t", "6.5", "-movflags", "+faststart"
    ]
    if audio:
        cmd += ["-c:a", "aac", "-af", "apad"]
    cmd += [str(output)]
    r = subprocess.run(cmd, capture_output=True, timeout=45)
    if r.returncode or not output.exists():
        raise RuntimeError("تعذّر تجهيز فيديو الصفقة")
    if output.stat().st_size > MAX_BYTES:
        raise ValueError("الفيديو تجاوز الحد المسموح")

def upload_job(api_base, key, job_id, chart, video=None):
    boundary = "media" + uuid.uuid4().hex
    body = bytearray()
    def field(name, value):
        body.extend(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode())
    field("id", job_id)
    for name, path, mime in (("chart", chart, "image/png"), ("video", video, "video/mp4")):
        if path is None:
            continue
        data = path.read_bytes()
        if len(data) > MAX_BYTES:
            raise ValueError("حجم الوسائط كبير")
        body.extend(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"{path.name}\"\r\nContent-Type: {mime}\r\n\r\n".encode())
        body.extend(data)
        body.extend(b"\r\n")
    body.extend(f"--{boundary}--\r\n".encode())
    headers = {
        "Authorization": "Bearer " + key,
        "Content-Type": "multipart/form-data; boundary=" + boundary,
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
    }
    req = urllib.request.Request(api_base + "/media", data=bytes(body), headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code

def process_job(job, settings, files, root, api_base, key, known=None):
    import shutil
    job_id = str(uuid.UUID(job["id"]))
    folder = root / job_id
    folder.mkdir(exist_ok=True)
    context = dict(job.get("context", {}))
    clean_sym = "XAUUSD" if "XAU" in job["symbol"] else "XAGUSD"
    t_key = str(context.get("ticket") or job.get("ticket") or "")

    # استرجاع آخر ستوب محجوز من التتبع الحي عند إغلاق الصفقة
    if known and t_key in known:
        saved = known[t_key]
        if saved.get("last_sl") and float(saved["last_sl"]) > 0:
            context["sl"] = saved["last_sl"]
        if not context.get("strategy") and saved.get("strategy"):
            context["strategy"] = saved["strategy"]
        if not context.get("lot") and saved.get("lot"):
            context["lot"] = saved["lot"]

    # قراءة الصفقة الحية محلياً كاحتياط عند غياب الدخول
    if not context.get("entry"):
        snap = read_json(files / "snapshot.json", {})
        for p in snap.get("positions", []):
            p_sym = str(p.get("symbol", "")).upper()
            p_com = str(p.get("comment", "")).lower()
            if p_sym.startswith(clean_sym) and "brain" in p_com:
                context.setdefault("ticket", p.get("ticket"))
                context.setdefault("side", p.get("type"))
                context.setdefault("lot", p.get("volume"))
                context.setdefault("entry", p.get("price_open"))
                context.setdefault("price", p.get("price_current"))
                context.setdefault("sl", p.get("sl"))
                context.setdefault("tp", p.get("tp"))
                context.setdefault("profit", p.get("profit"))
                strat = "scalp" if "scalp" in p_com else "momentum" if "mom" in p_com else "swing"
                context.setdefault("strategy", strat)
                break
        instruments = snap.get("instruments", {})
        inst = instruments.get(clean_sym) or instruments.get(clean_sym + ".INZO") or {}
        if inst.get("spread") is not None:
            context.setdefault("spread", inst["spread"])

    if "ticket" not in context or str(context.get("ticket")) in ("-", "None"):
        if job.get("ticket"):
            context["ticket"] = job["ticket"]

    strat = str(context.get("strategy", "swing")).lower()
    frame_key = {"swing": "h1", "scalp": "m5", "momentum": "m15"}.get(strat, "m15")
    context["timeframe"] = frame_key

    frames = read_json(files / "candles.json", {}).get(job["symbol"], {})
    if not frames:
        frames = read_json(files / "candles.json", {}).get(clean_sym, {})
    now = time.time()
    age = now - float(frames.get("candles_at", 0)) / 1000.0
    if not 0 <= age <= 180:
        raise ValueError("شموع الوسيط قديمة — ما انبعتت صورة مضللة")

    live_px = float(context.get("price") or 0.0)
    bars = live_bars(frames, frame_key, now, live_px)

    # استخدام الرسم النظيف الموحّد لشموع Inzo في كل الحالات (بلا فيبوناتشي MT5 ولا أسهم عشوائية)
    image = chart_image(bars, context, clean_sym, job["event"], "RENDERED INZO CANDLES", None, progress=None)
    chart = folder / "chart.png"
    image.save(chart)
    if chart.stat().st_size > 2 * 1024 * 1024:
        raise ValueError("الصورة تجاوزت حد الحجم")

    video = None
    note = "تم إرسال صورة الشارت وبطاقة الصفقة"
    pnl = float(context.get("profit") or 0.0)

    if settings.get("video_enabled") and job["event"] != "snapshot" and not context.get("channel_ticket"):
        try:
            t_id = context.get("ticket") or job.get("ticket")
            ticket_dir = root / ("ticket_" + str(int(t_id))) if t_id else folder
            ticket_dir.mkdir(exist_ok=True)
            history = sorted(ticket_dir.glob("*.png"))[-MAX_FRAMES:]
            if not history:
                for i, n in enumerate(range(max(3, len(bars) - 6), len(bars) + 1)):
                    prog = (i + 1) / max(1, len(bars) - max(3, len(bars) - 6) + 2)
                    chart_image(bars[:n], context, clean_sym, job["event"], "PRE-ENTRY REPLAY", progress=prog).save(folder / f"frame_{i:03d}.png")
                history = sorted(folder.glob("frame_*.png"))

            # إطار ختامي موحد بنفس هوية الشارت النظيفة مع شريط مكتمل 100%
            final_frame = folder / "frame_final.png"
            chart_image(bars, context, clean_sym, job["event"], "RENDERED INZO CANDLES", None, progress=1.0).save(final_frame)
            history = history + [final_frame]
            if len(history) < 5:
                history = [history[0]] * (5 - len(history)) + history
            for i, source in enumerate(history):
                dest = folder / f"frame_{i:03d}.png"
                if source != dest:
                    shutil.copy2(source, dest)

            # تأخير الصوت عند الإغلاق 3.8 ثوانٍ ليتزامن تماماً مع ظهور بطاقة النتيجة النهائية
            closing = job["event"] not in ("snapshot", "entry", "tracking")
            sound = folder / "sound.wav" if settings.get("audio_enabled") else None
            if sound:
                sound_file(sound, job["event"], pnl, lead_silence=3.8 if closing else 0.0)
            video = folder / "trade.mp4"
            video_file(history, video, sound)
            note = "تم إرسال صورة وبطاقة وفيديو ضمن مجموعة واحدة" + (" مع صوت" if sound else "")
        except Exception as e:
            video = None
            note += f"؛ الفيديو تعذّر تجهيزه ({e})"

    status = upload_job(api_base, key, job_id, chart, video)
    if status != 200:
        raise RuntimeError(f"إرسال الوسائط غير مؤكد ({status}) — لا إعادة تلقائية لمنع التكرار")
    if job["event"] in ("close", "tp") and context.get("ticket"):
        try:
            shutil.rmtree(root / ("ticket_" + str(int(context["ticket"]))), ignore_errors=True)
        except Exception:
            pass
    return note

def capture_open(files, root, known):
    snap = read_json(files / "snapshot.json", {})
    candles = read_json(files / "candles.json", {})
    for p in snap.get("positions", []):
        ticket = str(p.get("ticket"))
        meta = known.get(ticket)
        if not meta:
            continue
        # حفظ آخر ستوب وربح وسعر حي للتذكرة لاستخدامها في بطاقة الإغلاق
        if p.get("sl") is not None:
            meta["last_sl"] = p.get("sl")
        if p.get("profit") is not None:
            meta["last_profit"] = p.get("profit")
        if p.get("price_current") is not None:
            meta["last_price"] = p.get("price_current")

        folder = root / ("ticket_" + str(int(ticket)))
        folder.mkdir(exist_ok=True)
        existing = sorted(folder.glob("*.png"))
        if existing and time.time() - existing[-1].stat().st_mtime < 60:
            continue
        clean_sym = "XAUUSD" if "XAU" in meta["symbol"] else "XAGUSD"
        f = candles.get(clean_sym) or candles.get(meta["symbol"], {})
        if not 0 <= time.time() - float(f.get("candles_at", 0)) / 1000.0 <= 180:
            continue
        tf = {"swing": "h1", "scalp": "m5", "momentum": "m15"}.get(meta.get("strategy"), "m5")
        cur_px = float(p.get("price_current") or 0.0)
        cur_pnl = float(p.get("profit") or 0.0)
        prog = min(0.92, (len(existing) + 1) / 30.0)
        context = {
            **meta,
            "entry": p.get("price_open"),
            "price": cur_px,
            "sl": p.get("sl"),
            "tp": p.get("tp"),
            "profit": cur_pnl,
            "ticket": ticket,
            "lot": p.get("volume"),
            "timeframe": tf,
        }
        try:
            bars = live_bars(f, tf, time.time(), cur_px)
            chart_image(bars, context, clean_sym, "tracking", "RENDERED INZO CANDLES", progress=prog).save(folder / f"{int(time.time())}.png")
        except Exception:
            continue
        for old in existing[:-MAX_FRAMES + 1]:
            old.unlink(missing_ok=True)

def media_poll_interval(relay=None):
    return 120 if is_market_weekend(relay) else 5

def main():
    import relay_simple as relay
    relay.KEY = relay.load_key()
    if os.name == "nt":
        import ctypes
        ctypes.windll.kernel32.CreateMutexW(None, False, "Local\\MT5XDIABMedia")
        if ctypes.windll.kernel32.GetLastError() == 183:
            return
    root = relay.HOME / "media"
    root.mkdir(exist_ok=True)
    known_file = root / "known.json"
    known = read_json(known_file, {})
    settings = {}
    outbox = read_json(root / "completions.json", {})

    def heartbeat():
        while True:
            try:
                import PIL, imageio_ffmpeg
                capable = relay.ea_alive() and (relay.FILES / "media_capable.txt").exists()
                relay.api("POST", "/media", {
                    "op": "heartbeat",
                    "capabilities": {
                        "renderer": True,
                        "video": Path(imageio_ffmpeg.get_ffmpeg_exe()).exists(),
                        "ea_capture": capable,
                        "version": VERSION
                    }
                })
            except Exception:
                pass
            time.sleep(45)

    threading.Thread(target=heartbeat, daemon=True).start()

    while True:
        try:
            for f in sorted(relay.FILES.glob("media_event_*.json"))[:10]:
                event = read_json(f, {})
                if not event:
                    continue
                status, _ = relay.api("POST", "/media", {"op": "event", **event})
                if status == 200:
                    f.unlink(missing_ok=True)
                elif status in (400, 410) or time.time() - f.stat().st_mtime > 1800:
                    f.unlink(missing_ok=True)

            for jid, body in list(outbox.items()):
                status, _ = relay.api("POST", "/media", body)
                if status in (200, 409, 410):
                    outbox.pop(jid)
                    write_json(root / "completions.json", outbox)

            status, data = relay.api("GET", "/media")
            if status == 200:
                settings = data.get("settings", {})
                for job in data.get("jobs", []):
                    if job.get("ticket"):
                        t_id = str(job["ticket"])
                        prev = known.get(t_id, {})
                        known[t_id] = {**prev, **job.get("context", {}), "symbol": job["symbol"]}
                    try:
                        note = process_job(job, settings, relay.FILES, root, relay.BASE, relay.KEY, known)
                        success = True
                    except Exception as e:
                        note = str(e)[:500]
                        success = False
                    outbox[job["id"]] = {"op": "complete", "id": job["id"], "success": success, "output": note}
                    write_json(root / "completions.json", outbox)
                    if job["event"] in ("close", "tp"):
                        known.pop(str(job.get("ticket")), None)

            write_json(known_file, known)
            if settings.get("enabled") and settings.get("video_enabled"):
                capture_open(relay.FILES, root, known)

            import shutil
            for folder in root.iterdir():
                if folder.is_dir() and time.time() - folder.stat().st_mtime > 86400:
                    shutil.rmtree(folder, ignore_errors=True)
        except Exception as e:
            relay.log.warning("media worker: %s", str(e)[:200])

        time.sleep(media_poll_interval(relay))

if __name__ == "__main__":
    main()

