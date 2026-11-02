// SimpleBridge v7 (gold + NASDAQ + DAX, stable 1s timer): reads Common/Files/cmd_*.txt, trades, writes res_<id>.txt and snapshot.json. Demo only.
// - SL/TP re-anchored on the broker's real fill price when sl_pts/tp_pts are given.
// - CLOSE / BREAKEVEN with ticket=0 apply to every position on the symbol.
// - One position at a time: a new entry while one is open replies "already_open".
#property strict
#include <Trade/Trade.mqh>
CTrade trade;
input double MaxLot = 1.50;   // indices need 1.0 lot at INZO
input string CandleSymbol = "XAUUSD.INZO"; // gold candles sent to the cloud bot
input string NasSymbol = "US100.INZO";    // NASDAQ: candles + trades on the same EA
input double NasScale = 10.0;             // NASDAQ point scale for trail/BE distances (gold = 1)
input double NasMaxSpreadPts = 3.0;       // NASDAQ spread limit for new entries
input string DaxSymbol = "GER30.INZO";    // DAX: candles + trades on the same EA
input double DaxScale = 10.0;             // DAX point scale for trail/BE distances
input double DaxMaxSpreadPts = 4.0;       // DAX spread limit for new entries
input int    MaxPositions = 2;   // swing + turbo at the same time
input double SwTrailStartPts = 0;   // swing trail is server-driven (0 = EA swing trail off)
input double SwTrailDistPts = 4.0;  // swing trail distance
input double BeLockPts = 0.2;     // break-even locks this profit (price units)
input double TrailStartPts = 3.0; // start trailing after this move
input double TrailDistPts = 1.5;  // trail distance behind price
input double MaxSpreadPts = 0.4;  // skip new entries when spread is wider
input double ExtendAtFrac = 0.8;  // momentum TP extension: trigger at 80% of target
input double ExtendLockFrac = 0.7;// on extension, SL locks 70% of current profit
input int    MaxExtends = 2;      // at most 2 extensions per position
input double ExtTrailDistPts = 2.2; // wider trail once the target was extended

ulong extTk[]; int extN[];
int ExtCount(ulong tk) { for (int i = 0; i < ArraySize(extTk); i++) if (extTk[i] == tk) return extN[i]; return 0; }
void ExtInc(ulong tk) {
   for (int i = 0; i < ArraySize(extTk); i++) if (extTk[i] == tk) { extN[i]++; return; }
   int n = ArraySize(extTk); if (n > 50) { ArrayResize(extTk, 0); ArrayResize(extN, 0); n = 0; }
   ArrayResize(extTk, n + 1); ArrayResize(extN, n + 1); extTk[n] = tk; extN[n] = 1;
}
int emaH = INVALID_HANDLE, emaN = INVALID_HANDLE, emaD = INVALID_HANDLE;
double Sc(string sy) { return sy == NasSymbol ? NasScale : (sy == DaxSymbol ? DaxScale : 1.0); }
// Strong momentum with the trade: last closed M1 bar body >= 50% of range, same direction, closed beyond EMA9.
bool StrongMomentum(string sy, bool b) {
   bool nas = sy == NasSymbol, dax = sy == DaxSymbol;
   if (dax && emaD == INVALID_HANDLE) emaD = iMA(sy, PERIOD_M1, 9, 0, MODE_EMA, PRICE_CLOSE);
   if (nas && emaN == INVALID_HANDLE) emaN = iMA(sy, PERIOD_M1, 9, 0, MODE_EMA, PRICE_CLOSE);
   if (!nas && !dax && emaH == INVALID_HANDLE) emaH = iMA(sy, PERIOD_M1, 9, 0, MODE_EMA, PRICE_CLOSE);
   double e[]; if (CopyBuffer(dax ? emaD : (nas ? emaN : emaH), 0, 1, 1, e) < 1) return false;
   double o = iOpen(sy, PERIOD_M1, 1), c = iClose(sy, PERIOD_M1, 1), h = iHigh(sy, PERIOD_M1, 1), l = iLow(sy, PERIOD_M1, 1);
   double r = h - l; if (r <= 0 || MathAbs(c - o) / r < 0.5) return false;
   return b ? (c > o && c > e[0]) : (c < o && c < e[0]);
}
// Near target with strong momentum: push TP out by the original distance and lock 70% of profit.
void ExtendTP(ulong tk, string sy, bool b, double o, double px, double mv) {
   double tp = PositionGetDouble(POSITION_TP); if (tp <= 0) return;
   int k = ExtCount(tk); if (k >= MaxExtends) return;
   double dist = MathAbs(tp - o) / (k + 1);
   if (mv < (k + ExtendAtFrac) * dist || !StrongMomentum(sy, b)) return;
   int d = (int)SymbolInfoInteger(sy, SYMBOL_DIGITS);
   double nTp = NormalizeDouble(b ? tp + dist : tp - dist, d);
   double lock = b ? o + ExtendLockFrac * mv : o - ExtendLockFrac * mv, cur = PositionGetDouble(POSITION_SL);
   double nSl = (cur > 0 && (b ? cur >= lock : cur <= lock)) ? cur : NormalizeDouble(lock, d);
   double minD = (SymbolInfoInteger(sy, SYMBOL_TRADE_STOPS_LEVEL) + 1) * SymbolInfoDouble(sy, SYMBOL_POINT);
   if (b ? nSl > px - minD : nSl < px + minD) nSl = cur;
   if (trade.PositionModify(tk, nSl, nTp)) { ExtInc(tk); Print("ExtendTP ", tk, " tp=", nTp, " sl=", nSl); }
}

// Move SL only toward profit (never loosen the hard stop).
bool SafeSL(ulong tk, double newSl) {
   if (!PositionSelectByTicket(tk)) return false;
   string sy = PositionGetString(POSITION_SYMBOL);
   int d = (int)SymbolInfoInteger(sy, SYMBOL_DIGITS);
   bool b = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY;
   double cur = PositionGetDouble(POSITION_SL), px = b ? SymbolInfoDouble(sy, SYMBOL_BID) : SymbolInfoDouble(sy, SYMBOL_ASK);
   double minD = (SymbolInfoInteger(sy, SYMBOL_TRADE_STOPS_LEVEL) + 1) * SymbolInfoDouble(sy, SYMBOL_POINT);
   newSl = NormalizeDouble(newSl, d);
   if (b ? newSl > px - minD : newSl < px + minD) return false;
   if (cur > 0 && (b ? newSl <= cur : newSl >= cur)) return true;
   return trade.PositionModify(tk, newSl, PositionGetDouble(POSITION_TP));
}
bool LockBE(ulong tk) {
   if (!PositionSelectByTicket(tk)) return false;
   bool b = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY; double o = PositionGetDouble(POSITION_PRICE_OPEN);
   string bs = PositionGetString(POSITION_SYMBOL); double bl = BeLockPts * Sc(bs);
   if (SafeSL(tk, b ? o + bl : o - bl)) return true;
   return SafeSL(tk, o); // price too close for +lock: fall back to entry
}
void Trail() {
   for (int i = PositionsTotal() - 1; i >= 0; i--) {
      ulong tk = PositionGetTicket(i); if (tk == 0) continue;
      string sy = PositionGetString(POSITION_SYMBOL);
      bool b = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY;
      double o = PositionGetDouble(POSITION_PRICE_OPEN), px = b ? SymbolInfoDouble(sy, SYMBOL_BID) : SymbolInfoDouble(sy, SYMBOL_ASK);
      double mv = b ? px - o : o - px;
      if (StringFind(PositionGetString(POSITION_COMMENT), "auto SW") == 0) { // swing: wide trail, no TP extension
         if (SwTrailStartPts > 0 && mv >= SwTrailStartPts * Sc(sy)) SafeSL(tk, b ? px - SwTrailDistPts * Sc(sy) : px + SwTrailDistPts * Sc(sy));
         continue;
      }
       // No conflict with the server manager: EA trails/extends only after the server secured SL at entry (partial+BE done).
       double cs = PositionGetDouble(POSITION_SL);
       if (!(cs > 0 && (b ? cs >= o : cs <= o))) continue;
       ExtendTP(tk, sy, b, o, px, mv);
       if (!PositionSelectByTicket(tk)) continue;
       double td = (ExtCount(tk) > 0 ? ExtTrailDistPts : TrailDistPts) * Sc(sy);
       if (mv >= TrailStartPts * Sc(sy)) SafeSL(tk, b ? px - td : px + td);
   }
}
datetime lastSnap = 0;

// v5 stable: calm 1s timer (Wine-safe), ticks throttled, never exits on errors.
bool busy = false; ulong lastRun = 0;
int OnInit() {
   trade.SetDeviationInPoints(50);
   if (!EventSetTimer(1)) { Print("SimpleBridge: timer failed, retrying on ticks"); }
   WriteSnapshot();
   return INIT_SUCCEEDED; // never fail init: keeps the EA on the chart
}
void OnTick() { if (GetTickCount64() - lastRun >= 1000) OnTimer(); } // at most once per second
void OnDeinit(const int r) { EventKillTimer(); Print("SimpleBridge removed, reason=", r); }

string Get(string &keys[], string &vals[], string k) {
   for (int i = 0; i < ArraySize(keys); i++) if (keys[i] == k) return vals[i];
   return "";
}

void Reply(string id, bool ok, ulong ticket, double price, string err) {
   int h = FileOpen("res_" + id + ".txt", FILE_WRITE | FILE_TXT | FILE_ANSI | FILE_COMMON);
   if (h == INVALID_HANDLE) return;
   FileWriteString(h, "success=" + (ok ? "1" : "0") + "\n");
   FileWriteString(h, "ticket=" + IntegerToString((long)ticket) + "\n");
   FileWriteString(h, "price=" + DoubleToString(price, 2) + "\n");
   FileWriteString(h, "error=" + err + "\n");
   FileClose(h);
}

int CountOn(string sym) {
   int n = 0;
   for (int i = PositionsTotal() - 1; i >= 0; i--) if (PositionGetSymbol(i) == sym) n++;
   return n;
}

// Today's closed positions with real broker net profit (profit + commission + swap), keyed by position id.
string DealsJson() {
   datetime now = TimeCurrent(), from = now - (now % 86400);
   if (!HistorySelect(from, now + 60)) return "";
   ulong ids[]; double pl[]; bool closed[];
   for (int i = 0; i < HistoryDealsTotal(); i++) {
      ulong d = HistoryDealGetTicket(i); if (d == 0) continue;
      long e = HistoryDealGetInteger(d, DEAL_ENTRY);
      long t = HistoryDealGetInteger(d, DEAL_TYPE);
      if (t != DEAL_TYPE_BUY && t != DEAL_TYPE_SELL) continue;
      ulong p = (ulong)HistoryDealGetInteger(d, DEAL_POSITION_ID);
      int k = -1; for (int j = 0; j < ArraySize(ids); j++) if (ids[j] == p) { k = j; break; }
      if (k < 0) { k = ArraySize(ids); if (k >= 100) continue; ArrayResize(ids, k + 1); ArrayResize(pl, k + 1); ArrayResize(closed, k + 1); ids[k] = p; pl[k] = 0; closed[k] = false; }
      pl[k] += HistoryDealGetDouble(d, DEAL_COMMISSION) + HistoryDealGetDouble(d, DEAL_SWAP);
      if (e == DEAL_ENTRY_OUT || e == DEAL_ENTRY_OUT_BY) { pl[k] += HistoryDealGetDouble(d, DEAL_PROFIT); closed[k] = true; }
   }
   string out = "";
   for (int j = 0; j < ArraySize(ids); j++) {
      if (!closed[j] || PositionSelectByTicket(ids[j])) continue;
      if (out != "") out += ",";
      out += "{\"ticket\":" + IntegerToString((long)ids[j]) + ",\"profit\":" + DoubleToString(pl[j], 2) + "}";
   }
   return out;
}

void WriteSnapshot() {
   string pos = "";
   for (int i = 0; i < PositionsTotal(); i++) {
      string s = PositionGetSymbol(i); if (s == "") continue;
      if (pos != "") pos += ",";
      pos += "{\"ticket\":" + IntegerToString(PositionGetInteger(POSITION_TICKET)) +
             ",\"symbol\":\"" + s + "\",\"type\":\"" + (PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY ? "BUY" : "SELL") +
             "\",\"volume\":" + DoubleToString(PositionGetDouble(POSITION_VOLUME), 2) +
             ",\"price_open\":" + DoubleToString(PositionGetDouble(POSITION_PRICE_OPEN), 2) +
             ",\"sl\":" + DoubleToString(PositionGetDouble(POSITION_SL), 2) +
             ",\"tp\":" + DoubleToString(PositionGetDouble(POSITION_TP), 2) +
             ",\"profit\":" + DoubleToString(PositionGetDouble(POSITION_PROFIT), 2) + "}";
   }
   double spr = SymbolInfoDouble(CandleSymbol, SYMBOL_ASK) - SymbolInfoDouble(CandleSymbol, SYMBOL_BID);
   SymbolSelect(NasSymbol, true);
   double sprN = SymbolInfoDouble(NasSymbol, SYMBOL_ASK) - SymbolInfoDouble(NasSymbol, SYMBOL_BID);
   SymbolSelect(DaxSymbol, true);
   double sprD = SymbolInfoDouble(DaxSymbol, SYMBOL_ASK) - SymbolInfoDouble(DaxSymbol, SYMBOL_BID);
   string js = "{\"connected\":true,\"spread\":" + DoubleToString(spr, 2) + (sprN > 0 ? ",\"spread_nas\":" + DoubleToString(sprN, 2) : "") + (sprD > 0 ? ",\"spread_dax\":" + DoubleToString(sprD, 2) : "") + ",\"balance\":" + DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE), 2) +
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
   MqlRates r[]; int got = CopyRates(sy, tf, 0, n, r); string s = "";
   for (int i = 0; i < got; i++) {
      if (i > 0) s += ",";
      s += "[" + IntegerToString((long)r[i].time - off) + "," + DoubleToString(r[i].open, 2) + "," + DoubleToString(r[i].high, 2) + "," +
           DoubleToString(r[i].low, 2) + "," + DoubleToString(r[i].close, 2) + "," + IntegerToString(r[i].tick_volume) + "]";
   }
   return s;
}
void WriteCandles() {
   long off = (long)(TimeTradeServer() - TimeGMT()); off = (long)MathRound(off / 1800.0) * 1800; // broker server tz -> UTC
   string g = CandleSymbol, q = NasSymbol, x = DaxSymbol;
   SymbolSelect(q, true); SymbolSelect(x, true);
   string dax = "{\"m1\":[" + RatesJson(x, PERIOD_M1, 300, off) + "],\"m5\":[" + RatesJson(x, PERIOD_M5, 300, off) +
               "],\"m15\":[" + RatesJson(x, PERIOD_M15, 300, off) + "],\"h1\":[" + RatesJson(x, PERIOD_H1, 300, off) + "]}";
   string nas = "{\"m1\":[" + RatesJson(q, PERIOD_M1, 300, off) + "],\"m5\":[" + RatesJson(q, PERIOD_M5, 300, off) +
               "],\"m15\":[" + RatesJson(q, PERIOD_M15, 300, off) + "],\"h1\":[" + RatesJson(q, PERIOD_H1, 300, off) + "]}";
   string js = "{\"m1\":[" + RatesJson(g, PERIOD_M1, 300, off) + "],\"m5\":[" + RatesJson(g, PERIOD_M5, 300, off) +
               "],\"m15\":[" + RatesJson(g, PERIOD_M15, 300, off) + "],\"h1\":[" + RatesJson(g, PERIOD_H1, 300, off) + "],\"nas\":" + nas + ",\"dax\":" + dax + "}";
   int h = FileOpen("candles.tmp", FILE_WRITE | FILE_TXT | FILE_ANSI | FILE_COMMON);
   if (h == INVALID_HANDLE) return;
   FileWriteString(h, js); FileClose(h);
   FileMove("candles.tmp", FILE_COMMON, "candles.json", FILE_COMMON | FILE_REWRITE);
}

void Handle(string file) {
   int h = FileOpen(file, FILE_READ | FILE_TXT | FILE_ANSI | FILE_COMMON);
   if (h == INVALID_HANDLE) return;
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
   ulong ticket = (ulong)StringToInteger(Get(keys, vals, "ticket"));
   string cmt = Get(keys, vals, "comment");

   if (AccountInfoInteger(ACCOUNT_TRADE_MODE) != ACCOUNT_TRADE_MODE_DEMO) { Reply(id, false, 0, 0, "not_demo"); return; }
   if (sym != CandleSymbol && sym != NasSymbol && sym != DaxSymbol) { Reply(id, false, 0, 0, "bad_symbol"); return; }
   SymbolSelect(sym, true);
   int dg = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
   bool ok = false;

   if (act == "BUY" || act == "SELL") {
      if (lot <= 0 || lot > MaxLot) { Reply(id, false, 0, 0, "risk_rules_lot"); return; }
      if (CountOn(sym) >= MaxPositions) { Reply(id, false, 0, 0, "already_open"); return; }
      bool buy = act == "BUY";
      double spr = SymbolInfoDouble(sym, SYMBOL_ASK) - SymbolInfoDouble(sym, SYMBOL_BID);
      if (spr > (sym == NasSymbol ? NasMaxSpreadPts : (sym == DaxSymbol ? DaxMaxSpreadPts : MaxSpreadPts))) { Reply(id, false, 0, 0, "spread_wide"); return; }
      double px = buy ? SymbolInfoDouble(sym, SYMBOL_ASK) : SymbolInfoDouble(sym, SYMBOL_BID);
      if (slPts > 0) sl = NormalizeDouble(buy ? px - slPts : px + slPts, dg);
      if (tpPts > 0) tp = NormalizeDouble(buy ? px + tpPts : px - tpPts, dg);
      if (sl <= 0) { Reply(id, false, 0, 0, "sl_required"); return; }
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
   else if (act == "CLOSE_PARTIAL") ok = trade.PositionClosePartial(ticket, MathMin(lot, PositionGetDouble(POSITION_VOLUME)));
   else if (act == "BREAKEVEN") ok = sl > 0 ? SafeSL(ticket, sl) : LockBE(ticket); // sl>0: server-chosen lock/trail (tighten only)
   else { Reply(id, false, ticket, 0, "bad_action"); return; }
   Reply(id, ok, ticket, trade.ResultPrice(), ok ? "" : trade.ResultRetcodeDescription());
   WriteSnapshot();
}

void OnTimer() {
   if (busy) return; busy = true; lastRun = GetTickCount64();
   string names[]; string name; long hf = FileFindFirst("cmd_*.txt", name, FILE_COMMON);
   if (hf != INVALID_HANDLE) {
      do { int n = ArraySize(names); if (n >= 10) break; ArrayResize(names, n + 1); names[n] = name; } while (FileFindNext(hf, name));
      FileFindClose(hf); // close the search before touching files (Wine-safe)
   }
   for (int i = 0; i < ArraySize(names); i++) Handle(names[i]);
   Trail();
   if (TimeLocal() - lastSnap >= 3) { WriteSnapshot(); lastSnap = TimeLocal(); }
   if (TimeLocal() - lastCandles >= 10) { WriteCandles(); lastCandles = TimeLocal(); }
   ResetLastError(); busy = false;
}
