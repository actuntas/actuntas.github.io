// Asset config and static editorial fallback (used when the live feed is unavailable).
(function (global) {
  'use strict';

  const ASSETS = [
    { symbol: 'BTCUSDT', code: 'BTC', name: 'Bitcoin', market: 'spot', decimals: 0 },
    { symbol: 'ETHUSDT', code: 'ETH', name: 'Ethereum', market: 'spot', decimals: 2 },
    { symbol: 'SOLUSDT', code: 'SOL', name: 'Solana', market: 'spot', decimals: 2 },
    { symbol: 'XRPUSDT', code: 'XRP', name: 'XRP', market: 'spot', decimals: 4 },
    { symbol: 'XAUTUSDT', code: 'XAUT', name: 'Tether Gold', note: '1 ons altın', market: 'spot', decimals: 1 },
    { symbol: 'XAGUSDT', code: 'XAG', name: 'Gümüş', note: 'vadeli', market: 'futures', decimals: 3 },
  ];

  const AS_OF = '8 Aralık 2026';

  const KEY_EVENT = {
    title: 'Fed faiz kararı',
    timeUtc: Date.UTC(2026, 11, 9, 19, 0, 0),
    schedule: '9 Aralık Çarşamba, 22:00 TSİ · Basın toplantısı 22:30',
    expectation: 'Beklenti: <b>+25 baz puan</b> artışla %4,00 ile %4,25 bandı. Piyasa olasılığı <b>yaklaşık %95</b>.',
    note: 'Artış fiyatlanmış durumda. Asıl etkiyi nokta grafiği ve Ocak toplantısına dair sinyal belirleyecek.',
  };

  const CALENDAR = [
    { when: '9 Ara · 22:00', title: 'FOMC kararı ve projeksiyonlar', impact: 'high',
      body: 'Yılın ikinci artışı bekleniyor. Şahin bir nokta grafiği doları destekler; metaller ve kripto üzerinde baskı yaratır.' },
    { when: '10 Ara · 16:30', title: 'ABD TÜFE (Kasım)', impact: 'high',
      body: 'Son okuma %3,8. Fed’in zayıf istihdama rağmen sıkılaştırmasının ana gerekçesi. Beklentinin altında bir veri metaller için olumlu.' },
    { when: 'Süregelen', title: 'Kripto ETF akışları', impact: 'medium',
      body: 'BTC ETF’lerinde haftalık 1,8 milyar $ çıkış; IBIT’te rekor 1,54 milyar $. Akışlar girişe dönmeden kalıcı dip teyidi zor.' },
    { when: 'Bağlam', title: 'İstihdam zayıfladı', impact: 'context',
      body: 'Kasım tarım dışı istihdam −6 bin. Artış döngüsünün kısa kalabileceğine dair güçlü bir argüman.' },
  ];

  const THEMES = [
    { title: 'Kuantum ve YZ şifreleme kaygısı', figure: '−200 milyar $', tone: 'down',
      body: 'NSA ve sekiz büyük teknoloji şirketinin, yapay zekâ destekli gelişmelerin mevcut şifrelemeyi zayıflatabileceği uyarısı kripto genelinde satış getirdi. Somut bir saldırı yok; risk algısı fiyatlanıyor.',
      source: 'Investing.com, BigGo, TMGM · 4–7 Ara' },
    { title: 'Fed sıkılaştırıyor', figure: '%4,00 → %4,25', tone: 'neutral',
      body: 'Enflasyon %3,8’de yapışkan. Yüksek reel faiz getirisi olmayan varlıkları baskılıyor; dolar yılın zirvesine yakın.',
      source: 'Reuters anketi, CME FedWatch, Kalshi · 6–8 Ara' },
    { title: 'Kurumsal çıkış', figure: '−1,8 milyar $', tone: 'down',
      body: 'BTC ETF’lerinde rekora yakın haftalık çıkış. ETH ETF’lerinde −364,6 milyon $, SOL ETF’lerinde üst üste ikinci haftalık çıkış.',
      source: 'Cryptowisser, TMGM, FXStreet · Ara 2026' },
    { title: 'Merkez bankası altın alımı', figure: '321 ton', tone: 'up',
      body: 'Üçüncü çeyrekte net merkez bankası alımı. Kısa vadede doları dengelemiyor ancak altında uzun vadeli taban oluşturuyor. Gümüşte benzer bir destek yok.',
      source: 'MarketIntelLabs, USAGOLD · Ara 2026' },
  ];

  const NEWS = {
    BTC: [
      { date: '5 Ara', title: '42.000 $ altı görüldü', source: 'Bloomberg',
        url: 'https://news.bloombergtax.com/daily-tax-report-state/bitcoin-tumbles-below-42-000-on-ai-driven-encryption-fears',
        body: 'Yapay zekâ kaynaklı şifreleme kaygısıyla 24 saatte yaklaşık %13 düşüş; gün içi dip 52 haftanın en düşüğü.' },
      { date: 'Ara 2026', title: 'BTC ETF’lerinden haftalık 1,8 milyar $ çıkış', source: 'Cryptowisser',
        url: 'https://www.cryptowisser.com/news/bitcoin-etfs-bleed-18b-as-quantum-fears-rattle-market/',
        body: 'Kayıtlardaki en büyük ikinci haftalık çıkış. BlackRock IBIT tek başına 1,54 milyar $ ile rekor kırdı.' },
      { date: '2 Ara', title: 'Sekiz haftalık kayıp serisi', source: 'BitcoinWorld',
        url: 'https://bitcoinworld.co.in/bitcoin-falls-2-7-eight-week-losing-streak/',
        body: 'Kasım %22 kayıpla tarihin en zayıf ikinci Kasım ayı oldu. Yılbaşından bu yana yaklaşık −%32.' },
    ],
    ETH: [
      { date: 'Ara 2026', title: 'ETH ETF’lerinden 364,6 milyon $ çıkış', source: 'TMGM',
        url: 'https://www.tmgm.com/eng/analysis/market-news/article/crypto-today-bitcoin-ethereum-xrp-extend-losses-amid-lingering-quantum-fears-202612042337',
        body: 'Spot Ether ETF’lerinde haftalık çıkış serisi sürüyor; kaynaklar serinin uzunluğunu 5 ile 10 hafta arasında veriyor.' },
      { date: '4–7 Ara', title: 'Hafta içinde 1.337–1.521 $ aralığı', source: 'BigGo Finance',
        url: 'https://finance.biggo.com/news/c3a38783-9ee0-400c-9c9b-5deec27f36fa',
        body: 'Kuantum kaygısıyla BTC ve XRP ile birlikte geriledi. Kuantuma dayanıklı yol haritası açıklayan projelere rotasyon gözlendi.' },
    ],
    SOL: [
      { date: '7 Ara', title: 'Üç yılın dibinden 52 $ tepkisi', source: 'crypto.news',
        url: 'https://crypto.news/solana-price-rebound-december-7/',
        body: '52 $ seviyesinden yaklaşık %8 toparlanma. Analistler 65 $’ın geri alınmasını izliyor.' },
      { date: '7 Ara', title: 'SOL ETF’leri ikinci hafta da çıkışta', source: 'FXStreet',
        url: 'https://fxstreet.com/cryptocurrencies/news/solana-price-forecast-sol-hits-three-year-low-as-quantum-fud-intensifies-202612070559',
        body: '5,42 milyon $ net çıkış. Solana Vakfı kuantum sonrası güvenlik için ana ağ hedefini 31 Mart 2027 olarak belirledi.' },
    ],
    XRP: [
      { date: '4–5 Ara', title: '%17 düşüşle 0,73 $ altı', source: 'BigGo Finance',
        url: 'https://finance.biggo.com/news/038bc3fe-737c-4cd0-9a1c-4a098be231f9',
        body: 'Büyük üç kripto arasında en sert düşüş. Ardından 0,80 $ civarına toparlandı.' },
      { date: 'Ara 2026', title: 'XRPL’de kuantum sonrası geçiş tatbikatı', source: 'TMGM',
        url: 'https://www.tmgm.com/en-eu/analysis/market-news/article/crypto-today-bitcoin-ethereum-xrp-extend-losses-amid-lingering-quantum-fears-202612042337',
        body: 'Ripple, AlphaNet test ağında tatbikat gerçekleştirdi; tam hazırlık hedefi 2028.' },
    ],
    XAUT: [
      { date: '7 Ara', title: 'Altın 3.781 $’a geriledi', source: 'USAGOLD',
        url: 'https://www.usagold.com/daily-precious-metals-market-report-december-7-2026/',
        body: 'Fed öncesi güçlü dolar baskısı. Son bir ayda yaklaşık −%7,3; önceki hafta yaklaşık %4 toparlanma.' },
      { date: 'Ara 2026', title: 'Merkez bankaları 3. çeyrekte 321 ton aldı', source: 'MarketIntelLabs',
        url: 'https://marketintellabs.com/research/gold-silver-rebound-central-bank-buying-321t-fed',
        body: 'Yapısal talep sürüyor. Kısa vadeli fiyatı faiz ve dolar belirlerken merkez bankası alımları tabanı destekliyor.' },
      { date: '28 Eki', title: 'Sucden: 3.900 $ desteğinin testi', source: 'Kitco',
        url: 'https://www.kitco.com/news/article/2026-10-28/gold-prices-could-fall-3900-silver-50-fed-tightening-pressures-precious',
        body: 'Öngörülen kırılım gerçekleşti. 3.900 $ artık direnç konumunda.' },
    ],
    XAG: [
      { date: '7 Ara', title: 'Gümüş günlük %2,2 geriledi', source: 'USAGOLD',
        url: 'https://www.usagold.com/daily-precious-metals-market-report-december-7-2026/',
        body: 'Kasım’da −%12,5, son bir ayda yaklaşık −%11,4. Altından belirgin şekilde zayıf.' },
      { date: '28 Eki', title: 'Sucden: gümüşte 50 $ hedefi', source: 'Kitco',
        url: 'https://www.kitco.com/news/article/2026-10-28/gold-prices-could-fall-3900-silver-50-fed-tightening-pressures-precious',
        body: 'Gerekçe: faize yüksek duyarlılık ve zayıflayan sanayi talebi. Hedef aşıldı; fiyat 45 $ civarında.' },
      { date: '19 Eki', title: 'Metals Focus: gümüşte görünüm karışık', source: 'Kitco',
        url: 'https://www.kitco.com/news/article/2026-10-19/golds-path-6000-and-silvers-return-above-90-depend-renewed-investor',
        body: 'Altını merkez bankaları ve mali kaygılar destekliyor; gümüşün temel görünümü daha karmaşık.' },
    ],
  };

  const OUTLOOK = {
    BTC: [
      '<b>Fed:</b> Artış fiyatlanmış durumda. ETF çıkışları sürerken şahin bir nokta grafiği 40.800 $ (yılın dibi) testini gündeme getirebilir.',
      '<b>Kritik seviye:</b> 55.106 $ (21 Kasım dibi). Üzerinde günlük kapanış, düşüş yapısını bozan ilk sinyal olur.',
      '<b>Mevsimsellik:</b> Son beş Aralık ayının dördü düşüşle kapandı.',
      '<b>Dönüş koşulları:</b> ETF akışlarının girişe dönmesi ve kuantum anlatısının zayıflaması. Henüz ikisi de yok.',
    ],
    ETH: [
      '<b>Göreceli zayıflık:</b> ETF çıkışları BTC’ye oranla daha sert. Risk iştahı döndüğünde tepki de sert olabilir.',
      '<b>Kritik bölge:</b> 1.240 $ civarı (52 haftalık dip ve haftalık S1). Altında kapanış yeni fiyat keşfi demek.',
      '<b>Beta:</b> Fed sürprizlerine BTC’den daha güçlü tepki verme eğiliminde.',
    ],
    SOL: [
      '<b>52 $ tabanı:</b> Üç yılın dibi ve test edilmiş bölge. Çift dip, kısa vadeli tepki için en net yapı olur.',
      '<b>Üst bant:</b> 65–67,5 $ (SMA20 ve yoğun salınım bölgesi). Geri alınmadan trend dönüşünden söz etmek erken.',
      '<b>Kuantum yol haritası:</b> Mart 2027 ana ağ hedefi orta vadede baskıyı hafifletebilir.',
    ],
    XRP: [
      '<b>0,64–0,65 $:</b> 52 haftalık dip ve haftalık S1 çakışması; yapının son savunma hattı.',
      '<b>Üst bant:</b> 0,89 $ (SMA20, Fib %23,6 ve dört dokunuşlu salınım). Bu bölge altında yükselişler satış baskısıyla karşılaşabilir.',
      '<b>Ayrışma potansiyeli:</b> Kuantum hazırlığında somut adım atılmış durumda; anlatı dönerse göreceli güç gösterebilir.',
    ],
    XAUT: [
      '<b>Fed ve dolar:</b> Kısa vadeli yönün ana belirleyicisi. “Son artış” mesajı rahatlama rallisi getirebilir.',
      '<b>TÜFE:</b> %3,8 altında bir okuma metaller için en net olumlu katalizör.',
      '<b>Yapısal destek:</b> Merkez bankası alımları sürüyor. 3.900 $ (eski destek) ilk büyük direnç.',
      '<b>Not:</b> XAUT ons altını izler; spot fiyata göre küçük prim veya iskonto oluşabilir.',
    ],
    XAG: [
      '<b>Yüksek duyarlılık:</b> Faize ve sanayi talebine bağlı; 30 günlük oynaklık altının yaklaşık iki katı.',
      '<b>43,8 $:</b> Paneldeki en güçlü çakışma bölgesi. Korunduğu sürece yapı yatay kalır.',
      '<b>Vadeli kontrat:</b> Fonlama ve likidite spot gümüşten farklı davranabilir.',
    ],
  };

  global.Content = { ASSETS, AS_OF, KEY_EVENT, CALENDAR, THEMES, NEWS, OUTLOOK };
})(globalThis);
