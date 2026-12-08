// Editorial feed: news digest + economic calendar, with static fallback.
(function (global) {
  'use strict';

  const DATA_BASE = 'https://raw.githubusercontent.com/actuntas/actuntas.github.io/finance-data/';
  const TIME_ZONE = 'Europe/Istanbul';
  const LOCALE = 'tr-TR';

  const ASSET_PATTERNS = {
    BTC: /\b(bitcoin|btc)\b/i,
    ETH: /\b(ether|ethereum|eth)\b/i,
    SOL: /\b(solana|sol)\b/i,
    XRP: /\b(xrp|ripple)\b/i,
    XAUT: /\b(gold|bullion|xaut)\b/i,
    XAG: /\bsilver\b/i,
  };

  const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeUrl = (u) => (/^https?:\/\//i.test(u ?? '') ? escapeHtml(u) : '#');

  const formatDay = (t) => new Date(t).toLocaleDateString(LOCALE, { timeZone: TIME_ZONE, day: 'numeric', month: 'short' });
  const formatTime = (t) => new Date(t).toLocaleTimeString(LOCALE, { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit' });
  const formatLong = (t) => new Date(t).toLocaleDateString(LOCALE, { timeZone: TIME_ZONE, day: 'numeric', month: 'long', weekday: 'long' });

  async function fetchJson(name) {
    const res = await fetch(`${DATA_BASE}${name}?t=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`${res.status} ${name}`);
    return res.json();
  }

  // Group same-time events (e.g. the FOMC block) into one row.
  function groupEvents(events) {
    const groups = [];
    for (const e of events) {
      const last = groups[groups.length - 1];
      if (last && last.time === e.time) last.items.push(e);
      else groups.push({ time: e.time, items: [e] });
    }
    return groups.map((g) => ({
      time: g.time,
      impact: g.items.some((e) => e.impact === 'high') ? 'high' : 'medium',
      items: g.items,
      title: g.items.map((e) => e.titleTr ?? e.title).join(' · '),
    }));
  }

  // "4.25%" -> "%4,25", "-0.1%" -> "%-0,1", "215K" -> "215K"
  const trValue = (v) => {
    const s = String(v).replace(/(\d)\.(\d)/g, '$1,$2');
    return escapeHtml(s.endsWith('%') ? `%${s.slice(0, -1)}` : s);
  };

  function valuesLine(e) {
    const parts = [];
    if (e.actual) parts.push(`Açıklanan <b>${trValue(e.actual)}</b>`);
    if (e.forecast) parts.push(`Beklenti ${trValue(e.forecast)}`);
    if (e.previous) parts.push(`Önceki ${trValue(e.previous)}`);
    return parts.join(' · ');
  }

  function buildCalendar(events, now) {
    const groups = groupEvents(events.filter((e) => e.time > now - 12 * 3600000));
    return groups.slice(0, 6).map((g) => {
      const withValues = g.items.filter((e) => e.forecast || e.previous || e.actual);
      const body = withValues.map((e) => `${escapeHtml(e.titleTr ?? e.title)}: ${valuesLine(e)}`).join('<br>');
      return {
        when: `${formatDay(g.time)} · ${formatTime(g.time)}`,
        title: escapeHtml(g.title),
        body: body || (g.time < now ? 'Gerçekleşti' : 'Beklenti verisi yok'),
        impact: g.impact,
        past: g.time < now,
      };
    });
  }

  function buildKeyEvent(events, now, note) {
    const next = groupEvents(events.filter((e) => e.time > now && e.impact === 'high'))[0];
    if (!next) return null;
    const lead = next.items.find((e) => e.forecast) ?? next.items[0];
    const followUp = events.find((e) => e.time > next.time && e.time - next.time <= 3600000 && /press conference/i.test(e.title));
    const schedule = `${formatLong(next.time)}, ${formatTime(next.time)} TSİ${followUp ? ` · Basın toplantısı ${formatTime(followUp.time)}` : ''}`;
    const expectation = lead.forecast
      ? `${escapeHtml(lead.titleTr ?? lead.title)}: beklenti <b>${trValue(lead.forecast)}</b>${lead.previous ? `, önceki ${trValue(lead.previous)}` : ''}.`
      : '';
    return {
      title: escapeHtml(next.items[0].titleTr ?? next.items[0].title),
      timeUtc: next.time,
      schedule,
      expectation,
      note: escapeHtml(note ?? ''),
    };
  }

  function headlinesFor(code, headlines) {
    return headlines
      .filter((h) => ASSET_PATTERNS[code].test(h.title))
      .slice(0, 4)
      .map((h) => ({ date: `${formatDay(h.published)} ${formatTime(h.published)}`, title: escapeHtml(h.title), body: '', url: safeUrl(h.url), source: escapeHtml(h.source), lang: 'en' }));
  }

  function normalizeLive(news, calendar, fallback) {
    const now = Date.now();
    const digest = news.digest;
    const assetCodes = Object.keys(ASSET_PATTERNS);

    const newsByAsset = {};
    const outlookByAsset = {};
    for (const code of assetCodes) {
      const d = digest?.assets?.[code];
      newsByAsset[code] = d?.news?.length
        ? d.news.map((n) => ({ date: `${formatDay(n.published)} ${formatTime(n.published)}`, title: escapeHtml(n.title), body: escapeHtml(n.body), url: safeUrl(n.url), source: escapeHtml(n.source), lang: 'tr' }))
        : headlinesFor(code, news.headlines ?? []);
      outlookByAsset[code] = d?.outlook?.length ? d.outlook.map(escapeHtml) : fallback.OUTLOOK[code];
    }

    const themes = digest?.themes?.length
      ? digest.themes.map((t) => ({ title: escapeHtml(t.title), figure: escapeHtml(t.figure), tone: t.tone, body: escapeHtml(t.body), source: escapeHtml(t.sources.join(', ')) }))
      : fallback.THEMES;

    return {
      live: true,
      hasDigest: Boolean(digest),
      updatedAt: news.generatedAt,
      digestAt: news.digestAt,
      keyEvent: buildKeyEvent(calendar.events, now, digest?.keyEventNote) ?? fallback.KEY_EVENT,
      calendar: buildCalendar(calendar.events, now),
      themes,
      news: newsByAsset,
      outlook: outlookByAsset,
    };
  }

  function normalizeFallback(fallback) {
    return {
      live: false,
      hasDigest: true,
      updatedAt: null,
      digestAt: null,
      asOf: fallback.AS_OF,
      keyEvent: fallback.KEY_EVENT,
      calendar: fallback.CALENDAR.map((c) => ({ ...c, past: false })),
      themes: fallback.THEMES,
      news: fallback.NEWS,
      outlook: fallback.OUTLOOK,
    };
  }

  async function load(fallback) {
    try {
      const [news, calendar] = await Promise.all([fetchJson('news.json'), fetchJson('calendar.json')]);
      return normalizeLive(news, calendar, fallback);
    } catch (err) {
      console.warn('Editorial feed unavailable, using fallback', err);
      return normalizeFallback(fallback);
    }
  }

  global.Editorial = { load, normalizeFallback };
})(globalThis);
