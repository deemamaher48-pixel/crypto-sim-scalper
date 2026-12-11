"""Execute real delivery retry helper with no network or broker access."""
import ast
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

class OutboxTests(unittest.TestCase):
    def helper(self, status):
        tree = ast.parse(Path(__file__).with_name('relay_simple.py').read_text())
        nodes = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'flush_outbox']
        clock = [0.0]
        api = Mock(return_value=(status, {}))
        env = {'api': api, 'time': SimpleNamespace(monotonic=lambda: clock[0]),
               'jsave': Mock(), 'PENDING_RESULTS': None, 'log': Mock()}
        exec(compile(ast.Module(body=nodes, type_ignores=[]), 'relay', 'exec'), env)
        return env['flush_outbox'], api, clock

    def test_bad_request_is_terminal(self):
        flush, api, _ = self.helper(400)
        box = {'cmd': {'success': True}}
        flush(box, {}, 0)
        self.assertEqual(box, {})
        api.assert_called_once()

    def test_server_error_waits_five_seconds_and_keeps_result(self):
        flush, api, clock = self.helper(503)
        box = {'cmd': {'success': True}}; retry = {}
        flush(box, retry, 0)
        clock[0] = 4.99; flush(box, retry, clock[0])
        self.assertEqual(api.call_count, 1)
        self.assertEqual(box['cmd'], {'success': True})
        clock[0] = 5; flush(box, retry, clock[0])
        self.assertEqual(api.call_count, 2)

    def test_vps_results_use_vps_endpoint(self):
        flush, api, _ = self.helper(200)
        flush({'vps:task': {'task_id': 'task'}}, {}, 0)
        self.assertEqual(api.call_args.args[:2], ('POST', '/vps-result'))

if __name__ == '__main__': unittest.main()
