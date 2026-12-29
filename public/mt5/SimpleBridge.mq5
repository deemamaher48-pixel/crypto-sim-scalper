// SimpleBridge v18.3: one bot direction per metal; any opposite bot ticket blocks a new entry, secured or not.
// SimpleBridge v18.2 (P8 Smart Sync): synchronized timing; entry slippage still compares Bid to Bid.
// SimpleBridge v18 (P8): stop-relative slippage cap, one momentum ticket across metals, no scalp/momentum against an unsecured swing.
// SimpleBridge v17: resolves broker metal names, single instance, atomic command claim/reply, id replay cache.
// SimpleBridge v16: accepts plain or broker metal names.
// SimpleBridge v15: cross-strategy same-side entries require existing broker stops at entry or better. Demo only.
// - SL/TP re-anchored on the broker's real fill price when sl_pts/tp_pts are given.
// - CLOSE / BREAKEVEN with ticket=0 apply to every position on the symbol.
// - One position per strategy; another strategy on the same side waits for broker-confirmed protection.
#property strict
#include <Trade/Trade.mqh>
CTrade trade;
long mediaChart = 0; string mediaRequest = ""; datetime mediaStarted = 0; bool mediaShot = false;
input double MaxLot = 1.00;   // gold lot cap
input string CandleSymbol = "XAUUSD"; // gold candles sent to the cloud bot
input string SilverSymbol = "XAGUSD";
input int    MaxPositions = 1;   // per strategy and symbol: one swing + one scalp + one momentum at most
input double BeLockPts = 0.2;          // break-even locks this profit (price units for gold)
input double MaxSpreadPts = 0.4;       // skip new entries when spread is wider (gold)
input double SilverBeLockPts = 0.02;   // 2 cents break-even lock on silver ($1 on 0.01)
input double SilverMaxSpreadPts = 0.05;// 5 cents max spread on silver

string goldSym = "", silverSym = "";
bool SymOk(string s) { if (s == "" || !SymbolSelect(s, true)) return false; return SymbolInfoDouble(s, SYMBOL_BID) > 0 || SymbolInfoInteger(s, SYMBOL_DIGITS) > 0; }
// Tries the input, the plain name, the .INZO name, then any Market Watch symbol starting with the base.
string ResolveSymbol(string pref, string base) {
   if (SymOk(pref)) return pref;
   if (SymOk(base)) return base;
   if (SymOk(base + ".INZO")) return base + ".INZO";
   for (int i = 0; i < SymbolsTotal(false); i++) { string n = SymbolName(i, false); if (StringFind(n, base) == 0 && SymOk(n)) return n; }
   return pref;
}
// Replay cache: the same command id returns its first result instead of executing again.
string seenId[20], seenRes[20]; int seenN = 0;
long instanceId = 0; bool isOwner = false; string stopError = "";

// Move SL only toward profit (never loosen the hard stop).
bool SafeSL(ulong tk, double newSl) {
   stopError = "";
   if (!PositionSelectByTicket(tk)) { stopError = "position_not_found"; return false; }
   string sy = PositionGetString(POSITION_SYMBOL);
   int d = (int)SymbolInfoInteger(sy, SYMBOL_DIGITS);
   bool b = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY;
   double cur = PositionGetDouble(POSITION_SL), px = b ? SymbolInfoDouble(sy, SYMBOL_BID) : SymbolInfoDouble(sy, SYMBOL_ASK);
   double minD = (SymbolInfoInteger(sy, SYMBOL_TRADE_STOPS_LEVEL) + 1) * SymbolInfoDouble(sy, SYMBOL_POINT);
   newSl = NormalizeDouble(newSl, d);
   if (cur > 0 && (b ? newSl <= cur : newSl >= cur)) return true;
   if (b ? newSl > px - minD : newSl < px + minD) { stopError = "sl_too_close"; return false; }
   return trade.PositionModify(tk, newSl, PositionGetDouble(POSITION_TP));
}
bool LockBE(ulong tk) {
   if (!PositionSelectByTicket(tk)) return false;
   bool b = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY; double o = PositionGetDouble(POSITION_PRICE_OPEN);
   string sy = PositionGetString(POSITION_SYMBOL);
   double bl = (sy == silverSym) ? SilverBeLockPts : BeLockPts;
   if (SafeSL(tk, b ? o + bl : o - bl)) return true;
   return SafeSL(tk, o); // price too close for +lock: fall back to entry
}
// v8: no EA trailing/TP extension — the cloud brain manages stops on 1H structure.
datetime lastSnap = 0;

// Smart Sync: 200ms command timer, ticks throttled, never exits on errors.
bool busy = false; ulong lastRun = 0;
int OnInit() {
   // Single instance: a live heartbeat from another chart means this copy must not compete for commands.
   instanceId = (long)(ChartID() % 1000000000); // fits a double exactly
   if (GlobalVariableCheck("MT5XDIAB_owner") && (long)GlobalVariableGet("MT5XDIAB_owner") != instanceId &&
       TimeLocal() - (datetime)GlobalVariableGet("MT5XDIAB_beat") < 10) {
      Print("SimpleBridge already running on another chart - removing this copy");
      ExpertRemove(); return INIT_SUCCEEDED;
   }
   GlobalVariableSet("MT5XDIAB_owner", (double)instanceId); GlobalVariableSet("MT5XDIAB_beat", (double)TimeLocal());
   isOwner = true;
   // work files exist only before execution; restore unread claims without overwriting a new command.
   string oldWork; long oldSearch = FileFindFirst("work_*.txt", oldWork, FILE_COMMON);
   if (oldSearch != INVALID_HANDLE) {
      do {
         string cmd = "cmd_" + StringSubstr(oldWork, 5);
         if (FileIsExist(cmd, FILE_COMMON)) FileDelete(oldWork, FILE_COMMON);
         else if (!FileMove(oldWork, FILE_COMMON, cmd, FILE_COMMON)) Print("Unread claim recovery failed: ", oldWork);
      } while (FileFindNext(oldSearch, oldWork));
      FileFindClose(oldSearch);
   }
   goldSym = ResolveSymbol(CandleSymbol, "XAUUSD"); silverSym = ResolveSymbol(SilverSymbol, "XAGUSD");
   Print("SimpleBridge symbols: gold=", goldSym, " silver=", silverSym);
   trade.SetDeviationInPoints(50);
   if (!EventSetMillisecondTimer(200)) {
      if (!EventSetTimer(1)) Print("SimpleBridge: timer failed, retrying on ticks");
   }
   SymbolSelect(goldSym, true); SymbolSelect(silverSym, true);
   WriteSnapshot();
   int mh = FileOpen("media_capable.txt", FILE_WRITE | FILE_TXT | FILE_COMMON);
   if (mh != INVALID_HANDLE) { FileWriteString(mh, "14"); FileClose(mh); }
   return INIT_SUCCEEDED; // never fail init: keeps the EA on the chart
}
void OnTick() { if (GetTickCount64() - lastRun >= 200) OnTimer(); } // at most once per 200ms
void OnDeinit(const int r) { EventKillTimer(); if (isOwner && GlobalVariableCheck("MT5XDIAB_owner") && (long)GlobalVariableGet("MT5XDIAB_owner") == instanceId) GlobalVariableDel("MT5XDIAB_owner"); if (isOwner) FileDelete("media_capable.txt", FILE_COMMON); if (mediaChart > 0) ChartClose(mediaChart); Print("SimpleBridge removed, reason=", r); }

string Get(string &keys[], string &vals[], string k) {
   for (int i = 0; i < ArraySize(keys); i++) if (keys[i] == k) return vals[i];
   return "";
}

void WriteReply(string id, string body) {
   // Atomic: write .tmp then move, so the relay never reads a half-written reply.
   int h = FileOpen("res_" + id + ".tmp", FILE_WRITE | FILE_TXT | FILE_ANSI | FILE_COMMON);
   if (h == INVALID_HANDLE) return;
   FileWriteString(h, body); FileClose(h);
   FileMove("res_" + id + ".tmp", FILE_COMMON, "res_" + id + ".txt", FILE_COMMON | FILE_REWRITE);
}
void Reply(string id, bool ok, ulong ticket, double price, string err) {
   string body = "success=" + (ok ? "1" : "0") + "\nticket=" + IntegerToString((long)ticket) + "\nprice=" + DoubleToString(price, 5) + "\nerror=" + err + "\n";
   if (ok) { int k = seenN % 20; seenId[k] = id; seenRes[k] = body; seenN++; } // only successes are cached; failures may be retried
   WriteReply(id, body);
}

// Bot strategy of a comment: 1 = "brain scalp...", 2 = "brain mom...", 0 = other "brain..." (swing).
int StrategyOf(string c) {
   if (StringFind(c, "brain scalp") == 0) return 1;
   if (StringFind(c, "brain mom news") == 0) return 3;
   if (StringFind(c, "brain mom") == 0) return 2;
   return 0;
}
// Counts only bot positions of the same strategy. Manual trades never block bot entries.
int CountOn(string sym, int strat) {
   int n = 0;
   for (int i = PositionsTotal() - 1; i >= 0; i--) {
      if (PositionGetSymbol(i) != sym) continue;
      string c = PositionGetString(POSITION_COMMENT);
      if (StringFind(c, "brain") != 0) continue;
      if (StrategyOf(c) == strat) n++;
   }
   return n;
}

// Final execution-side guard: catches two commands delivered together or a stale cloud snapshot.
bool UnprotectedSameSide(string sym, bool buy) {
   for (int i = PositionsTotal() - 1; i >= 0; i--) {
      if (PositionGetSymbol(i) != sym) continue;
      if (StringFind(PositionGetString(POSITION_COMMENT), "brain") != 0) continue;
      bool existingBuy = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY;
      if (existingBuy != buy) continue;
      double entry = PositionGetDouble(POSITION_PRICE_OPEN), sl = PositionGetDouble(POSITION_SL);
      if (sl <= 0 || (buy ? sl < entry : sl > entry)) return true;
   }
   return false;
}

// v18.3: one direction per metal across all bot strategies; manual trades are ignored.
bool OppositeBotPositionOpen(string sym, bool buy) {
   for (int i = PositionsTotal() - 1; i >= 0; i--) {
      if (PositionGetSymbol(i) != sym) continue;
      if (StringFind(PositionGetString(POSITION_COMMENT), "brain") != 0) continue;
      bool existingBuy = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY;
      if (existingBuy != buy) return true;
   }
   return false;
}

// v18: scalp/momentum never open against a swing whose broker stop has not reached entry.
bool UnprotectedOppositeSwing(string sym, bool buy) {
   for (int i = PositionsTotal() - 1; i >= 0; i--) {
      if (PositionGetSymbol(i) != sym) continue;
      string c = PositionGetString(POSITION_COMMENT);
      if (StringFind(c, "brain") != 0 || StrategyOf(c) != 0) continue;
      bool existingBuy = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY;
      if (existingBuy == buy) continue;
      double entry = PositionGetDouble(POSITION_PRICE_OPEN), sl = PositionGetDouble(POSITION_SL);
      if (sl <= 0 || (existingBuy ? sl < entry : sl > entry)) return true;
   }
   return false;
}
// v18: one momentum ticket across both metals (news trades are a separate strategy).
bool MomentumOpenAnywhere() {
   for (int i = PositionsTotal() - 1; i >= 0; i--) {
      string s = PositionGetSymbol(i);
      if (s != goldSym && s != silverSym) continue;
      string c = PositionGetString(POSITION_COMMENT);
      if (StringFind(c, "brain") == 0 && StrategyOf(c) == 2) return true;
   }
   return false;
}

// Today's closed positions with real broker net profit (profit + commission + swap), keyed by position id.
string DealsJson() {
   datetime now = TimeCurrent(), from = now - 3 * 86400;  // 72h: closes the midnight gap; ledger dedupes
   if (!HistorySelect(from, now + 60)) return "";
   ulong ids[]; double pl[]; bool closed[]; double px[]; long rs[];
   for (int i = HistoryDealsTotal() - 1; i >= 0; i--) {
      ulong d = HistoryDealGetTicket(i); if (d == 0) continue;
      long e = HistoryDealGetInteger(d, DEAL_ENTRY);
      long t = HistoryDealGetInteger(d, DEAL_TYPE);
      if (t != DEAL_TYPE_BUY && t != DEAL_TYPE_SELL) continue;
      ulong p = (ulong)HistoryDealGetInteger(d, DEAL_POSITION_ID);
      int k = -1; for (int j = 0; j < ArraySize(ids); j++) if (ids[j] == p) { k = j; break; }
      if (k < 0) { k = ArraySize(ids); if (k >= 100) continue; ArrayResize(ids, k + 1); ArrayResize(pl, k + 1); ArrayResize(closed, k + 1); ArrayResize(px, k + 1); ArrayResize(rs, k + 1); ids[k] = p; pl[k] = 0; closed[k] = false; px[k] = 0; rs[k] = 0; }
      pl[k] += HistoryDealGetDouble(d, DEAL_COMMISSION) + HistoryDealGetDouble(d, DEAL_SWAP);
      if (e == DEAL_ENTRY_OUT || e == DEAL_ENTRY_OUT_BY) {
         pl[k] += HistoryDealGetDouble(d, DEAL_PROFIT);
         px[k] = HistoryDealGetDouble(d, DEAL_PRICE);
         rs[k] = HistoryDealGetInteger(d, DEAL_REASON);
         closed[k] = true;
      }
   }
   string out = "";
   for (int j = 0; j < ArraySize(ids); j++) {
      if (!closed[j] || PositionSelectByTicket(ids[j])) continue;
      if (out != "") out += ",";
      out += "{\"ticket\":" + IntegerToString((long)ids[j]) + ",\"profit\":" + DoubleToString(pl[j], 2);
      if (px[j] > 0) out += ",\"close_price\":" + DoubleToString(px[j], 5);
      if (rs[j] > 0) out += ",\"reason\":" + IntegerToString(rs[j]);
      out += "}";
   }
   return out;
}

string JsonEscape(string value) {
   StringReplace(value, "\\", "\\\\");
   StringReplace(value, "\"", "\\\"");
   StringReplace(value, "\r", "\\r"); StringReplace(value, "\n", "\\n"); StringReplace(value, "\t", "\\t");
   return value;
}
void WriteSnapshot() {
   string pos = "";
   for (int i = 0; i < PositionsTotal(); i++) {
      string s = PositionGetSymbol(i); if (s == "") continue;
      if (pos != "") pos += ",";
      int dg = (int)SymbolInfoInteger(s, SYMBOL_DIGITS);
      pos += "{\"ticket\":" + IntegerToString(PositionGetInteger(POSITION_TICKET)) +
             ",\"symbol\":\"" + s + "\",\"type\":\"" + (PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY ? "BUY" : "SELL") +
             "\",\"volume\":" + DoubleToString(PositionGetDouble(POSITION_VOLUME), 2) +
             ",\"price_open\":" + DoubleToString(PositionGetDouble(POSITION_PRICE_OPEN), dg) +
             ",\"price_current\":" + DoubleToString(PositionGetDouble(POSITION_PRICE_CURRENT), dg) +
             ",\"sl\":" + DoubleToString(PositionGetDouble(POSITION_SL), dg) +
             ",\"tp\":" + DoubleToString(PositionGetDouble(POSITION_TP), dg) +
             ",\"profit\":" + DoubleToString(PositionGetDouble(POSITION_PROFIT), 2) +
             ",\"comment\":\"" + JsonEscape(PositionGetString(POSITION_COMMENT)) + "\"}";
   }
   double spr = SymbolInfoDouble(goldSym, SYMBOL_ASK) - SymbolInfoDouble(goldSym, SYMBOL_BID);
   string js = "{\"instruments\":{\"XAUUSD\":" + InstrumentJson(goldSym) + ",\"XAGUSD\":" + InstrumentJson(silverSym) + "},\"connected\":" + (TerminalInfoInteger(TERMINAL_CONNECTED) ? "true" : "false") + ",\"spread\":" + DoubleToString(spr, 2) + ",\"balance\":" + DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE), 2) +
               ",\"equity\":" + DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY), 2) +
               ",\"free_margin\":" + DoubleToString(AccountInfoDouble(ACCOUNT_MARGIN_FREE), 2) +
               ",\"positions\":[" + pos + "],\"deals\":[" + DealsJson() + "]}";
   int h = FileOpen("snapshot.tmp", FILE_WRITE | FILE_TXT | FILE_ANSI | FILE_COMMON);
   if (h == INVALID_HANDLE) return;
   FileWriteString(h, js); FileClose(h);
   FileMove("snapshot.tmp", FILE_COMMON, "snapshot.json", FILE_COMMON | FILE_REWRITE);
}

// Broker candles (UTC seconds) for the cloud bot: the bot analyses Inzo bars only, no outside feeds.
datetime lastCandles = 0;
string RatesJson(string sy, ENUM_TIMEFRAMES tf, int n, long off) {
   int dg = (int)SymbolInfoInteger(sy, SYMBOL_DIGITS);
   MqlRates r[]; int got = CopyRates(sy, tf, 0, n, r); string s = "";
   for (int i = 0; i < got; i++) {
      if (i > 0) s += ",";
      s += "[" + IntegerToString((long)r[i].time - off) + "," + DoubleToString(r[i].open, dg) + "," + DoubleToString(r[i].high, dg) + "," +
           DoubleToString(r[i].low, dg) + "," + DoubleToString(r[i].close, dg) + "," + IntegerToString(r[i].tick_volume) + "]";
   }
   return s;
}
string InstrumentJson(string sy) {
   return "{\"tick_size\":" + DoubleToString(SymbolInfoDouble(sy, SYMBOL_TRADE_TICK_SIZE), 8) +
          ",\"tick_value_loss\":" + DoubleToString(SymbolInfoDouble(sy, SYMBOL_TRADE_TICK_VALUE_LOSS), 8) +
          ",\"volume_min\":" + DoubleToString(SymbolInfoDouble(sy, SYMBOL_VOLUME_MIN), 8) +
          ",\"volume_step\":" + DoubleToString(SymbolInfoDouble(sy, SYMBOL_VOLUME_STEP), 8) +
          ",\"spread\":" + DoubleToString(SymbolInfoDouble(sy, SYMBOL_ASK) - SymbolInfoDouble(sy, SYMBOL_BID), 8) +
          ",\"digits\":" + IntegerToString((int)SymbolInfoInteger(sy, SYMBOL_DIGITS)) + "}";
}
string CandleFrames(string sy, long off) {
   MqlTick quote;
   long stamp = 0;
   if (SymbolInfoTick(sy, quote) && quote.time > 0 && TimeTradeServer() - quote.time >= 0 && TimeTradeServer() - quote.time <= 60)
      stamp = (long)TimeGMT() * 1000;
   return "{\"candles_at\":" + IntegerToString(stamp) + ",\"m1\":[" + RatesJson(sy, PERIOD_M1, 120, off) + "],\"m5\":[" + RatesJson(sy, PERIOD_M5, 150, off) + "],\"m15\":[" + RatesJson(sy, PERIOD_M15, 200, off) +
          "],\"h1\":[" + RatesJson(sy, PERIOD_H1, 300, off) + "],\"h4\":[" + RatesJson(sy, PERIOD_H4, 200, off) + "]}";
}
void WriteCandles() {
   long off = (long)(TimeTradeServer() - TimeGMT()); off = (long)MathRound(off / 1800.0) * 1800; // broker server tz -> UTC
   string js = "{\"XAUUSD\":" + CandleFrames(goldSym, off) + ",\"XAGUSD\":" + CandleFrames(silverSym, off) + "}";
   int h = FileOpen("candles.tmp", FILE_WRITE | FILE_TXT | FILE_ANSI | FILE_COMMON);
   if (h == INVALID_HANDLE) return;
   FileWriteString(h, js); FileClose(h);
   FileMove("candles.tmp", FILE_COMMON, "candles.json", FILE_COMMON | FILE_REWRITE);
}

// Bid-to-Bid adverse movement only; spread has its own guard, execution still uses Ask for BUY.
// v18: the cap scales with the stop (25% of it) between the fixed floor and a hard ceiling.
bool EntrySlippageExceeded(bool buy, bool silver, double planned, double live, double slPts) {
   double minCap = silver ? 0.05 : 2.50, maxCap = silver ? 0.15 : 6.00;
   double cap = slPts > 0 ? MathMin(maxCap, MathMax(minCap, 0.25 * slPts)) : minCap;
   return planned > 0 && (buy ? live - planned : planned - live) > cap + 1e-9;
}

void Handle(string cmdFile) {
   // Atomic claim: only the copy that moves cmd_ to work_ may read and execute it.
   string file = "work_" + StringSubstr(cmdFile, 4);
   if (!FileMove(cmdFile, FILE_COMMON, file, FILE_COMMON)) return;
   int h = FileOpen(file, FILE_READ | FILE_TXT | FILE_ANSI | FILE_COMMON);
   if (h == INVALID_HANDLE) { FileMove(file, FILE_COMMON, cmdFile, FILE_COMMON); return; }
   string keys[], vals[];
   while (!FileIsEnding(h)) {
      string line = FileReadString(h); int p = StringFind(line, "=");
      if (p <= 0) continue;
      int n = ArraySize(keys); ArrayResize(keys, n + 1); ArrayResize(vals, n + 1);
      keys[n] = StringSubstr(line, 0, p); vals[n] = StringSubstr(line, p + 1);
   }
   FileClose(h); FileDelete(file, FILE_COMMON);

   string id = Get(keys, vals, "id"), act = Get(keys, vals, "action"), sym = Get(keys, vals, "symbol");
   double lot = StringToDouble(Get(keys, vals, "lot")), sl = StringToDouble(Get(keys, vals, "sl")), tp = StringToDouble(Get(keys, vals, "tp"));
   double slPts = StringToDouble(Get(keys, vals, "sl_pts")), tpPts = StringToDouble(Get(keys, vals, "tp_pts"));
   double plannedEntry = StringToDouble(Get(keys, vals, "planned_entry"));
   ulong ticket = (ulong)StringToInteger(Get(keys, vals, "ticket"));
   string cmt = Get(keys, vals, "comment");
   for (int i = 0; i < 20; i++) if (seenId[i] != "" && seenId[i] == id) { WriteReply(id, seenRes[i]); return; }

   StringToUpper(sym);
   if (sym == "XAGUSD" || StringFind(sym, "XAG") == 0) sym = silverSym;
   else if (sym == "XAUUSD" || sym == "GOLD" || StringFind(sym, "XAU") == 0) sym = goldSym;
   if (AccountInfoInteger(ACCOUNT_TRADE_MODE) != ACCOUNT_TRADE_MODE_DEMO) { Reply(id, false, 0, 0, "not_demo"); return; }
   if (sym != goldSym && sym != silverSym) { Reply(id, false, 0, 0, "bad_symbol"); return; }
   SymbolSelect(sym, true);
   int dg = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
   bool ok = false; stopError = "";

   if (act == "BUY" || act == "SELL") {
      if (sym == silverSym && (lot < 0.00999999 || lot > 0.02000001)) { Reply(id, false, 0, 0, "silver_lot_001_002"); return; }
      if (lot <= 0 || lot > MaxLot) { Reply(id, false, 0, 0, "risk_rules_lot"); return; }
      if (CountOn(sym, StrategyOf(cmt)) >= MaxPositions) { Reply(id, false, 0, 0, "already_open"); return; }
      bool buy = act == "BUY";
      if (StringFind(cmt, "brain") == 0 && UnprotectedSameSide(sym, buy)) { Reply(id, false, 0, 0, "same_side_unsecured"); return; }
      if (StringFind(cmt, "brain") == 0 && OppositeBotPositionOpen(sym, buy)) { Reply(id, false, 0, 0, "opposite_position_open"); return; }
      int strat = StringFind(cmt, "brain") == 0 ? StrategyOf(cmt) : -1;
      if (strat == 2 && MomentumOpenAnywhere()) { Reply(id, false, 0, 0, "momentum_other_metal_open"); return; }
      if ((strat == 1 || strat == 2) && UnprotectedOppositeSwing(sym, buy)) { Reply(id, false, 0, 0, "opposite_swing_unsecured"); return; }
      double spr = SymbolInfoDouble(sym, SYMBOL_ASK) - SymbolInfoDouble(sym, SYMBOL_BID);
      double maxSpr = (sym == silverSym) ? SilverMaxSpreadPts : MaxSpreadPts;
      if (spr > maxSpr) { Reply(id, false, 0, 0, "spread_wide"); return; }
      MqlTick quote;
      if (!SymbolInfoTick(sym, quote) || quote.ask <= 0 || quote.bid <= 0) { Reply(id, false, 0, 0, "no_quote"); return; }
      double px = buy ? quote.ask : quote.bid;
      if (EntrySlippageExceeded(buy, sym == silverSym, plannedEntry, quote.bid, slPts)) {
         Reply(id, false, 0, 0, "slippage_guard_exceeded planned=" + DoubleToString(plannedEntry, dg) + " live=" + DoubleToString(quote.bid, dg)); return;
      }
      if (px <= 0) { Reply(id, false, 0, 0, "no_quote"); return; }
      if (slPts > 0) sl = NormalizeDouble(buy ? px - slPts : px + slPts, dg);
      if (tpPts > 0) tp = NormalizeDouble(buy ? px + tpPts : px - tpPts, dg);
      if (sl <= 0) { Reply(id, false, 0, 0, "sl_required"); return; }
      if (sym == silverSym) {
         double loss = 0;
         if (!OrderCalcProfit(buy ? ORDER_TYPE_BUY : ORDER_TYPE_SELL, sym, lot, px, sl, loss) || false) {
            Reply(id, false, 0, 0, "silver_risk_over_budget"); return;
         }
      }
      ok = buy ? trade.Buy(lot, sym, 0, sl, tp, cmt) : trade.Sell(lot, sym, 0, sl, tp, cmt);
      ulong t = 0;
      if (ok) { ulong deal = trade.ResultDeal(); if (deal > 0 && HistoryDealSelect(deal)) t = (ulong)HistoryDealGetInteger(deal, DEAL_POSITION_ID); if (t == 0) t = trade.ResultOrder(); }
      // If the broker re-quoted, nudge SL/TP onto the actual fill price.
      if (ok && t > 0 && PositionSelectByTicket(t) && (slPts > 0 || tpPts > 0)) {
         double f = PositionGetDouble(POSITION_PRICE_OPEN);
         double s2 = slPts > 0 ? NormalizeDouble(buy ? f - slPts : f + slPts, dg) : PositionGetDouble(POSITION_SL);
         double t2 = tpPts > 0 ? NormalizeDouble(buy ? f + tpPts : f - tpPts, dg) : PositionGetDouble(POSITION_TP);
         if (MathAbs(s2 - PositionGetDouble(POSITION_SL)) > 0 || MathAbs(t2 - PositionGetDouble(POSITION_TP)) > 0) trade.PositionModify(t, s2, t2);
      }
      Reply(id, ok, t, ok ? trade.ResultPrice() : 0, ok ? "" : trade.ResultRetcodeDescription());
      WriteSnapshot();
      return;
   }

   if (ticket == 0 && (act == "CLOSE" || act == "BREAKEVEN")) {
      int done = 0, fail = 0;
      for (int i = PositionsTotal() - 1; i >= 0; i--) {
         if (PositionGetSymbol(i) != sym) continue;
         ulong tk = (ulong)PositionGetInteger(POSITION_TICKET);
         bool r = act == "CLOSE" ? trade.PositionClose(tk) : LockBE(tk);
         if (r) done++; else fail++;
      }
      Reply(id, fail == 0, 0, 0, done + fail == 0 ? "no_positions" : (fail > 0 ? "failed_" + IntegerToString(fail) : ""));
      WriteSnapshot();
      return;
   }

   if (!PositionSelectByTicket(ticket)) { Reply(id, false, ticket, 0, "position_not_found"); return; }
   if (act == "CLOSE") ok = trade.PositionClose(ticket);
   else if (act == "CLOSE_PARTIAL") {
      ok = trade.PositionClosePartial(ticket, MathMin(lot, PositionGetDouble(POSITION_VOLUME)));
      if (ok && PositionSelectByTicket(ticket)) LockBE(ticket);
   }
   else if (act == "SET_TP") ok = tp > 0 && trade.PositionModify(ticket, PositionGetDouble(POSITION_SL), NormalizeDouble(tp, (int)SymbolInfoInteger(sym, SYMBOL_DIGITS))); // cloud Fibonacci runner target
   else if (act == "BREAKEVEN") ok = sl > 0 ? SafeSL(ticket, sl) : LockBE(ticket); // sl>0: server-chosen lock/trail (tighten only)
   else { Reply(id, false, ticket, 0, "bad_action"); return; }
   Reply(id, ok, ticket, trade.ResultPrice(), ok ? "" : (stopError != "" ? stopError : trade.ResultRetcodeDescription()));
   WriteSnapshot();
}

// Media owns no orders/stops. Transaction callback only persists a deal ID, then exits.
void OnTradeTransaction(const MqlTradeTransaction &trans, const MqlTradeRequest &request, const MqlTradeResult &result) {
   if (trans.type != TRADE_TRANSACTION_DEAL_ADD || trans.deal == 0 || (trans.symbol != goldSym && trans.symbol != silverSym)) return;
   int h = FileOpen("media_deal_" + IntegerToString((long)trans.deal) + ".txt", FILE_WRITE | FILE_TXT | FILE_COMMON);
   if (h != INVALID_HANDLE) { FileWriteString(h, IntegerToString((long)trans.deal)); FileClose(h); }
}
void MediaDeals() {
   string name; long search = FileFindFirst("media_deal_*.txt", name, FILE_COMMON);
   if (search == INVALID_HANDLE) return;
   string picked = name; FileFindClose(search);
   int h = FileOpen(picked, FILE_READ | FILE_TXT | FILE_COMMON);
   if (h == INVALID_HANDLE) return;
   ulong deal = (ulong)StringToInteger(FileReadString(h)); FileClose(h);
   if (!HistoryDealSelect(deal)) return;
   ulong pos = (ulong)HistoryDealGetInteger(deal, DEAL_POSITION_ID);
   string sy = HistoryDealGetString(deal, DEAL_SYMBOL);
   long entry = HistoryDealGetInteger(deal, DEAL_ENTRY), reason = HistoryDealGetInteger(deal, DEAL_REASON);
   long kind = HistoryDealGetInteger(deal, DEAL_TYPE);
   double price = HistoryDealGetDouble(deal, DEAL_PRICE), volume = HistoryDealGetDouble(deal, DEAL_VOLUME);
   double profit = HistoryDealGetDouble(deal, DEAL_PROFIT) + HistoryDealGetDouble(deal, DEAL_COMMISSION) + HistoryDealGetDouble(deal, DEAL_SWAP);
   datetime stamp = (datetime)HistoryDealGetInteger(deal, DEAL_TIME);
   if ((sy != goldSym && sy != silverSym) || (kind != DEAL_TYPE_BUY && kind != DEAL_TYPE_SELL) || (entry != DEAL_ENTRY_IN && entry != DEAL_ENTRY_OUT && entry != DEAL_ENTRY_OUT_BY)) { FileDelete(picked, FILE_COMMON); return; }
   bool bot = false, mixed = false;
   if (HistorySelectByPosition(pos)) for (int i = 0; i < HistoryDealsTotal(); i++) {
      ulong d = HistoryDealGetTicket(i);
      if (HistoryDealGetInteger(d, DEAL_ENTRY) == DEAL_ENTRY_IN) {
         if (StringFind(HistoryDealGetString(d, DEAL_COMMENT), "brain") == 0) bot = true; else mixed = true;
      }
   }
   if (!bot || mixed) { FileDelete(picked, FILE_COMMON); return; }
   bool opened = false;
   for(int i=0;i<PositionsTotal();i++) { if(PositionGetSymbol(i)==sy && (ulong)PositionGetInteger(POSITION_IDENTIFIER)==pos) {opened=true;break;} }
   string event = entry == DEAL_ENTRY_IN ? "entry" : opened ? "partial" : reason == DEAL_REASON_TP ? "tp" : "close";
   long offset = (long)MathRound((TimeTradeServer()-TimeGMT())/1800.0)*1800;
   string js = "{\"event\":\""+event+"\",\"deal\":"+IntegerToString((long)deal)+",\"ticket\":"+IntegerToString((long)pos)+",\"symbol\":\""+(sy == goldSym ? "XAUUSD" : "XAGUSD")+"\",\"price\":"+DoubleToString(price,8)+",\"volume\":"+DoubleToString(volume,8)+",\"profit\":"+DoubleToString(profit,2)+",\"time\":"+IntegerToString((long)stamp-offset)+"}";
   string target = "media_event_"+IntegerToString((long)deal)+".json";
   h = FileOpen(target+".tmp", FILE_WRITE | FILE_TXT | FILE_ANSI | FILE_COMMON);
   if (h == INVALID_HANDLE) return;
   FileWriteString(h, js); FileClose(h);
   if (FileMove(target+".tmp", FILE_COMMON, target, FILE_COMMON | FILE_REWRITE)) FileDelete(picked, FILE_COMMON);
}
void MediaLine(long chart, string key, double value, color col) {
   if (value <= 0) return;
   string name = "DIAB_MEDIA_"+key;
   ObjectCreate(chart, name, OBJ_HLINE, 0, 0, value);
   ObjectSetInteger(chart, name, OBJPROP_COLOR, col); ObjectSetInteger(chart, name, OBJPROP_WIDTH, 2);
   ObjectSetString(chart, name, OBJPROP_TEXT, key+" "+DoubleToString(value, 3));
}
void MediaCapture() {
   if (mediaChart > 0) {
      if (TimeLocal()-mediaStarted > 7) { ChartClose(mediaChart); mediaChart=0; mediaRequest=""; return; }
      if (!mediaShot && TimeLocal()-mediaStarted >= 1) {
         mediaShot = ChartScreenShot(mediaChart, "media_shot_"+mediaRequest+".png", 1216, 565, ALIGN_RIGHT);
      }
      // ChartScreenShot writes into terminal Files, not Common. Copy only the chart PNG.
      string local = "media_shot_"+mediaRequest+".png";
      if (mediaShot && FileIsExist(local, 0) && FileCopy(local, 0, local, FILE_COMMON | FILE_REWRITE)) {
         FileDelete(local, 0); ChartClose(mediaChart); mediaChart=0; mediaRequest="";
      }
      return;
   }
   string name; long search = FileFindFirst("media_req_*.txt", name, FILE_COMMON);
   if (search == INVALID_HANDLE) return; FileFindClose(search);
   int h=FileOpen(name, FILE_READ | FILE_TXT | FILE_ANSI | FILE_COMMON);
   if (h == INVALID_HANDLE) return;
   string keys[], vals[];
   while (!FileIsEnding(h)) { string line=FileReadString(h); int p=StringFind(line,"="); if(p<=0) continue; int n=ArraySize(keys); ArrayResize(keys,n+1); ArrayResize(vals,n+1); keys[n]=StringSubstr(line,0,p); vals[n]=StringSubstr(line,p+1); }
   FileClose(h); FileDelete(name,FILE_COMMON);
   string id=Get(keys,vals,"id"), sy=Get(keys,vals,"symbol"), strategy=Get(keys,vals,"strategy");
   if (StringFind(sy, "XAU") == 0) sy = goldSym; else if (StringFind(sy, "XAG") == 0) sy = silverSym;
   if (StringLen(id)!=36 || (sy!=goldSym && sy!=silverSym)) return;
   for (int i=0;i<StringLen(id);i++) { ushort c=StringGetCharacter(id,i); if(!((c>=48 && c<=57)||(c>=97 && c<=102)||c==45)) return; }
   ENUM_TIMEFRAMES tf=strategy=="swing"?PERIOD_H1:strategy=="momentum"?PERIOD_M15:PERIOD_M5;
   mediaChart=ChartOpen(sy,tf); if(mediaChart<=0) return;
   ChartSetInteger(mediaChart, CHART_MODE, CHART_CANDLES); ChartSetInteger(mediaChart, CHART_SHOW_TRADE_LEVELS, false);
   ChartSetInteger(mediaChart, CHART_COLOR_BACKGROUND, C'17,24,28'); ChartSetInteger(mediaChart, CHART_COLOR_FOREGROUND, clrWhite);
   ChartSetInteger(mediaChart, CHART_COLOR_CANDLE_BULL, clrMediumSeaGreen); ChartSetInteger(mediaChart, CHART_COLOR_CANDLE_BEAR, clrTomato);
   MediaLine(mediaChart,"ENTRY",StringToDouble(Get(keys,vals,"entry")),clrGold);
   MediaLine(mediaChart,"SL",StringToDouble(Get(keys,vals,"sl")),clrTomato);
   MediaLine(mediaChart,"TP",StringToDouble(Get(keys,vals,"tp")),clrDeepSkyBlue);
   MqlRates rates[]; int got=CopyRates(sy,tf,1,12,rates);
   if(got>=3) {
      double lo=rates[0].low, hi=rates[0].high;
      for(int i=1;i<got;i++) {lo=MathMin(lo,rates[i].low);hi=MathMax(hi,rates[i].high);}
      ObjectCreate(mediaChart,"DIAB_MEDIA_FIB_GUIDE",OBJ_FIBO,0,rates[0].time,lo,rates[got-1].time,hi);
      ObjectSetInteger(mediaChart,"DIAB_MEDIA_FIB_GUIDE",OBJPROP_COLOR,clrSilver);
      // Outlined candle-only FVG candidates; guides do not drive strategy decisions.
      for(int i=2;i<got;i++) {
         double upper=0,lower=0;
         if(rates[i].low>rates[i-2].high) {upper=rates[i].low;lower=rates[i-2].high;}
         else if(rates[i].high<rates[i-2].low) {upper=rates[i-2].low;lower=rates[i].high;}
         if(upper>lower) {
            string zone="DIAB_MEDIA_FVG_GUIDE_"+IntegerToString(i);
            ObjectCreate(mediaChart,zone,OBJ_RECTANGLE,0,rates[i-2].time,upper,rates[got-1].time,lower);
            ObjectSetInteger(mediaChart,zone,OBJPROP_COLOR,clrSlateGray);ObjectSetInteger(mediaChart,zone,OBJPROP_FILL,false);
         }
      }
   }
   ChartRedraw(mediaChart); mediaRequest=id; mediaStarted=TimeLocal(); mediaShot=false;
}

void OnTimer() {
   if (!isOwner || (long)GlobalVariableGet("MT5XDIAB_owner") != instanceId) return;
   if (busy) return; busy = true; lastRun = GetTickCount64();
   if ((long)GlobalVariableGet("MT5XDIAB_owner") == instanceId) GlobalVariableSet("MT5XDIAB_beat", (double)TimeLocal());
   string names[]; string name; long hf = FileFindFirst("cmd_*.txt", name, FILE_COMMON);
   if (hf != INVALID_HANDLE) {
      do { int n = ArraySize(names); if (n >= 10) break; ArrayResize(names, n + 1); names[n] = name; } while (FileFindNext(hf, name));
      FileFindClose(hf); // close the search before touching files (Wine-safe)
   }
   for (int i = 0; i < ArraySize(names); i++) Handle(names[i]);
   if (TimeLocal() - lastSnap >= (PositionsTotal() > 0 ? 4 : 10)) { WriteSnapshot(); lastSnap = TimeLocal(); }
   if (TimeLocal() - lastCandles >= 10) { WriteCandles(); lastCandles = TimeLocal(); }
   // Orders, snapshot and candles have priority; media is bounded to one request/deal per tick.
   MediaDeals(); MediaCapture();
   ResetLastError(); busy = false;
}
