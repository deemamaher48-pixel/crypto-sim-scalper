"""Exercise the real relay loop without credentials, network or MT5 orders."""
import ast
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock
from datetime import datetime


class StopLoop(BaseException):
    pass


class RelayTimingTests(unittest.TestCase):
    def run_loop(self, request_duration=0, commands=True, start=0.0, until=3):
        tree = ast.parse(Path(__file__).with_name("relay_simple.py").read_text(encoding="utf-8"))
        nodes = [n for n in tree.body if (
            isinstance(n, ast.FunctionDef) and n.name in ("main", "flush_outbox")) or (
            isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and
                t.id.endswith(("_INTERVAL_SEC", "_HOLD_SEC")) for t in n.targets))]
        clock = [start]
        uploads = []
        command = {"command_id": "same-command", "action": "BUY", "symbol": "XAUUSD",
                   "expires_at": "2026-11-28T00:00:00Z"}

        def sleep(seconds):
            clock[0] += seconds
            if clock[0] >= start + until:
                raise StopLoop()

        def api(method, path, body=None):
            if path == "/status":
                uploads.append(clock[0])
                clock[0] += request_duration
            if path == "/pending":
                return 200, {"server_time": "2026-11-27T00:00:00Z", "commands": [command] if commands else []}
            return 200, {}

        with tempfile.TemporaryDirectory() as root:
            files = Path(root)
            snapshot = files / "snapshot.json"
            snapshot.touch()
            execute = MagicMock(return_value={"command_id": "same-command", "success": True})
            env = {"time": SimpleNamespace(monotonic=lambda: clock[0], time=lambda: clock[0], sleep=sleep),
                   "sys": SimpleNamespace(argv=[]), "_update_request": None, "_bot_tickets": set(),
                   "FILES": files, "DONE": files / "done", "PENDING_RESULTS": files / "results",
                   "SNAPSHOT": snapshot, "CANDLES": files / "missing-candles", "STALE_SEC": 90,
                   "DRY": False, "threading": SimpleNamespace(Thread=MagicMock()),
                   "vps_loop": lambda: None, "jload": lambda p, default: {"connected": True} if p == snapshot else default,
                   "jsave": MagicMock(), "ea_alive": lambda: True, "api": api,
                   "log": MagicMock(), "iso": lambda s: datetime.fromisoformat(s.replace("Z", "+00:00")),
                   "check": lambda c: None, "run_ea": execute}
            exec(compile(ast.Module(body=nodes, type_ignores=[]), "relay", "exec"), env)
            with self.assertRaises(StopLoop):
                env["main"]()
            return uploads, execute

    def test_status_uploaded_immediately_then_every_second(self):
        uploads, _ = self.run_loop()
        self.assertEqual(uploads, [0.0, 2.0])

    def test_slow_responses_do_not_trigger_burst_uploads(self):
        uploads, _ = self.run_loop(request_duration=0.5)
        self.assertEqual(uploads, [0.0, 2.5])

    def test_repeated_pending_command_executes_only_once(self):
        _, execute = self.run_loop()
        execute.assert_called_once()
        self.assertEqual(execute.call_args.args[0]["command_id"], "same-command")

    def test_idle_market_checks_every_three_seconds(self):
        monday = 4 * 86400 + 12 * 3600
        uploads, _ = self.run_loop(commands=False, start=monday, until=7)
        self.assertEqual([u - monday for u in uploads], [0.0, 6.0])

    def test_weekend_checks_every_fifteen_seconds(self):
        saturday = 2 * 86400 + 12 * 3600
        uploads, _ = self.run_loop(commands=False, start=saturday, until=31)
        self.assertEqual([u - saturday for u in uploads], [0.0, 15.0, 30.0])


if __name__ == "__main__":
    unittest.main()