// Technical analysis engine: indicators, confluence levels, rule-based setups.
(function (global) {
  'use strict';

  const SPOT_API = 'https://api.binance.com/api/v3';
  const FUTURES_API = 'https://fapi.binance.com';

  // --- Indicators ---

  function sma(values, period) {
    const out = new Array(values.length).fill(null);
    let sum = 0;
    for (let i = 0; i < values.length; i++) {
      sum += values[i];
      if (i >= period) sum -= values[i - period];
      if (i >= period - 1) out[i] = sum / period;
    }
    return out;
  }

  function ema(values, period) {
    const out = new Array(values.length).fill(null);
    if (values.length < period) return out;
    const k = 2 / (period + 1);
    let prev = values.slice(0, period).reduce((s, v) => s + v, 0) / period;
    out[period - 1] = prev;
    for (let i = period; i < values.length; i++) {
      prev = values[i] * k + prev * (1 - k);
      out[i] = prev;
    }
    return out;
  }

  // Wilder's RSI
  function rsi(closes, period = 14) {
    const out = new Array(closes.length).fill(null);
    if (closes.length <= period) return out;
    let gain = 0, loss = 0;
    for (let i = 1; i <= period; i++) {
      const d = closes[i] - closes[i - 1];
      gain += Math.max(d, 0);
      loss += Math.max(-d, 0);
    }
    gain /= period;
    loss /= period;
    out[period] = toRsi(gain, loss);
    for (let i = period + 1; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1];
      gain = (gain * (period - 1) + Math.max(d, 0)) / period;
      loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
      out[i] = toRsi(gain, loss);
    }
    return out;
  }
  const toRsi = (gain, loss) => (loss === 0 ? 100 : 100 - 100 / (1 + gain / loss));

  // Wilder's ATR
  function atr(candles, period = 14) {
    const tr = candles.map((c, i) => i === 0
      ? c.high - c.low
      : Math.max(c.high - c.low, Math.abs(c.high - candles[i - 1].close), Math.abs(c.low - candles[i - 1].close)));
    const out = new Array(candles.length).fill(null);
    if (tr.length < period) return out;
    let prev = tr.slice(0, period).reduce((s, v) => s + v, 0) / period;
    out[period - 1] = prev;
    for (let i = period; i < tr.length; i++) {
      prev = (prev * (period - 1) + tr[i]) / period;
      out[i] = prev;
    }
    return out;
  }

  const lastValue = (arr) => {
    for (let i = arr.length - 1; i >= 0; i--) if (arr[i] != null) return arr[i];
    return null;
  };

  function classicPivots(high, low, close) {
    const p = (high + low + close) / 3;
    return {
      P: p,
      R1: 2 * p - low, S1: 2 * p - high,
      R2: p + (high - low), S2: p - (high - low),
    };
  }

  // Fractal swing highs/lows, clustered within `tolerance`.
  function swingLevels(candles, wing, tolerance) {
    const points = [];
    for (let i = wing; i < candles.length - wing; i++) {
      const window = candles.slice(i - wing, i + wing + 1);
      if (candles[i].high === Math.max(...window.map((c) => c.high))) points.push(candles[i].high);
      if (candles[i].low === Math.min(...window.map((c) => c.low))) points.push(candles[i].low);
    }
    points.sort((a, b) => a - b);

    const clusters = [];
    for (const price of points) {
      const last = clusters[clusters.length - 1];
      if (last && price - last.max <= tolerance) {
        last.prices.push(price);
        last.max = price;
      } else {
        clusters.push({ prices: [price], max: price });
      }
    }
    return clusters.map((c) => ({
      price: c.prices.reduce((s, v) => s + v, 0) / c.prices.length,
      touches: c.prices.length,
    }));
  }

  // --- Levels ---

  // Merge candidate levels within 0.3 ATR; strength = summed source weights.
  function confluenceLevels(candidates, atrValue) {
    const sorted = [...candidates].sort((a, b) => a.price - b.price);
    const zones = [];
    for (const c of sorted) {
      const zone = zones[zones.length - 1];
      if (zone && c.price - zone.max <= atrValue * 0.3) {
        zone.items.push(c);
        zone.max = c.price;
      } else {
        zones.push({ items: [c], max: c.price });
      }
    }
    return zones.map(({ items }) => {
      const weight = items.reduce((s, x) => s + x.weight, 0);
      return {
        price: items.reduce((s, x) => s + x.price * x.weight, 0) / weight,
        strength: weight,
        sources: [...new Set(items.map((x) => x.source))],
      };
    });
  }

  // Nearest levels on one side, at least 0.4 ATR apart (stronger one wins).
  function pickLevels(levels, atrValue, max = 4) {
    const out = [];
    for (const level of levels) {
      if (out.length >= max) break;
      const prev = out[out.length - 1];
      if (!prev || Math.abs(level.price - prev.price) >= atrValue * 0.4) out.push(level);
      else if (level.strength > prev.strength) out[out.length - 1] = level;
    }
    return out;
  }

  // --- Main analysis ---

  // `intraday` may be null (backtests): 4h inputs then fall back to daily data.
  function analyze(daily, intraday, price) {
    const closes = daily.map((c) => c.close);
    const intradayCloses = intraday ? intraday.map((c) => c.close) : closes;
    const atrValue = lastValue(atr(daily, 14));

    const sma20 = lastValue(sma(closes, 20));
    const sma50 = lastValue(sma(closes, 50));
    const sma200 = closes.length >= 200 ? lastValue(sma(closes, 200)) : null;
    const ema21Intraday = lastValue(ema(intradayCloses, 21));

    const prevDay = daily[daily.length - 2];
    const dayPivots = classicPivots(prevDay.high, prevDay.low, prevDay.close);
    const prevWeek = daily.slice(-8, -1);
    const weekPivots = classicPivots(
      Math.max(...prevWeek.map((c) => c.high)),
      Math.min(...prevWeek.map((c) => c.low)),
      prevWeek[prevWeek.length - 1].close,
    );

    // Fibonacci retracement of the 90-day swing
    const last90 = daily.slice(-90);
    const high90 = Math.max(...last90.map((c) => c.high));
    const low90 = Math.min(...last90.map((c) => c.low));
    const isDownSwing = last90.findIndex((c) => c.high === high90) < last90.findIndex((c) => c.low === low90);
    const fibonacci = [0.236, 0.382, 0.5, 0.618, 0.786].map((ratio) => ({
      ratio,
      price: isDownSwing ? low90 + (high90 - low90) * ratio : high90 - (high90 - low90) * ratio,
    }));

    const last365 = daily.slice(-365);
    const high52w = Math.max(...last365.map((c) => c.high));
    const low52w = Math.min(...last365.map((c) => c.low));

    // Candidate levels from every method
    const candidates = [];
    const add = (price, source, weight) => price != null && candidates.push({ price, source, weight });
    swingLevels(daily, 3, atrValue * 0.5).forEach((l) => add(l.price, `Günlük salınım ×${l.touches}`, 1 + Math.min(l.touches, 6) * 0.5));
    if (intraday) {
      swingLevels(intraday.slice(-360), 4, atrValue * 0.3).forEach((l) => add(l.price, `4s salınım ×${l.touches}`, 0.6 + Math.min(l.touches, 6) * 0.3));
    }
    ['P', 'R1', 'R2', 'S1', 'S2'].forEach((k) => add(dayPivots[k], k === 'P' ? 'Günlük pivot' : `Günlük ${k}`, 0.7));
    ['P', 'R1', 'R2', 'S1', 'S2'].forEach((k) => add(weekPivots[k], k === 'P' ? 'Haftalık pivot' : `Haftalık ${k}`, 1));
    add(sma20, 'SMA20', 1);
    add(sma50, 'SMA50', 1);
    add(sma200, 'SMA200', 1);
    fibonacci.forEach((f) => add(f.price, `Fib %${(f.ratio * 100).toFixed(1)}`, 0.8));
    add(high52w, '52 hafta zirve', 1.5);
    add(low52w, '52 hafta dip', 1.5);

    const levels = confluenceLevels(candidates, atrValue);
    const resistance = pickLevels(levels.filter((l) => l.price > price + atrValue * 0.1).sort((a, b) => a.price - b.price), atrValue);
    const support = pickLevels(levels.filter((l) => l.price < price - atrValue * 0.1).sort((a, b) => b.price - a.price), atrValue);

    // Realized volatility (30d, annualized)
    const returns = closes.slice(1).map((v, i) => Math.log(v / closes[i]));
    const recent = returns.slice(-30);
    const mean = recent.reduce((s, v) => s + v, 0) / recent.length;
    const volatility30d = Math.sqrt(recent.reduce((s, v) => s + (v - mean) ** 2, 0) / (recent.length - 1)) * Math.sqrt(365);

    // Trend score in [-5, 5]
    const vote = (cond) => (cond ? 1 : -1);
    const trendScore = vote(price > sma20) + vote(price > sma50) + (sma200 ? vote(price > sma200) : 0)
      + vote(sma20 > sma50) + vote(price > ema21Intraday);

    const changeOver = (days) => (price / closes[closes.length - 1 - days] - 1) * 100;

    return {
      price, atr: atrValue,
      sma20, sma50, sma200, ema21Intraday,
      rsiDaily: lastValue(rsi(closes, 14)),
      rsiIntraday: lastValue(rsi(intradayCloses, 14)),
      dayPivots, weekPivots, fibonacci,
      resistance, support,
      high52w, low52w,
      volatility30d,
      expectedMoveDay: atrValue,
      expectedMoveWeek: price * volatility30d * Math.sqrt(7 / 365),
      change7d: changeOver(7), change30d: changeOver(30), change90d: changeOver(90),
      trendScore,
      closes,
    };
  }

  function trendLabel(score) {
    if (score >= 3) return 'Güçlü yükseliş';
    if (score >= 1) return 'Zayıf yükseliş';
    if (score <= -3) return 'Güçlü düşüş';
    if (score <= -1) return 'Zayıf düşüş';
    return 'Yatay';
  }

  // --- Setups ---

  const MIN_TRIGGER_STRENGTH = 2.5;
  const MIN_REWARD_RISK = 1.2;

  // Rule-based setups around the nearest strong levels. Not advice.
  function setups(a) {
    const strongIndex = (arr) => Math.max(0, arr.findIndex((l) => l.strength >= MIN_TRIGGER_STRENGTH));
    const res = a.resistance.slice(strongIndex(a.resistance));
    const sup = a.support.slice(strongIndex(a.support));
    if (!res.length || !sup.length) return [];

    const k = a.atr;
    const r1 = res[0].price, r2 = res[1]?.price ?? r1 + k * 1.5, r3 = res[2]?.price ?? r2 + k;
    const s1 = sup[0].price, s2 = sup[1]?.price ?? s1 - k * 1.5, s3 = sup[2]?.price ?? s2 - k;
    const up = a.trendScore > 0, down = a.trendScore < 0;

    const list = [
      { id: 'breakout', side: 'long', withTrend: up, entry: r1 + k * 0.1, stop: r1 - k * 0.8, target1: r2, target2: r3 },
      { id: 'bounce', side: 'long', withTrend: up, entry: s1 + k * 0.15, stop: s1 - k * 0.6, target1: r1, target2: r2 },
      { id: 'breakdown', side: 'short', withTrend: down, entry: s1 - k * 0.1, stop: s1 + k * 0.8, target1: s2, target2: s3 },
      { id: 'rejection', side: 'short', withTrend: down, entry: r1 - k * 0.15, stop: r1 + k * 0.6, target1: s1, target2: s2 },
    ];

    return list
      .map((s) => {
        const rewardRisk = Math.abs(s.target1 - s.entry) / Math.abs(s.entry - s.stop);
        return { ...s, rewardRisk, viable: rewardRisk >= MIN_REWARD_RISK };
      })
      .sort((x, y) => (y.withTrend - x.withTrend) || (y.rewardRisk - x.rewardRisk));
  }

  // --- RSI divergence ---

  const DIVERGENCE = {
    daily: { wing: 3, minGap: 5, maxGap: 60, recentBars: 5, horizons: [5, 10, 20] },
    intraday: { wing: 4, minGap: 6, maxGap: 90, recentBars: 6, horizons: [6, 18, 42] },
    minRsiDiff: 2,
  };

  // Regular: price makes a new extreme, RSI does not (reversal).
  // Hidden: price holds, RSI overshoots (trend continuation).
  // A pivot is confirmed `wing` bars later; `at` is that confirmation bar (no lookahead).
  function divergences(candles, timeframe = 'daily') {
    const cfg = DIVERGENCE[timeframe];
    const rsiValues = rsi(candles.map((c) => c.close), 14);
    const lows = [], highs = [];
    for (let i = cfg.wing; i < candles.length - cfg.wing; i++) {
      if (rsiValues[i] == null) continue;
      let isLow = true, isHigh = true;
      for (let k = i - cfg.wing; k <= i + cfg.wing; k++) {
        if (candles[k].low < candles[i].low) isLow = false;
        if (candles[k].high > candles[i].high) isHigh = false;
      }
      if (isLow) lows.push(i);
      if (isHigh) highs.push(i);
    }

    const out = [];
    const scan = (pivots, isLowSide) => {
      for (let k = 1; k < pivots.length; k++) {
        const b = pivots[k];
        // Pair with the most recent earlier pivot that is far enough away
        let a = -1;
        for (let j = k - 1; j >= 0; j--) {
          const gap = b - pivots[j];
          if (gap > cfg.maxGap) break;
          if (gap >= cfg.minGap) { a = pivots[j]; break; }
        }
        if (a < 0) continue;

        const pa = isLowSide ? candles[a].low : candles[a].high;
        const pb = isLowSide ? candles[b].low : candles[b].high;
        const ra = rsiValues[a], rb = rsiValues[b];
        const d = DIVERGENCE.minRsiDiff;
        let type = null;
        if (isLowSide) {
          if (pb < pa && rb > ra + d && ra < 40) type = 'bullish';
          else if (pb > pa && rb < ra - d && rb < 50) type = 'hiddenBullish';
        } else {
          if (pb > pa && rb < ra - d && ra > 60) type = 'bearish';
          else if (pb < pa && rb > ra + d && rb > 50) type = 'hiddenBearish';
        }
        if (type) {
          out.push({
            type, a, b, at: b + cfg.wing,
            timeA: candles[a].time, timeB: candles[b].time,
            priceA: pa, priceB: pb, rsiA: ra, rsiB: rb,
          });
        }
      }
    };
    scan(lows, true);
    scan(highs, false);
    return out.sort((x, y) => x.at - y.at);
  }

  // Divergences confirmed within the last `recentBars` bars.
  function activeDivergences(candles, timeframe = 'daily') {
    const cfg = DIVERGENCE[timeframe];
    return divergences(candles, timeframe).filter((s) => s.at >= candles.length - 1 - cfg.recentBars && s.at <= candles.length - 1);
  }

  // Forward returns after each signal versus the unconditional average.
  function divergenceOutcomes(candles, timeframe = 'daily') {
    const cfg = DIVERGENCE[timeframe];
    const forward = (i, h) => (i + h < candles.length ? (candles[i + h].close / candles[i].close - 1) * 100 : null);
    const baseline = cfg.horizons.map((h) => {
      const v = candles.map((_, i) => forward(i, h)).filter((x) => x != null);
      return v.reduce((s, x) => s + x, 0) / (v.length || 1);
    });
    return divergences(candles, timeframe)
      .filter((s) => s.at < candles.length)
      .map((s) => ({ type: s.type, returns: cfg.horizons.map((h) => forward(s.at, h)), baseline }));
  }

  // Pool outcomes (optionally across assets) into per-type stats.
  function summarizeOutcomes(outcomes, horizonCount = 3) {
    const types = ['bullish', 'bearish', 'hiddenBullish', 'hiddenBearish'];
    return Object.fromEntries(types.map((type) => {
      const list = outcomes.filter((o) => o.type === type);
      const horizons = Array.from({ length: horizonCount }, (_, h) => {
        const rows = list.filter((o) => o.returns[h] != null);
        const n = rows.length;
        return {
          n,
          meanReturn: n ? rows.reduce((s, o) => s + o.returns[h], 0) / n : null,
          excess: n ? rows.reduce((s, o) => s + o.returns[h] - o.baseline[h], 0) / n : null,
          upRate: n ? rows.filter((o) => o.returns[h] > 0).length / n : null,
        };
      });
      return [type, { count: list.length, horizons }];
    }));
  }

  // --- Backtest ---

  const BACKTEST = {
    window: 400,     // candles fed to analyze() per step
    warmup: 120,     // first evaluated day
    entryDays: 3,    // pending order lifetime
    maxHoldDays: 20, // time stop
  };

  // Walk-forward test of setups() on daily candles. Same-bar stop and target counts as a loss.
  function backtest(daily) {
    const trades = [];
    const busyUntil = {};

    for (let t = BACKTEST.warmup; t < daily.length - 1; t++) {
      const window = daily.slice(Math.max(0, t - BACKTEST.window + 1), t + 1);
      const price = daily[t].close;
      const plan = setups(analyze(window, null, price));

      for (const s of plan) {
        if ((busyUntil[s.id] ?? -1) >= t) continue;

        const above = s.entry > price;
        let fill = -1;
        for (let k = t + 1; k <= Math.min(daily.length - 1, t + BACKTEST.entryDays); k++) {
          if (above ? daily[k].high >= s.entry : daily[k].low <= s.entry) { fill = k; break; }
        }
        if (fill < 0) continue;

        const isLong = s.side === 'long';
        const risk = Math.abs(s.entry - s.stop);
        const lastBar = Math.min(daily.length - 1, fill + BACKTEST.maxHoldDays);
        let r = null, exit = -1, reason = null;

        for (let k = fill; k <= lastBar; k++) {
          const c = daily[k];
          const hitStop = isLong ? c.low <= s.stop : c.high >= s.stop;
          const hitTarget = isLong ? c.high >= s.target1 : c.low <= s.target1;
          if (hitStop) { r = -1; exit = k; reason = 'stop'; break; }
          if (hitTarget) { r = s.rewardRisk; exit = k; reason = 'target'; break; }
        }
        if (r === null) {
          if (lastBar === daily.length - 1 && lastBar - fill < BACKTEST.maxHoldDays) continue; // still open
          r = ((daily[lastBar].close - s.entry) / risk) * (isLong ? 1 : -1);
          exit = lastBar;
          reason = 'time';
        }

        busyUntil[s.id] = exit;
        trades.push({ id: s.id, r, reason, withTrend: s.withTrend, viable: s.viable, time: daily[fill].time });
      }
    }

    const summarize = (list) => {
      const wins = list.filter((x) => x.r > 0);
      const grossWin = wins.reduce((s, x) => s + x.r, 0);
      const grossLoss = -list.filter((x) => x.r <= 0).reduce((s, x) => s + x.r, 0);
      const totalR = list.reduce((s, x) => s + x.r, 0);
      return {
        count: list.length,
        winRate: list.length ? wins.length / list.length : null,
        avgR: list.length ? totalR / list.length : null,
        totalR,
        profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
      };
    };

    const ids = ['breakout', 'bounce', 'breakdown', 'rejection'];
    return {
      days: daily.length - BACKTEST.warmup,
      from: daily[BACKTEST.warmup]?.time ?? null,
      to: daily[daily.length - 1]?.time ?? null,
      bySetup: Object.fromEntries(ids.map((id) => [id, summarize(trades.filter((x) => x.id === id))])),
      bySetupFiltered: Object.fromEntries(ids.map((id) => [id, summarize(trades.filter((x) => x.id === id && x.viable && x.withTrend))])),
      all: summarize(trades),
      filtered: summarize(trades.filter((x) => x.viable && x.withTrend)),
    };
  }

  // --- Data ---

  const toCandles = (rows) => rows.map((r) => ({
    time: r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], quoteVolume: +r[7],
  }));

  async function fetchJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    return res.json();
  }

  async function loadCandles(symbol, market) {
    const base = market === 'spot' ? `${SPOT_API}/klines` : `${FUTURES_API}/fapi/v1/klines`;
    const [daily, intraday] = await Promise.all([
      fetchJson(`${base}?symbol=${symbol}&interval=1d&limit=400`),
      fetchJson(`${base}?symbol=${symbol}&interval=4h&limit=500`),
    ]);
    return { daily: toCandles(daily), intraday: toCandles(intraday) };
  }

  async function loadHistory(symbol, market, interval, limit = 1000) {
    const base = market === 'spot' ? `${SPOT_API}/klines` : `${FUTURES_API}/fapi/v1/klines`;
    return toCandles(await fetchJson(`${base}?symbol=${symbol}&interval=${interval}&limit=${limit}`));
  }
  const loadDailyHistory = (symbol, market, limit = 1000) => loadHistory(symbol, market, '1d', limit);

  async function loadTicker24h(symbol, market) {
    const url = market === 'spot'
      ? `${SPOT_API}/ticker/24hr?symbol=${symbol}`
      : `${FUTURES_API}/fapi/v1/ticker/24hr?symbol=${symbol}`;
    const t = await fetchJson(url);
    return { price: +t.lastPrice, changePct: +t.priceChangePercent };
  }

  // Perpetual futures positioning. Missing endpoints resolve to null.
  async function loadDerivatives(symbol) {
    const safe = (url) => fetchJson(url).catch(() => null);
    const [premium, oiHistory, globalRatio, topRatio] = await Promise.all([
      safe(`${FUTURES_API}/fapi/v1/premiumIndex?symbol=${symbol}`),
      safe(`${FUTURES_API}/futures/data/openInterestHist?symbol=${symbol}&period=1d&limit=8`),
      safe(`${FUTURES_API}/futures/data/globalLongShortAccountRatio?symbol=${symbol}&period=1h&limit=1`),
      safe(`${FUTURES_API}/futures/data/topLongShortPositionRatio?symbol=${symbol}&period=1h&limit=1`),
    ]);
    const oiNow = oiHistory?.length ? +oiHistory[oiHistory.length - 1].sumOpenInterestValue : null;
    const oiWeekAgo = oiHistory?.length > 1 ? +oiHistory[0].sumOpenInterestValue : null;
    return {
      fundingPct: premium ? +premium.lastFundingRate * 100 : null,
      openInterest: oiNow,
      openInterestChangePct: oiNow && oiWeekAgo ? (oiNow / oiWeekAgo - 1) * 100 : null,
      longShortAccounts: globalRatio?.[0] ? +globalRatio[0].longShortRatio : null,
      longShortTopTraders: topRatio?.[0] ? +topRatio[0].longShortRatio : null,
    };
  }

  global.Analysis = {
    sma, ema, rsi, atr,
    analyze, trendLabel, setups, backtest,
    DIVERGENCE, divergences, activeDivergences, divergenceOutcomes, summarizeOutcomes,
    loadCandles, loadHistory, loadDailyHistory, loadTicker24h, loadDerivatives,
  };
})(globalThis);
