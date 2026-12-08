// Builds news.json and calendar.json for the finance dashboard. No dependencies.
// Usage: node build-data.mjs <outDir>
import fs from 'node:fs/promises';
import path from 'node:path';

const OUT_DIR = process.argv[2] ?? 'out';
const NEWS_WINDOW_HOURS = 48;
const MAX_HEADLINES = 80;
const USER_AGENT = 'Mozilla/5.0 (compatible; finance-dashboard/1.0)';

const FEEDS = [
  { source: 'Cointelegraph', url: 'https://cointelegraph.com/rss', weight: 1 },
  { source: 'Decrypt', url: 'https://decrypt.co/feed', weight: 1 },
  { source: 'The Block', url: 'https://www.theblock.co/rss.xml', weight: 1.2 },
  { source: 'CoinDesk', url: 'https://www.coindesk.com/arc/outboundfeeds/rss/', weight: 1.2 },
  { source: 'Investing.com', url: 'https://www.investing.com/rss/news_11.rss', weight: 1 },
  { source: 'Investing.com', url: 'https://www.investing.com/rss/news_95.rss', weight: 1 },
  { source: 'MarketWatch', url: 'https://feeds.content.dowjones.io/public/rss/mw_marketpulse', weight: 1.1 },
  { source: 'FXEmpire', url: 'https://www.fxempire.com/api/v1/en/articles/rss/news', weight: 0.8 },
  { source: 'Federal Reserve', url: 'https://www.federalreserve.gov/feeds/press_all.xml', weight: 2, official: true },
];

const CALENDAR_FEEDS = [
  'https://nfs.faireconomy.media/ff_calendar_thisweek.json',
  'https://nfs.faireconomy.media/ff_calendar_nextweek.json',
];

const ASSETS = {
  BTC: /\b(bitcoin|btc)\b/i,
  ETH: /\b(ether|ethereum|eth)\b/i,
  SOL: /\b(solana|sol)\b/i,
  XRP: /\b(xrp|ripple)\b/i,
  AVAX: /\b(avalanche|avax)\b/i,
  XAUT: /\b(gold|bullion|xaut)\b/i,
  XAG: /\bsilver\b/i,
};

// Topic → Turkish label and importance weight
const TOPICS = [
  { id: 'fed', label: 'Fed ve faiz', weight: 2, re: /\b(fed|fomc|warsh|powell|rate (cut|hike|decision)|interest rates?)\b/i },
  { id: 'inflation', label: 'Enflasyon verileri', weight: 2, re: /\b(cpi|inflation|pce|ppi)\b/i },
  { id: 'jobs', label: 'İstihdam', weight: 1.5, re: /\b(payrolls?|jobless|unemployment|jobs report)\b/i },
  { id: 'etf', label: 'ETF akışları', weight: 2, re: /\b(etfs?|inflows?|outflows?)\b/i },
  { id: 'quantum', label: 'Kuantum ve şifreleme güvenliği', weight: 2, re: /\b(quantum|post-quantum|elliptic|cryptograph\w*)\b/i },
  { id: 'regulation', label: 'Regülasyon', weight: 1.5, re: /\b(sec|cftc|regulat\w+|lawsuit|congress|senate|legislation|bill)\b/i },
  { id: 'security', label: 'Hack ve güvenlik', weight: 1.8, re: /\b(hack\w*|exploit\w*|breach|stolen|drained?)\b/i },
  { id: 'treasuries', label: 'Şirket hazineleri', weight: 1.2, re: /\b(treasury compan\w+|strategy inc|saylor|corporate (bitcoin|treasur\w+))\b/i },
  { id: 'mining', label: 'Madencilik', weight: 1, re: /\b(miners?|mining|hashrate)\b/i },
  { id: 'dollar', label: 'Dolar ve tahvil faizleri', weight: 1.5, re: /\b(dollar|dxy|yields?|treasur(y|ies))\b/i },
  { id: 'gold', label: 'Altın ve gümüş talebi', weight: 1.5, re: /\b(gold|silver|bullion|precious metals?)\b/i },
  { id: 'liquidations', label: 'Likidasyonlar', weight: 1.5, re: /\bliquidat\w+/i },
  { id: 'geopolitics', label: 'Jeopolitik ve ticaret', weight: 1.3, re: /\b(tariffs?|sanctions?|war|geopolit\w+|trade deal)\b/i },
  { id: 'tokenization', label: 'Tokenizasyon', weight: 1, re: /\btokeniz\w+/i },
];

const CLICKBAIT = /(price prediction|price analysis|could (hit|reach)|will .{0,20}(hit|reach)|here'?s (why|what)|top \d+|\bvs\.?\b.*which|sponsored|press release)/i;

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
  'Revised UoM Consumer Sentiment': 'Michigan tüketici güveni (nihai)',
  'CB Consumer Confidence': 'Conference Board tüketici güveni',
  'Durable Goods Orders m/m': 'Dayanıklı mal siparişleri (aylık)',
  'Core Durable Goods Orders m/m': 'Çekirdek dayanıklı mal siparişleri',
  'Empire State Manufacturing Index': 'Empire State imalat endeksi',
  'Philly Fed Manufacturing Index': 'Philadelphia Fed imalat endeksi',
  'Building Permits': 'İnşaat izinleri',
  'Housing Starts': 'Konut başlangıçları',
  'Existing Home Sales': 'İkinci el konut satışları',
  'New Home Sales': 'Yeni konut satışları',
  'Trade Balance': 'Dış ticaret dengesi',
  'Employment Cost Index q/q': 'İstihdam maliyet endeksi',
};

const CALENDAR_TR_PATTERNS = [
  [/^Fed Chair (\S+) Speaks$/, 'Fed Başkanı $1 konuşması'],
  [/^FOMC Member (\S+) Speaks$/, 'FOMC üyesi $1 konuşması'],
  [/^Treasury Sec(?:retary)? (\S+) Speaks$/, 'Hazine Bakanı $1 konuşması'],
];

// --- Fetch ---

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.text();
}

// --- RSS ---

const decodeEntities = (s) => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&');

const clean = (s) => decodeEntities(s).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

function tag(block, name) {
  const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? clean(m[1]) : '';
}

function parseRss(xml, feed) {
  const items = [];
  for (const [, block] of xml.matchAll(/<item[\s>]([\s\S]*?)<\/item>/gi)) {
    const title = tag(block, 'title');
    const url = tag(block, 'link') || (block.match(/<guid[^>]*>(https?:[^<]+)<\/guid>/i)?.[1] ?? '');
    const published = Date.parse(tag(block, 'pubDate') || tag(block, 'dc:date'));
    if (!title || !/^https?:\/\//.test(url) || Number.isNaN(published)) continue;
    items.push({ title, url: url.trim(), published, summary: tag(block, 'description').slice(0, 300), feed });
  }
  return items;
}

// --- Scoring ---

const words = (s) => new Set(s.toLowerCase().match(/[a-z0-9$]+/g)?.filter((w) => w.length > 2) ?? []);
const jaccard = (a, b) => {
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  return inter / (a.size + b.size - inter || 1);
};

function score(item, now) {
  // Assets may come from the summary; topics only from the title (summaries over-match).
  const text = `${item.title} ${item.summary}`;
  const assets = Object.entries(ASSETS).filter(([, re]) => re.test(text)).map(([code]) => code);
  const topics = TOPICS.filter((t) => t.re.test(item.title));
  if (!item.feed.official && !assets.length && !topics.length) return null;

  const ageHours = (now - item.published) / 3600000;
  let s = item.feed.weight;
  s += topics.reduce((sum, t) => sum + t.weight, 0);
  s += Math.min(assets.length, 3) * 0.5;
  if (/\$\s?\d[\d.,]*\s?(m|b|bn|million|billion)\b/i.test(item.title)) s += 0.7; // concrete figures
  if (CLICKBAIT.test(item.title)) s -= 2;
  s *= Math.exp(-ageHours / 24);

  return {
    title: item.title,
    url: item.url,
    source: item.feed.source,
    published: item.published,
    assets,
    topics: topics.map((t) => t.id),
    score: Math.round(s * 100) / 100,
  };
}

async function collectNews() {
  const now = Date.now();
  const cutoff = now - NEWS_WINDOW_HOURS * 3600000;
  const results = await Promise.allSettled(FEEDS.map(async (feed) => parseRss(await fetchText(feed.url), feed)));

  const scored = [];
  results.forEach((r, i) => {
    if (r.status !== 'fulfilled') return console.warn(`Feed failed: ${FEEDS[i].url} (${r.reason.message})`);
    for (const item of r.value) {
      if (item.published < cutoff || item.published > now + 3600000) continue;
      const s = score(item, now);
      if (s && s.score > 0) scored.push(s);
    }
  });

  // Near-duplicate removal: keep the higher-scored story
  scored.sort((a, b) => b.score - a.score);
  const kept = [];
  for (const item of scored) {
    const w = words(item.title);
    if (kept.some((k) => jaccard(k.words, w) >= 0.5)) continue;
    kept.push({ ...item, words: w });
  }
  const headlines = kept.slice(0, MAX_HEADLINES).map(({ words: _w, ...rest }) => rest);

  const topics = TOPICS.map((t) => {
    const list = headlines.filter((h) => h.topics.includes(t.id));
    return { id: t.id, label: t.label, count: list.length, score: list.reduce((s, h) => s + h.score, 0) };
  }).filter((t) => t.count > 0).sort((a, b) => b.score - a.score);

  return { headlines, topics };
}

// --- Calendar ---

function translateCalendarTitle(title) {
  if (CALENDAR_TR[title]) return CALENDAR_TR[title];
  for (const [re, tr] of CALENDAR_TR_PATTERNS) if (re.test(title)) return title.replace(re, tr);
  return null;
}

async function collectCalendar() {
  const results = await Promise.allSettled(CALENDAR_FEEDS.map(async (u) => JSON.parse(await fetchText(u))));
  const events = new Map();
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    for (const e of r.value) {
      if (e.country !== 'USD' || !['High', 'Medium'].includes(e.impact)) continue;
      const time = Date.parse(e.date);
      if (Number.isNaN(time)) continue;
      events.set(`${time}|${e.title}`, {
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
  return [...events.values()].sort((a, b) => a.time - b.time);
}

// --- Main ---

async function main() {
  const [news, events] = await Promise.all([collectNews(), collectCalendar()]);
  console.log(`Headlines: ${news.headlines.length}, topics: ${news.topics.length}, calendar events: ${events.length}`);

  await fs.mkdir(OUT_DIR, { recursive: true });
  await fs.writeFile(path.join(OUT_DIR, 'news.json'), JSON.stringify({ generatedAt: Date.now(), ...news }));
  await fs.writeFile(path.join(OUT_DIR, 'calendar.json'), JSON.stringify({ generatedAt: Date.now(), events }));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
