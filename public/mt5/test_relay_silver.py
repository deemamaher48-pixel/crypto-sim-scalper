import ast
import unittest
from pathlib import Path

class SilverRelayTests(unittest.TestCase):
    def test_silver_mapping_and_fixed_lot(self):
        tree = ast.parse(Path(__file__).with_name("relay_simple.py").read_text(encoding="utf-8"))
        nodes = [n for n in tree.body if (isinstance(n, ast.FunctionDef) and n.name == "check") or
                 (isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id in ("SYMBOLS", "ACTIONS", "MAX_LOT") for t in n.targets))]
        env = {}
        exec(compile(ast.Module(body=nodes, type_ignores=[]), "relay", "exec"), env)
        self.assertEqual(env["SYMBOLS"]["XAGUSD"], "XAGUSD.INZO")
        command = {"action": "BUY", "symbol": "XAGUSD", "lot": 0.01, "sl": 41.5}
        self.assertIsNone(env["check"](command))
        self.assertEqual(env["check"]({**command, "lot": 0.04}), "silver_lot_required_001")
        self.assertEqual(env["check"]({**command, "symbol": "US100"}), "bad_symbol")

if __name__ == "__main__":
    unittest.main()