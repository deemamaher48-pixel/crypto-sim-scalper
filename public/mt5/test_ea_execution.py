"""Run actual SafeSL and JSON escape function bodies via a small C++ shim.
This tests logic, not MetaEditor compilation or broker execution.
"""
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

class EALogicTests(unittest.TestCase):
    def test_protected_stop_and_json(self):
        source = Path(__file__).with_name('SimpleBridge.mq5').read_text()
        safe = re.search(r'bool SafeSL\(.*?\n}', source, re.S)
        escape = re.search(r'string JsonEscape\(.*?\n}', source, re.S)
        self.assertIsNotNone(safe); self.assertIsNotNone(escape)
        code = r'''
#include <string>
#include <cmath>
#include <cassert>
using string = std::string; using ulong = unsigned long;
int POSITION_SYMBOL=0,SYMBOL_DIGITS=1,POSITION_TYPE=2,POSITION_TYPE_BUY=3,POSITION_SL=4,SYMBOL_BID=5,SYMBOL_ASK=6,SYMBOL_TRADE_STOPS_LEVEL=7,SYMBOL_POINT=8,POSITION_TP=9;
string stopError; double current=100, price=100.05; bool buy=true; int modifications=0;
bool PositionSelectByTicket(ulong){return true;}
string PositionGetString(int){return "XAUUSD";}
long PositionGetInteger(int){return buy?3:0;}
double PositionGetDouble(int k){return k==4?current:120;}
long SymbolInfoInteger(string,int k){return k==1?2:10;}
double SymbolInfoDouble(string,int k){return k==8?0.01:price;}
double NormalizeDouble(double v,int){return v;}
struct Trade { bool PositionModify(ulong,double,double){modifications++;return true;} } trade;
void StringReplace(string& v,const string& from,const string& to){size_t p=0;while((p=v.find(from,p))!=string::npos){v.replace(p,from.size(),to);p+=to.size();}}
'''
        code += safe.group() + '\n' + escape.group() + r'''
int main(){
assert(SafeSL(1,100)); assert(modifications==0);
assert(!SafeSL(1,100.04)); assert(stopError=="sl_too_close");
buy=false; price=99.95; assert(SafeSL(1,100)); assert(modifications==0);
assert(JsonEscape("a\\b\"c\n") == "a\\\\b\\\"c\\n");
}
'''
        with tempfile.TemporaryDirectory() as root:
            path=Path(root); (path/'logic.cpp').write_text(code)
            subprocess.run(['g++',str(path/'logic.cpp'),'-o',str(path/'logic')],check=True,capture_output=True)
            subprocess.run([str(path/'logic')],check=True,capture_output=True)

    def test_opposite_bot_position_blocks_every_strategy(self):
        source = Path(__file__).with_name('SimpleBridge.mq5').read_text()
        guard = re.search(r'bool OppositeBotPositionOpen\(.*?\n}', source, re.S)
        call = re.search(r'if \((StringFind\(cmt, "brain"\) == 0 && OppositeBotPositionOpen\(sym, buy\))\) \{ '
                         r'Reply\(id, false, 0, 0, "opposite_position_open"\); return; }', source)
        self.assertIsNotNone(guard); self.assertIsNotNone(call)
        self.assertLess(source.index('"same_side_unsecured"'), call.start())
        self.assertLess(call.start(), source.index('trade.Buy('))
        code = r'''
#include <string>
#include <vector>
using string = std::string;
int POSITION_COMMENT=0, POSITION_TYPE=1, POSITION_TYPE_BUY=2;
struct P { string sym, comment; bool buy; }; std::vector<P> book; int at=0;
int PositionsTotal(){return (int)book.size();}
string PositionGetSymbol(int i){at=i;return book[i].sym;}
string PositionGetString(int){return book[at].comment;}
long PositionGetInteger(int){return book[at].buy?2:3;}
int StringFind(const string& s,const string& w){size_t p=s.find(w);return p==string::npos?-1:(int)p;}
''' + guard.group() + r'''
bool blocked(string cmt, string sym, bool buy){ return ''' + call.group(1) + r'''; }
int main(){
  for (string open : {"brain fvg", "brain mom", "brain scalp"}) for (string next : {"brain ob", "brain mom", "brain scalp"}) {
    book = {{"XAUUSD", open, false}};
    if (!blocked(next, "XAUUSD", true)) return 1;
    if (blocked(next, "XAUUSD", false)) return 2;
    if (blocked(next, "XAGUSD", true)) return 3;
    book[0].buy = true;
    if (!blocked(next, "XAUUSD", false)) return 4;
  }
  book = {{"XAUUSD", "manual", false}, {"XAUUSD", "", false}, {"XAUUSD", "test manual", false}};
  if (blocked("brain scalp", "XAUUSD", true)) return 5;
  book.push_back({"XAUUSD", "brain mom", false});
  if (blocked("test manual", "XAUUSD", true)) return 6;
  if (!blocked("brain scalp", "XAUUSD", true)) return 7;
}
'''
        with tempfile.TemporaryDirectory() as root:
            path = Path(root); (path/'net.cpp').write_text(code)
            subprocess.run(['g++', str(path/'net.cpp'), '-o', str(path/'net')], check=True, capture_output=True)
            subprocess.run([str(path/'net')], check=True)

if __name__ == '__main__': unittest.main()
