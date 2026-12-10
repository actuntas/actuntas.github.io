// Alert engine: detects level approaches/breaks, sharp moves,
// funding flips, RSI extremes and order book walls.
(function (global) {
  'use strict';

  const STORAGE_KEY = 'finance.alerts.v2';
  const HISTORY_LIMIT = 60;
  const STRONG_LEVEL = 2.5;

  const RULES = {
    approachAtr: 0.25,
    breakAtr: 0.15,
    sharpMoveAtr: 0.35,
    sharpMoveWindowMs: 15 * 60 * 1000,
    fundingFlipMinPct: 0.002,
  };

  const COOLDOWN_MS = {
    approach: 4 * 3600000,
    break: 6 * 3600000,
    move: 30 * 60000,
    funding: 8 * 3600000,
    rsi: 12 * 3600000,
    wall: 6 * 3600000,
  };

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
            body: `Fiyat şu an ${fmtP(price)}. ${up
              ? 'Gün bu seviyenin üzerinde kapanırsa yükselişin devam etme ihtimali artar.'
              : 'Gün bu seviyenin altında kapanırsa düşüşün devam etme ihtimali artar.'}`,
          });
        } else if (Math.abs(distance) <= a.atr * RULES.approachAtr) {
          fire('approach', key, {
            symbol: asset.symbol, code: asset.code, severity: 'medium',
            title: `${asset.code} ${isResistance ? 'dirence' : 'desteğe'} yaklaştı`,
            body: `Fiyat ${fmtP(price)}, ${isResistance ? 'direnç' : 'destek'} ${fmtP(level.price)}. Arada %${format.num(Math.abs(level.price / price - 1) * 100, 1)} var. ${isResistance
              ? 'Burada satış gelip fiyat geri dönebilir ya da seviye kırılabilir.'
              : 'Burada alım gelip fiyat toparlanabilir ya da seviye kırılabilir.'}`,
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
            title: `${asset.code} ${Math.round((now - first[0]) / 60000)} dakikada %${format.num(Math.abs(price / first[1] - 1) * 100, 1)} ${move > 0 ? 'yükseldi' : 'düştü'}`,
            body: `${fmtP(first[1])} → ${fmtP(price)}. Bu varlık için normalden hızlı bir hareket.`,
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
            title: `${asset.code} vadelide ${sign < 0 ? 'düşüş beklentisi ağır bastı' : 'yükseliş beklentisi ağır bastı'}`,
            body: sign < 0
              ? 'Fonlama negatife döndü: vadelide düşüşe oynayanlar (short) artık yükselişe oynayanlara ödeme yapıyor. Kalabalık short tarafı ani yükselişlerle sıkışabilir.'
              : 'Fonlama pozitife döndü: vadelide yükselişe oynayanlar (long) artık düşüşe oynayanlara ödeme yapıyor. Kalabalık long tarafı ani düşüşlerde zorlanabilir.',
          });
        }
        if (sign !== 0) s.funding = sign;
        else if (s.funding === null) s.funding = 0;
      }

      const zone = a.rsiDaily < 30 ? 'low' : a.rsiDaily > 70 ? 'high' : 'mid';
      if (s.rsiZone && s.rsiZone !== zone && zone !== 'mid') {
        fire('rsi', `${asset.symbol}:${zone}`, {
          symbol: asset.symbol, code: asset.code, severity: 'medium',
          title: `${asset.code} ${zone === 'low' ? 'aşırı satım' : 'aşırı alım'} bölgesinde (RSI ${format.num(a.rsiDaily, 0)})`,
          body: zone === 'low'
            ? 'Fiyat kısa sürede çok düştü, tepki yükselişi gelebilir. Tek başına dönüş sinyali değildir.'
            : 'Fiyat kısa sürede çok yükseldi, geri çekilme gelebilir. Tek başına dönüş sinyali değildir.',
        });
      }
      s.rsiZone = zone;
    }

    function onWalls(entry, wallNear) {
      const { asset, analysis: a } = entry;
      if (!a || !entry.walls) return;
      for (const level of strongLevels(a)) {
        const wall = wallNear(entry, level, level.kind);
        if (!wall) continue;
        fire('wall', `${asset.symbol}:${level.price.toPrecision(5)}`, {
          symbol: asset.symbol, code: asset.code, severity: 'info',
          title: `${asset.code} ${format.price(level.price, asset.decimals)} ${level.kind === 'resistance' ? 'direncinde büyük satış emri' : 'desteğinde büyük alış emri'}`,
          body: `Bu seviyede ${format.usd(wall.usd)} ${level.kind === 'resistance' ? 'satış' : 'alış'} emri bekliyor, normalin ${format.num(wall.multiple, 1)} katı. ${level.kind === 'resistance' ? 'Direnç güçlenmiş olabilir.' : 'Destek güçlenmiş olabilir.'}`,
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
        return { entry: e, price, res, sup, resAtr: dist(res), supAtr: dist(sup) };
      });
    }

    return {
      rules: RULES,
      history: () => store.history,
      clear: () => { store.history = []; save(); },
      onPrice, onRefresh, onWalls, watchlist,
    };
  }

  global.Alerts = { create };
})(globalThis);
