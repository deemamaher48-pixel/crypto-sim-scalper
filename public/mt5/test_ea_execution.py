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

if __name__ == '__main__': unittest.main()
