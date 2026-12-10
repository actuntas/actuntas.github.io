// Market structure: liquidations and order book walls.
(function (global) {
  'use strict';

  const LIQUIDATION_STREAM = 'wss://fstream.binance.com/market/stream?streams=!forceOrder@arr';
  const SPOT_API = 'https://api.binance.com/api/v3';
  const FUTURES_API = 'https://fapi.binance.com';
  const LIQUIDATION_RETENTION_MS = 24 * 60 * 60 * 1000;

  // --- Liquidations ---

  // Binance pushes at most one liquidation per symbol per second, so totals are a lower bound.
  function createLiquidationFeed(symbols, { onEvent, onStatus }) {
    const tracked = new Set(symbols);
    const events = new Map(symbols.map((s) => [s, []]));
    let delay = 1000;

    function connect() {
      const ws = new WebSocket(LIQUIDATION_STREAM);
      ws.onopen = () => { delay = 1000; onStatus?.(true); };
      ws.onmessage = (e) => {
        const o = JSON.parse(e.data).data?.o;
        if (!o || !tracked.has(o.s)) return;
        const event = {
          time: o.T,
          // SELL order = long position liquidated
          side: o.S === 'SELL' ? 'long' : 'short',
          price: +o.ap,
          usd: +o.z * +o.ap,
        };
        const list = events.get(o.s);
        list.push(event);
        const cutoff = Date.now() - LIQUIDATION_RETENTION_MS;
        while (list.length && list[0].time < cutoff) list.shift();
        onEvent?.(o.s, event);
      };
      ws.onclose = () => {
        onStatus?.(false);
        setTimeout(connect, delay);
        delay = Math.min(delay * 2, 30000);
      };
      ws.onerror = () => ws.close();
    }
    connect();

    function summary(symbol, windowMs) {
      const since = Date.now() - windowMs;
      let long = 0, short = 0, count = 0;
      for (const e of events.get(symbol) ?? []) {
        if (e.time < since) continue;
        count++;
        if (e.side === 'long') long += e.usd; else short += e.usd;
      }
      return { long, short, count };
    }

    return {
      startedAt: Date.now(),
      summary,
      recent: (symbol, n = 8) => (events.get(symbol) ?? []).slice(-n).reverse(),
    };
  }

  // --- Order book ---

  async function loadDepth(asset) {
    const url = asset.market === 'spot'
      ? `${SPOT_API}/depth?symbol=${asset.symbol}&limit=5000`
      : `${FUTURES_API}/fapi/v1/depth?symbol=${asset.symbol}&limit=1000`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${res.status} depth ${asset.symbol}`);
    const book = await res.json();
    return {
      bids: book.bids.map(([p, q]) => [+p, +q]),
      asks: book.asks.map(([p, q]) => [+p, +q]),
    };
  }

  const BINS_PER_SIDE = 16;
  const INNER_BINS_SKIPPED = 2; // liquidity always clusters at the touch

  // Bucket the book within min(3 ATR, visible depth) into equal bins per side;
  // a wall is an outer bin with ≥ 3× the median outer bin.
  function findWalls(book, price, atr) {
    const coverage = Math.min(
      Math.abs(price - (book.bids[book.bids.length - 1]?.[0] ?? price)),
      Math.abs((book.asks[book.asks.length - 1]?.[0] ?? price) - price),
    );
    const range = Math.min(atr * 3, coverage);
    const bin = Math.max(range / BINS_PER_SIDE, price * 0.0005);
    const bucketize = (levels, side) => {
      const map = new Map();
      for (const [p, q] of levels) {
        const distance = Math.abs(p - price);
        if (distance > range) continue;
        const index = Math.floor(distance / bin);
        if (index < INNER_BINS_SKIPPED) continue;
        const b = map.get(index) ?? { usd: 0, low: Infinity, high: -Infinity };
        b.usd += p * q;
        b.low = Math.min(b.low, p);
        b.high = Math.max(b.high, p);
        map.set(index, b);
      }
      return [...map.values()].map((b) => ({ ...b, price: (b.low + b.high) / 2, side }));
    };

    const bids = bucketize(book.bids, 'bid');
    const asks = bucketize(book.asks, 'ask');
    const all = [...bids, ...asks].map((b) => b.usd).sort((a, b) => a - b);
    const median = all.length ? all[Math.floor(all.length / 2)] : 0;
    const walls = (list) => list.filter((b) => b.usd >= median * 3).sort((a, b) => b.usd - a.usd).slice(0, 3)
      .map((b) => ({ ...b, multiple: median ? b.usd / median : null }));

    // Imbalance within ±1% of price
    const near = (levels) => levels.filter(([p]) => Math.abs(p / price - 1) <= 0.01).reduce((s, [p, q]) => s + p * q, 0);
    const bidNear = near(book.bids), askNear = near(book.asks);

    return {
      rangePct: (range / price) * 100,
      binSize: bin,
      bidWalls: walls(bids),
      askWalls: walls(asks),
      bidShare: bidNear + askNear > 0 ? bidNear / (bidNear + askNear) : null,
      bidNear, askNear,
    };
  }

  global.MarketLayers = { createLiquidationFeed, loadDepth, findWalls };
})(globalThis);
