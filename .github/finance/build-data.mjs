// Builds finance/news.json and finance/calendar.json for the dashboard.
// Usage: node build-data.mjs <outDir>
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';

const OUT_DIR = process.argv[2] ?? 'out';
const DATA_BASE = 'https://raw.githubusercontent.com/actuntas/actuntas.github.io/finance-data/';
const MODEL = 'claude-opus-5-5';
const NEWS_WINDOW_HOURS = 48;
const MAX_ITEMS_FOR_DIGEST = 140;
const DIGEST_MAX_AGE_HOURS = 6;
const USER_AGENT = 'Mozilla/5.0 (compatible; finance-dashboard/1.0)';

const FEEDS = [
  { source: 'Cointelegraph', url: 'https://cointelegraph.com/rss', kind: 'crypto' },
  { source: 'Decrypt', url: 'https://decrypt.co/feed', kind: 'crypto' },
  { source: 'The Block', url: 'https://www.theblock.co/rss.xml', kind: 'crypto' },
  { source: 'CoinDesk', url: 'https://www.coindesk.com/arc/outboundfeeds/rss/', kind: 'crypto' },
  { source: 'Investing.com', url: 'https://www.investing.com/rss/news_11.rss', kind: 'commodities' },
  { source: 'Investing.com', url: 'https://www.investing.com/rss/news_95.rss', kind: 'macro' },
  { source: 'MarketWatch', url: 'https://feeds.content.dowjones.io/public/rss/mw_marketpulse', kind: 'macro' },
  { source: 'FXEmpire', url: 'https://www.fxempire.com/api/v1/en/articles/rss/news', kind: 'macro' },
  { source: 'Federal Reserve', url: 'https://www.federalreserve.gov/feeds/press_all.xml', kind: 'official' },
];

const CALENDAR_FEEDS = [
  'https://nfs.faireconomy.media/ff_calendar_thisweek.json',
  'https://nfs.faireconomy.media/ff_calendar_nextweek.json',
];

const RELEVANT = /\b(bitcoin|btc|ether(eum)?|eth|solana|sol|xrp|ripple|crypto|stablecoin|tether|xaut|gold|silver|bullion|precious|fed|fomc|warsh|powell|inflation|cpi|pce|payrolls?|jobs|rate (cut|hike)|interest rates?|treasur(y|ies)|yields?|dollar|dxy|etf|sec|quantum|liquidat|central bank)/i;

const ASSET_CODES = ['BTC', 'ETH', 'SOL', 'XRP', 'XAUT', 'XAG'];

const CALENDAR_TR = {
  'Federal Funds Rate': 'Fed faiz kararı',
  'FOMC Statement': 'FOMC açıklaması',
  'FOMC Economic Projections': 'FOMC ekonomik projeksiyonları',
  'FOMC Press Conference': 'Fed basın toplantısı',
  'FOMC Meeting Minutes': 'FOMC tutanakları',
  'CPI m/m': 'TÜFE (aylık)',
  'CPI y/y': 'TÜFE (yıllık)',
  'Core CPI m/m': 'Çekirdek TÜFE (aylık)',
  'Core CPI y/y': 'Çekirdek TÜFE (yıllık)',
  'PPI m/m': 'ÜFE (aylık)',
  'Core PPI m/m': 'Çekirdek ÜFE (aylık)',
  'Core PCE Price Index m/m': 'Çekirdek PCE (aylık)',
  'Non-Farm Employment Change': 'Tarım dışı istihdam',
  'Unemployment Rate': 'İşsizlik oranı',
  'Average Hourly Earnings m/m': 'Saatlik kazançlar (aylık)',
  'Unemployment Claims': 'Haftalık işsizlik başvuruları',
  'ADP Non-Farm Employment Change': 'ADP özel sektör istihdamı',
  'JOLTS Job Openings': 'JOLTS açık pozisyonlar',
  'Retail Sales m/m': 'Perakende satışlar (aylık)',
  'Core Retail Sales m/m': 'Çekirdek perakende satışlar (aylık)',
  'Advance GDP q/q': 'GSYH öncü tahmin (çeyreklik)',
  'Prelim GDP q/q': 'GSYH ikinci tahmin (çeyreklik)',
  'Final GDP q/q': 'GSYH nihai (çeyreklik)',
  'ISM Manufacturing PMI': 'ISM imalat PMI',
  'ISM Services PMI': 'ISM hizmet PMI',
  'Flash Manufacturing PMI': 'İmalat PMI (öncü)',
  'Flash Services PMI': 'Hizmet PMI (öncü)',
  'Prelim UoM Consumer Sentiment': 'Michigan tüketici güveni (öncü)',
  'Prelim UoM Inflation Expectations': 'Michigan enflasyon beklentisi (öncü)',
  'CB Consumer Confidence': 'Conference Board tüketici güveni',
  'Durable Goods Orders m/m': 'Dayanıklı mal siparişleri (aylık)',
  'Empire State Manufacturing Index': 'Empire State imalat endeksi',
  'Philly Fed Manufacturing Index': 'Philadelphia Fed imalat endeksi',
  'Building Permits': 'İnşaat izinleri',
  'Housing Starts': 'Konut başlangıçları',
  'Trade Balance': 'Dış ticaret dengesi',
};

const CALENDAR_TR_PATTERNS = [
  [/^Fed Chair (\S+) Speaks$/, 'Fed Başkanı $1 konuşması'],
  [/^FOMC Member (\S+) Speaks$/, 'FOMC üyesi $1 konuşması'],
  [/^Treasury Sec(?:retary)? (\S+) Speaks$/, 'Hazine Bakanı $1 konuşması'],
];

function translateCalendarTitle(title) {
  if (CALENDAR_TR[title]) return CALENDAR_TR[title];
  for (const [re, tr] of CALENDAR_TR_PATTERNS) if (re.test(title)) return title.replace(re, tr);
  return null;
}

// --- Fetch helpers ---

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.text();
}

async function fetchJson(url) {
  return JSON.parse(await fetchText(url));
}

// --- RSS ---

const decodeEntities = (s) => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&');

const stripTags = (s) => decodeEntities(s).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

function tag(block, name) {
  const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? stripTags(m[1]) : '';
}

function parseRss(xml, feed) {
  const items = [];
  for (const [, block] of xml.matchAll(/<item[\s>]([\s\S]*?)<\/item>/gi)) {
    const title = tag(block, 'title');
    const link = tag(block, 'link') || (block.match(/<guid[^>]*>(https?:[^<]+)<\/guid>/i)?.[1] ?? '');
    const published = Date.parse(tag(block, 'pubDate') || tag(block, 'dc:date'));
    if (!title || !link || Number.isNaN(published)) continue;
    items.push({
      title,
      link: link.trim(),
      published,
      summary: tag(block, 'description').slice(0, 280),
      source: feed.source,
      kind: feed.kind,
    });
  }
  return items;
}

async function collectNews() {
  const cutoff = Date.now() - NEWS_WINDOW_HOURS * 3600 * 1000;
  const results = await Promise.allSettled(FEEDS.map(async (feed) => parseRss(await fetchText(feed.url), feed)));

  const seen = new Set();
  const items = [];
  results.forEach((r, i) => {
    if (r.status !== 'fulfilled') {
      console.warn(`Feed failed: ${FEEDS[i].url} (${r.reason.message})`);
      return;
    }
    for (const item of r.value) {
      const key = item.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (item.published < cutoff || seen.has(key)) continue;
      if (item.kind !== 'official' && !RELEVANT.test(`${item.title} ${item.summary}`)) continue;
      seen.add(key);
      items.push(item);
    }
  });

  items.sort((a, b) => b.published - a.published);
  return items.slice(0, MAX_ITEMS_FOR_DIGEST).map((item, id) => ({ id, ...item }));
}

// --- Calendar ---

async function collectCalendar() {
  const results = await Promise.allSettled(CALENDAR_FEEDS.map(fetchJson));
  const events = [];
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    for (const e of r.value) {
      if (e.country !== 'USD' || !['High', 'Medium'].includes(e.impact)) continue;
      const time = Date.parse(e.date);
      if (Number.isNaN(time)) continue;
      events.push({
        time,
        title: e.title,
        titleTr: translateCalendarTitle(e.title),
        impact: e.impact === 'High' ? 'high' : 'medium',
        forecast: e.forecast || null,
        previous: e.previous || null,
        actual: e.actual || null,
      });
    }
  }
  const unique = new Map(events.map((e) => [`${e.time}|${e.title}`, e]));
  return [...unique.values()].sort((a, b) => a.time - b.time);
}

// --- Market snapshot (context for the digest) ---

async function collectMarketSnapshot() {
  const symbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'XAUTUSDT'];
  try {
    const query = encodeURIComponent(JSON.stringify(symbols));
    const tickers = await fetchJson(`https://data-api.binance.vision/api/v3/ticker/24hr?symbols=${query}`);
    return tickers.map((t) => ({ symbol: t.symbol, last: +t.lastPrice, change24hPct: +t.priceChangePercent }));
  } catch (err) {
    console.warn(`Market snapshot failed (${err.message})`);
    return [];
  }
}

// --- Digest ---

const assetSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['news', 'outlook'],
  properties: {
    news: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'title', 'body'],
        properties: { id: { type: 'integer' }, title: { type: 'string' }, body: { type: 'string' } },
      },
    },
    outlook: { type: 'array', items: { type: 'string' } },
  },
};

const DIGEST_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['themes', 'keyEventNote', 'assets', 'calendarTranslations'],
  properties: {
    themes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'figure', 'tone', 'body', 'sourceIds'],
        properties: {
          title: { type: 'string' },
          figure: { type: 'string' },
          tone: { type: 'string', enum: ['up', 'down', 'neutral'] },
          body: { type: 'string' },
          sourceIds: { type: 'array', items: { type: 'integer' } },
        },
      },
    },
    keyEventNote: { type: 'string' },
    assets: {
      type: 'object',
      additionalProperties: false,
      required: ASSET_CODES,
      properties: Object.fromEntries(ASSET_CODES.map((c) => [c, assetSchema])),
    },
    calendarTranslations: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['en', 'tr'],
        properties: { en: { type: 'string' }, tr: { type: 'string' } },
      },
    },
  },
};

const SYSTEM_PROMPT = `Sen kurumsal bir piyasa masası için çalışan kıdemli bir editörsün. Okuyucu BTC, ETH, SOL, XRP, XAUT (tokenize altın) ve XAG (gümüş) işlem yapan deneyimli bir yatırımcı.

Görevin, verilen haber başlıkları ve ekonomik takvimden yalnızca fiyatı gerçekten etkileyebilecek bilgileri seçip Türkçe, kısa ve net bir özet çıkarmak.

Kurallar:
- Gürültüyü ele: fiyat tahmini başlıkları, sponsorlu içerik, küçük altcoin haberleri, tekrar eden ve yorum ağırlıklı yazılar dahil edilmez.
- Yalnızca girdide bulunan bilgileri kullan. Girdide olmayan rakam, tarih veya olay uydurma. Rakam aktarırken kaynaktaki değeri koru.
- Her haber öğesi girdideki bir haberin "id" değerini taşımalı. Bir varlık için kayda değer haber yoksa listeyi boş bırak.
- Belirli fiyat seviyeleri (destek, direnç, hedef) önerme; seviyeler panelde ayrıca hesaplanıyor.
- Yatırım tavsiyesi verme; "al", "sat" gibi yönlendirmeler kullanma. Etkileri ve izlenecek koşulları anlat.
- Türkçe yaz. Uzun tire (em dash) kullanma; gerekirse iki nokta, noktalı virgül veya virgül kullan.
- Başlıklar en fazla 70 karakter, açıklamalar en fazla 2 cümle olsun.

Çıktı alanları:
- themes: piyasayı yöneten 3 veya 4 ana tema. "figure" temayı özetleyen tek bir kısa rakam veya ifade (kaynakta geçen). "tone" varlık fiyatları açısından etkinin yönü. "sourceIds" ilgili haber id'leri.
- keyEventNote: takvimdeki sıradaki yüksek etkili olay için 1 veya 2 cümlelik beklenti ve olası etki notu.
- assets: her varlık için en fazla 3 haber ve 2 ile 4 madde arası "beklentiler ve izlenecekler". XAUT için altın haberlerini kullan.
- calendarTranslations: girdide "titleTr" alanı boş olan takvim başlıkları için kısa Türkçe karşılık.`;

async function buildDigest(items, calendar, market) {
  if (!process.env.ANTHROPIC_API_KEY) return null;

  const client = new Anthropic();
  const input = {
    now: new Date().toISOString(),
    market,
    calendar: calendar.filter((e) => e.time > Date.now() - 86400000).slice(0, 40)
      .map(({ time, title, titleTr, impact, forecast, previous, actual }) => ({ time: new Date(time).toISOString(), title, titleTr, impact, forecast, previous, actual })),
    news: items.map(({ id, title, summary, source, published }) => ({ id, title, summary, source, published: new Date(published).toISOString() })),
  };

  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: {
      effort: 'medium',
      format: { type: 'json_schema', schema: DIGEST_SCHEMA },
    },
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: JSON.stringify(input) }],
  });

  if (response.stop_reason !== 'end_turn') {
    throw new Error(`Digest stopped with ${response.stop_reason}`);
  }
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return { digest: JSON.parse(text), model: response.model, usage: response.usage };
}

// Resolve item ids to links and drop anything the model referenced incorrectly.
function resolveDigest(digest, items) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const ref = (id) => {
    const item = byId.get(id);
    return item ? { source: item.source, url: item.link, published: item.published } : null;
  };

  const assets = {};
  for (const code of ASSET_CODES) {
    const a = digest.assets[code];
    assets[code] = {
      news: a.news.map((n) => ({ ...n, ...ref(n.id) })).filter((n) => n.url).slice(0, 3),
      outlook: a.outlook.slice(0, 4),
    };
  }
  return {
    themes: digest.themes.slice(0, 4).map((t) => ({
      ...t,
      sources: [...new Set(t.sourceIds.map((id) => byId.get(id)?.source).filter(Boolean))],
    })),
    keyEventNote: digest.keyEventNote,
    assets,
    calendarTranslations: Object.fromEntries(digest.calendarTranslations.map((t) => [t.en, t.tr])),
  };
}

// --- Main ---

const hash = (values) => crypto.createHash('sha1').update(values.join('\n')).digest('hex');

async function loadPrevious() {
  try {
    return await fetchJson(`${DATA_BASE}news.json?t=${Date.now()}`);
  } catch {
    return null;
  }
}

async function main() {
  const [items, calendar, market, previous] = await Promise.all([collectNews(), collectCalendar(), collectMarketSnapshot(), loadPrevious()]);
  console.log(`News items: ${items.length}, calendar events: ${calendar.length}`);

  const itemsHash = hash(items.map((i) => i.link));
  const previousAgeHours = previous?.digestAt ? (Date.now() - previous.digestAt) / 3600000 : Infinity;
  const canReuse = previous?.digest && (previous.itemsHash === itemsHash || previousAgeHours < 1) && previousAgeHours < DIGEST_MAX_AGE_HOURS;

  let digest = canReuse ? previous.digest : null;
  let digestAt = canReuse ? previous.digestAt : null;
  let model = canReuse ? previous.model : null;

  if (!canReuse) {
    try {
      const result = await buildDigest(items, calendar, market);
      if (result) {
        digest = resolveDigest(result.digest, items);
        digestAt = Date.now();
        model = result.model;
        console.log(`Digest built with ${model}: ${JSON.stringify(result.usage)}`);
      } else {
        console.log('ANTHROPIC_API_KEY not set; publishing headlines only.');
      }
    } catch (err) {
      console.error(`Digest failed: ${err.message}`);
      if (previous?.digest) ({ digest, digestAt, model } = previous);
    }
  }

  if (digest?.calendarTranslations) {
    for (const e of calendar) e.titleTr ??= digest.calendarTranslations[e.title] ?? null;
  }

  const news = {
    generatedAt: Date.now(),
    itemsHash,
    digestAt,
    model,
    digest,
    headlines: items.slice(0, 40).map(({ title, link, published, source, kind }) => ({ title, url: link, published, source, kind })),
  };

  await fs.mkdir(OUT_DIR, { recursive: true });
  await fs.writeFile(path.join(OUT_DIR, 'news.json'), JSON.stringify(news));
  await fs.writeFile(path.join(OUT_DIR, 'calendar.json'), JSON.stringify({ generatedAt: Date.now(), events: calendar }));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
