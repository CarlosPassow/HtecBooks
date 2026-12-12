//+------------------------------------------------------------------+
//| LondonBreakout.mq5                                               |
//| London-range breakout for EURUSD / GBPUSD / USDJPY.              |
//| Range 03:00-08:00 ET, entries 08:00-11:00 ET, flat by 12:00 ET.  |
//| Attach one copy to each pair's chart (any timeframe).            |
//| Refuses to trade a REAL account unless AllowRealAccount = true.  |
//+------------------------------------------------------------------+
#property strict
#property version "1.00"
#include <Trade/Trade.mqh>

input double RiskPercent        = 1.0;   // % of equity risked per trade
input double RewardRisk         = 1.5;   // take-profit = stop distance x this
input int    RangeStartHourET   = 3;     // range start (ET)
input int    RangeEndHourET     = 8;     // range end / entries start (ET)
input int    LastEntryHourET    = 11;    // no new entries from this hour (ET)
input int    FlatHourET         = 12;    // close everything at this hour (ET)
input int    MaxLossesPerDay    = 2;     // stop trading after N losses (all pairs)
input double MinRangePips       = 10;    // skip day if range smaller
input double MaxRangePips       = 60;    // skip day if range larger
input double MaxSpreadPips      = 2.5;   // don't enter if spread wider
input double StopBufferPips     = 1.0;   // stop placed this far beyond range
input bool   Avoid830News       = true;  // no entries 08:20-08:40 ET
input double MinMarginLevel     = 200;   // block entries that would drop margin level below %
input double EmergencyMarginLvl = 150;   // close all bot trades below this %
input int    ServerMinusEtHours = 7;     // used in Strategy Tester only (Forex.com MT5 = ET+7)
input bool   AllowRealAccount   = false; // MUST be true to trade real money
input long   MagicNumber        = 830830;

CTrade trade;
double pip;
int    rangeDay = -1;
double rangeHi = 0, rangeLo = 0;
bool   rangeOk = false;

//--- US Eastern time helpers ---------------------------------------
datetime NthSunday(int year, int month, int n)
{
   MqlDateTime t = {}; t.year = year; t.mon = month; t.day = 1;
   datetime d1 = StructToTime(t);
   TimeToStruct(d1, t);
   int firstSun = 1 + (7 - t.day_of_week) % 7;
   t.day = firstSun + 7 * (n - 1); t.hour = 0; t.min = 0; t.sec = 0;
   return StructToTime(t);
}
bool IsUsDst(datetime gmt)
{
   MqlDateTime t; TimeToStruct(gmt, t);
   datetime start = NthSunday(t.year, 3, 2) + 7 * 3600;  // 2am EST = 07:00 GMT
   datetime end   = NthSunday(t.year, 11, 1) + 6 * 3600; // 2am EDT = 06:00 GMT
   return gmt >= start && gmt < end;
}
datetime ServerToEt(datetime server)
{
   if(MQLInfoInteger(MQL_TESTER))
      return server - ServerMinusEtHours * 3600;
   long off = (long)TimeTradeServer() - (long)TimeGMT();
   off = (long)MathRound(off / 1800.0) * 1800;
   datetime gmt = server - (datetime)off;
   return gmt - (IsUsDst(gmt) ? 4 : 5) * 3600;
}
int EtDay(datetime et) { return (int)(et / 86400); }
int EtMinutes(datetime et) { MqlDateTime t; TimeToStruct(et, t); return t.hour * 60 + t.min; }

//--- account / history helpers -------------------------------------
datetime ServerDayStart()
{
   datetime now = TimeTradeServer();
   datetime et  = ServerToEt(now);
   return now - (datetime)(et % 86400);
}
void TodayStats(int &losses, bool &tradedThisSymbol)
{
   losses = 0; tradedThisSymbol = false;
   if(!HistorySelect(ServerDayStart(), TimeTradeServer() + 60)) return;
   for(int i = HistoryDealsTotal() - 1; i >= 0; i--)
   {
      ulong d = HistoryDealGetTicket(i);
      if(HistoryDealGetInteger(d, DEAL_MAGIC) != MagicNumber) continue;
      long entry = HistoryDealGetInteger(d, DEAL_ENTRY);
      if(entry == DEAL_ENTRY_IN && HistoryDealGetString(d, DEAL_SYMBOL) == _Symbol)
         tradedThisSymbol = true;
      if(entry == DEAL_ENTRY_OUT)
      {
         double pl = HistoryDealGetDouble(d, DEAL_PROFIT) + HistoryDealGetDouble(d, DEAL_SWAP)
                   + HistoryDealGetDouble(d, DEAL_COMMISSION);
         if(pl < 0) losses++;
      }
   }
}
bool HasPosition(string sym)
{
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong t = PositionGetTicket(i);
      if(PositionGetInteger(POSITION_MAGIC) == MagicNumber &&
         (sym == "" || PositionGetString(POSITION_SYMBOL) == sym)) return true;
   }
   return false;
}
void CloseAll(string sym, string why)
{
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong t = PositionGetTicket(i);
      if(PositionGetInteger(POSITION_MAGIC) != MagicNumber) continue;
      if(sym != "" && PositionGetString(POSITION_SYMBOL) != sym) continue;
      if(trade.PositionClose(t)) PrintFormat("Closed #%I64u (%s)", t, why);
   }
}

//--- range ----------------------------------------------------------
void BuildRange(int today)
{
   rangeDay = today; rangeOk = false; rangeHi = 0; rangeLo = DBL_MAX;
   MqlRates r[];
   int n = CopyRates(_Symbol, PERIOD_M5, 0, 400, r);
   int bars = 0;
   for(int i = 0; i < n; i++)
   {
      datetime et = ServerToEt(r[i].time);
      if(EtDay(et) != today) continue;
      int m = EtMinutes(et);
      if(m < RangeStartHourET * 60 || m >= RangeEndHourET * 60) continue;
      rangeHi = MathMax(rangeHi, r[i].high);
      rangeLo = MathMin(rangeLo, r[i].low);
      bars++;
   }
   double sizePips = (rangeHi - rangeLo) / pip;
   if(bars < 30) { PrintFormat("%s: not enough range bars (%d), skipping today", _Symbol, bars); return; }
   if(sizePips < MinRangePips || sizePips > MaxRangePips)
   { PrintFormat("%s: range %.1f pips outside %.0f-%.0f, skipping today", _Symbol, sizePips, MinRangePips, MaxRangePips); return; }
   rangeOk = true;
   PrintFormat("%s: range %s - %s (%.1f pips)", _Symbol,
               DoubleToString(rangeLo, _Digits), DoubleToString(rangeHi, _Digits), sizePips);
}

//--- sizing ---------------------------------------------------------
double LotsForRisk(ENUM_ORDER_TYPE type, double entry, double sl)
{
   double lossPerLot = 0;
   if(!OrderCalcProfit(type, _Symbol, 1.0, entry, sl, lossPerLot) || lossPerLot >= 0) return 0;
   double riskMoney = AccountInfoDouble(ACCOUNT_EQUITY) * RiskPercent / 100.0;
   double lots = riskMoney / -lossPerLot;
   double step = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);
   double minL = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN);
   double maxL = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MAX);
   lots = MathFloor(lots / step) * step;
   if(lots < minL) return 0;            // can't size small enough: skip, never over-risk
   return MathMin(lots, maxL);
}
bool MarginAllows(ENUM_ORDER_TYPE type, double lots, double price)
{
   double need;
   if(!OrderCalcMargin(type, _Symbol, lots, price, need)) return false;
   double used = AccountInfoDouble(ACCOUNT_MARGIN) + need;
   double level = used > 0 ? AccountInfoDouble(ACCOUNT_EQUITY) / used * 100.0 : DBL_MAX;
   if(level < MinMarginLevel)
   { PrintFormat("%s: entry blocked, margin level would be %.0f%%", _Symbol, level); return false; }
   return true;
}

//--- main -----------------------------------------------------------
int OnInit()
{
   pip = (_Digits == 3 || _Digits == 5) ? _Point * 10 : _Point;
   trade.SetExpertMagicNumber(MagicNumber);
   trade.SetDeviationInPoints((ulong)(3 * pip / _Point));
   bool real = AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_REAL;
   if(real && !AllowRealAccount)
   {
      Alert("LondonBreakout: REAL account detected and AllowRealAccount=false. Not trading.");
      return INIT_FAILED;
   }
   PrintFormat("LondonBreakout started on %s (%s account)", _Symbol, real ? "REAL" : "DEMO");
   return INIT_SUCCEEDED;
}

void OnTick()
{
   datetime et = ServerToEt(TimeTradeServer());
   int today = EtDay(et), m = EtMinutes(et);
   MqlDateTime t; TimeToStruct(et, t);

   // safety: emergency margin, end-of-session flat
   double ml = AccountInfoDouble(ACCOUNT_MARGIN_LEVEL);
   if(ml > 0 && ml < EmergencyMarginLvl) { CloseAll("", "emergency margin level"); return; }
   if(m >= FlatHourET * 60) { if(HasPosition(_Symbol)) CloseAll(_Symbol, "end of session"); return; }

   if(t.day_of_week == 0 || t.day_of_week == 6) return;
   if(m < RangeEndHourET * 60 || m >= LastEntryHourET * 60) return;
   if(Avoid830News && m >= 8 * 60 + 20 && m < 8 * 60 + 40) return;

   if(rangeDay != today) BuildRange(today);
   if(!rangeOk || HasPosition(_Symbol)) return;

   int losses; bool traded;
   TodayStats(losses, traded);
   if(traded || losses >= MaxLossesPerDay) return;   // one trade per pair per day

   double ask = SymbolInfoDouble(_Symbol, SYMBOL_ASK);
   double bid = SymbolInfoDouble(_Symbol, SYMBOL_BID);
   if((ask - bid) / pip > MaxSpreadPips) return;

   ENUM_ORDER_TYPE type; double entry, sl, tp;
   if(ask > rangeHi)
   {
      type = ORDER_TYPE_BUY; entry = ask;
      sl = rangeLo - StopBufferPips * pip;
      tp = entry + (entry - sl) * RewardRisk;
   }
   else if(bid < rangeLo)
   {
      type = ORDER_TYPE_SELL; entry = bid;
      sl = rangeHi + StopBufferPips * pip;
      tp = entry - (sl - entry) * RewardRisk;
   }
   else return;

   sl = NormalizeDouble(sl, _Digits); tp = NormalizeDouble(tp, _Digits);
   double lots = LotsForRisk(type, entry, sl);
   if(lots <= 0) { PrintFormat("%s: account too small for %.1f%% risk on this stop, skipping", _Symbol, RiskPercent); rangeOk = false; return; }
   if(!MarginAllows(type, lots, entry)) { rangeOk = false; return; }

   bool ok = (type == ORDER_TYPE_BUY) ? trade.Buy(lots, _Symbol, 0, sl, tp, "LondonBreakout")
                                      : trade.Sell(lots, _Symbol, 0, sl, tp, "LondonBreakout");
   PrintFormat("%s %s %.2f lots SL %s TP %s -> %s", _Symbol, type == ORDER_TYPE_BUY ? "BUY" : "SELL",
               lots, DoubleToString(sl, _Digits), DoubleToString(tp, _Digits),
               ok ? "OK" : trade.ResultRetcodeDescription());
}
