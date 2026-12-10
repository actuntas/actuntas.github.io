// Dashboard controller: live feed, data refresh, rendering.
(function () {
  'use strict';

  const ASSETS = [
    { symbol: 'BTCUSDT', code: 'BTC', name: 'Bitcoin', market: 'spot', decimals: 0 },
    { symbol: 'ETHUSDT', code: 'ETH', name: 'Ethereum', market: 'spot', decimals: 2 },
    { symbol: 'SOLUSDT', code: 'SOL', name: 'Solana', market: 'spot', decimals: 2 },
    { symbol: 'XRPUSDT', code: 'XRP', name: 'XRP', market: 'spot', decimals: 4 },
    { symbol: 'AVAXUSDT', code: 'AVAX', name: 'Avalanche', market: 'spot', decimals: 3 },
    { symbol: 'XAUTUSDT', code: 'XAUT', name: 'Altın', note: 'Tether Gold, 1 ons', market: 'spot', decimals: 1 },
    { symbol: 'XAGUSDT', code: 'XAG', name: 'Gümüş', note: 'vadeli', market: 'futures', decimals: 3 },
  ];

  const STREAMS = {
    spot: 'wss://stream.binance.com:9443/stream?streams=',
    futures: 'wss://fstream.binance.com/market/stream?streams=',
  };
  const REFRESH_MS = 5 * 60 * 1000;
  const DEPTH_REFRESH_MS = 60 * 1000;
  const MAX_RECONNECT_MS = 30 * 1000;
  const CHART_BARS = { daily: 150, intraday: 180 };
  const COLORS = {
    up: '#6cb98a', down: '#e07264', text: '#e8e6e0', axis: '#6e6c66', grid: '#1f1f1d', bg: '#121211',
    sma20: '#8ba6c9', sma50: '#d6a548', rsi: '#a3a199',
  };

  const state = {
    selected: ASSETS[0].symbol,
    timeframe: 'daily',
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
    if (v >= 1e9) return `${fmt(v / 1e9, 2)} mr $`;
    if (v >= 1e6) return `${fmt(v / 1e6, 1)} mn $`;
    return `${fmt(v / 1e3, 0)} bin $`;
  };
  const tone = (v) => (!isNum(v) ? '' : v >= 0 ? 'up' : 'down');
  const priceOf = (entry) => entry.livePrice ?? entry.analysis?.price;
  const timeOfDay = (t) => new Date(t).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });

  const $ = (id) => document.getElementById(id);

  function bindEvents() {
    $('overview').addEventListener('click', (e) => {
      const row = e.target.closest('tr[data-symbol]');
      if (row) selectAsset(row.dataset.symbol);
    });
    $('timeframe').addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      state.timeframe = btn.dataset.timeframe;
      for (const b of $('timeframe').children) b.setAttribute('aria-pressed', String(b === btn));
      drawChart();
    });

    const canvas = $('chart');
    canvas.addEventListener('mousemove', onChartHover);
    canvas.addEventListener('mouseleave', () => {
      $('tooltip').style.display = 'none';
      drawChart();
    });
    window.addEventListener('resize', () => drawChart());
  }

  function selectAsset(symbol) {
    state.selected = symbol;
    renderOverview();
    renderDetail();
    refreshDepth();
  }

  // --- Live feed ---

  function renderLive() {
    const on = state.connected.spot && state.connected.futures;
    const el = $('live');
    el.classList.toggle('is-on', on);
    el.textContent = on ? 'canlı' : 'bağlanıyor';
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
    const previous = entry.livePrice;
    entry.livePrice = +t.c;
    entry.change24h = +t.P;
    if (previous != null && previous !== entry.livePrice) {
      entry.flash = entry.livePrice > previous ? 'up' : 'down';
      clearTimeout(entry.flashTimer);
      entry.flashTimer = setTimeout(() => { entry.flash = null; scheduleRender(); }, 500);
    }

    updateLastCandles(entry);
    alerts.onPrice(entry);
    scheduleRender();
  }

  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      renderOverview();
      const selected = state.assets.get(state.selected);
      if (selected.analysis) {
        renderDetailHeader();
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
    renderOverview();
    renderDetail();
    if (!state.assets.get(state.selected).walls) refreshDepth();
  }

  // --- Overview ---

  function renderOverview() {
    $('overview').innerHTML = [...state.assets.values()].map((entry) => {
      const { asset, analysis: a, derivatives: d } = entry;
      const selected = asset.symbol === state.selected ? 'is-selected' : '';
      const label = `<b>${asset.code}</b><span>${asset.name}</span>`;
      if (!a) return `<tr data-symbol="${asset.symbol}" class="${selected}"><td>${label}</td><td colspan="7" class="dim">yükleniyor</td></tr>`;

      const price = priceOf(entry);
      const change = (days) => (price / a.closes[a.closes.length - 1 - days] - 1) * 100;
      const trendTone = a.trendScore > 0 ? 'up' : a.trendScore < 0 ? 'down' : 'muted';
      const rsiTone = a.rsiDaily < 30 ? 'up' : a.rsiDaily > 70 ? 'down' : '';

      return `<tr data-symbol="${asset.symbol}" class="${selected}">
        <td>${label}</td>
        <td class="price-cell ${entry.flash ?? ''}">${fmt(price, asset.decimals)}</td>
        <td class="${tone(entry.change24h)}">${fmtPct(entry.change24h)}</td>
        <td class="${tone(change(7))}">${fmtPct(change(7), 1)}</td>
        <td class="${tone(change(30))}">${fmtPct(change(30), 1)}</td>
        <td class="trend ${trendTone}">${Analysis.trendLabel(a.trendScore).toLocaleLowerCase(LOCALE)}</td>
        <td class="${rsiTone}">${fmt(a.rsiDaily, 0)}</td>
        <td class="${tone(d?.fundingPct)}">${fmtPct(d?.fundingPct, 4)}</td>
      </tr>`;
    }).join('');
  }

  // --- Detail ---

  function renderDetail() {
    renderDetailHeader();
    const entry = state.assets.get(state.selected);
    if (!entry.analysis) return;
    renderLevels();
    renderStats();
    renderDerivatives();
    renderLiquidations();
    renderOrderBook();
    drawChart();
  }

  function renderDetailHeader() {
    const entry = state.assets.get(state.selected);
    const { asset } = entry;
    const market = asset.market === 'spot' ? 'Binance spot' : 'Binance vadeli';
    $('detail-name').textContent = asset.name;
    $('detail-sub').textContent = [asset.code, asset.note, market].filter(Boolean).join(' · ');
    $('detail-price').textContent = fmt(priceOf(entry), asset.decimals);
    $('detail-change').innerHTML = isNum(entry.change24h)
      ? `<span class="${tone(entry.change24h)}">${fmtPct(entry.change24h)}</span>`
      : '';
  }

  function renderLevels() {
    const entry = state.assets.get(state.selected);
    const { asset, analysis: a } = entry;
    const price = priceOf(entry);
    const maxStrength = Math.max(...a.resistance.concat(a.support).map((l) => l.strength), 1);

    const row = (level, index, kind) => {
      const isResistance = kind === 'resistance';
      const wall = wallNear(entry, level, kind);
      return `<div class="level level--${kind}" title="${level.sources.join(', ')}">
        <span class="level__id">${isResistance ? 'R' : 'S'}${index + 1}</span>
        <span class="level__price">${fmt(level.price, asset.decimals)}${wall ? `<span class="level__wall">duvar ${fmtUsd(wall.usd)}</span>` : ''}</span>
        <span class="level__dist ${isResistance ? 'down' : 'up'}">${fmtPct((level.price / price - 1) * 100, 1)}</span>
        <span class="level__strength"><span style="width:${Math.round(level.strength / maxStrength * 100)}%"></span></span>
      </div>`;
    };

    $('levels').innerHTML = [
      ...a.resistance.map((l, i) => row(l, i, 'resistance')).reverse(),
      `<div class="level-now"><span>Fiyat</span><span>${fmt(price, asset.decimals)}</span></div>`,
      ...a.support.map((l, i) => row(l, i, 'support')),
    ].join('');
  }

  function renderStats() {
    const entry = state.assets.get(state.selected);
    const { asset, analysis: a } = entry;
    const price = priceOf(entry);
    const rangePos = (price - a.low52w) / (a.high52w - a.low52w) * 100;
    const figure = (label, value) => `<div class="figure"><dt>${label}</dt><dd>${value}</dd></div>`;

    $('stats').innerHTML = [
      figure('RSI günlük / 4s', `${fmt(a.rsiDaily, 1)}<small>${fmt(a.rsiIntraday, 1)}</small>`),
      figure('Günlük ATR', `±${fmt(a.expectedMoveDay, asset.decimals)}<small>%${fmt(a.atr / price * 100, 1)}</small>`),
      figure('30g oynaklık', `%${fmt(a.volatility30d * 100, 0)}<small>yıllık</small>`),
      figure('52 haftalık aralık', `%${fmt(rangePos, 0)}<small>${fmt(a.low52w, asset.decimals)} / ${fmt(a.high52w, asset.decimals)}</small>`),
    ].join('');
  }

  function renderDerivatives() {
    const d = state.assets.get(state.selected).derivatives ?? {};
    const rows = [
      ['Fonlama (8s)', `<span class="${tone(d.fundingPct)}">${fmtPct(d.fundingPct, 4)}</span>`],
      ['Yıllık fonlama', fmtPct(isNum(d.fundingPct) ? d.fundingPct * 3 * 365 : null, 1)],
      ['Açık pozisyon', fmtUsd(d.openInterest)],
      ['Açık pozisyon, 7g', `<span class="${tone(d.openInterestChangePct)}">${fmtPct(d.openInterestChangePct, 1)}</span>`],
      ['Long/short, tüm hesaplar', fmt(d.longShortAccounts, 2)],
      ['Long/short, büyük hesaplar', fmt(d.longShortTopTraders, 2)],
    ];
    $('derivatives').innerHTML = rows.map(([k, v]) => `<div class="row"><span>${k}</span><span>${v}</span></div>`).join('');
  }

  // --- Flow & depth ---

  function startLiquidations() {
    state.liquidations = MarketLayers.createLiquidationFeed(ASSETS.map((a) => a.symbol), {
      onEvent: (symbol, event) => {
        state.onLiquidation?.(symbol, event);
        if (symbol === state.selected) scheduleFlowRender();
      },
    });
    $('liq-since').textContent = `${timeOfDay(state.liquidations.startedAt)}'den beri`;
  }

  let flowRenderQueued = false;
  function scheduleFlowRender() {
    if (flowRenderQueued) return;
    flowRenderQueued = true;
    setTimeout(() => { flowRenderQueued = false; renderLiquidations(); }, 500);
  }

  function split(a, b, colorA, colorB) {
    const total = a + b;
    if (!total) return '<div class="split"></div>';
    return `<div class="split"><span style="width:${a / total * 100}%;background:${colorA}"></span><span style="flex:1;background:${colorB}"></span></div>`;
  }

  function renderLiquidations() {
    const feed = state.liquidations;
    if (!feed) return;
    const { asset } = state.assets.get(state.selected);
    const hour = feed.summary(asset.symbol, 3600000);
    const all = feed.summary(asset.symbol, Infinity);
    const recent = feed.recent(asset.symbol, 6);

    $('liquidations').innerHTML = `
      <div class="row"><span>Son 1 saat</span><span>${fmtUsd(hour.long + hour.short)}</span></div>
      ${split(hour.long, hour.short, 'var(--down)', 'var(--up)')}
      <div class="split-legend"><span>long ${fmtUsd(hour.long)}</span><span>short ${fmtUsd(hour.short)}</span></div>
      <div class="row" style="margin-top:8px"><span>Toplam</span><span>${fmtUsd(all.long + all.short)} · ${all.count}</span></div>
      <div class="sub">Son emirler</div>
      ${recent.map((e) => `
        <div class="line line--3">
          <span class="dim">${timeOfDay(e.time)}</span>
          <span class="${e.side === 'long' ? 'down' : 'up'}">${e.side} @ ${fmt(e.price, asset.decimals)}</span>
          <span>${fmtUsd(e.usd)}</span>
        </div>`).join('') || '<div class="empty">Henüz yok</div>'}`;
  }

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
      $('orderbook').innerHTML = '<div class="empty">yükleniyor</div>';
      return;
    }
    const price = priceOf(entry);
    const dec = entry.asset.decimals;
    const wallRows = (list, cls) => list.map((b) => `
      <div class="line">
        <span>${fmt(b.price, dec)} <span class="dim">${fmtPct((b.price / price - 1) * 100, 1)}</span></span>
        <span class="${cls}">${fmtUsd(b.usd)}</span>
      </div>`).join('') || '<div class="empty">Belirgin duvar yok</div>';

    $('orderbook').innerHTML = `
      <div class="row"><span>±%1 alış / satış</span><span>${fmtUsd(w.bidNear)} / ${fmtUsd(w.askNear)}</span></div>
      ${split(w.bidNear, w.askNear, 'var(--up)', 'var(--down)')}
      <div class="split-legend"><span>alış %${fmt((w.bidShare ?? 0) * 100, 0)}</span><span>satış %${fmt((1 - (w.bidShare ?? 0)) * 100, 0)}</span></div>
      <div class="sub">Satış duvarları</div>${wallRows(w.askWalls, 'down')}
      <div class="sub">Alış duvarları</div>${wallRows(w.bidWalls, 'up')}`;
    $('book-updated').textContent = entry.wallsAt ? timeOfDay(entry.wallsAt) : '';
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

  const alerts = Alerts.create({
    format: { price: fmt, num: fmt, pct: fmtPct, usd: fmtUsd },
    onAlert: (alert) => {
      showToast(alert);
      notifyDesktop(alert);
      if ($('alerts-drawer').hidden) {
        unreadAlerts++;
        renderAlertCount();
      }
      renderAlertsHistory();
    },
  });

  function alertHtml(a, cls) {
    const time = new Date(a.time).toLocaleString(LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    return `<div class="${cls}" data-symbol="${a.symbol ?? ''}">
      <span class="alert-item__bar sev-${a.severity}"></span>
      <div>
        <div class="alert-item__title">${escapeText(a.title)}</div>
        <div class="alert-item__body">${escapeText(a.body)}</div>
        <div class="alert-item__time">${time}</div>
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
    const list = alerts.history();
    $('alerts-history').innerHTML = list.map((a) => alertHtml(a, 'alert-item')).join('')
      || '<div class="empty">Henüz alarm yok</div>';
  }

  function renderWatchlist() {
    if ($('alerts-drawer').hidden) return;
    const near = (x) => isNum(x) && x <= alerts.rules.approachAtr * 2;
    $('watchlist').innerHTML = alerts.watchlist([...state.assets.values()]).map((w) => {
      const dec = w.entry.asset.decimals;
      const cell = (l, atrDist, label) => (l
        ? `<span class="${near(atrDist) ? 'is-near' : ''}">${label} ${fmt(l.price, dec)} · ${fmt(atrDist, 2)}</span>`
        : `<span class="dim">${label} yok</span>`);
      return `<div class="watch" data-symbol="${w.entry.asset.symbol}">
        <b>${w.entry.asset.code}</b>${cell(w.res, w.resAtr, 'R')}${cell(w.sup, w.supAtr, 'S')}
      </div>`;
    }).join('');
  }

  function renderNotifyToggle() {
    const btn = $('notify-toggle');
    if (!('Notification' in window)) {
      btn.hidden = true;
      return;
    }
    const granted = Notification.permission === 'granted';
    btn.classList.toggle('is-on', granted);
    btn.textContent = granted ? 'Bildirim açık' : Notification.permission === 'denied' ? 'Bildirim engelli' : 'Bildirim';
  }

  function toggleDrawer(open) {
    const drawer = $('alerts-drawer');
    drawer.hidden = !open;
    $('alerts-toggle').setAttribute('aria-expanded', String(open));
    if (open) {
      unreadAlerts = 0;
      renderAlertCount();
      renderWatchlist();
      renderAlertsHistory();
    }
  }

  function bindAlertEvents() {
    $('alerts-toggle').addEventListener('click', () => toggleDrawer($('alerts-drawer').hidden));
    $('alerts-close').addEventListener('click', () => toggleDrawer(false));
    $('alerts-clear').addEventListener('click', () => { alerts.clear(); renderAlertsHistory(); });
    $('notify-toggle').addEventListener('click', async () => {
      if ('Notification' in window && Notification.permission === 'default') await Notification.requestPermission();
      renderNotifyToggle();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleDrawer(false); });

    const jump = (e) => {
      const el = e.target.closest('[data-symbol]');
      if (el?.dataset.symbol) selectAsset(el.dataset.symbol);
    };
    $('watchlist').addEventListener('click', jump);
    $('alerts-history').addEventListener('click', jump);
    $('toasts').addEventListener('click', (e) => { jump(e); e.target.closest('.toast')?.remove(); });

    const r = alerts.rules;
    $('alerts-rules').textContent = `Sayfa açıkken çalışır. Güçlü seviyeye ${fmt(r.approachAtr, 2)} ATR yaklaşma, ${fmt(r.breakAtr, 2)} ATR kırılım, 15 dakikada ${fmt(r.sharpMoveAtr, 2)} ATR üzeri hareket, büyük likidasyon, fonlama yön değişimi, RSI aşırı bölge ve seviyede emir duvarı.`;

    state.onLiquidation = (symbol) => alerts.onLiquidations(state.assets.get(symbol), state.liquidations);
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

  const FONT = 'ui-monospace, "SF Mono", Menlo, monospace';
  const dateLabel = (t, withHour) => {
    const d = new Date(t);
    const day = d.toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' });
    return withHour ? `${day} ${String(d.getHours()).padStart(2, '0')}:00` : day;
  };

  function drawChart(hoverIndex = null) {
    const entry = state.assets.get(state.selected);
    if (!entry.candles || !entry.analysis) return;
    const { asset, analysis: a } = entry;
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

    const axisWidth = 78, axisHeight = 22, top = 8, rsiGap = 14;
    const plotW = width - axisWidth;
    const rsiH = Math.round((height - axisHeight - top) * 0.22);
    const plotH = height - axisHeight - top - rsiH - rsiGap;
    const rsiTop = top + plotH + rsiGap;

    // Y range: candles plus the two nearest levels on each side (within 25%)
    let lo = Math.min(...bars.map((c) => c.low));
    let hi = Math.max(...bars.map((c) => c.high));
    for (const l of [...a.resistance.slice(0, 2), ...a.support.slice(0, 2)]) {
      if (Math.abs(l.price / price - 1) < 0.25) {
        lo = Math.min(lo, l.price);
        hi = Math.max(hi, l.price);
      }
    }
    const pad = (hi - lo) * 0.05;
    lo -= pad;
    hi += pad;

    const y = (v) => top + (hi - v) / (hi - lo) * plotH;
    const barW = plotW / bars.length;
    const x = (i) => i * barW + barW / 2;

    // Grid + price axis
    const step = niceStep((hi - lo) / 6);
    const axisDecimals = step >= 1 ? 0 : step >= 0.01 ? 2 : 4;
    ctx.font = `11px ${FONT}`;
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 1;
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
      const yy = Math.round(y(v)) + 0.5;
      ctx.strokeStyle = COLORS.grid;
      ctx.beginPath();
      ctx.moveTo(0, yy);
      ctx.lineTo(plotW, yy);
      ctx.stroke();
      ctx.fillStyle = COLORS.axis;
      ctx.fillText(fmt(v, axisDecimals), plotW + 8, yy);
    }

    // Time axis
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'center';
    const every = Math.ceil(bars.length / Math.max(3, Math.min(7, Math.floor(plotW / 90))));
    bars.forEach((c, i) => {
      if (i % every === 0) ctx.fillText(dateLabel(c.time, !isDaily), x(i), height - 6);
    });
    ctx.textAlign = 'left';

    // Level lines (labels drawn last)
    const labels = [{ y: y(price), color: COLORS.text, text: fmt(price, asset.decimals), current: true }];
    const drawLevel = (level, color, id) => {
      if (level.price < lo || level.price > hi) return;
      const yy = Math.round(y(level.price)) + 0.5;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.6;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(0, yy);
      ctx.lineTo(plotW, yy);
      ctx.stroke();
      ctx.restore();
      labels.push({ y: yy, color, text: `${id} ${fmt(level.price, asset.decimals)}` });
    };
    a.resistance.forEach((l, i) => drawLevel(l, COLORS.down, `R${i + 1}`));
    a.support.forEach((l, i) => drawLevel(l, COLORS.up, `S${i + 1}`));

    // Candles
    const bodyW = Math.max(1, Math.min(9, barW * 0.62));
    bars.forEach((c, i) => {
      const color = c.close >= c.open ? COLORS.up : COLORS.down;
      const cx = Math.round(x(i)) + 0.5;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(cx, y(c.high));
      ctx.lineTo(cx, y(c.low));
      ctx.stroke();
      const bodyTop = y(Math.max(c.open, c.close));
      const bodyBottom = y(Math.min(c.open, c.close));
      ctx.fillRect(x(i) - bodyW / 2, bodyTop, bodyW, Math.max(1, bodyBottom - bodyTop));
    });

    // Moving averages
    const drawLine = (values, color) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      let started = false;
      values.forEach((v, i) => {
        if (v == null) return;
        if (started) ctx.lineTo(x(i), y(v));
        else { ctx.moveTo(x(i), y(v)); started = true; }
      });
      ctx.stroke();
    };
    drawLine(sma20, COLORS.sma20);
    drawLine(sma50, COLORS.sma50);

    // RSI pane
    const rsiValues = Analysis.rsi(closes, 14).slice(-count);
    const ry = (v) => rsiTop + (100 - v) / 100 * rsiH;
    ctx.fillStyle = 'rgba(163,161,153,.04)';
    ctx.fillRect(0, ry(70), plotW, ry(30) - ry(70));
    ctx.font = `10.5px ${FONT}`;
    ctx.textBaseline = 'middle';
    for (const level of [30, 50, 70]) {
      const yy = Math.round(ry(level)) + 0.5;
      ctx.save();
      ctx.strokeStyle = COLORS.grid;
      ctx.setLineDash(level === 50 ? [2, 4] : []);
      ctx.beginPath();
      ctx.moveTo(0, yy);
      ctx.lineTo(plotW, yy);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = COLORS.axis;
      ctx.fillText(String(level), plotW + 8, yy);
    }
    ctx.fillText('RSI 14', 6, rsiTop + 8);
    ctx.strokeStyle = COLORS.rsi;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let rsiStarted = false;
    rsiValues.forEach((v, i) => {
      if (v == null) return;
      if (rsiStarted) ctx.lineTo(x(i), ry(v));
      else { ctx.moveTo(x(i), ry(v)); rsiStarted = true; }
    });
    ctx.stroke();

    // Current price line
    const py = Math.round(y(price)) + 0.5;
    ctx.save();
    ctx.strokeStyle = COLORS.text;
    ctx.globalAlpha = 0.5;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(0, py);
    ctx.lineTo(plotW, py);
    ctx.stroke();
    ctx.restore();

    // Hover crosshair
    if (hoverIndex != null) {
      ctx.strokeStyle = 'rgba(232,230,224,.2)';
      ctx.beginPath();
      ctx.moveTo(x(hoverIndex), top);
      ctx.lineTo(x(hoverIndex), rsiTop + rsiH);
      ctx.stroke();
    }

    // Axis labels: current price stays put, others are pushed apart (min 20px)
    labels.sort((p, q) => p.y - q.y);
    const anchor = labels.findIndex((l) => l.current);
    labels[anchor].labelY = labels[anchor].y;
    for (let i = anchor + 1; i < labels.length; i++) labels[i].labelY = Math.max(labels[i].y, labels[i - 1].labelY + 20);
    for (let i = anchor - 1; i >= 0; i--) labels[i].labelY = Math.min(labels[i].y, labels[i + 1].labelY - 20);

    ctx.textBaseline = 'middle';
    for (const l of labels) {
      if (Math.abs(l.labelY - l.y) > 1) {
        ctx.save();
        ctx.strokeStyle = l.color;
        ctx.globalAlpha = 0.6;
        ctx.beginPath();
        ctx.moveTo(plotW - 6, l.y);
        ctx.lineTo(plotW + 2, l.labelY);
        ctx.stroke();
        ctx.restore();
      }
      ctx.fillStyle = l.current ? l.color : COLORS.bg;
      roundedRect(ctx, plotW + 2, l.labelY - 9, axisWidth - 4, 18, 2);
      ctx.fill();
      ctx.fillStyle = l.current ? COLORS.bg : l.color;
      ctx.font = `${l.current ? 600 : 400} 10.5px ${FONT}`;
      ctx.fillText(l.text, plotW + 6, l.labelY);
    }

    chartGeometry = { bars, sma20, sma50, rsi: rsiValues, barW, plotW, decimals: asset.decimals, isDaily };
  }

  function onChartHover(e) {
    if (!chartGeometry) return;
    const g = chartGeometry;
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const tooltip = $('tooltip');

    if (mx > g.plotW) {
      tooltip.style.display = 'none';
      drawChart();
      return;
    }

    const i = Math.max(0, Math.min(g.bars.length - 1, Math.floor(mx / g.barW)));
    drawChart(i);

    const c = g.bars[i];
    const date = new Date(c.time).toLocaleDateString(LOCALE, { day: 'numeric', month: 'long', year: 'numeric' });
    const hour = g.isDaily ? '' : ` ${String(new Date(c.time).getHours()).padStart(2, '0')}:00`;
    const row = (label, value) => `<div class="tooltip__row"><span class="muted">${label}</span><span>${value}</span></div>`;
    const change = (c.close / c.open - 1) * 100;

    tooltip.innerHTML = [
      `<div class="muted" style="margin-bottom:4px">${date}${hour}</div>`,
      row('Açılış', fmt(c.open, g.decimals)),
      row('Yüksek', fmt(c.high, g.decimals)),
      row('Düşük', fmt(c.low, g.decimals)),
      row('Kapanış', fmt(c.close, g.decimals)),
      row('Değişim', `<span class="${tone(change)}">${fmtPct(change)}</span>`),
      g.sma20[i] != null ? row('SMA20', fmt(g.sma20[i], g.decimals)) : '',
      g.sma50[i] != null ? row('SMA50', fmt(g.sma50[i], g.decimals)) : '',
      g.rsi[i] != null ? row('RSI 14', fmt(g.rsi[i], 1)) : '',
    ].join('');
    tooltip.style.display = 'block';

    const left = mx + 16 + tooltip.offsetWidth > rect.width ? mx - tooltip.offsetWidth - 16 : mx + 16;
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${Math.max(8, Math.min(my - 40, rect.height - tooltip.offsetHeight - 8))}px`;
  }

  // --- Boot ---

  function tick() {
    $('clock').textContent = new Date().toLocaleTimeString(LOCALE);
  }

  bindAlertEvents();
  renderNotifyToggle();
  renderAlertsHistory();
  bindEvents();
  renderOverview();
  renderDetailHeader();
  tick();
  setInterval(tick, 1000);
  setInterval(renderWatchlist, 5 * 1000);
  connect('spot');
  connect('futures');
  startLiquidations();
  setInterval(refreshDepth, DEPTH_REFRESH_MS);
  refresh();
  setInterval(refresh, REFRESH_MS);
})();
