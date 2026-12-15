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
        # v18 execution guards must exist and be wired into the entry path.
        for needle in ("momentum_other_metal_open", "opposite_swing_unsecured", "bool UnprotectedOppositeSwing(", "bool MomentumOpenAnywhere("):
            self.assertIn(needle, source)
        # Compile the actual EA's platform-independent function, not a rewritten simulator.
        cases = [
            # (buy, silver, planned, live, slPts, expected)
            (True, False, 3700, 3702.50, 10, False),   # gold scalp (10 stop): floor stays 2.50
            (True, False, 3700, 3702.51, 10, True),
            (False, False, 3700, 3697.50, 10, False),
            (False, False, 3700, 3697.49, 10, True),
            (True, False, 3700, 3703.50, 15, False),   # swing 15 stop: 25% = 3.75 allows a 3.50 slip
            (True, False, 3700, 3703.76, 15, True),
            (True, False, 3700, 3706.00, 40, False),   # ceiling 6.00
            (True, False, 3700, 3706.01, 40, True),
            (True, True, 43.1, 43.15, 0.1, False),     # silver floor 0.05
            (True, True, 43.1, 43.151, 0.1, True),
            (False, True, 43.1, 43.0, 0.4, False),     # silver 25% of 0.40 = 0.10
            (False, True, 43.1, 42.94, 1.0, True),     # silver ceiling 0.15
            (True, False, 3700, 3702.51, 0, True),     # unknown stop: fixed floor
            (True, False, 3700, 3690, 10, False),      # favourable move
            (True, False, 0, 3700, 10, False),         # legacy command without planned entry
        ]
        checks = []
        for index, (buy, silver, planned, live, sl_pts, expected) in enumerate(cases):
            args = f"{str(buy).lower()}, {str(silver).lower()}, {planned}, {live}, {sl_pts}"
            checks.append(f"if (EntrySlippageExceeded({args}) != {str(expected).lower()}) return {index + 1};")
        with tempfile.TemporaryDirectory() as tmp:
            cpp, binary = Path(tmp) / "guard.cpp", Path(tmp) / "guard"
            cpp.write_text("#include <algorithm>\n#define MathMin std::min\n#define MathMax std::max\n" + function + "\nint main() {" + "".join(checks) + "return 0;}")
            subprocess.run(["g++", str(cpp), "-o", str(binary)], check=True, capture_output=True)
            subprocess.run([str(binary)], check=True)

    def test_actual_entry_call_compares_bid_for_both_sides(self):
        source = (ROOT / "SimpleBridge.mq5").read_text()
        function = re.search(r"bool EntrySlippageExceeded\([^}]+}", source).group(0)
        call = re.search(r"if \((EntrySlippageExceeded\([^\n]+\))\) \{", source).group(1)
        checks = []
        # Execute the actual call site: spread alone must not consume the adverse-movement cap.
        for buy, bid, expected in [(True, 43.1, False), (False, 43.1, False),
                                   (True, 43.15, False), (False, 43.05, False),
                                   (True, 43.151, True), (False, 43.049, True)]:
            checks.append("{ bool buy = " + str(buy).lower() + "; Quote quote{" + str(bid) + ", " + str(bid + 0.038) + "}; "
                          "double px = buy ? quote.ask : quote.bid; if (" + call + " != " + str(expected).lower() + ") return 1; }")
        with tempfile.TemporaryDirectory() as tmp:
            cpp, binary = Path(tmp) / "entry.cpp", Path(tmp) / "entry"
            cpp.write_text("#include <algorithm>\n#define MathMin std::min\n#define MathMax std::max\n"
                           + function + "\nstruct Quote { double bid, ask; };\nint main() { int sym = 1, silverSym = 1; "
                           "double plannedEntry = 43.1, slPts = 0.1; " + "".join(checks) + "return 0;}")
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
