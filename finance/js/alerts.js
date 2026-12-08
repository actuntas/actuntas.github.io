// Alert engine: detects level approaches/breaks, sharp moves, liquidation spikes,
// funding flips, RSI extremes and divergences, order book walls and upcoming macro events.
(function (global) {
  'use strict';

  const STORAGE_KEY = 'finance.alerts.v1';
  const HISTORY_LIMIT = 60;
  const STRONG_LEVEL = 2.5;

  const RULES = {
    approachAtr: 0.25,
    breakAtr: 0.15,
    sharpMoveAtr: 0.35,
    sharpMoveWindowMs: 15 * 60 * 1000,
    liquidationWindowMs: 5 * 60 * 1000,
    liquidationMinUsd: 250000,
    liquidationOiShare: 0.0005,
    fundingFlipMinPct: 0.002,
    eventLeadMs: 15 * 60 * 1000,
  };

  const COOLDOWN_MS = {
    approach: 4 * 3600000,
    break: 6 * 3600000,
    move: 30 * 60000,
    liquidation: 30 * 60000,
    funding: 8 * 3600000,
    rsi: 12 * 3600000,
    wall: 6 * 3600000,
    event: 24 * 3600000,
    divergence: 3 * 24 * 3600000,
  };

  const DIVERGENCE_LABEL = {
    bullish: 'boğa uyumsuzluğu',
    bearish: 'ayı uyumsuzluğu',
    hiddenBullish: 'gizli boğa uyumsuzluğu',
    hiddenBearish: 'gizli ayı uyumsuzluğu',
  };
  const TIMEFRAME_LABEL = { daily: 'Günlük', intraday: '4 saatlik' };

  function loadStore() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) return JSON.parse(raw);
    } catch { /* storage unavailable */ }
    return { history: [], fired: {} };
  }

  function create({ format, onAlert }) {
    const store = loadStore();
    const memory = new Map(); // per-symbol transient state

    const save = () => {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(store)); } catch { /* ignore */ }
    };

    function fire(kind, key, alert) {
      const now = Date.now();
      const fullKey = `${kind}:${key}`;
      if (store.fired[fullKey] && now - store.fired[fullKey] < COOLDOWN_MS[kind]) return;
      store.fired[fullKey] = now;
      const record = { ...alert, kind, time: now, id: `${fullKey}:${now}` };
      store.history.unshift(record);
      store.history.length = Math.min(store.history.length, HISTORY_LIMIT);
      // Drop expired cooldown keys
      for (const [k, t] of Object.entries(store.fired)) if (now - t > 24 * 3600000) delete store.fired[k];
      save();
      onAlert(record);
    }

    const stateFor = (symbol) => {
      if (!memory.has(symbol)) memory.set(symbol, { sides: new Map(), prices: [], funding: null, rsiZone: null });
      return memory.get(symbol);
    };

    const strongLevels = (a) => [
      ...a.resistance.filter((l) => l.strength >= STRONG_LEVEL).map((l) => ({ ...l, kind: 'resistance' })),
      ...a.support.filter((l) => l.strength >= STRONG_LEVEL).map((l) => ({ ...l, kind: 'support' })),
    ];

    // Price-driven rules, called on every tick.
    function onPrice(entry) {
      const { asset, analysis: a } = entry;
      const price = entry.livePrice;
      if (!a || !Number.isFinite(price)) return;
      const s = stateFor(asset.symbol);
      const fmtP = (v) => format.price(v, asset.decimals);

      for (const level of strongLevels(a)) {
        const key = `${asset.symbol}:${level.price.toPrecision(5)}`;
        const distance = price - level.price;
        const side = Math.sign(distance);
        const prevSide = s.sides.get(key);
        s.sides.set(key, side);

        const isResistance = level.kind === 'resistance';
        if (prevSide !== undefined && prevSide !== side && Math.abs(distance) >= a.atr * RULES.breakAtr) {
          const up = side > 0;
          fire('break', key, {
            symbol: asset.symbol, code: asset.code, severity: 'high',
            title: `${asset.code} ${fmtP(level.price)} ${isResistance ? 'direncini' : 'desteğini'} ${up ? 'yukarı' : 'aşağı'} kırdı`,
            body: `Fiyat ${fmtP(price)}. Seviye gücü ${format.num(level.strength, 1)} (${level.sources.slice(0, 2).join(', ')}). Kırılım günlük kapanışla teyit edilmeli.`,
          });
        } else if (Math.abs(distance) <= a.atr * RULES.approachAtr) {
          fire('approach', key, {
            symbol: asset.symbol, code: asset.code, severity: 'medium',
            title: `${asset.code} güçlü ${isResistance ? 'dirence' : 'desteğe'} yaklaştı: ${fmtP(level.price)}`,
            body: `Fiyat ${fmtP(price)}, mesafe ${format.pct((level.price / price - 1) * 100, 2)}. Kaynaklar: ${level.sources.slice(0, 3).join(', ')}.`,
          });
        }
      }

      // Sharp move over the rolling window
      const now = Date.now();
      s.prices.push([now, price]);
      while (s.prices.length && now - s.prices[0][0] > RULES.sharpMoveWindowMs) s.prices.shift();
      const first = s.prices[0];
      if (first && now - first[0] > RULES.sharpMoveWindowMs * 0.5) {
        const move = price - first[1];
        if (Math.abs(move) >= a.atr * RULES.sharpMoveAtr) {
          fire('move', asset.symbol, {
            symbol: asset.symbol, code: asset.code, severity: 'medium',
            title: `${asset.code} sert ${move > 0 ? 'yükseliş' : 'düşüş'}: ${format.pct((price / first[1] - 1) * 100, 2)}`,
            body: `Son ${Math.round((now - first[0]) / 60000)} dakikada ${fmtP(first[1])} → ${fmtP(price)} (${format.num(Math.abs(move) / a.atr, 2)} ATR).`,
          });
        }
      }
    }

    // Data refresh rules (funding, RSI), called every few minutes.
    function onRefresh(entry) {
      const { asset, analysis: a, derivatives: d } = entry;
      if (!a) return;
      const s = stateFor(asset.symbol);

      if (d && Number.isFinite(d.fundingPct)) {
        const sign = Math.abs(d.fundingPct) < RULES.fundingFlipMinPct ? 0 : Math.sign(d.fundingPct);
        if (s.funding !== null && sign !== 0 && s.funding !== 0 && sign !== s.funding) {
          fire('funding', asset.symbol, {
            symbol: asset.symbol, code: asset.code, severity: 'medium',
            title: `${asset.code} fonlaması ${sign > 0 ? 'pozitife' : 'negatife'} döndü`,
            body: `Güncel fonlama ${format.pct(d.fundingPct, 4)}. ${sign < 0 ? 'Short tarafı kalabalıklaşıyor.' : 'Long tarafı kalabalıklaşıyor.'}`,
          });
        }
        if (sign !== 0) s.funding = sign;
        else if (s.funding === null) s.funding = 0;
      }

      const zone = a.rsiDaily < 30 ? 'low' : a.rsiDaily > 70 ? 'high' : 'mid';
      if (s.rsiZone && s.rsiZone !== zone && zone !== 'mid') {
        fire('rsi', `${asset.symbol}:${zone}`, {
          symbol: asset.symbol, code: asset.code, severity: 'medium',
          title: `${asset.code} günlük RSI ${zone === 'low' ? 'aşırı satıma girdi' : 'aşırı alıma girdi'}: ${format.num(a.rsiDaily, 1)}`,
          body: 'Aşırı bölge tek başına dönüş sinyali değildir; seviye ve hacim teyidiyle birlikte değerlendirin.',
        });
      }
      s.rsiZone = zone;

      for (const d of entry.activeDivergences ?? []) {
        fire('divergence', `${asset.symbol}:${d.timeframe}:${d.type}:${d.timeB}`, {
          symbol: asset.symbol, code: asset.code, severity: 'medium',
          title: `${asset.code} ${TIMEFRAME_LABEL[d.timeframe].toLocaleLowerCase('tr-TR')} grafikte ${DIVERGENCE_LABEL[d.type]}`,
          body: `Fiyat ${format.price(d.priceA, asset.decimals)} → ${format.price(d.priceB, asset.decimals)}, RSI ${format.num(d.rsiA, 1)} → ${format.num(d.rsiB, 1)}. Tek başına yön sinyali değildir; geçmiş başarı oranı panelde.`,
        });
      }
    }

    function onLiquidations(entry, feed) {
      const { asset, derivatives: d } = entry;
      const w = feed.summary(asset.symbol, RULES.liquidationWindowMs);
      const threshold = Math.max(RULES.liquidationMinUsd, (d?.openInterest ?? 0) * RULES.liquidationOiShare);
      const total = w.long + w.short;
      if (total < threshold) return;
      const dominant = w.long >= w.short ? 'long' : 'short';
      fire('liquidation', asset.symbol, {
        symbol: asset.symbol, code: asset.code, severity: 'high',
        title: `${asset.code} likidasyon dalgası: ${format.usd(total)} / 5 dk`,
        body: `Long ${format.usd(w.long)}, short ${format.usd(w.short)}. Ağırlık ${dominant === 'long' ? 'long kapanışlarda: zorunlu satış baskısı' : 'short kapanışlarda: zorunlu alım (sıkışma)'}.`,
      });
    }

    function onWalls(entry, wallNear) {
      const { asset, analysis: a } = entry;
      if (!a || !entry.walls) return;
      for (const level of strongLevels(a)) {
        const wall = wallNear(entry, level, level.kind);
        if (!wall) continue;
        fire('wall', `${asset.symbol}:${level.price.toPrecision(5)}`, {
          symbol: asset.symbol, code: asset.code, severity: 'info',
          title: `${asset.code} ${format.price(level.price, asset.decimals)} ${level.kind === 'resistance' ? 'direncinde satış' : 'desteğinde alış'} duvarı`,
          body: `${format.usd(wall.usd)} emir (medyanın ${format.num(wall.multiple, 1)} katı). Teknik seviye ile emir defteri çakışıyor.`,
        });
      }
    }

    function onCalendar(keyEvent) {
      if (!keyEvent?.timeUtc) return;
      const lead = keyEvent.timeUtc - Date.now();
      if (lead > 0 && lead <= RULES.eventLeadMs) {
        fire('event', String(keyEvent.timeUtc), {
          symbol: null, code: 'MAKRO', severity: 'high',
          title: `${Math.ceil(lead / 60000)} dk sonra: ${keyEvent.titleText}`,
          body: keyEvent.expectationText || 'Yüksek etkili veri; oynaklık artabilir, spread açılabilir.',
        });
      }
    }

    // Nearest strong level on each side, for the watchlist panel.
    function watchlist(entries) {
      return entries.filter((e) => e.analysis && Number.isFinite(e.livePrice ?? e.analysis.price)).map((e) => {
        const price = e.livePrice ?? e.analysis.price;
        const res = e.analysis.resistance.find((l) => l.strength >= STRONG_LEVEL);
        const sup = e.analysis.support.find((l) => l.strength >= STRONG_LEVEL);
        const dist = (l) => (l ? Math.abs(l.price - price) / e.analysis.atr : null);
        return { entry: e, res, sup, resAtr: dist(res), supAtr: dist(sup) };
      });
    }

    return {
      rules: RULES,
      history: () => store.history,
      clear: () => { store.history = []; save(); },
      onPrice, onRefresh, onLiquidations, onWalls, onCalendar, watchlist,
    };
  }

  global.Alerts = { create };
})(globalThis);
