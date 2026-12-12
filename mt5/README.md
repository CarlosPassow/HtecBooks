# LondonBreakout (MetaTrader 5)

Trades the London-range breakout on EURUSD, GBPUSD, USDJPY.

- Range: 03:00-08:00 ET high/low. Entries 08:00-11:00 ET on a break. Flat at 12:00 ET.
- Stop beyond the opposite side of the range, target 1.5x risk, 1% equity risk per trade.
- One trade per pair per day, stop after 2 losses/day, no entries 08:20-08:40 ET.
- Blocks entries that would push margin level under 200%; closes all bot trades under 150%.
- Refuses to run on a REAL account unless `AllowRealAccount = true`.

## Install
1. MT5 > File > Open Data Folder > `MQL5/Experts`, copy `LondonBreakout.mq5` there.
2. Open MetaEditor (F4), open the file, press Compile (F7). Fix nothing? Good: 0 errors.
3. In MT5 open EURUSD, GBPUSD, USDJPY charts. Drag the EA onto each.
4. Tick "Allow Algo Trading", press the Algo Trading button in the toolbar (green).
5. The PC must stay on with MT5 running from 03:00 to 12:00 ET.

## Test first
Strategy Tester (Ctrl+R): Expert = LondonBreakout, symbol EURUSD, M5, "Every tick based on real ticks", last 12 months.
