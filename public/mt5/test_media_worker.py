"""Media failures and frame rules must never alter trading."""
import importlib.util
import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("trade_media", Path(__file__).with_name("media_worker.py"))
media = importlib.util.module_from_spec(spec)
spec.loader.exec_module(media)

class MediaTests(unittest.TestCase):
    def test_only_closed_broker_bars_without_future_data(self):
        self.assertEqual(media.closed_bars({"m5": [[300,1,2,0,1], [600,1,2,0,1], [900,1,2,0,1]]}, "m5", 900), [[300,1,2,0,1], [600,1,2,0,1]])

    def test_frames_bounded_to_70_bars(self):
        bars = [[i*60,1,2,0,1] for i in range(100)]
        self.assertEqual(len(media.closed_bars({"m1": bars}, "m1", 10000)), 70)

    def test_no_replay_for_manual_ticket(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "snapshot.json").write_text(json.dumps({"positions": [{"ticket": 123, "symbol": "XAUUSD.INZO"}]}))
            media.capture_open(root, root, {})
            self.assertFalse((root / "ticket_123").exists())

    def test_stale_candles_fail_before_upload(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(media, "upload_job") as upload:
            root = Path(tmp)
            (root / "candles.json").write_text(json.dumps({"XAUUSD": {"candles_at": (time.time()-181)*1000}}))
            job = {"id": "bd216f03-2708-4cdf-a1a0-82a656f340f3", "symbol": "XAUUSD", "event": "snapshot", "context": {}}
            with self.assertRaises(ValueError): media.process_job(job, {}, root, root, "https://example.invalid", "test")
            upload.assert_not_called()

    def test_video_failure_still_sends_chart_once(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(media, "video_file", side_effect=RuntimeError("encoder")), patch.object(media, "upload_job", return_value=200) as upload:
            root = Path(tmp); now=time.time()
            bars=[[now-600+i*60,100,102,99,101] for i in range(8)]
            (root / "candles.json").write_text(json.dumps({"XAUUSD": {"candles_at": now*1000, "m5": bars}}))
            job={"id": "bd216f03-2708-4cdf-a1a0-82a656f340f3", "symbol": "XAUUSD", "ticket": 123, "event": "entry", "context": {"side": "BUY"}}
            result=media.process_job(job, {"video_enabled": True}, root, root, "https://example.invalid", "test")
            self.assertIn("الفيديو", result)
            upload.assert_called_once()
            self.assertIsNone(upload.call_args.args[-1])

    def test_unknown_upload_is_not_retried(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(media, "upload_job", return_value=422) as upload:
            root = Path(tmp); now=time.time()
            bars=[[now-600+i*60,100,102,99,101] for i in range(8)]
            (root / "candles.json").write_text(json.dumps({"XAUUSD": {"candles_at": now*1000, "m5": bars}}))
            job={"id": "bd216f03-2708-4cdf-a1a0-82a656f340f3", "symbol": "XAUUSD", "event": "snapshot", "context": {}}
            with self.assertRaises(RuntimeError): media.process_job(job, {}, root, root, "https://example.invalid", "test")
            upload.assert_called_once()

class ChannelPrivacyTests(unittest.TestCase):
    def chart_text(self, public, event):
        from PIL import ImageDraw
        texts = []
        original = ImageDraw.ImageDraw.text
        def capture(draw, xy, text, *args, **kwargs):
            texts.append(str(text))
            return original(draw, xy, text, *args, **kwargs)
        bars = [[i * 60, 100, 112, 99, 110] for i in range(8)]
        context = {"side": "BUY", "ticket": 123, "entry": 100, "sl": 90,
                   "tp": 140, "price": 110, "profit": 23.45, "lot": 0.37, "sl_pts": 10}
        if public:
            context["channel_ticket"] = 123
        with patch.object(ImageDraw.ImageDraw, "text", capture):
            image = media.chart_image(bars, context, "XAUUSD", event)
        self.assertEqual(image.size, (1600, 1000))
        return "\n".join(texts)

    def test_public_entry_and_close_hide_all_lot_and_account_currency_values(self):
        for event in ("entry", "close", "tp"):
            with self.subTest(event=event):
                text = self.chart_text(True, event)
                self.assertIn("@FXDIAB", text)
                self.assertIn("+100 PIPS", text)
                self.assertNotIn("+1.00R", text)
                self.assertIn("pts", text)
                self.assertNotIn(" USD", text)
                self.assertNotIn("$", text)
                self.assertNotIn("0.37", text)
                self.assertNotIn("23.45", text)

    def test_private_owner_chart_keeps_lot_and_dollars(self):
        text = self.chart_text(False, "close")
        self.assertIn("0.37", text)
        self.assertIn("23.45 USD", text)

    def test_public_close_never_reuses_private_video_frames(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(media, "video_file") as video, patch.object(media, "upload_job", return_value=200) as upload:
            root = Path(tmp); now = time.time()
            bars = [[now-600+i*60,100,112,99,110] for i in range(8)]
            (root / "candles.json").write_text(json.dumps({"XAUUSD": {"candles_at": now*1000, "h1": bars}}))
            job = {"id": "bd216f03-2708-4cdf-a1a0-82a656f340f3", "symbol": "XAUUSD", "ticket": 123,
                   "event": "close", "context": {"channel_ticket": 123, "side": "BUY", "entry": 100, "price": 110, "sl": 90, "sl_pts": 10}}
            media.process_job(job, {"video_enabled": True}, root, root, "https://example.invalid", "test")
            video.assert_not_called()
            self.assertIsNone(upload.call_args.args[-1])

    def test_polling_is_five_seconds_in_market_and_120_at_weekend(self):
        with patch.object(media, "is_market_weekend", return_value=False):
            self.assertEqual(media.media_poll_interval(), 5)
        with patch.object(media, "is_market_weekend", return_value=True):
            self.assertEqual(media.media_poll_interval(), 120)
        self.assertEqual(media.VERSION, "2.4")

if __name__ == "__main__": unittest.main()