// Dashboard controller: live feed, data refresh, rendering.
(function () {
  'use strict';

  const ASSETS = [
    { symbol: 'BTCUSDT', code: 'BTC', name: 'Bitcoin', market: 'spot', decimals: 0 },
    { symbol: 'ETHUSDT', code: 'ETH', name: 'Ethereum', market: 'spot', decimals: 2 },
    { symbol: 'SOLUSDT', code: 'SOL', name: 'Solana', market: 'spot', decimals: 2 },
    { symbol: 'XRPUSDT', code: 'XRP', name: 'XRP', market: 'spot', decimals: 4 },
    { symbol: 'AVAXUSDT', code: 'AVAX', name: 'Avalanche', market: 'spot', decimals: 3 },
    { symbol: 'XAUTUSDT', code: 'XAUT', name: 'Altın', tag: 'ons', market: 'spot', decimals: 1 },
    { symbol: 'XAGUSDT', code: 'XAG', name: 'Gümüş', tag: 'vadeli', market: 'futures', decimals: 3 },
  ];

  const STREAMS = {
    spot: 'wss://stream.binance.com:9443/stream?streams=',
    futures: 'wss://fstream.binance.com/market/stream?streams=',
  };
  const REFRESH_MS = 5 * 60 * 1000;
  const DEPTH_REFRESH_MS = 60 * 1000;
  const MAX_RECONNECT_MS = 30 * 1000;
  const CHART_BARS = { daily: 120, intraday: 150 };
  const SPARK_DAYS = 30;

  // Opens on the asset that was selected last time.
  const SELECTED_KEY = 'finance.selected';
  const savedSymbol = (() => {
    try { return localStorage.getItem(SELECTED_KEY); } catch { return null; }
  })();

  const state = {
    selected: ASSETS.some((a) => a.symbol === savedSymbol) ? savedSymbol : ASSETS[0].symbol,
    timeframe: 'intraday',
    hoverIndex: null,
    assets: new Map(ASSETS.map((a) => [a.symbol, { asset: a, livePrice: null, change24h: null }])),
    connected: { spot: false, futures: false },
  };
  let chartGeometry = null;
  let renderQueued = false;

  // --- Formatting ---

  const LOCALE = 'tr-TR';
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const fmt = (v, decimals) => (isNum(v)
    ? v.toLocaleString(LOCALE, { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
    : '-');
  const fmtPct = (v, decimals = 2) => (isNum(v) ? `${v >= 0 ? '+' : '−'}${fmt(Math.abs(v), decimals)}%` : '-');
  const fmtUsd = (v) => {
    if (!isNum(v)) return '-';
    if (v >= 1e9) return `$${fmt(v / 1e9, 2)} mr`;
    if (v >= 1e6) return `$${fmt(v / 1e6, 1)} mn`;
    return `$${fmt(v / 1e3, 0)} bin`;
  };
  const tone = (v) => (!isNum(v) ? '' : v >= 0 ? 'up' : 'down');
  const priceOf = (entry) => entry.livePrice ?? entry.analysis?.price;
  const timeOfDay = (t) => new Date(t).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  const $ = (id) => document.getElementById(id);

  // --- Theme ---

  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
  const currentTheme = () => document.documentElement.dataset.theme ?? (darkQuery.matches ? 'dark' : 'light');

  function toggleTheme() {
    const next = currentTheme() === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('finance.theme', next); } catch { /* storage unavailable */ }
    drawChart();
  }

  function cssColors() {
    const s = getComputedStyle(document.documentElement);
    const v = (name) => s.getPropertyValue(name).trim();
    return {
      up: v('--up'), down: v('--down'), fg: v('--fg'), fg3: v('--fg-3'), grid: v('--grid'),
      card: v('--card'), sma20: v('--sma20'), sma50: v('--sma50'), mono: v('--mono'),
    };
  }

  // --- Events ---

  function bindEvents() {
    $('markets').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-symbol]');
      if (btn) selectAsset(btn.dataset.symbol);
    });
    $('timeframe').addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      state.timeframe = btn.dataset.timeframe;
      state.hoverIndex = null;
      for (const b of $('timeframe').children) b.setAttribute('aria-pressed', String(b === btn));
      drawChart();
    });
    $('theme-toggle').addEventListener('click', toggleTheme);
    darkQuery.addEventListener?.('change', () => drawChart());

    const canvas = $('chart');
    canvas.addEventListener('mousemove', onChartHover);
    canvas.addEventListener('mouseleave', () => {
      state.hoverIndex = null;
      $('tooltip').style.display = 'none';
      drawChart();
    });
    window.addEventListener('resize', () => drawChart());
  }

  function selectAsset(symbol) {
    state.selected = symbol;
    try { localStorage.setItem(SELECTED_KEY, symbol); } catch { /* storage unavailable */ }
    state.hoverIndex = null;
    renderMarkets();
    renderDetail();
    renderAlertAssets();
    refreshDepth();
  }

  // --- Live feed ---

  function renderLive() {
    const on = state.connected.spot && state.connected.futures;
    const el = $('live');
    el.classList.toggle('is-on', on);
    el.textContent = on ? 'Canlı' : 'Bağlanıyor';
  }

  function connect(market, delay = 1000) {
    const streams = ASSETS.filter((a) => a.market === market).map((a) => `${a.symbol.toLowerCase()}@ticker`).join('/');
    const ws = new WebSocket(STREAMS[market] + streams);
    ws.onopen = () => {
      state.connected[market] = true;
      renderLive();
      delay = 1000;
    };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.data) onTicker(msg.data);
    };
    ws.onclose = () => {
      state.connected[market] = false;
      renderLive();
      setTimeout(() => connect(market, Math.min(delay * 2, MAX_RECONNECT_MS)), delay);
    };
    ws.onerror = () => ws.close();
  }

  function onTicker(t) {
    const entry = state.assets.get(t.s);
    if (!entry) return;
    entry.livePrice = +t.c;
    entry.change24h = +t.P;
    updateLastCandles(entry);
    alerts.onPrice(entry);
    scheduleRender();
  }

  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      renderMarkets();
      const selected = state.assets.get(state.selected);
      if (selected.analysis) {
        renderHero();
        renderLevels();
        drawChart();
      }
    });
  }

  // Keep the forming candle in sync with the live price.
  function updateLastCandles(entry) {
    if (!entry.candles) return;
    for (const series of [entry.candles.daily, entry.candles.intraday]) {
      const c = series[series.length - 1];
      c.close = entry.livePrice;
      c.high = Math.max(c.high, entry.livePrice);
      c.low = Math.min(c.low, entry.livePrice);
    }
  }

  // --- Data refresh ---

  async function refresh() {
    await Promise.all([...state.assets.values()].map(async (entry) => {
      const { symbol, market } = entry.asset;
      try {
        const [candles, derivatives, ticker] = await Promise.all([
          Analysis.loadCandles(symbol, market),
          Analysis.loadDerivatives(symbol),
          Analysis.loadTicker24h(symbol, market),
        ]);
        entry.candles = candles;
        entry.derivatives = derivatives;
        entry.livePrice ??= ticker.price;
        entry.change24h ??= ticker.changePct;
        entry.analysis = Analysis.analyze(candles.daily, candles.intraday, entry.livePrice);
        alerts.onRefresh(entry);
      } catch (err) {
        console.error(`Failed to load ${symbol}`, err);
      }
    }));
    renderMarkets();
    renderDetail();
    if (!state.assets.get(state.selected).walls) refreshDepth();
  }

  // --- Market cards ---

  function sparkline(values, up) {
    if (values.length < 2) return '<svg viewBox="0 0 100 34" aria-hidden="true"></svg>';
    const min = Math.min(...values), max = Math.max(...values), range = max - min || 1;
    const pts = values.map((v, i) => [i / (values.length - 1) * 100, 31 - (v - min) / range * 28]);
    const line = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const color = up ? 'var(--up)' : 'var(--down)';
    return `<svg viewBox="0 0 100 34" preserveAspectRatio="none" aria-hidden="true">
      <polygon points="0,34 ${line} 100,34" fill="${color}" opacity=".1"/>
      <polyline points="${line}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
    </svg>`;
  }

  // Cards are built once and then patched in place, so hover state and
  // transitions are not reset by every price tick.
  function buildMarkets() {
    $('markets').innerHTML = ASSETS.map((asset) => `
      <button type="button" class="market" data-symbol="${asset.symbol}" aria-pressed="false">
        <span class="market__top"><span class="market__code">${asset.code}</span><span class="market__change"></span></span>
        <span class="market__price">-</span>
        <span class="market__name">${asset.name}</span>
        <span class="market__spark">${sparkline([], true)}</span>
      </button>`).join('');
    for (const el of $('markets').children) state.assets.get(el.dataset.symbol).card = el;
  }

  function renderMarkets() {
    for (const entry of state.assets.values()) {
      const { asset, card } = entry;
      if (!card) continue;
      card.setAttribute('aria-pressed', String(asset.symbol === state.selected));
      const change = card.querySelector('.market__change');
      change.textContent = fmtPct(entry.change24h);
      change.className = `market__change ${tone(entry.change24h)}`;
      card.querySelector('.market__price').textContent = fmt(priceOf(entry), asset.decimals);

      const closes = entry.candles ? entry.candles.daily.slice(-SPARK_DAYS).map((c) => c.close) : [];
      const monthUp = closes.length > 1 ? closes[closes.length - 1] >= closes[0] : true;
      const svg = sparkline(closes, monthUp);
      if (svg !== entry.sparkSvg) {
        entry.sparkSvg = svg;
        card.querySelector('.market__spark').innerHTML = svg;
      }
    }
  }

  // --- Detail ---

  function renderDetail() {
    renderHero();
    const entry = state.assets.get(state.selected);
    if (!entry.analysis) return;
    renderLevels();
    renderStats();
    renderDerivatives();
    renderOrderBook();
    drawChart();
  }

  function renderHero() {
    const entry = state.assets.get(state.selected);
    const { asset } = entry;
    $('detail-name').textContent = asset.name === asset.code ? asset.name : `${asset.name} · ${asset.code}`;
    $('detail-tag').textContent = asset.tag ?? (asset.market === 'spot' ? 'spot' : 'vadeli');
    $('detail-price').textContent = fmt(priceOf(entry), asset.decimals);
    const price = priceOf(entry);
    document.title = !isNum(price) ? 'Piyasa' : `${asset.code} ${fmt(price, asset.decimals)} · Piyasa`;
    const change = $('detail-change');
    change.textContent = fmtPct(entry.change24h);
    change.className = `pill ${tone(entry.change24h)}`;

    const today = entry.candles?.daily[entry.candles.daily.length - 1];
    if (today) {
      const pos = clamp((priceOf(entry) - today.low) / (today.high - today.low || 1) * 100, 0, 100);
      $('day-range').innerHTML = `<span>${fmt(today.low, asset.decimals)}</span>
        <span class="day-range__bar"><i style="left:${pos}%"></i></span>
        <span>${fmt(today.high, asset.decimals)}</span><span>bugün</span>`;
    }
  }

  function renderLevels() {
    const entry = state.assets.get(state.selected);
    const { asset, analysis: a } = entry;
    const price = priceOf(entry);

    const row = (level, index, kind) => {
      const r = kind === 'resistance';
      const filled = clamp(Math.round(level.strength / 1.6), 1, 5);
      const wall = wallNear(entry, level, kind);
      return `<div class="level ${r ? 'level--r' : 'level--s'}" title="${level.sources.join(', ')}">
        <span class="level__id">${r ? 'R' : 'S'}${index + 1}</span>
        <span><span class="level__price">${fmt(level.price, asset.decimals)}</span>${wall ? `<span class="level__wall">${fmtUsd(wall.usd)} emir duvarı</span>` : ''}</span>
        <span class="level__right">
          <span class="level__dist">${fmtPct((level.price / price - 1) * 100, 1)}</span>
          <span class="dots">${[1, 2, 3, 4, 5].map((k) => `<i class="${k <= filled ? 'on' : ''}"></i>`).join('')}</span>
        </span>
      </div>`;
    };

    $('levels').innerHTML = [
      ...a.resistance.map((l, i) => row(l, i, 'resistance')).reverse(),
      `<div class="level-now"><span>Şu an</span><span class="num">${fmt(price, asset.decimals)}</span></div>`,
      ...a.support.map((l, i) => row(l, i, 'support')),
    ].join('');
  }

  function renderStats() {
    const entry = state.assets.get(state.selected);
    const { asset, analysis: a } = entry;
    const price = priceOf(entry);
    const rangePos = clamp((price - a.low52w) / (a.high52w - a.low52w) * 100, 0, 100);
    const rsiNote = a.rsiDaily < 30 ? 'Aşırı satım bölgesi' : a.rsiDaily > 70 ? 'Aşırı alım bölgesi' : 'Nötr bölge';
    const trend = Analysis.trendLabel(a.trendScore);

    $('stats').innerHTML = `
      <div class="card stat">
        <span class="stat__label">RSI (günlük)</span>
        <span class="stat__value">${fmt(a.rsiDaily, 0)}<small>4s ${fmt(a.rsiIntraday, 0)}</small></span>
        <div class="gauge gauge--rsi"><i class="gauge__mark" style="left:${clamp(a.rsiDaily, 0, 100)}%"></i></div>
        <span class="stat__note">${rsiNote}</span>
      </div>
      <div class="card stat">
        <span class="stat__label">52 haftalık aralık</span>
        <span class="stat__value">%${fmt(rangePos, 0)}</span>
        <div class="gauge"><span class="gauge__fill" style="width:${rangePos}%;background:var(--fg-3);opacity:.35"></span><i class="gauge__mark" style="left:${rangePos}%"></i></div>
        <div class="gauge__ticks"><span>${fmt(a.low52w, asset.decimals)}</span><span>${fmt(a.high52w, asset.decimals)}</span></div>
      </div>
      <div class="card stat">
        <span class="stat__label">Günlük ortalama hareket</span>
        <span class="stat__value">±${fmt(a.atr / price * 100, 1)}%</span>
        <span class="stat__note">ATR 14 · ±${fmt(a.atr, asset.decimals)} · yıllık oynaklık %${fmt(a.volatility30d * 100, 0)}</span>
      </div>
      <div class="card stat">
        <span class="stat__label">Trend</span>
        <span class="stat__value ${a.trendScore > 0 ? 'up' : a.trendScore < 0 ? 'down' : ''}" style="font-family:var(--sans);font-weight:600;letter-spacing:-.02em">${trend}</span>
        <span class="stat__note">7g <span class="${tone(a.change7d)}">${fmtPct(a.change7d, 1)}</span> · 30g <span class="${tone(a.change30d)}">${fmtPct(a.change30d, 1)}</span> · 90g <span class="${tone(a.change90d)}">${fmtPct(a.change90d, 1)}</span></span>
      </div>`;
  }

  function lsBar(ratio, label) {
    if (!isNum(ratio)) return '';
    const long = ratio / (1 + ratio) * 100;
    return `<div class="ratio">
      <div class="ratio__head"><span>${label}</span><span class="num">${fmt(ratio, 2)}</span></div>
      <div class="bar"><span style="width:${long}%;background:var(--up)"></span><span style="flex:1;background:var(--down)"></span></div>
      <div class="bar__legend"><span class="up">Long %${fmt(long, 0)}</span><span class="down">Short %${fmt(100 - long, 0)}</span></div>
    </div>`;
  }

  function renderDerivatives() {
    const d = state.assets.get(state.selected).derivatives ?? {};
    const annual = isNum(d.fundingPct) ? d.fundingPct * 3 * 365 : null;
    $('derivatives').innerHTML = `
      <div class="kpis">
        <div class="kpi">
          <div class="kpi__label">Fonlama (8 saat)</div>
          <div class="kpi__value ${tone(d.fundingPct)}">${fmtPct(d.fundingPct, 4)}</div>
          <div class="kpi__sub">yıllık ${fmtPct(annual, 1)}</div>
        </div>
        <div class="kpi">
          <div class="kpi__label">Açık pozisyon</div>
          <div class="kpi__value">${fmtUsd(d.openInterest)}</div>
          <div class="kpi__sub">7g <span class="${tone(d.openInterestChangePct)}">${fmtPct(d.openInterestChangePct, 1)}</span></div>
        </div>
      </div>
      ${lsBar(d.longShortAccounts, 'Long / short, tüm hesaplar')}
      ${lsBar(d.longShortTopTraders, 'Long / short, büyük hesaplar')}`;
  }

  // --- Order book ---

  async function refreshDepth() {
    const entry = state.assets.get(state.selected);
    if (!entry.analysis || (document.hidden && entry.walls)) return;
    try {
      const book = await MarketLayers.loadDepth(entry.asset);
      entry.walls = MarketLayers.findWalls(book, priceOf(entry), entry.analysis.atr);
      entry.wallsAt = Date.now();
    } catch (err) {
      console.error(`Depth failed for ${entry.asset.symbol}`, err);
    }
    if (entry.asset.symbol === state.selected) {
      renderOrderBook();
      renderLevels();
      state.onWalls?.(entry);
    }
  }

  function renderOrderBook() {
    const entry = state.assets.get(state.selected);
    const w = entry.walls;
    if (!w) {
      $('orderbook').innerHTML = '<p class="empty">Yükleniyor</p>';
      $('book-updated').textContent = '';
      return;
    }
    const price = priceOf(entry);
    const dec = entry.asset.decimals;
    const bid = (w.bidShare ?? 0.5) * 100;
    const wallRows = (list, cls) => list.map((b) => `
      <div class="wall wall--${cls}">
        <span>${fmt(b.price, dec)}<small>${fmtPct((b.price / price - 1) * 100, 1)}</small></span>
        <span>${fmtUsd(b.usd)}</span>
      </div>`).join('') || '<p class="empty">Belirgin duvar yok</p>';

    $('orderbook').innerHTML = `
      <div class="ratio" style="margin-top:0">
        <div class="ratio__head"><span>Fiyatın ±%1 yakınındaki emirler</span><span class="num">${fmtUsd(w.bidNear + w.askNear)}</span></div>
        <div class="bar"><span style="width:${bid}%;background:var(--up)"></span><span style="flex:1;background:var(--down)"></span></div>
        <div class="bar__legend"><span class="up">Alış %${fmt(bid, 0)} · ${fmtUsd(w.bidNear)}</span><span class="down">${fmtUsd(w.askNear)} · Satış %${fmt(100 - bid, 0)}</span></div>
      </div>
      <div class="walls">
        <div><h4>Satış duvarları</h4>${wallRows(w.askWalls, 'ask')}</div>
        <div><h4>Alış duvarları</h4>${wallRows(w.bidWalls, 'bid')}</div>
      </div>`;
    $('book-updated').textContent = `${timeOfDay(entry.wallsAt)} güncellendi`;
  }

  // Wall on the matching side within one bin of a level.
  function wallNear(entry, level, kind) {
    const w = entry.walls;
    if (!w) return null;
    const list = kind === 'resistance' ? w.askWalls : w.bidWalls;
    return list.find((b) => Math.abs(b.price - level.price) <= w.binSize) ?? null;
  }

  // --- Alerts ---

  const TOAST_MS = 9000;
  const escapeText = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let unreadAlerts = 0;

  // Assets the viewer turned alerts off for; their alerts are dropped everywhere.
  const MUTED_KEY = 'finance.mutedAlerts';
  const muted = new Set((() => {
    try { return JSON.parse(localStorage.getItem(MUTED_KEY)) ?? []; } catch { return []; }
  })());
  const isMuted = (symbol) => muted.has(symbol);

  function setMuted(symbols) {
    muted.clear();
    symbols.forEach((s) => muted.add(s));
    try { localStorage.setItem(MUTED_KEY, JSON.stringify([...muted])); } catch { /* storage unavailable */ }
    renderAlertAssets();
    renderAlertsHistory();
    renderWatchlist();
  }

  const alerts = Alerts.create({
    format: { price: fmt, num: fmt, pct: fmtPct, usd: fmtUsd },
    onAlert: (alert) => {
      if (isMuted(alert.symbol)) return;
      notifyDesktop(alert);
      // The open drawer already lists new alerts; a toast would cover it.
      if ($('alerts-drawer').hidden) {
        showToast(alert);
        unreadAlerts++;
        renderAlertCount();
      }
      renderAlertsHistory();
    },
  });

  const KIND_LABEL = {
    approach: 'Seviyeye yaklaşma', break: 'Kırılım', move: 'Sert hareket',
    funding: 'Vadeli', rsi: 'RSI', wall: 'Büyük emir',
  };

  function ago(t) {
    const minutes = Math.round((Date.now() - t) / 60000);
    if (minutes < 1) return 'az önce';
    if (minutes < 60) return `${minutes} dk önce`;
    if (minutes < 24 * 60) return `${Math.round(minutes / 60)} sa önce`;
    return new Date(t).toLocaleString(LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  function alertHtml(a, cls) {
    return `<div class="alert ${cls}" data-symbol="${a.symbol ?? ''}">
      <span class="alert__bar sev-${a.severity}"></span>
      <div>
        <div class="alert__meta"><span class="alert__kind kind-${a.severity}">${KIND_LABEL[a.kind] ?? 'Alarm'}</span><span>${ago(a.time)}</span></div>
        <div class="alert__title">${escapeText(a.title)}</div>
        <div class="alert__body">${escapeText(a.body)}</div>
      </div>
    </div>`;
  }

  function showToast(alert) {
    const host = $('toasts');
    host.insertAdjacentHTML('afterbegin', alertHtml(alert, 'toast'));
    const el = host.firstElementChild;
    while (host.children.length > 4) host.lastElementChild.remove();
    setTimeout(() => el.remove(), TOAST_MS);
  }

  function notifyDesktop(alert) {
    if (!('Notification' in window) || Notification.permission !== 'granted' || !document.hidden) return;
    try {
      new Notification(alert.title, { body: alert.body, tag: alert.id });
    } catch { /* unsupported context */ }
  }

  function renderAlertCount() {
    const el = $('alerts-count');
    el.hidden = unreadAlerts === 0;
    el.textContent = unreadAlerts > 99 ? '99+' : String(unreadAlerts);
  }

  function renderAlertsHistory() {
    $('alerts-history').innerHTML = alerts.history().filter((a) => !isMuted(a.symbol)).map((a) => alertHtml(a, '')).join('')
      || '<p class="empty">Henüz alarm yok. Bir şey olduğunda burada görünecek.</p>';
  }

  function renderWatchlist() {
    if ($('alerts-drawer').hidden) return;
    const near = (x) => isNum(x) && x <= alerts.rules.approachAtr * 2;
    const watched = [...state.assets.values()].filter((e) => !isMuted(e.asset.symbol));
    $('watchlist').innerHTML = alerts.watchlist(watched).map((w) => {
      const { asset } = w.entry;
      const dec = asset.decimals;
      const pctAway = (l) => fmt(Math.abs(l.price / w.price - 1) * 100, 1);
      const pos = w.res && w.sup ? clamp((w.price - w.sup.price) / (w.res.price - w.sup.price) * 100, 0, 100) : 50;
      const end = (l, atrDist, label, where) => (l
        ? `<span class="${near(atrDist) ? 'near' : ''}">${label} %${pctAway(l)} ${where}<b>${fmt(l.price, dec)}</b></span>`
        : `<span>${label} yok</span>`);
      const sup = end(w.sup, w.supAtr, 'Destek', 'aşağıda');
      const res = end(w.res, w.resAtr, 'Direnç', 'yukarıda');
      return `<div class="watch" data-symbol="${asset.symbol}">
        <div class="watch__head"><b>${asset.code}</b><span>${fmt(w.price, dec)}</span></div>
        <div class="track"><i style="left:${pos}%"></i></div>
        <div class="watch__ends">${sup}${res}</div>
      </div>`;
    }).join('')
      || '<p class="empty">Alarmı açık varlık yok. Yukarıdan seçebilirsin.</p>';
  }

  function renderAlertAssets() {
    $('alert-assets').innerHTML = ASSETS.map((a) =>
      `<button type="button" class="asset-chip" data-toggle="${a.symbol}" aria-pressed="${!isMuted(a.symbol)}">${a.code}</button>`).join('');
    const current = ASSETS.find((a) => a.symbol === state.selected);
    const onlyCurrent = ASSETS.every((a) => isMuted(a.symbol) === (a.symbol !== current.symbol));
    $('alerts-only').textContent = onlyCurrent ? 'Hepsini aç' : `Sadece ${current.code}`;
  }

  function renderNotifyToggle() {
    const btn = $('notify-toggle');
    if (!('Notification' in window)) {
      btn.hidden = true;
      return;
    }
    const permission = Notification.permission;
    btn.classList.toggle('is-on', permission === 'granted');
    btn.classList.toggle('is-off', permission === 'denied');
    btn.textContent = permission === 'granted' ? 'Açık' : permission === 'denied' ? 'Tarayıcıda engelli' : 'Aç';
  }

  function toggleDrawer(open) {
    $('alerts-drawer').hidden = !open;
    $('scrim').hidden = !open;
    $('alerts-toggle').setAttribute('aria-expanded', String(open));
    if (open) {
      $('toasts').replaceChildren();
      unreadAlerts = 0;
      renderAlertCount();
      renderAlertAssets();
      renderWatchlist();
      renderAlertsHistory();
    }
  }

  function bindAlertEvents() {
    $('alerts-toggle').addEventListener('click', () => toggleDrawer($('alerts-drawer').hidden));
    $('alerts-close').addEventListener('click', () => toggleDrawer(false));
    $('scrim').addEventListener('click', () => toggleDrawer(false));
    $('alerts-clear').addEventListener('click', () => { alerts.clear(); renderAlertsHistory(); });
    $('notify-toggle').addEventListener('click', async () => {
      if ('Notification' in window && Notification.permission === 'default') await Notification.requestPermission();
      renderNotifyToggle();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleDrawer(false); });
    $('alert-assets').addEventListener('click', (e) => {
      const symbol = e.target.closest('[data-toggle]')?.dataset.toggle;
      if (!symbol) return;
      const next = new Set(muted);
      if (next.has(symbol)) next.delete(symbol); else next.add(symbol);
      setMuted(next);
    });
    $('alerts-only').addEventListener('click', () => {
      const onlyCurrent = $('alerts-only').textContent === 'Hepsini aç';
      setMuted(onlyCurrent ? [] : ASSETS.map((a) => a.symbol).filter((s) => s !== state.selected));
    });

    const jump = (e) => {
      const el = e.target.closest('[data-symbol]');
      if (el?.dataset.symbol) selectAsset(el.dataset.symbol);
    };
    $('watchlist').addEventListener('click', jump);
    $('alerts-history').addEventListener('click', jump);
    $('toasts').addEventListener('click', (e) => { jump(e); e.target.closest('.toast')?.remove(); });

    state.onWalls = (entry) => alerts.onWalls(entry, wallNear);
  }

  // --- Chart ---

  function niceStep(raw) {
    const pow = 10 ** Math.floor(Math.log10(raw));
    const n = raw / pow;
    return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * pow;
  }

  function roundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  const dateLabel = (t, withHour) => {
    const d = new Date(t);
    const day = d.toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' });
    return withHour ? `${day} ${String(d.getHours()).padStart(2, '0')}:00` : day;
  };

  function drawChart(hoverIndex = state.hoverIndex) {
    const entry = state.assets.get(state.selected);
    if (!entry.candles || !entry.analysis) return;
    const { asset, analysis: a } = entry;
    const C = cssColors();
    const FONT = C.mono || 'ui-monospace, monospace';
    const isDaily = state.timeframe === 'daily';
    const series = isDaily ? entry.candles.daily : entry.candles.intraday;
    const count = CHART_BARS[state.timeframe];
    const bars = series.slice(-count);
    const closes = series.map((c) => c.close);
    const sma20 = Analysis.sma(closes, 20).slice(-count);
    const sma50 = Analysis.sma(closes, 50).slice(-count);
    const price = priceOf(entry);

    const canvas = $('chart');
    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth, height = canvas.clientHeight;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const axisWidth = 84, axisHeight = 24, top = 10;
    const plotW = width - axisWidth;
    const plotH = height - axisHeight - top;

    // Y range: candles plus the two nearest levels on each side (within 25%)
    let lo = Math.min(...bars.map((c) => c.low));
    let hi = Math.max(...bars.map((c) => c.high));
    for (const l of [...a.resistance.slice(0, 2), ...a.support.slice(0, 2)]) {
      if (Math.abs(l.price / price - 1) < 0.25) {
        lo = Math.min(lo, l.price);
        hi = Math.max(hi, l.price);
      }
    }
    const pad = (hi - lo) * 0.06;
    lo -= pad;
    hi += pad;

    const y = (v) => top + (hi - v) / (hi - lo) * plotH;
    const barW = plotW / bars.length;
    const x = (i) => i * barW + barW / 2;

    // Grid + price axis
    const step = niceStep((hi - lo) / 5);
    const axisDecimals = step >= 1 ? 0 : step >= 0.01 ? 2 : 4;
    ctx.font = `11px ${FONT}`;
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 1;
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
      const yy = Math.round(y(v)) + 0.5;
      ctx.strokeStyle = C.grid;
      ctx.beginPath();
      ctx.moveTo(0, yy);
      ctx.lineTo(plotW, yy);
      ctx.stroke();
      ctx.fillStyle = C.fg3;
      ctx.fillText(fmt(v, axisDecimals), plotW + 12, yy);
    }

    // Time axis
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'center';
    const every = Math.ceil(bars.length / Math.max(3, Math.min(7, Math.floor(plotW / 100))));
    bars.forEach((c, i) => {
      if (i % every === 0 && i > 0) ctx.fillText(dateLabel(c.time, !isDaily), x(i), height - 6);
    });
    ctx.textAlign = 'left';

    // Strong levels as soft dashed lines
    const labels = [];
    const drawLevel = (level, color, id) => {
      if (level.price < lo || level.price > hi) return;
      const yy = Math.round(y(level.price)) + 0.5;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.45;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(0, yy);
      ctx.lineTo(plotW, yy);
      ctx.stroke();
      ctx.restore();
      labels.push({ y: yy, color, text: id });
    };
    a.resistance.forEach((l, i) => drawLevel(l, C.down, `R${i + 1}`));
    a.support.forEach((l, i) => drawLevel(l, C.up, `S${i + 1}`));

    // Candles
    const bodyW = Math.max(1.5, Math.min(8, barW * 0.6));
    bars.forEach((c, i) => {
      const color = c.close >= c.open ? C.up : C.down;
      const cx = Math.round(x(i)) + 0.5;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(cx, y(c.high));
      ctx.lineTo(cx, y(c.low));
      ctx.stroke();
      const bodyTop = y(Math.max(c.open, c.close));
      const bodyBottom = y(Math.min(c.open, c.close));
      roundedRect(ctx, x(i) - bodyW / 2, bodyTop, bodyW, Math.max(1.5, bodyBottom - bodyTop), Math.min(1.5, bodyW / 3));
      ctx.fill();
    });

    // Moving averages
    const drawLine = (values, color) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.75;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      let started = false;
      values.forEach((v, i) => {
        if (v == null) return;
        if (started) ctx.lineTo(x(i), y(v));
        else { ctx.moveTo(x(i), y(v)); started = true; }
      });
      ctx.stroke();
    };
    drawLine(sma20, C.sma20);
    drawLine(sma50, C.sma50);

    // Current price line
    const py = Math.round(y(price)) + 0.5;
    ctx.save();
    ctx.strokeStyle = C.fg;
    ctx.globalAlpha = 0.35;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(0, py);
    ctx.lineTo(plotW, py);
    ctx.stroke();
    ctx.restore();

    // Hover crosshair
    if (hoverIndex != null) {
      ctx.save();
      ctx.strokeStyle = C.fg;
      ctx.globalAlpha = 0.18;
      ctx.beginPath();
      ctx.moveTo(x(hoverIndex), top);
      ctx.lineTo(x(hoverIndex), top + plotH);
      ctx.stroke();
      ctx.restore();
    }

    // Level tags at the left edge (older bars, less overlap), current price pill on the axis
    ctx.font = `500 10px ${FONT}`;
    ctx.textBaseline = 'middle';
    for (const l of labels) {
      if (Math.abs(l.y - py) < 12) continue;
      ctx.fillStyle = l.color;
      ctx.fillText(l.text, 2, l.y - 7);
    }
    ctx.fillStyle = C.fg;
    roundedRect(ctx, plotW + 4, py - 11, axisWidth - 6, 22, 7);
    ctx.fill();
    ctx.fillStyle = C.card;
    ctx.font = `600 11px ${FONT}`;
    ctx.fillText(fmt(price, asset.decimals), plotW + 12, py);

    chartGeometry = { bars, barW, plotW, decimals: asset.decimals, isDaily };
  }

  function onChartHover(e) {
    if (!chartGeometry) return;
    const g = chartGeometry;
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const tooltip = $('tooltip');

    if (mx > g.plotW) {
      state.hoverIndex = null;
      tooltip.style.display = 'none';
      drawChart();
      return;
    }

    const i = clamp(Math.floor(mx / g.barW), 0, g.bars.length - 1);
    state.hoverIndex = i;
    drawChart();

    const c = g.bars[i];
    const date = new Date(c.time).toLocaleDateString(LOCALE, { day: 'numeric', month: 'long', year: 'numeric' });
    const hour = g.isDaily ? '' : ` ${String(new Date(c.time).getHours()).padStart(2, '0')}:00`;
    const row = (label, value) => `<div class="tooltip__row"><span>${label}</span><b>${value}</b></div>`;
    const change = (c.close / c.open - 1) * 100;

    tooltip.innerHTML = [
      `<div class="tooltip__date">${date}${hour}</div>`,
      row('Açılış', fmt(c.open, g.decimals)),
      row('Yüksek', fmt(c.high, g.decimals)),
      row('Düşük', fmt(c.low, g.decimals)),
      row('Kapanış', fmt(c.close, g.decimals)),
      row('Değişim', `<span class="${tone(change)}">${fmtPct(change)}</span>`),
    ].join('');
    tooltip.style.display = 'block';

    const left = mx + 16 + tooltip.offsetWidth > rect.width ? mx - tooltip.offsetWidth - 16 : mx + 16;
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${clamp(my - 40, 8, rect.height - tooltip.offsetHeight - 8)}px`;
  }

  // --- Boot ---

  bindAlertEvents();
  renderNotifyToggle();
  renderAlertsHistory();
  bindEvents();
  buildMarkets();
  renderMarkets();
  renderHero();
  setInterval(() => {
    if ($('alerts-drawer').hidden) return;
    renderWatchlist();
    renderAlertsHistory();
  }, 5 * 1000);
  connect('spot');
  connect('futures');
  setInterval(refreshDepth, DEPTH_REFRESH_MS);
  refresh();
  setInterval(refresh, REFRESH_MS);
  document.fonts?.ready.then(() => drawChart());
})();
