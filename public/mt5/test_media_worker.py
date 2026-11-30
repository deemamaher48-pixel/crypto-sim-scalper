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

if __name__ == "__main__": unittest.main()