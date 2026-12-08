// Editorial feed: curated headlines, topics and the US economic calendar.
// All feed text is untrusted: escape everything, allow only http(s) links.
(function (global) {
  'use strict';

  const DATA_BASE = 'https://raw.githubusercontent.com/actuntas/actuntas.github.io/finance-data/';
  const TIME_ZONE = 'Europe/Istanbul';
  const LOCALE = 'tr-TR';

  const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeUrl = (u) => (/^https?:\/\/[^\s"'<>]+$/i.test(u ?? '') ? escapeHtml(u) : '#');

  const formatDay = (t) => new Date(t).toLocaleDateString(LOCALE, { timeZone: TIME_ZONE, day: 'numeric', month: 'short' });
  const formatTime = (t) => new Date(t).toLocaleTimeString(LOCALE, { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit' });
  const formatLong = (t) => new Date(t).toLocaleDateString(LOCALE, { timeZone: TIME_ZONE, day: 'numeric', month: 'long', weekday: 'long' });

  // "4.25%" -> "%4,25", "-0.1%" -> "%-0,1"
  const trValue = (v) => {
    const s = String(v).replace(/(\d)\.(\d)/g, '$1,$2');
    return escapeHtml(s.endsWith('%') ? `%${s.slice(0, -1)}` : s);
  };

  async function fetchJson(name) {
    const res = await fetch(`${DATA_BASE}${name}?t=${Math.floor(Date.now() / 60000)}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`${res.status} ${name}`);
    return res.json();
  }

  const eventTitle = (e) => escapeHtml(e.titleTr ?? e.title);

  // Group same-time events (e.g. the FOMC block) into one row.
  function groupEvents(events) {
    const groups = [];
    for (const e of events) {
      const last = groups[groups.length - 1];
      if (last && last.time === e.time) last.items.push(e);
      else groups.push({ time: e.time, items: [e] });
    }
    return groups.map((g) => ({ ...g, impact: g.items.some((e) => e.impact === 'high') ? 'high' : 'medium' }));
  }

  function valuesLine(e) {
    const parts = [];
    if (e.actual) parts.push(`Açıklanan <b>${trValue(e.actual)}</b>`);
    if (e.forecast) parts.push(`Beklenti ${trValue(e.forecast)}`);
    if (e.previous) parts.push(`Önceki ${trValue(e.previous)}`);
    return parts.join(' · ');
  }

  function buildCalendar(events, now) {
    return groupEvents(events.filter((e) => e.time > now - 12 * 3600000)).slice(0, 6).map((g) => {
      const withValues = g.items.filter((e) => e.forecast || e.previous || e.actual);
      return {
        when: `${formatDay(g.time)} · ${formatTime(g.time)}`,
        title: g.items.map(eventTitle).join(' · '),
        body: withValues.map((e) => `${eventTitle(e)}: ${valuesLine(e)}`).join('<br>') || (g.time < now ? 'Gerçekleşti' : 'Beklenti verisi yok'),
        impact: g.impact,
        past: g.time < now,
      };
    });
  }

  function buildKeyEvent(events, now) {
    const next = groupEvents(events.filter((e) => e.time > now && e.impact === 'high'))[0];
    if (!next) return null;
    const lead = next.items.find((e) => e.forecast) ?? next.items[0];
    const press = events.find((e) => e.time > next.time && e.time - next.time <= 3600000 && /press conference/i.test(e.title));
    return {
      title: eventTitle(next.items[0]),
      timeUtc: next.time,
      schedule: `${formatLong(next.time)}, ${formatTime(next.time)} TSİ${press ? ` · Basın toplantısı ${formatTime(press.time)}` : ''}`,
      expectation: lead.forecast
        ? `${eventTitle(lead)}: beklenti <b>${trValue(lead.forecast)}</b>${lead.previous ? `, önceki ${trValue(lead.previous)}` : ''}.`
        : '',
      // Plain-text versions for alerts
      titleText: lead.titleTr ?? lead.title,
      expectationText: lead.forecast ? `Beklenti ${lead.forecast}${lead.previous ? `, önceki ${lead.previous}` : ''}` : '',
    };
  }

  const toHeadline = (h) => ({
    date: `${formatDay(h.published)} ${formatTime(h.published)}`,
    title: escapeHtml(h.title),
    url: safeUrl(h.url),
    source: escapeHtml(h.source),
    assets: Array.isArray(h.assets) ? h.assets : [],
    topics: Array.isArray(h.topics) ? h.topics : [],
  });

  // Each card leads with a different headline.
  function buildTopics(topics, headlines) {
    const used = new Set();
    return topics.slice(0, 4).map((t) => {
      const items = headlines.filter((h) => h.topics.includes(t.id));
      const lead = items.find((h) => !used.has(h.url)) ?? null;
      if (lead) used.add(lead.url);
      return {
        label: escapeHtml(t.label),
        count: Number(t.count) || items.length,
        lead,
        sources: [...new Set(items.map((h) => h.source))].slice(0, 4).join(', '),
      };
    });
  }

  async function load() {
    try {
      const [news, calendar] = await Promise.all([fetchJson('news.json'), fetchJson('calendar.json')]);
      const now = Date.now();
      const events = Array.isArray(calendar.events) ? calendar.events : [];
      const headlines = (Array.isArray(news.headlines) ? news.headlines : []).map(toHeadline);
      return {
        live: true,
        updatedAt: news.generatedAt,
        keyEvent: buildKeyEvent(events, now),
        upcomingEvents: events.filter((e) => e.time > now && e.impact === 'high'),
        calendar: buildCalendar(events, now),
        topics: buildTopics(Array.isArray(news.topics) ? news.topics : [], headlines),
        headlines,
      };
    } catch (err) {
      console.warn('Editorial feed unavailable', err);
      return empty();
    }
  }

  function empty() {
    return { live: false, updatedAt: null, keyEvent: null, upcomingEvents: [], calendar: [], topics: [], headlines: [] };
  }

  const headlinesFor = (feed, code, n = 4) => feed.headlines.filter((h) => h.assets.includes(code)).slice(0, n);

  global.Editorial = { load, empty, headlinesFor, formatValue: trValue };
})(globalThis);
