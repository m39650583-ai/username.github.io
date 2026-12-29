// اجرا: node server.js   (نیازمند Node 18 یا بالاتر، بدون نیاز به نصب پکیج)
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const CITY_ID = process.env.DIVAR_CITY_ID || '1'; // 1 = تهران
const UA = { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' };

async function getJson(url, opts = {}) {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(10000), ...opts });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

// همه قیمت‌ها به تومان
async function digikala(q) {
  const j = await getJson('https://api.digikala.com/v1/search/?q=' + encodeURIComponent(q));
  return (j.data?.products || []).map(p => ({
    source: 'digikala',
    title: p.title_fa,
    price: p.default_variant?.price?.selling_price ? Math.round(p.default_variant.price.selling_price / 10) : null,
    image: p.images?.main?.url?.[0],
    url: 'https://www.digikala.com' + (p.url?.uri || '/product/dkp-' + p.id + '/'),
  }));
}

async function torob(q) {
  // سه صفحه از ترب تا فروشگاه‌های بیشتری (مثل تکنولایف و فروشگاه‌های سخت‌افزار) بیاید
  const pages = await Promise.allSettled([0, 1, 2].map(pg =>
    getJson('https://api.torob.com/v4/base-product/search/?page=' + pg + '&sort=popularity&size=24&q=' + encodeURIComponent(q))));
  const results = pages.flatMap(p => (p.status === 'fulfilled' ? p.value.results || [] : []));
  if (!results.length && pages.every(p => p.status === 'rejected')) throw pages[0].reason;
  return results.map(p => ({
    source: 'torob',
    title: p.name1,
    price: p.price || null,
    image: p.image_url,
    url: p.web_client_absolute_url ? 'https://torob.com' + p.web_client_absolute_url : 'https://torob.com/search/?query=' + encodeURIComponent(q),
    shop: p.shop_text,
  }));
}

async function divar(q) {
  const body = {
    city_ids: [CITY_ID],
    search_data: { form_data: { data: { category: { str: { value: 'ROOT' } } } }, query: q },
  };
  const j = await getJson('https://api.divar.ir/v8/postlist/w/search', {
    method: 'POST',
    headers: { ...UA, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const rows = (j.list_widgets || j.widget_list || []).filter(w => w.data && w.data.token);
  return rows.map(w => {
    const d = w.data;
    const digits = String(d.middle_description_text || '')
      .replace(/[۰-۹]/g, c => '۰۱۲۳۴۵۶۷۸۹'.indexOf(c))
      .replace(/[٠-٩]/g, c => '٠١٢٣٤٥٦٧٨٩'.indexOf(c))
      .replace(/[^\d]/g, '');
    return {
      source: 'divar',
      title: d.title,
      price: digits ? Number(digits) : null,
      image: d.image_url || d.image || undefined,
      url: 'https://divar.ir/v/' + d.token,
      shop: d.bottom_description_text,
    };
  });
}

// شیپور: آدرس و ساختار پاسخ تقریبی است و ممکن است نیاز به اصلاح داشته باشد
async function sheypoor(q) {
  const j = await getJson('https://www.sheypoor.com/api/v10.0.0/listings?q=' + encodeURIComponent(q) + '&p=1', {
    headers: { ...UA, 'X-Requested-With': 'XMLHttpRequest', Referer: 'https://www.sheypoor.com/' },
  });
  const arr = j.listings || j.items || j.data?.listings || j.data?.items || (Array.isArray(j.data) ? j.data : []);
  const toNum = v => {
    const d = String(v ?? '')
      .replace(/[۰-۹]/g, c => '۰۱۲۳۴۵۶۷۸۹'.indexOf(c))
      .replace(/[^\d]/g, '');
    return d ? Number(d) : null;
  };
  return arr.map(a => ({
    source: 'sheypoor',
    title: a.title || a.name,
    price: toNum(a.price ?? a.priceString),
    image: a.thumbnail || a.image || a.images?.[0]?.url || a.images?.[0],
    url: a.url ? (a.url.startsWith('http') ? a.url : 'https://www.sheypoor.com' + a.url) : 'https://www.sheypoor.com/v/' + (a.id || a.listingID),
    shop: a.locationString || a.location,
  }));
}

// باسلام: آدرس از حافظه و تقریبی است و تست نشده؛ در صورت خطا باید اصلاح شود
async function basalam(q) {
  const j = await getJson('https://search.basalam.com/ai-engine/api/v2.0/product/search?from=0&rows=24&q=' + encodeURIComponent(q), {
    headers: { ...UA, Referer: 'https://basalam.com/' },
  });
  const arr = j.products || j.data?.products || j.items || [];
  return arr.map(p => ({
    source: 'basalam',
    title: p.name || p.title,
    price: p.price ? Math.round(Number(p.price) / 10) : null, // باسلام قیمت را به ریال می‌دهد
    image: p.photo?.MEDIUM || p.photo?.SMALL || p.photo?.url || p.photo,
    url: 'https://basalam.com/p/' + p.id,
    shop: p.vendor?.name,
  }));
}

// فروشگاه‌های وردپرسی (ووکامرس) مثل خیلی از فروشگاه‌های سخت‌افزار.
// برای اضافه کردن هر فروشگاه فقط یک خط به این لیست اضافه کن: { name: 'نام', domain: 'example.com' }
const WOO_SHOPS = [
  { name: 'اگزو گیم', domain: 'exo.ir' },
  { name: 'لیون کامپیوتر', domain: 'lioncomputer.com' },
  { name: 'pcccenter.com', domain: 'pcccenter.com' },
  { name: 'afterco.ir', domain: 'afterco.ir' },
];

async function woo(q) {
  const res = await Promise.allSettled(WOO_SHOPS.map(async sh => {
    const j = await getJson('https://' + sh.domain + '/wp-json/wc/store/v1/products?per_page=12&search=' + encodeURIComponent(q));
    return j.map(p => {
      const pr = p.prices || {};
      let price = pr.price ? Number(pr.price) / Math.pow(10, pr.currency_minor_unit || 0) : null;
      if (price && /IRR|ریال/.test(pr.currency_code + (pr.currency_symbol || ''))) price = Math.round(price / 10);
      return {
        source: 'woo',
        title: String(p.name || '').replace(/&#?\w+;/g, ' '),
        price: price || null,
        image: p.images?.[0]?.src,
        url: p.permalink,
        shop: sh.name,
      };
    });
  }));
  if (WOO_SHOPS.length && res.every(r => r.status === 'rejected')) throw res[0].reason;
  return res.flatMap(r => (r.status === 'fulfilled' ? r.value : []));
}

const SOURCES = { digikala, torob, divar, sheypoor, basalam, woo };

async function search(q) {
  const names = Object.keys(SOURCES);
  const res = await Promise.allSettled(names.map(n => SOURCES[n](q)));
  const items = [];
  const errors = {};
  res.forEach((r, i) => {
    if (r.status === 'fulfilled') items.push(...r.value);
    else errors[names[i]] = String(r.reason.message || r.reason);
  });
  return { items, errors };
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  if (u.pathname === '/api/search') {
    const q = (u.searchParams.get('q') || '').trim();
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (!q) return res.end(JSON.stringify({ items: [], errors: {} }));
    return res.end(JSON.stringify(await search(q)));
  }
  fs.readFile(path.join(__dirname, 'index.html'), (e, data) => {
    if (e) { res.statusCode = 404; return res.end('not found'); }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(data);
  });
}).listen(PORT, () => console.log('http://localhost:' + PORT));
