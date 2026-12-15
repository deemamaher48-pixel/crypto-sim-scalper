import ast
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).parent

class EntrySlippageTests(unittest.TestCase):
    def test_actual_ea_numeric_guard(self):
        source = (ROOT / "SimpleBridge.mq5").read_text()
        function = re.search(r"bool EntrySlippageExceeded\([^}]+}", source).group(0)
        # Compile the actual EA's platform-independent function, not a rewritten simulator.
        cases = [
            (True, False, 3700, 3702.50, False),
            (True, False, 3700, 3702.51, True),
            (False, False, 3700, 3697.50, False),
            (False, False, 3700, 3697.49, True),
            (True, True, 43.1, 43.15, False),
            (True, True, 43.1, 43.151, True),
            (False, True, 43.1, 43.05, False),
            (False, True, 43.1, 43.049, True),
            (True, False, 3700, 3690, False),
            (False, True, 43.1, 43.2, False),
            (True, False, 0, 3700, False),
        ]
        checks = []
        for index, (buy, silver, planned, live, expected) in enumerate(cases):
            args = f"{str(buy).lower()}, {str(silver).lower()}, {planned}, {live}"
            checks.append(f"if (EntrySlippageExceeded({args}) != {str(expected).lower()}) return {index + 1};")
        with tempfile.TemporaryDirectory() as tmp:
            cpp, binary = Path(tmp) / "guard.cpp", Path(tmp) / "guard"
            cpp.write_text(function + "\nint main() {" + "".join(checks) + "return 0;}")
            subprocess.run(["g++", str(cpp), "-o", str(binary)], check=True, capture_output=True)
            subprocess.run([str(binary)], check=True)

    def test_relay_serializes_planned_entry_to_actual_ea_file(self):
        tree = ast.parse((ROOT / "relay_simple.py").read_text())
        nodes = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "run_ea"]
        class StopAfterWrite(Exception):
            pass
        def stop(_):
            raise StopAfterWrite()
        with tempfile.TemporaryDirectory() as tmp:
            env = {"FILES": Path(tmp), "os": os, "SYMBOLS": {"XAUUSD": "XAUUSD"}, "time": SimpleNamespace(sleep=stop)}
            exec(compile(ast.Module(body=nodes, type_ignores=[]), "relay", "exec"), env)
            with self.assertRaises(StopAfterWrite):
                env["run_ea"]({"command_id": "guard-test", "action": "BUY", "symbol": "XAUUSD", "planned_entry": 3700.25})
            payload = (Path(tmp) / "cmd_guard-test.txt").read_text()
            self.assertIn("planned_entry=3700.25\n", payload)

if __name__ == "__main__":
    unittest.main()
