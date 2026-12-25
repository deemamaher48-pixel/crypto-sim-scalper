"""Smart Sync tests run actual helpers/loop without credentials or MT5 orders."""
import ast
import http.client
import json
import os
import tempfile
import threading
import unittest
import urllib.parse
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

SOURCE = Path(__file__).with_name("relay_simple.py")
MONDAY = 4 * 86400 + 12 * 3600

class StopLoop(BaseException): pass

def helpers(names, env):
    tree = ast.parse(SOURCE.read_text())
    nodes = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in names or
             isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id.endswith("_SEC") for t in n.targets)]
    exec(compile(ast.Module(body=nodes, type_ignores=[]), "relay", "exec"), env)
    return env

class RelayTimingTests(unittest.TestCase):
    def test_cadence_and_cron_boundaries(self):
        clock = [MONDAY]
        env = helpers({"market_weekend", "cadence"}, {"time": SimpleNamespace(time=lambda: clock[0], monotonic=lambda: 100)})
        for sec, active, idle in [(1.99, 2, 3.5), (2, 1, 1), (14.99, 1, 1), (15, 2, 3.5)]:
            clock[0] = MONDAY + sec
            self.assertEqual(env['cadence'](True), (4, active))
            self.assertEqual(env['cadence'](), (12, idle))
        self.assertEqual(env['cadence'](False, 101), (4, 2))
        self.assertEqual(env['cadence'](False, 100), (12, 3.5))

    def test_weekend_overrides_open_position_and_hold(self):
        env = helpers({"market_weekend", "cadence"}, {"time": SimpleNamespace(time=lambda: 2*86400+12*3600+2, monotonic=lambda: 100)})
        self.assertEqual(env['cadence'](True, 200), (30, 15))
        # Friday/Sunday boundaries are UTC, independent of VPS local time.
        self.assertFalse(env['market_weekend'](86400+21.5*3600-1))
        self.assertTrue(env['market_weekend'](86400+21.5*3600))
        self.assertTrue(env['market_weekend'](3*86400+21.5*3600-1))
        self.assertFalse(env['market_weekend'](3*86400+21.5*3600))

    def test_snapshot_dedup_heartbeat_and_candle_change(self):
        with tempfile.TemporaryDirectory() as tmp:
            snap = Path(tmp)/'snapshot.json'; candles = Path(tmp)/'candles.json'
            snap.write_text('{}'); candles.write_text('{}')
            env = helpers({'snapshot_mtime', 'status_due'}, {'SNAPSHOT': snap, 'CANDLES': candles})
            stamp = env['snapshot_mtime']()
            self.assertFalse(env['status_due'](4, 0, stamp, 4))
            self.assertFalse(env['status_due'](14.99, 0, stamp, 4))
            self.assertTrue(env['status_due'](15, 0, stamp, 4))
            self.assertTrue(env['status_due'](0, float('-inf'), 0, 4))
            os.utime(candles, ns=(stamp[1]+1, stamp[1]+1))
            self.assertFalse(env['status_due'](3.99, 0, stamp, 4))
            self.assertTrue(env['status_due'](4, 0, stamp, 4))

    def run_loop(self, commands=True, duration=5, request_duration=0, changing=True, positions=False, weekend=False):
        clock = [MONDAY if not weekend else 2*86400+12*3600]
        start=clock[0]; uploads=[]; polls=[]
        command={'command_id': 'same-command', 'action':'BUY', 'symbol':'XAUUSD', 'expires_at':'2026-11-28T00:00:00Z'}
        def sleep(seconds):
            clock[0]+=seconds
            if clock[0]>=start+duration: raise StopLoop()
        def api(method, path, body=None):
            if path=='/status': uploads.append(round(clock[0]-start, 2)); clock[0]+=request_duration
            if path=='/pending':
                polls.append(clock[0]-start)
                return 200, {'server_time':'2026-11-27T00:00:00Z', 'commands':[command] if commands else []}
            return 200, {}
        with tempfile.TemporaryDirectory() as tmp:
            files=Path(tmp); snap=files/'snapshot.json'; snap.write_text('{}')
            execute=MagicMock(return_value={'command_id':'same-command', 'success':True})
            payload={'connected':True, 'positions':[{'comment':'brain swing'}] if positions else []}
            env={'time':SimpleNamespace(time=lambda:clock[0], monotonic=lambda:clock[0], sleep=sleep),
                 'sys':SimpleNamespace(argv=[]), 'threading':SimpleNamespace(Thread=MagicMock()),
                 'FILES':files, 'DONE':files/'done', 'PENDING_RESULTS':files/'results', 'SNAPSHOT':snap,
                 'CANDLES':files/'missing', 'STALE_SEC':90, 'DRY':False, '_update_request':None,
                 '_bot_tickets':set(), 'log':MagicMock(), 'vps_loop':lambda:None, 'start_media_worker':lambda:None,
                 'jload':lambda p,d:payload.copy() if p==snap else d, 'jsave':MagicMock(),
                 'ea_alive':lambda:True, 'api':api, 'iso':lambda s:datetime.fromisoformat(s.replace('Z','+00:00')),
                 'check':lambda c:None, 'run_ea':execute, 'snapshot_mtime':lambda:clock[0] if changing else 1}
            helpers({'main','cadence','market_weekend','status_due','flush_outbox','reap_late_results'},env)
            with self.assertRaises(StopLoop): env['main']()
            return uploads,polls,execute

    def test_result_forces_snapshot_and_duplicate_command_executes_once(self):
        uploads,_,execute=self.run_loop()
        self.assertEqual(uploads[:2], [0,0.1])
        execute.assert_called_once()
        self.assertGreaterEqual(uploads[2]-uploads[1],4)

    def test_slow_upload_does_not_catch_up_in_burst(self):
        uploads,_,_=self.run_loop(commands=False, positions=True, duration=10, request_duration=.5)
        self.assertGreaterEqual(uploads[1]-uploads[0],4.5)

    def test_idle_status_and_weekend_status(self):
        uploads,_,_=self.run_loop(commands=False,duration=25)
        self.assertEqual(len(uploads),3)
        self.assertGreaterEqual(uploads[1],12)
        uploads,_,_=self.run_loop(commands=False,positions=True,weekend=True,duration=61)
        self.assertEqual(len(uploads),3)
        self.assertGreaterEqual(uploads[1],30)

    def test_unchanged_file_is_not_uploaded_before_heartbeat(self):
        uploads,_,_=self.run_loop(commands=False,positions=True,changing=False,duration=31)
        self.assertEqual(len(uploads),3)
        self.assertGreaterEqual(uploads[1],15)

class ResultRecoveryTests(unittest.TestCase):
    def test_late_success_replaces_timeout_and_is_durable_and_once(self):
        with tempfile.TemporaryDirectory() as tmp:
            files=Path(tmp); result=files/'res_late.txt'
            result.write_text('success=1\nticket=123\nprice=3700.5\n')
            box={'late':{'success':False,'error':'ea_timeout_check_mt5'}}; retry={'late':99}
            save=MagicMock(side_effect=lambda *args:self.assertTrue(result.exists()))
            env=helpers({'parse_res_file','reap_late_results'}, {'FILES':files,'PENDING_RESULTS':files/'box','jsave':save,'log':MagicMock()})
            self.assertTrue(env['reap_late_results'](box,retry))
            self.assertEqual(box['late'],{'command_id':'late','success':True,'ticket':123,'price':3700.5})
            self.assertEqual(retry,{})
            self.assertFalse(result.exists())
            self.assertFalse(env['reap_late_results'](box,retry)); save.assert_called_once()

    def test_persistence_failure_keeps_reply_for_next_loop(self):
        with tempfile.TemporaryDirectory() as tmp:
            files=Path(tmp); result=files/'res_late.txt'; result.write_text('success=1\n')
            env=helpers({'parse_res_file','reap_late_results'}, {'FILES':files,'PENDING_RESULTS':files/'box',
                         'jsave':MagicMock(side_effect=OSError('disk')),'log':MagicMock()})
            self.assertFalse(env['reap_late_results']({},{})); self.assertTrue(result.exists())

    def test_fast_poll_then_full_35_second_timeout(self):
        with tempfile.TemporaryDirectory() as tmp:
            sleeps=[]
            env=helpers({'run_ea','parse_res_file'}, {'FILES':Path(tmp),'SYMBOLS':{'XAUUSD':'XAUUSD'},
                       'os':os,'time':SimpleNamespace(sleep=sleeps.append)})
            result=env['run_ea']({'command_id':'wait','symbol':'XAUUSD','action':'BUY'})
            self.assertEqual(sleeps[:40],[.05]*40); self.assertEqual(sleeps[40:],[.1]*330)
            self.assertAlmostEqual(sum(sleeps),35)
            self.assertEqual(result['error'],'ea_not_running')

class KeepAliveTests(unittest.TestCase):
    def setup_api(self, connections):
        constructor=MagicMock(side_effect=connections)
        env=helpers({'api'}, {'http':SimpleNamespace(client=SimpleNamespace(HTTPSConnection=constructor,HTTPException=http.client.HTTPException)),
              'urllib':SimpleNamespace(parse=urllib.parse), 'json':json,'BASE':'https://example.invalid/api/public/mt5',
              'KEY':'test-only', '_api_lock':threading.Lock(), '_api_connection':None})
        return env['api'], constructor

    def connection(self, status=200, close=False):
        conn=MagicMock(); conn.getresponse.return_value=SimpleNamespace(status=status,will_close=close,read=lambda:b'{"ok":true}')
        return conn

    def test_connection_reused_and_http_errors_not_retried(self):
        conn=self.connection(); api,constructor=self.setup_api([conn])
        self.assertEqual(api('GET','/pending'),(200,{'ok':True}))
        conn.getresponse.return_value.status=401
        self.assertEqual(api('POST','/status',{}),(401,{}))
        constructor.assert_called_once(); self.assertEqual(conn.request.call_count,2)
        self.assertEqual(conn.request.call_args.args[1],'/api/public/mt5/status')

    def test_closed_connection_reconnects_once(self):
        first=self.connection(); second=self.connection(); first.request.side_effect=http.client.RemoteDisconnected()
        api,constructor=self.setup_api([first,second])
        self.assertEqual(api('GET','/pending')[0],200); first.close.assert_called_once()
        self.assertEqual(constructor.call_count,2)
        second.request.side_effect=OSError('offline')
        third=self.connection(); third.request.side_effect=OSError('offline')
        api,constructor=self.setup_api([second,third])
        self.assertEqual(api('POST','/status',{})[0],0); self.assertEqual(constructor.call_count,2)

    def test_server_will_close_drops_connection(self):
        first=self.connection(close=True); second=self.connection(); api,constructor=self.setup_api([first,second])
        api('GET','/pending'); api('GET','/pending')
        first.close.assert_called_once(); self.assertEqual(constructor.call_count,2)

if __name__=='__main__': unittest.main()

class SidecarAndEATimingTests(unittest.TestCase):
    def test_media_heartbeat_45_and_jobs_5_or_120(self):
        import sys
        from unittest.mock import patch
        tree=ast.parse(Path(__file__).with_name('media_worker.py').read_text())
        main=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='main')
        heartbeat=next(n for n in main.body if isinstance(n,ast.FunctionDef) and n.name=='heartbeat')
        helpers=[n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name in ('is_market_weekend','media_poll_interval')]
        for weekend, expected in [(False,5),(True,120)]:
            with tempfile.TemporaryDirectory() as tmp:
                sleeps=[]
                def sleep(sec): sleeps.append(sec); raise StopLoop()
                relay=SimpleNamespace(KEY=None,HOME=Path(tmp),FILES=Path(tmp),load_key=lambda:'test-only',
                    market_weekend=lambda:weekend,api=lambda *a:(200,{}),ea_alive=lambda:True,log=MagicMock())
                env={'os':SimpleNamespace(name='posix'),'threading':SimpleNamespace(Thread=MagicMock()),
                     'read_json':lambda p,d:d,'write_json':MagicMock(),'time':SimpleNamespace(sleep=sleep,time=lambda:0)}
                exec(compile(ast.Module(body=helpers+[main],type_ignores=[]),'media','exec'),env)
                with patch.dict(sys.modules,{'relay_simple':relay}):
                    with self.assertRaises(StopLoop): env['main']()
                self.assertEqual(sleeps,[expected])
                env.update({'relay':relay,'Path':Path,'VERSION':'test'})
                exec(compile(ast.Module(body=[heartbeat],type_ignores=[]),'media','exec'),env)
                with patch.dict(sys.modules,{'PIL':SimpleNamespace(),'imageio_ffmpeg':SimpleNamespace(get_ffmpeg_exe=lambda:'/none')}):
                    with self.assertRaises(StopLoop): env['heartbeat']()
                self.assertEqual(sleeps[-1],45)

    def test_actual_ea_tick_and_snapshot_conditions(self):
        import re, subprocess
        source=Path(__file__).with_name('SimpleBridge.mq5').read_text()
        tick=re.search(r'void OnTick\(\) \{[^}]+}',source).group(0)
        condition=re.search(r'if \((TimeLocal\(\) - lastSnap >= [^\n]+?)\) \{ WriteSnapshot',source).group(1)
        timer=re.search(r'if \(!EventSetMillisecondTimer\(200\)\) \{[^}]+}',source).group(0)
        cpp='''using ulong = unsigned long; ulong now=0, lastRun=0; int runs=0;
ulong GetTickCount64(){return now;} void OnTimer(){runs++;lastRun=now;}
long lastSnap=100, local=100; int positions=0; long TimeLocal(){return local;} int PositionsTotal(){return positions;}
int ms=0,sec=0; bool msOk=true; bool EventSetMillisecondTimer(int x){ms=x;return msOk;}
bool EventSetTimer(int x){sec=x;return true;} void Print(const char*){}
'''+tick+'\nbool due(){return '+condition+';}\nvoid init(){'+timer+'}\n'+'''
int main(){ now=199;OnTick();if(runs) return 1;now=200;OnTick();if(runs!=1) return 2;
now=399;OnTick();if(runs!=1) return 3;now=400;OnTick();if(runs!=2) return 4;
positions=1;local=103;if(due())return 5;local=104;if(!due())return 6;
positions=0;local=109;if(due())return 7;local=110;if(!due())return 8;
init();if(ms!=200 || sec) return 9;msOk=false;init();if(sec!=1) return 10;return 0;}
'''
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'timer.cpp'; binary=Path(tmp)/'timer';path.write_text(cpp)
            subprocess.run(['g++',str(path),'-o',str(binary)],check=True,capture_output=True)
            subprocess.run([str(binary)],check=True)
