"""Isolate EA maintenance from relay startup, credentials and trading loops."""
import ast
import shutil
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock


class EADownloadTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.experts = self.root / "Experts"
        self.experts.mkdir()
        (self.root / "logs").mkdir()
        self.target = self.experts / "SimpleBridge.mq5"
        self.target.write_bytes(b"old source")
        (self.root / "metaeditor64.exe").touch()
        self.download = MagicMock()
        self.restart = MagicMock(return_value=(True, "fresh snapshot"))
        self.compile = MagicMock(side_effect=lambda *a, **k: (
            self.root / "logs" / "compile.log").write_bytes("0 errors".encode("utf-16")))
        self.env = {
            "data_dir": lambda: self.root,
            "terminal_path": lambda: self.root / "terminal64.exe",
            "SITE": "https://crypto-sim-scalper.lovable.app",
            "HOME": self.root,
            "urllib": SimpleNamespace(request=SimpleNamespace(
                Request=urllib.request.Request, urlopen=self.download)),
            "shutil": shutil,
            "subprocess": SimpleNamespace(run=self.compile),
            "restart_mt5": self.restart,
        }
        tree = ast.parse(Path(__file__).with_name("relay_simple.py").read_text(encoding="utf-8"))
        function = next(node for node in tree.body if isinstance(node, ast.FunctionDef)
                        and node.name == "task_update_ea")
        exec(compile(ast.Module(body=[function], type_ignores=[]), "relay", "exec"), self.env)

    def test_update_download_uses_browser_header_without_credentials(self):
        source = b"// OnTimer\n" + b"x" * 2200
        self.download.return_value.__enter__.return_value.read.return_value = source
        ok, _ = self.env["task_update_ea"]()
        request = self.download.call_args.args[0]
        self.assertEqual(request.full_url, "https://crypto-sim-scalper.lovable.app/mt5/SimpleBridge.mq5")
        self.assertEqual(request.get_header("User-agent"), "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        self.assertIsNone(request.get_header("Authorization"))
        self.assertEqual(self.download.call_args.kwargs["timeout"], 20)
        self.assertTrue(ok)
        self.assertEqual(self.target.read_bytes(), source)
        self.assertEqual(self.target.with_suffix(".mq5.bak").read_bytes(), b"old source")
        self.compile.assert_called_once()
        self.restart.assert_called_once()

    def test_rejected_download_preserves_running_expert(self):
        self.download.side_effect = urllib.error.HTTPError("asset", 403, "Forbidden", None, None)
        with self.assertRaises(urllib.error.HTTPError):
            self.env["task_update_ea"]()
        self.assertEqual(self.target.read_bytes(), b"old source")
        self.compile.assert_not_called()
        self.restart.assert_not_called()


if __name__ == "__main__":
    unittest.main()