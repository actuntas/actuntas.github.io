// Dashboard controller: live feed, data refresh, rendering.
(function () {
  'use strict';

  const ASSETS = [
    { symbol: 'BTCUSDT', code: 'BTC', name: 'Bitcoin', market: 'spot', decimals: 0 },
    { symbol: 'ETHUSDT', code: 'ETH', name: 'Ethereum', market: 'spot', decimals: 2 },
    { symbol: 'SOLUSDT', code: 'SOL', name: 'Solana', market: 'spot', decimals: 2 },
    { symbol: 'XRPUSDT', code: 'XRP', name: 'XRP', market: 'spot', decimals: 4 },
    { symbol: 'AVAXUSDT', code: 'AVAX', name: 'Avalanche', market: 'spot', decimals: 3 },
    { symbol: 'XAUTUSDT', code: 'XAUT', name: 'Tether Gold', note: '1 ons altın', market: 'spot', decimals: 1 },
    { symbol: 'XAGUSDT', code: 'XAG', name: 'Gümüş', note: 'vadeli', market: 'futures', decimals: 3 },
  ];

  const STREAMS = {
    spot: 'wss://stream.binance.com:9443/stream?streams=',
    futures: 'wss://fstream.binance.com/market/stream?streams=',
  };
  const REFRESH_MS = 5 * 60 * 1000;
  const EDITORIAL_REFRESH_MS = 10 * 60 * 1000;
  const MAX_RECONNECT_MS = 30 * 1000;
  const CHART_BARS = { daily: 150, intraday: 180 };
  const COLORS = {
    up: '#16c784', down: '#ea3943', text: '#e8eaee', axis: '#6b7280', grid: '#1a1f26', bg: '#0a0c0f',
    sma20: '#338ced', sma50: '#e76624', rsi: '#9887ef',
  };

  const SETUP_COPY = {
    breakout: { title: 'Yukarı kırılım', condition: 'İlk güçlü direncin üzerinde günlük kapanış' },
    bounce: { title: 'Destekten tepki', condition: 'Destekte 4s ret fitili ve RSI(4s) 35 üzerine dönüş' },
    breakdown: { title: 'Aşağı kırılım', condition: 'İlk güçlü desteğin altında günlük kapanış' },
    rejection: { title: 'Dirençten ret', condition: 'Dirençte 4s ret fitili ve RSI(4s) 60 altına dönüş' },
  };

  const state = {
    selected: ASSETS[0].symbol,
    timeframe: 'daily',
    assets: new Map(ASSETS.map((a) => [a.symbol, { asset: a, livePrice: null, change24h: null }])),
    editorial: Editorial.empty(),
  };
  let chartGeometry = null;
  let renderQueued = false;

  // --- Formatting ---

  const LOCALE = 'tr-TR';
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const fmt = (v, decimals) => (isNum(v)
    ? v.toLocaleString(LOCALE, { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
    : '—');
  const fmtPct = (v, decimals = 2) => (isNum(v) ? `${v >= 0 ? '+' : '−'}${fmt(Math.abs(v), decimals)}%` : '—');
  const fmtUsd = (v) => {
    if (!isNum(v)) return '—';
    return v >= 1e9 ? `${fmt(v / 1e9, 2)} mr $` : `${fmt(v / 1e6, 1)} mn $`;
  };
  const tone = (v) => (!isNum(v) ? '' : v >= 0 ? 'up' : 'down');
  const priceOf = (entry) => entry.livePrice ?? entry.analysis?.price;

  const $ = (id) => document.getElementById(id);

  // --- Shell & editorial ---

  function renderShell() {
    $('ticker-tape').innerHTML = ASSETS.map((a) => `
      <button type="button" class="ticker" data-symbol="${a.symbol}" aria-pressed="false">
        <b>${a.code}</b><span class="ticker__price num">—</span><span class="ticker__change num">—</span>
      </button>`).join('');
  }

  const relativeTime = (t) => {
    const minutes = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (minutes < 1) return 'az önce';
    if (minutes < 60) return `${minutes} dk önce`;
    return `${Math.round(minutes / 60)} sa önce`;
  };

  function renderEditorial() {
    const ed = state.editorial;
    const ev = ed.keyEvent;

    $('key-event').innerHTML = ev
      ? `<div class="event__label">Sıradaki yüksek etkili olay</div>
        <div class="event__title">${ev.title}</div>
        <div class="event__meta">${ev.schedule}</div>
        <div class="countdown num" id="countdown"></div>
        ${ev.expectation ? `<div style="font-size:12.5px">${ev.expectation}</div>` : ''}`
      : `<div class="event__label">Sıradaki yüksek etkili olay</div>
        <div class="event__meta">${ed.live ? 'Önümüzdeki iki haftada yüksek etkili ABD verisi yok.' : 'Takvim yükleniyor…'}</div>`;

    const impactBadge = { high: ['high', 'Yüksek'], medium: ['medium', 'Orta'] };
    $('calendar').innerHTML = ed.calendar.map((e) => {
      const [cls, label] = e.past ? ['context', 'Gerçekleşti'] : impactBadge[e.impact];
      return `<div class="calendar__row${e.past ? ' is-past' : ''}">
        <div class="calendar__when">${e.when}</div>
        <div><b>${e.title}</b><div class="calendar__body">${e.body}</div></div>
        <span class="badge badge--${cls}">${label}</span>
      </div>`;
    }).join('') || `<div class="placeholder">${ed.live ? 'Bu dönem için ABD takvim verisi yok' : 'Takvim yükleniyor…'}</div>`;

    $('themes').innerHTML = ed.topics.map((t) => `
      <article class="card theme">
        <div class="theme__title">${t.label}</div>
        <div class="theme__figure">${t.count} <small class="subtle">haber</small></div>
        ${t.lead ? `<p><a href="${t.lead.url}" target="_blank" rel="noopener noreferrer">${t.lead.title}</a></p>` : ''}
        <div class="theme__source">${t.sources}</div>
      </article>`).join('') || `<div class="subtle">${ed.live ? 'Son 48 saatte öne çıkan konu yok.' : 'Gündem yükleniyor…'}</div>`;

    renderFeedStatus();
    tick();
  }

  function renderFeedStatus() {
    const ed = state.editorial;
    $('feed-status').textContent = ed.live
      ? `Takvim ve haber akışı ${relativeTime(ed.updatedAt)} güncellendi.`
      : 'Haber ve takvim akışına şu an ulaşılamıyor.';
  }

  async function refreshEditorial() {
    state.editorial = await Editorial.load();
    renderEditorial();
    renderNews();
  }

  function bindEvents() {
    $('ticker-tape').addEventListener('click', (e) => {
      const btn = e.target.closest('.ticker');
      if (btn) selectAsset(btn.dataset.symbol);
    });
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
    window.addEventListener('resize', drawChart);
  }

  function selectAsset(symbol) {
    state.selected = symbol;
    renderOverview();
    renderDetail();
    refreshDepth();
  }

  // --- Live feed ---

  function connect(market, delay = 1000) {
    const streams = ASSETS.filter((a) => a.market === market).map((a) => `${a.symbol.toLowerCase()}@ticker`).join('/');
    const ws = new WebSocket(STREAMS[market] + streams);
    const dot = $(`status-${market}`);

    ws.onopen = () => {
      dot.classList.add('is-live');
      delay = 1000;
    };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.data) onTicker(msg.data);
    };
    ws.onclose = () => {
      dot.classList.remove('is-live');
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

    updateTicker(entry, previous);
    updateLastCandles(entry);
    alerts.onPrice(entry);

    if (!renderQueued) {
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
  }

  function updateTicker(entry, previous) {
    const el = document.querySelector(`.ticker[data-symbol="${entry.asset.symbol}"]`);
    if (!el) return;
    const price = el.querySelector('.ticker__price');
    const change = el.querySelector('.ticker__change');
    price.textContent = fmt(entry.livePrice, entry.asset.decimals);
    change.textContent = fmtPct(entry.change24h);
    change.className = `ticker__change num ${tone(entry.change24h)}`;

    if (previous != null && previous !== entry.livePrice) {
      price.style.color = entry.livePrice > previous ? 'var(--up)' : 'var(--down)';
      clearTimeout(entry.flashTimer);
      entry.flashTimer = setTimeout(() => { price.style.color = ''; }, 400);
    }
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
        entry.setups = Analysis.setups(entry.analysis);
        detectDivergences(entry);
        updateTicker(entry, null);
        alerts.onRefresh(entry);
      } catch (err) {
        console.error(`Failed to load ${symbol}`, err);
      }
    }));
    renderOverview();
    renderDetail();
    refreshRatios();
    if (!state.assets.get(state.selected).walls) refreshDepth();
    loadAllHistories();
  }

  // --- Overview ---

  const strongest = (levels) => levels.find((l) => l.strength >= 2.5) ?? levels[0];

  function trendCell(score) {
    const filled = Math.round((score + 5) / 2);
    const color = score > 0 ? 'var(--up)' : score < 0 ? 'var(--down)' : 'var(--text-2)';
    const bars = [0, 1, 2, 3, 4].map((i) => `<i${i < filled ? ` style="background:${color}"` : ''}></i>`).join('');
    return `<span class="trend"><span class="trend__bars">${bars}</span>${Analysis.trendLabel(score)}</span>`;
  }

  function rsiCell(v) {
    const cls = v < 30 ? 'up' : v > 70 ? 'down' : '';
    return `<span class="${cls}">${fmt(v, 1)}</span>`;
  }

  function renderOverview() {
    $('overview').innerHTML = [...state.assets.values()].map((entry) => {
      const { asset, analysis: a, derivatives: d } = entry;
      const selected = asset.symbol === state.selected ? 'is-selected' : '';
      const label = `<b>${asset.code}</b> <span class="subtle">${asset.name}</span>`;
      if (!a) return `<tr data-symbol="${asset.symbol}" class="${selected}"><td>${label}</td><td colspan="10" class="subtle">Yükleniyor…</td></tr>`;

      const price = priceOf(entry);
      const change = (days) => (price / a.closes[a.closes.length - 1 - days] - 1) * 100;
      const levelCell = (l) => (l ? `${fmt(l.price, asset.decimals)} <span class="subtle">(${fmtPct((l.price / price - 1) * 100, 1)})</span>` : '—');

      return `<tr data-symbol="${asset.symbol}" class="${selected}">
        <td>${label}</td>
        <td>${fmt(price, asset.decimals)}</td>
        <td class="${tone(entry.change24h)}">${fmtPct(entry.change24h)}</td>
        <td class="${tone(change(7))}">${fmtPct(change(7), 1)}</td>
        <td class="${tone(change(30))}">${fmtPct(change(30), 1)}</td>
        <td>${trendCell(a.trendScore)}</td>
        <td>${rsiCell(a.rsiDaily)}</td>
        <td>${divergenceBadges(entry.activeDivergences)}</td>
        <td class="${tone(d?.fundingPct)}">${fmtPct(d?.fundingPct, 4)}</td>
        <td>${levelCell(strongest(a.resistance))}</td>
        <td>${levelCell(strongest(a.support))}</td>
      </tr>`;
    }).join('');

    for (const el of document.querySelectorAll('.ticker')) {
      el.setAttribute('aria-pressed', String(el.dataset.symbol === state.selected));
    }
  }

  // --- Detail ---

  function renderDetail() {
    renderDetailHeader();
    const entry = state.assets.get(state.selected);
    if (!entry.analysis) return;
    renderLevels();
    renderStats();
    renderSignals();
    renderSetups();
    renderBacktest();
    renderNews();
    renderLiquidations();
    renderOrderBook();
    drawChart();
    updateBacktest();
  }

  function renderDetailHeader() {
    const entry = state.assets.get(state.selected);
    const { asset } = entry;
    const market = asset.market === 'spot' ? 'Binance spot' : 'Binance vadeli';
    $('detail-name').textContent = [asset.code, asset.name, asset.note, market].filter(Boolean).join(' · ');
    $('detail-price').textContent = fmt(priceOf(entry), asset.decimals);
    $('detail-change').innerHTML = isNum(entry.change24h)
      ? `<span class="${tone(entry.change24h)}">${fmtPct(entry.change24h)} 24s</span>`
      : '';
  }

  function renderLevels() {
    const entry = state.assets.get(state.selected);
    const { asset, analysis: a } = entry;
    const price = priceOf(entry);

    const row = (level, index, kind) => {
      const filled = Math.min(5, Math.max(1, Math.round(level.strength / 1.6)));
      const extra = level.sources.length > 3 ? ` +${level.sources.length - 3}` : '';
      const isResistance = kind === 'resistance';
      const wall = wallNear(entry, level, kind);
      const wallText = wall ? `<span class="level__wall"> · Duvar ${fmtUsd(wall.usd)}</span>` : '';
      return `<div class="level level--${kind}" title="${level.sources.join(' · ')}">
        <div class="level__id">${isResistance ? 'R' : 'S'}${index + 1}</div>
        <div>
          <div class="level__price num">${fmt(level.price, asset.decimals)}${wallText}</div>
          <div class="level__sources">${level.sources.slice(0, 3).join(' · ')}${extra}</div>
        </div>
        <div>
          <div class="level__distance num ${isResistance ? 'down' : 'up'}">${fmtPct((level.price / price - 1) * 100, 1)}</div>
          <div class="strength">${[1, 2, 3, 4, 5].map((k) => `<i class="${k <= filled ? 'is-on' : ''}"></i>`).join('')}</div>
        </div>
      </div>`;
    };

    $('levels').innerHTML = [
      ...a.resistance.map((l, i) => row(l, i, 'resistance')).reverse(),
      `<div class="level-current num"><span>Güncel</span><span>${fmt(price, asset.decimals)}</span></div>`,
      ...a.support.map((l, i) => row(l, i, 'support')),
      '<div class="levels__note">Çubuklar seviye gücünü gösterir. Tüm kaynaklar için satırın üzerine gelin.</div>',
    ].join('');
  }

  function meter(value, zones = []) {
    const pos = Math.max(0, Math.min(100, value));
    const zoneHtml = zones.map(([from, to, color]) => `<span class="meter__zone" style="left:${from}%;width:${to - from}%;background:${color}"></span>`).join('');
    return `<div class="meter">${zoneHtml}<i class="meter__marker" style="left:calc(${pos}% - 1px)"></i></div>`;
  }

  function renderStats() {
    const entry = state.assets.get(state.selected);
    const { asset, analysis: a } = entry;
    const price = priceOf(entry);
    const rangePos = (price - a.low52w) / (a.high52w - a.low52w) * 100;
    const rsiNote = a.rsiDaily < 30 ? 'Günlükte aşırı satım' : a.rsiDaily > 70 ? 'Günlükte aşırı alım' : 'Nötr bölge';

    $('stats').innerHTML = `
      <div class="card stat">
        <div class="stat__label">RSI 14 · günlük / 4s</div>
        <div class="stat__value num">${fmt(a.rsiDaily, 1)} <small>/ ${fmt(a.rsiIntraday, 1)}</small></div>
        <div class="stat__note">${rsiNote}</div>
        ${meter(a.rsiDaily, [[0, 30, 'rgba(22,199,132,.35)'], [70, 100, 'rgba(234,57,67,.35)']])}
      </div>
      <div class="card stat">
        <div class="stat__label">Beklenen hareket</div>
        <div class="stat__value num">±${fmt(a.expectedMoveDay, asset.decimals)} <small>gün</small></div>
        <div class="stat__note num">±${fmt(a.expectedMoveWeek, asset.decimals)} hafta · ATR14 %${fmt(a.atr / price * 100, 1)}</div>
      </div>
      <div class="card stat">
        <div class="stat__label">30g oynaklık (yıllık)</div>
        <div class="stat__value num">%${fmt(a.volatility30d * 100, 0)}</div>
        <div class="stat__note num">90g değişim <span class="${tone(a.change90d)}">${fmtPct(a.change90d, 1)}</span></div>
      </div>
      <div class="card stat">
        <div class="stat__label">52 haftalık aralıkta konum</div>
        <div class="stat__value num">%${fmt(rangePos, 0)}</div>
        <div class="stat__note num">${fmt(a.low52w, asset.decimals)} – ${fmt(a.high52w, asset.decimals)}</div>
        ${meter(rangePos)}
      </div>`;
  }

  function signal(kind, html) {
    const icon = { bull: '▲', bear: '▼', neutral: '•' }[kind];
    return `<div class="signal"><span class="signal__icon signal__icon--${kind}">${icon}</span><div>${html}</div></div>`;
  }

  function renderSignals() {
    const entry = state.assets.get(state.selected);
    const { asset, analysis: a } = entry;
    const d = entry.derivatives ?? {};
    const price = priceOf(entry);

    // Technical
    const technical = [];
    const versus = (ma, name) => {
      if (!isNum(ma)) return;
      const above = price > ma;
      technical.push(signal(above ? 'bull' : 'bear',
        `Fiyat ${name} (${fmt(ma, asset.decimals)}) <b>${above ? 'üzerinde' : 'altında'}</b> <span class="subtle">${fmtPct((price / ma - 1) * 100, 1)}</span>`));
    };
    versus(a.sma20, 'SMA20');
    versus(a.sma50, 'SMA50');
    versus(a.sma200, 'SMA200');
    technical.push(signal(a.sma20 > a.sma50 ? 'bull' : 'bear',
      a.sma20 > a.sma50 ? 'SMA20, SMA50 üzerinde: kısa vadeli eğilim yukarı' : 'SMA20, SMA50 altında: kısa vadeli eğilim aşağı'));
    technical.push(signal(price > a.ema21Intraday ? 'bull' : 'bear',
      price > a.ema21Intraday ? '4s EMA21 üzerinde: gün içi momentum alıcılarda' : '4s EMA21 altında: gün içi momentum satıcılarda'));
    if (a.rsiDaily < 30 && a.rsiIntraday > 40) {
      technical.push(signal('neutral', 'Günlük RSI aşırı satımda, 4s RSI toparlanmış: <b>kısa vadeli tepki</b> zemini; trend dönüşü teyidi değil'));
    }
    const active = entry.activeDivergences ?? [];
    for (const d of active) {
      const c = DIVERGENCE_COPY[d.type];
      technical.push(signal(c.side === 'bull' ? 'bull' : 'bear',
        `<b>${TIMEFRAME_COPY[d.timeframe].long} ${c.label.toLocaleLowerCase(LOCALE)}</b>: ${c.shape} (fiyat ${fmt(d.priceA, asset.decimals)} → ${fmt(d.priceB, asset.decimals)}, RSI ${fmt(d.rsiA, 1)} → ${fmt(d.rsiB, 1)}). <span class="subtle">${divergenceHistoryNote(d)}</span>`));
    }
    if (!active.length) technical.push(signal('neutral', 'Aktif RSI uyumsuzluğu yok <span class="subtle">(günlükte son 5, 4 saatlikte son 6 mum)</span>'));
    $('signals-technical').innerHTML = technical.join('');

    // Derivatives table
    const rows = [
      ['Fonlama (8s)', `<span class="${tone(d.fundingPct)}">${fmtPct(d.fundingPct, 4)}</span>`],
      ['Yıllıklandırılmış', fmtPct(isNum(d.fundingPct) ? d.fundingPct * 3 * 365 : null, 1)],
      ['Açık pozisyon', fmtUsd(d.openInterest)],
      ['Açık pozisyon 7g', `<span class="${tone(d.openInterestChangePct)}">${fmtPct(d.openInterestChangePct, 1)}</span>`],
      ['Long/short · tüm hesaplar', fmt(d.longShortAccounts, 2)],
      ['Long/short · büyük traderlar', fmt(d.longShortTopTraders, 2)],
    ];
    $('derivatives').innerHTML = rows.map(([k, v]) => `<div class="kv num"><span>${k}</span><span>${v}</span></div>`).join('');

    // Positioning interpretation
    const positioning = [];
    if (isNum(d.fundingPct)) {
      if (d.fundingPct < -0.003) positioning.push(signal('bull', '<b>Negatif fonlama:</b> short pozisyonlar ödeme yapıyor. Kalabalık short tarafı ani yukarı sıkışma riski taşır.'));
      else if (d.fundingPct > 0.03) positioning.push(signal('bear', '<b>Yüksek pozitif fonlama:</b> long tarafı kalabalık ve maliyetli. Düşüşte zincirleme likidasyon riski.'));
      else positioning.push(signal('neutral', '<b>Fonlama nötr:</b> kaldıraçta belirgin bir yığılma yok.'));
    }
    if (isNum(d.openInterestChangePct)) {
      if (d.openInterestChangePct < -10) positioning.push(signal('neutral', `<b>Açık pozisyon 7 günde ${fmtPct(d.openInterestChangePct, 0)}:</b> kaldıraç çözülüyor, spekülatif yük azaldı.`));
      else if (d.openInterestChangePct > 10) positioning.push(signal('neutral', `<b>Açık pozisyon 7 günde ${fmtPct(d.openInterestChangePct, 0)}:</b> yeni kaldıraç girişi; hareketler sertleşebilir.`));
    }
    if (isNum(d.longShortAccounts) && isNum(d.longShortTopTraders)) {
      const longShare = d.longShortAccounts / (1 + d.longShortAccounts) * 100;
      if (d.longShortAccounts > 1.8 && d.longShortTopTraders < d.longShortAccounts) {
        positioning.push(signal('bear', `<b>Hesapların %${fmt(longShare, 0)}’i long</b>, büyük traderlar daha temkinli (${fmt(d.longShortTopTraders, 2)}). Bu ayrışma genellikle trendin devamıyla uyumludur.`));
      } else if (d.longShortTopTraders > d.longShortAccounts * 1.5) {
        positioning.push(signal('bull', `<b>Büyük traderlar belirgin şekilde long</b> (${fmt(d.longShortTopTraders, 2)}); genel hesaplar daha dengeli (${fmt(d.longShortAccounts, 2)}).`));
      } else {
        positioning.push(signal('neutral', 'Long/short oranları dengeli; pozisyonlanmada belirgin bir aşırılık yok.'));
      }
    }
    $('signals-positioning').innerHTML = positioning.join('') || '<div class="subtle">Veri yok</div>';
  }

  // --- Flow & depth ---

  const DEPTH_REFRESH_MS = 60 * 1000;
  const timeOfDay = (t) => new Date(t).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  function startLiquidations() {
    state.liquidations = MarketLayers.createLiquidationFeed(ASSETS.map((a) => a.symbol), {
      onEvent: (symbol, event) => {
        state.onLiquidation?.(symbol, event);
        if (symbol === state.selected) scheduleFlowRender();
      },
    });
    $('liq-since').textContent = `${timeOfDay(state.liquidations.startedAt).slice(0, 5)} itibarıyla`;
  }

  let flowRenderQueued = false;
  function scheduleFlowRender() {
    if (flowRenderQueued) return;
    flowRenderQueued = true;
    setTimeout(() => { flowRenderQueued = false; renderLiquidations(); }, 500);
  }

  function splitBar(a, b, colorA, colorB) {
    const total = a + b;
    if (!total) return '<div class="split-bar"></div>';
    return `<div class="split-bar"><span style="width:${a / total * 100}%;background:${colorA}"></span><span style="flex:1;background:${colorB}"></span></div>`;
  }

  function renderLiquidations() {
    const feed = state.liquidations;
    if (!feed) return;
    const { asset } = state.assets.get(state.selected);
    const hour = feed.summary(asset.symbol, 3600000);
    const all = feed.summary(asset.symbol, Infinity);
    const recent = feed.recent(asset.symbol, 6);

    $('liquidations').innerHTML = `
      <div class="kv num"><span>Son 1 saat</span><span>${fmtUsd(hour.long + hour.short)}</span></div>
      ${splitBar(hour.long, hour.short, 'var(--down)', 'var(--up)')}
      <div class="split-legend num"><span>Long: ${fmtUsd(hour.long)}</span><span>Short: ${fmtUsd(hour.short)}</span></div>
      <div class="kv num" style="margin-top:8px"><span>Açılıştan beri</span><span>${fmtUsd(all.long + all.short)} · ${all.count} emir</span></div>
      <div class="feed">${recent.map((e) => `
        <div class="feed__row num">
          <span class="subtle">${timeOfDay(e.time).slice(0, 5)}</span>
          <span class="${e.side === 'long' ? 'down' : 'up'}">${e.side === 'long' ? 'Long likide' : 'Short likide'} @ ${fmt(e.price, asset.decimals)}</span>
          <span>${fmtUsd(e.usd)}</span>
        </div>`).join('') || '<div class="subtle" style="font-size:12px">Henüz likidasyon yok. Akış canlı; olaylar geldikçe listelenir.</div>'}
      </div>
      <div class="subtle" style="font-size:11px;margin-top:8px">Binance saniyede sembol başına en fazla bir likidasyon yayınlar; toplamlar alt sınırdır.</div>`;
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
      renderOutlook();
      state.onWalls?.(entry);
    }
  }

  function renderOrderBook() {
    const entry = state.assets.get(state.selected);
    const w = entry.walls;
    if (!w) {
      $('orderbook').innerHTML = '<div class="subtle">Yükleniyor…</div>';
      return;
    }
    const price = priceOf(entry);
    const dec = entry.asset.decimals;
    const wallRows = (list, cls) => list.map((b) => `
      <div class="wall num">
        <span>${fmt(b.price, dec)} <span class="subtle">(${fmtPct((b.price / price - 1) * 100, 1)})</span></span>
        <span class="${cls}">${fmtUsd(b.usd)}</span>
        <span class="subtle">${fmt(b.multiple, 1)}×</span>
      </div>`).join('') || '<div class="subtle" style="font-size:12px;padding:6px 0">Belirgin duvar yok</div>';

    $('orderbook').innerHTML = `
      <div class="kv num"><span>±%1 içinde alış / satış</span><span>${fmtUsd(w.bidNear)} / ${fmtUsd(w.askNear)}</span></div>
      ${splitBar(w.bidNear, w.askNear, 'var(--up)', 'var(--down)')}
      <div class="split-legend num"><span>Alış %${fmt((w.bidShare ?? 0) * 100, 0)}</span><span>Satış %${fmt((1 - (w.bidShare ?? 0)) * 100, 0)}</span></div>
      <div class="wall__label">Satış duvarları</div>${wallRows(w.askWalls, 'down')}
      <div class="wall__label">Alış duvarları</div>${wallRows(w.bidWalls, 'up')}
      <div class="subtle" style="font-size:11px;margin-top:8px">İncelenen aralık ±%${fmt(w.rangePct, 1)}, taraf başına 16 dilim; fiyata en yakın 2 dilim hariç. Duvar: medyan dilimin en az 3 katı emir. Emirler her an çekilebilir.</div>`;
    $('book-updated').textContent = entry.wallsAt ? `${timeOfDay(entry.wallsAt).slice(0, 5)}` : '';
  }

  // Wall on the matching side within one bin of a level.
  function wallNear(entry, level, kind) {
    const w = entry.walls;
    if (!w) return null;
    const list = kind === 'resistance' ? w.askWalls : w.bidWalls;
    return list.find((b) => Math.abs(b.price - level.price) <= w.binSize) ?? null;
  }

  async function refreshRatios() {
    const get = (s) => state.assets.get(s);
    const btc = get('BTCUSDT'), eth = get('ETHUSDT'), xaut = get('XAUTUSDT'), xag = get('XAGUSDT');
    const rows = [];
    const add = (name, num, den, decimals, note) => {
      if (!num.candles || !den.candles) return;
      const series = MarketLayers.ratioSeries(num.candles.daily, den.candles.daily);
      const d = MarketLayers.describeRatio(series.slice(0, -1), priceOf(num) / priceOf(den));
      if (d) rows.push({ name, decimals, note, ...d });
    };
    add('Altın / Gümüş', xaut, xag, 1, 'Yüksek değer: gümüş altına göre ucuz');
    add('ETH / BTC', eth, btc, 5, 'Düşüş: ETH, BTC’ye göre zayıf');
    add('BTC / Altın (ons)', btc, xaut, 2, 'Bir BTC kaç ons altın eder');

    let premium = null;
    try {
      const gold = await MarketLayers.loadGoldReference();
      premium = (priceOf(xaut) / gold.mark - 1) * 100;
    } catch (err) {
      console.error('Gold reference failed', err);
    }
    state.ratios = { rows, premium };
    renderRatios();
    renderOutlook();
  }

  function sparkline(values) {
    if (values.length < 2) return '';
    const min = Math.min(...values), max = Math.max(...values), range = max - min || 1;
    const pts = values.map((v, i) => `${(i / (values.length - 1) * 84).toFixed(1)},${(26 - (v - min) / range * 24).toFixed(1)}`).join(' ');
    return `<svg viewBox="0 0 84 28" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="var(--series-1)" stroke-width="1.5" stroke-linejoin="round"/></svg>`;
  }

  function renderRatios() {
    const r = state.ratios;
    if (!r) return;
    const rows = r.rows.map((x) => `
      <div class="ratio">
        <div><span class="ratio__name">${x.name}</span> <span class="ratio__value num">${fmt(x.current, x.decimals)}</span></div>
        ${sparkline(x.sparkline)}
        <div class="ratio__meta num">1y %${fmt(x.percentile * 100, 0)} · 30g <span class="${tone(x.change30d)}">${fmtPct(x.change30d, 1)}</span> · ${x.note}</div>
      </div>`).join('');
    const premium = isNum(r.premium)
      ? `<div class="ratio"><div><span class="ratio__name">XAUT primi (altın vadeliye göre)</span> <span class="ratio__value num ${tone(r.premium)}">${fmtPct(r.premium, 2)}</span></div><div></div>
          <div class="ratio__meta">Pozitif: tokenize altın fiziki altın fiyatının üzerinde işlem görüyor</div></div>`
      : '';
    $('ratios').innerHTML = rows + premium || '<div class="subtle">Yükleniyor…</div>';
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
      <span class="alert-item__dot sev-${a.severity}"></span>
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
      || '<div class="subtle" style="font-size:12px">Henüz alarm yok. Kurallar her fiyat güncellemesinde çalışır.</div>';
  }

  function renderWatchlist() {
    if ($('alerts-drawer').hidden) return;
    const near = (x) => isNum(x) && x <= alerts.rules.approachAtr * 2;
    $('watchlist').innerHTML = alerts.watchlist([...state.assets.values()]).map((w) => {
      const dec = w.entry.asset.decimals;
      const cell = (l, atrDist, label) => (l
        ? `<span class="${near(atrDist) ? 'is-near' : ''}">${label} ${fmt(l.price, dec)} · ${fmt(atrDist, 2)}</span>`
        : `<span class="subtle">${label} yok</span>`);
      return `<div class="watch num" data-symbol="${w.entry.asset.symbol}">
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
    btn.textContent = granted ? 'Masaüstü bildirimi açık' : Notification.permission === 'denied' ? 'Bildirim engelli' : 'Masaüstü bildirimi';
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
    $('alerts-rules').textContent = `Alarmlar otomatik üretilir: güçlü seviyeye ${fmt(r.approachAtr, 2)} ATR yaklaşma, ${fmt(r.breakAtr, 2)} ATR ötesine kırılım, 15 dakikada ${fmt(r.sharpMoveAtr, 2)} ATR üzeri hareket, 5 dakikada açık pozisyonun %${fmt(r.liquidationOiShare * 100, 2)}'ini (en az ${fmtUsd(r.liquidationMinUsd)}) aşan likidasyon, fonlama yön değişimi, günlük RSI'ın aşırı bölgeye girişi, güçlü seviyede emir duvarı, yeni RSI uyumsuzluğu ve yüksek etkili makro veriden 15 dakika önce. Her kural için tekrar süresi vardır. Alarmlar sayfa açıkken çalışır; masaüstü bildirimi sekme arka plandayken gönderilir.`;

    state.onLiquidation = (symbol) => alerts.onLiquidations(state.assets.get(symbol), state.liquidations);
    state.onWalls = (entry) => alerts.onWalls(entry, wallNear);
  }

  // --- RSI divergence ---

  const DIVERGENCE_COPY = {
    bullish: { label: 'Boğa uyumsuzluğu', short: 'Boğa', side: 'bull', expectUp: true, shape: 'fiyat daha düşük dip, RSI daha yüksek dip' },
    bearish: { label: 'Ayı uyumsuzluğu', short: 'Ayı', side: 'bear', expectUp: false, shape: 'fiyat daha yüksek tepe, RSI daha düşük tepe' },
    hiddenBullish: { label: 'Gizli boğa uyumsuzluğu', short: 'Gizli boğa', side: 'bull', expectUp: true, shape: 'fiyat daha yüksek dip, RSI daha düşük dip' },
    hiddenBearish: { label: 'Gizli ayı uyumsuzluğu', short: 'Gizli ayı', side: 'bear', expectUp: false, shape: 'fiyat daha düşük tepe, RSI daha yüksek tepe' },
  };
  const TIMEFRAME_COPY = {
    daily: { short: 'G', long: 'Günlük', horizons: ['5 gün', '10 gün', '20 gün'] },
    intraday: { short: '4s', long: '4 saatlik', horizons: ['1 gün', '3 gün', '1 hafta'] },
  };
  const MIN_DIVERGENCE_SAMPLE = 15;

  function detectDivergences(entry) {
    const { daily, intraday } = entry.candles;
    entry.divergences = {
      daily: Analysis.divergences(daily, 'daily'),
      intraday: Analysis.divergences(intraday, 'intraday'),
    };
    const active = (list, length, tf) => list
      .filter((d) => d.at >= length - 1 - Analysis.DIVERGENCE[tf].recentBars && d.at <= length - 1)
      .map((d) => ({ ...d, timeframe: tf }));
    entry.activeDivergences = [
      ...active(entry.divergences.daily, daily.length, 'daily'),
      ...active(entry.divergences.intraday, intraday.length, 'intraday'),
    ];
  }

  function divergenceBadges(list) {
    if (!list?.length) return '<span class="subtle">—</span>';
    return list.map((d) => {
      const c = DIVERGENCE_COPY[d.type];
      return `<span class="badge badge--${c.side === 'bull' ? 'positive' : 'high'}">${c.side === 'bull' ? '▲' : '▼'} ${c.short} · ${TIMEFRAME_COPY[d.timeframe].short}</span>`;
    }).join(' ');
  }

  function computeDivergenceStats() {
    const entries = [...state.assets.values()].filter((e) => e.divergenceOutcomes);
    if (!entries.length) return;
    state.divergenceStats = {
      assets: entries.length,
      daily: Analysis.summarizeOutcomes(entries.flatMap((e) => e.divergenceOutcomes.daily)),
      intraday: Analysis.summarizeOutcomes(entries.flatMap((e) => e.divergenceOutcomes.intraday)),
    };
  }

  // Direction-adjusted verdict on the middle horizon.
  function divergenceVerdict(type, stats) {
    const mid = stats?.horizons[1];
    if (!mid || mid.n < MIN_DIVERGENCE_SAMPLE) return { label: 'Yetersiz örnek', cls: 'context' };
    const edge = DIVERGENCE_COPY[type].expectUp ? mid.excess : -mid.excess;
    if (edge >= 0.5) return { label: 'Beklenen yönde', cls: 'positive' };
    if (edge <= -0.5) return { label: 'Beklentinin tersine', cls: 'high' };
    return { label: 'Belirgin etki yok', cls: 'context' };
  }

  function divergenceHistoryNote(d) {
    const stats = state.divergenceStats?.[d.timeframe]?.[d.type];
    const mid = stats?.horizons[1];
    if (!mid || !mid.n) return 'Geçmiş istatistik yükleniyor.';
    const horizon = TIMEFRAME_COPY[d.timeframe].horizons[1];
    return `Geçmişte (${state.divergenceStats.assets} varlık, ${mid.n} sinyal) bu sinyalden ${horizon} sonra fiyat %${fmt(mid.upRate * 100, 0)} oranında yükseldi; ortalamaya göre fark ${fmtPct(mid.excess, 1)}. Değerlendirme: ${divergenceVerdict(d.type, stats).label.toLocaleLowerCase(LOCALE)}.`;
  }

  function renderDivergenceStats() {
    const st = state.divergenceStats;
    if (!st) return;
    $('divergence-scope').textContent = `${st.assets} varlık toplamı · günlük 1000 gün, 4 saatlik 1000 mum`;
    const cell = (h) => (h.n ? `<span class="${tone(h.excess)}">${fmtPct(h.excess, 1)}</span> <span class="subtle">· %${fmt(h.upRate * 100, 0)}↑</span>` : '—');
    const rows = [];
    for (const tf of ['daily', 'intraday']) {
      for (const type of Object.keys(DIVERGENCE_COPY)) {
        const s = st[tf][type];
        const v = divergenceVerdict(type, s);
        const c = DIVERGENCE_COPY[type];
        rows.push(`<tr>
          <td><span class="${c.side === 'bull' ? 'up' : 'down'}">${c.side === 'bull' ? '▲' : '▼'}</span> ${c.label}</td>
          <td>${TIMEFRAME_COPY[tf].long}</td>
          <td>${s.count}</td>
          ${s.horizons.map((h, i) => `<td title="${TIMEFRAME_COPY[tf].horizons[i]}">${cell(h)}</td>`).join('')}
          <td><span class="badge badge--${v.cls}">${v.label}</span></td>
        </tr>`);
      }
    }
    $('divergence-stats').innerHTML = rows.join('');
  }

  // --- Backtest ---

  const BACKTEST_TTL_MS = 6 * 60 * 60 * 1000;
  const MIN_SAMPLE = 20;

  function verdict(stats) {
    if (!stats || stats.count < MIN_SAMPLE) return { label: 'Yetersiz örnek', cls: 'context' };
    if (stats.avgR >= 0.1) return { label: 'Geçmişte pozitif', cls: 'positive' };
    if (stats.avgR <= -0.1) return { label: 'Geçmişte negatif', cls: 'high' };
    return { label: 'Nötr', cls: 'context' };
  }

  // 1000 daily + 1000 4h candles per asset: feeds the setup backtest and divergence stats.
  function ensureHistory(entry) {
    if (entry.history && Date.now() - entry.historyAt < BACKTEST_TTL_MS) return Promise.resolve();
    const { symbol, market } = entry.asset;
    entry.historyPending ??= Promise.all([Analysis.loadHistory(symbol, market, '1d'), Analysis.loadHistory(symbol, market, '4h')])
      .then(([daily, intraday]) => {
        entry.history = { daily, intraday };
        entry.historyAt = Date.now();
        entry.backtest = Analysis.backtest(daily);
        entry.divergenceOutcomes = {
          daily: Analysis.divergenceOutcomes(daily, 'daily'),
          intraday: Analysis.divergenceOutcomes(intraday, 'intraday'),
        };
      })
      .catch((err) => console.error(`History failed for ${symbol}`, err))
      .finally(() => { entry.historyPending = null; });
    return entry.historyPending;
  }

  // Sequential background load so pooled divergence stats cover all assets.
  let historiesLoading = false;
  async function loadAllHistories() {
    if (historiesLoading) return;
    historiesLoading = true;
    try {
      for (const entry of state.assets.values()) {
        await ensureHistory(entry);
        await new Promise((r) => setTimeout(r, 150));
      }
      computeDivergenceStats();
      renderDivergenceStats();
      renderSignals();
      renderOutlook();
    } finally {
      historiesLoading = false;
    }
  }

  async function updateBacktest() {
    const entry = state.assets.get(state.selected);
    await ensureHistory(entry);
    if (entry.asset.symbol !== state.selected) return;
    renderBacktest();
    renderSetups();
    renderOutlook();
  }

  function renderBacktest() {
    const entry = state.assets.get(state.selected);
    const bt = entry.backtest;
    if (!bt) {
      $('backtest').innerHTML = '<tr><td colspan="9" class="subtle">Hesaplanıyor…</td></tr>';
      $('backtest-range').textContent = '';
      return;
    }
    const dateFmt = (t) => new Date(t).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric' });
    $('backtest-range').textContent = `${dateFmt(bt.from)} – ${dateFmt(bt.to)} · ${bt.days} gün`;

    const rCell = (v) => `<span class="${tone(v)}">${isNum(v) ? `${v >= 0 ? '+' : '−'}${fmt(Math.abs(v), 2)}` : '—'}</span>`;
    const row = (label, s, f) => {
      const v = verdict(f.count >= MIN_SAMPLE ? f : s); // same rule as preferredStats()
      return `<tr>
        <td>${label}</td>
        <td>${s.count}</td>
        <td>${isNum(s.winRate) ? `%${fmt(s.winRate * 100, 0)}` : '—'}</td>
        <td>${rCell(s.avgR)}</td>
        <td>${rCell(s.totalR)}</td>
        <td>${fmt(s.profitFactor, 2)}</td>
        <td>${f.count}</td>
        <td>${rCell(f.avgR)}</td>
        <td><span class="badge badge--${v.cls}">${v.label}</span></td>
      </tr>`;
    };
    $('backtest').innerHTML = [
      ...Object.keys(SETUP_COPY).map((id) => row(SETUP_COPY[id].title, bt.bySetup[id], bt.bySetupFiltered[id])),
      row('<b>Tümü</b>', bt.all, bt.filtered),
    ].join('');
  }

  // Prefer the filtered sample (with-trend, R/R ≥ 1.2) when it is large enough, as in the table.
  function preferredStats(bt, id) {
    const filtered = bt.bySetupFiltered[id];
    return filtered.count >= MIN_SAMPLE ? { stats: filtered, label: 'filtreli' } : { stats: bt.bySetup[id], label: 'tümü' };
  }

  function setupHistory(entry, id) {
    if (!entry.backtest) return '';
    const { stats: s, label } = preferredStats(entry.backtest, id);
    if (s.count < MIN_SAMPLE) return `<div class="setup__history">Geçmiş: yetersiz örnek (${s.count} işlem)</div>`;
    const v = verdict(s);
    return `<div class="setup__history num">Geçmiş (${label}): %${fmt(s.winRate * 100, 0)} isabet · ort. <span class="${tone(s.avgR)}">${s.avgR >= 0 ? '+' : '−'}${fmt(Math.abs(s.avgR), 2)}R</span> · ${s.count} işlem <span class="badge badge--${v.cls}">${v.label}</span></div>`;
  }

  function renderSetups() {
    const entry = state.assets.get(state.selected);
    const dec = entry.asset.decimals;
    $('setups').innerHTML = (entry.setups ?? []).map((s) => {
      const copy = SETUP_COPY[s.id];
      const isLong = s.side === 'long';
      return `<article class="card setup ${s.viable ? '' : 'is-weak'}">
        <div class="setup__head">
          <span class="setup__title ${isLong ? 'up' : 'down'}">${isLong ? '▲' : '▼'} ${copy.title}</span>
          <span class="badge ${s.withTrend ? 'badge--positive' : 'badge--context'}">${s.withTrend ? 'Trend yönünde' : 'Trende karşı'}</span>
        </div>
        <div class="setup__condition">${copy.condition}</div>
        <div class="kv num"><span>Giriş</span><span>${fmt(s.entry, dec)}</span></div>
        <div class="kv num"><span>Stop</span><span class="down">${fmt(s.stop, dec)}</span></div>
        <div class="kv num"><span>Hedef 1 / 2</span><span class="up">${fmt(s.target1, dec)} / ${fmt(s.target2, dec)}</span></div>
        <div class="kv num"><span>Risk/ödül</span><span class="${s.viable ? 'up' : 'muted'}">1 : ${fmt(s.rewardRisk, 2)}${s.viable ? '' : ' · zayıf'}</span></div>
        ${setupHistory(entry, s.id)}
      </article>`;
    }).join('');
  }

  function renderNews() {
    const entry = state.assets.get(state.selected);
    const items = Editorial.headlinesFor(state.editorial, entry.asset.code);
    $('news').innerHTML = items.map((n) => `
      <div class="news-item">
        <div class="news-item__date">${n.date} · ${n.source}</div>
        <a class="news-item__title" href="${n.url}" target="_blank" rel="noopener noreferrer">${n.title}</a>
      </div>`).join('') || `<div class="subtle">${state.editorial.live ? 'Son 48 saatte bu varlık için öne çıkan haber yok.' : 'Haberler yükleniyor…'}</div>`;
    renderOutlook();
  }

  // Turkish outlook generated from live data; never goes stale.
  function buildOutlook(entry) {
    const { asset, analysis: a, derivatives: d } = entry;
    if (!a) return [];
    const price = priceOf(entry);
    const dec = asset.decimals;
    const out = [];

    const rsiState = a.rsiDaily < 30 ? 'aşırı satımda' : a.rsiDaily > 70 ? 'aşırı alımda' : 'nötr bölgede';
    const vs50 = isNum(a.sma50) ? `, fiyat SMA50'nin %${fmt(Math.abs(price / a.sma50 - 1) * 100, 1)} ${price > a.sma50 ? 'üzerinde' : 'altında'}` : '';
    out.push(`<b>Trend:</b> ${Analysis.trendLabel(a.trendScore).toLocaleLowerCase(LOCALE)}${vs50}. Günlük RSI ${fmt(a.rsiDaily, 1)} ile ${rsiState}.`);

    const res = a.resistance.find((l) => l.strength >= 2.5);
    const sup = a.support.find((l) => l.strength >= 2.5);
    const levelText = (l, kind) => {
      if (!l) return null;
      const wall = wallNear(entry, l, kind);
      return `${kind === 'resistance' ? 'direnç' : 'destek'} ${fmt(l.price, dec)} (${fmtPct((l.price / price - 1) * 100, 1)}${wall ? `, ${fmtUsd(wall.usd)} emir duvarı` : ''})`;
    };
    const levels = [levelText(res, 'resistance'), levelText(sup, 'support')].filter(Boolean);
    if (levels.length) out.push(`<b>Kritik seviyeler:</b> en yakın güçlü ${levels.join(', ')}.`);

    if (entry.backtest) {
      const ranked = Object.keys(SETUP_COPY)
        .map((id) => ({ id, ...preferredStats(entry.backtest, id) }))
        .filter((x) => x.stats.count >= MIN_SAMPLE)
        .sort((x, y) => y.stats.avgR - x.stats.avgR);
      if (ranked.length >= 2) {
        const best = ranked[0], worst = ranked[ranked.length - 1];
        const r = (s) => `${s.avgR >= 0 ? '+' : '−'}${fmt(Math.abs(s.avgR), 2)}R`;
        out.push(`<b>Geçmiş veriler:</b> bu varlıkta en iyi sonuç veren senaryo "${SETUP_COPY[best.id].title}" (ort. ${r(best.stats)}, ${best.stats.count} işlem); en zayıfı "${SETUP_COPY[worst.id].title}" (ort. ${r(worst.stats)}).`);
      }
    }

    if (d && isNum(d.fundingPct)) {
      const funding = d.fundingPct < -0.003 ? 'negatif (short tarafı kalabalık)' : d.fundingPct > 0.03 ? 'yüksek pozitif (long tarafı kalabalık)' : 'nötr';
      const oi = isNum(d.openInterestChangePct) ? `; açık pozisyon 7 günde ${fmtPct(d.openInterestChangePct, 0)}` : '';
      out.push(`<b>Pozisyonlanma:</b> fonlama ${funding}${oi}.`);
    }

    const ratios = state.ratios;
    if (ratios) {
      const gs = ratios.rows.find((x) => x.name.startsWith('Altın / Gümüş'));
      if (asset.code === 'XAUT' && isNum(ratios.premium)) out.push(`<b>Prim:</b> XAUT altın vadelisine göre ${fmtPct(ratios.premium, 2)} ${ratios.premium >= 0 ? 'primli' : 'iskontolu'}.`);
      if (asset.code === 'XAG' && gs) out.push(`<b>Göreli değer:</b> altın/gümüş oranı ${fmt(gs.current, 1)}, 1 yıllık aralığın %${fmt(gs.percentile * 100, 0)}'inde.`);
      const eb = ratios.rows.find((x) => x.name.startsWith('ETH / BTC'));
      if (asset.code === 'ETH' && eb) out.push(`<b>Göreli güç:</b> ETH/BTC 30 günde ${fmtPct(eb.change30d, 1)}, 1 yıllık aralığın %${fmt(eb.percentile * 100, 0)}'inde.`);
    }

    for (const dv of entry.activeDivergences ?? []) {
      const stats = state.divergenceStats?.[dv.timeframe]?.[dv.type];
      const mid = stats?.horizons[1];
      const hist = mid?.n ? ` Geçmişte bu sinyalden ${TIMEFRAME_COPY[dv.timeframe].horizons[1]} sonra yükselme oranı %${fmt(mid.upRate * 100, 0)} (${mid.n} sinyal); tek başına yön göstergesi olarak güvenilir değil.` : '';
      out.push(`<b>RSI uyumsuzluğu:</b> ${TIMEFRAME_COPY[dv.timeframe].long.toLocaleLowerCase(LOCALE)} grafikte ${DIVERGENCE_COPY[dv.type].label.toLocaleLowerCase(LOCALE)} aktif.${hist}`);
    }

    const next = state.editorial.upcomingEvents.find((e) => e.time - Date.now() < 7 * 86400000);
    if (next) {
      const when = new Date(next.time).toLocaleString(LOCALE, { timeZone: 'Europe/Istanbul', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      const fc = next.forecast ? `, beklenti ${Editorial.formatValue(next.forecast)}` : '';
      out.push(`<b>Takvim:</b> ${escapeText(next.titleTr ?? next.title)} ${when} TSİ${fc}. Açıklama öncesi oynaklık artabilir.`);
    }
    return out;
  }

  function renderOutlook() {
    const items = buildOutlook(state.assets.get(state.selected));
    $('outlook').innerHTML = items.length ? `<ul>${items.map((x) => `<li>${x}</li>`).join('')}</ul>` : '<div class="subtle">Veriler yükleniyor…</div>';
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

  const FONT = '-apple-system, system-ui, sans-serif';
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
    const every = Math.ceil(bars.length / 7);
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
      ctx.globalAlpha = 0.85;
      ctx.lineWidth = Math.min(2.5, 0.8 + level.strength / 4);
      ctx.setLineDash([6, 5]);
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
      ctx.lineWidth = 1.5;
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
    ctx.fillStyle = 'rgba(154,161,173,.05)';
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

    // RSI divergences: matching segments on price and RSI
    const offset = series.length - bars.length;
    const divergences = (isDaily ? entry.divergences?.daily : entry.divergences?.intraday) ?? [];
    for (const d of divergences) {
      const ia = d.a - offset, ib = d.b - offset;
      if (ia < 0) continue;
      const color = d.type.toLowerCase().includes('bullish') ? COLORS.up : COLORS.down;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 2;
      if (d.type.startsWith('hidden')) ctx.setLineDash([5, 4]);
      for (const [y1, y2] of [[y(d.priceA), y(d.priceB)], [ry(d.rsiA), ry(d.rsiB)]]) {
        ctx.beginPath();
        ctx.moveTo(x(ia), y1);
        ctx.lineTo(x(ib), y2);
        ctx.stroke();
        for (const [px, py2] of [[x(ia), y1], [x(ib), y2]]) {
          ctx.beginPath();
          ctx.arc(px, py2, 3, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }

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
      ctx.strokeStyle = 'rgba(232,234,238,.25)';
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
      ctx.fillStyle = l.color;
      roundedRect(ctx, plotW + 2, l.labelY - 9, axisWidth - 4, 18, 4);
      ctx.fill();
      ctx.fillStyle = COLORS.bg;
      ctx.font = `${l.current ? 700 : 600} 10.5px ${FONT}`;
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

  // --- Clock & countdown ---

  function tick() {
    const now = Date.now();
    $('clock').textContent = new Date(now).toLocaleTimeString(LOCALE);

    const ev = state.editorial.keyEvent;
    if (!ev) return;
    alerts.onCalendar(ev);

    const el = $('countdown');
    if (!el) return;
    let remaining = ev.timeUtc - now;
    if (remaining <= 0) {
      el.innerHTML = '<span class="badge badge--high">Açıklandı</span>';
      return;
    }
    const units = [[86400000, 'gün'], [3600000, 'saat'], [60000, 'dk'], [1000, 'sn']];
    el.innerHTML = units.map(([ms, label]) => {
      const v = Math.floor(remaining / ms);
      remaining -= v * ms;
      return `<div><b>${String(v).padStart(2, '0')}</b><span>${label}</span></div>`;
    }).join('');
  }

  // --- Boot ---

  renderShell();
  bindAlertEvents();
  renderNotifyToggle();
  renderAlertsHistory();
  renderEditorial();
  bindEvents();
  renderOverview();
  renderDetailHeader();
  setInterval(tick, 1000);
  setInterval(renderFeedStatus, 60 * 1000);
  setInterval(renderWatchlist, 5 * 1000);
  connect('spot');
  connect('futures');
  startLiquidations();
  setInterval(refreshDepth, DEPTH_REFRESH_MS);
  refresh();
  refreshEditorial();
  setInterval(refresh, REFRESH_MS);
  setInterval(refreshEditorial, EDITORIAL_REFRESH_MS);
})();
