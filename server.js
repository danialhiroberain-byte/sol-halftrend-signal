'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 3005);
const SYMBOL = (process.env.SYMBOL || 'SOLUSDT').toUpperCase();
const INTERVAL = process.env.INTERVAL || '15m';
const AMPLITUDE = 2;
const CHANNEL_DEVIATION = 2;
const BINANCE_HOSTS = [
  'https://data-api.binance.vision',
  'https://api1.binance.com',
  'https://api2.binance.com',
  'https://api3.binance.com',
];
const DATA_DIR = path.join(__dirname, 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const HISTORY_FILE = path.join(DATA_DIR, 'signals.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

fs.mkdirSync(DATA_DIR, { recursive: true });

/* ---------- HalfTrend (port of everget's Pine v6 indicator) ---------- */
function calcHalfTrend(candles, amplitude = 2, channelDeviation = 2) {
  const n = candles.length;
  const high = candles.map(c => c.h);
  const low = candles.map(c => c.l);
  const close = candles.map(c => c.c);
  const out = {
    trend: new Array(n).fill(0),
    ht: new Array(n).fill(null),
    buy: new Array(n).fill(false),
    sell: new Array(n).fill(false),
    atrHigh: new Array(n).fill(null),
    atrLow: new Array(n).fill(null),
  };
  if (!n) return out;

  // True range + Wilder RMA (ta.atr(100))
  const atrLen = 100;
  const tr = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const pc = i > 0 ? close[i - 1] : close[i];
    tr[i] = i === 0 ? high[i] - low[i] : Math.max(high[i] - low[i], Math.abs(high[i] - pc), Math.abs(low[i] - pc));
  }
  const rma = new Array(n).fill(null);
  let seed = 0;
  for (let i = 0; i < n; i++) {
    if (i < atrLen) {
      seed += tr[i];
      if (i === atrLen - 1) rma[i] = seed / atrLen;
    } else {
      rma[i] = (tr[i] + (atrLen - 1) * rma[i - 1]) / atrLen;
    }
  }

  const sma = (arr, len, i) => {
    if (i < len - 1) return null;
    let s = 0;
    for (let k = i - len + 1; k <= i; k++) s += arr[k];
    return s / len;
  };
  const highestOffset = (i) => {
    let off = 0, best = high[i];
    for (let k = 1; k < amplitude && i - k >= 0; k++) {
      if (high[i - k] > best) { best = high[i - k]; off = k; }
    }
    return off;
  };
  const lowestOffset = (i) => {
    let off = 0, best = low[i];
    for (let k = 1; k < amplitude && i - k >= 0; k++) {
      if (low[i - k] < best) { best = low[i - k]; off = k; }
    }
    return off;
  };

  let trend = 0;
  let nextTrend = 0;
  let maxLowPrice = null;
  let minHighPrice = null;
  let up = 0;
  let down = 0;

  for (let i = 0; i < n; i++) {
    if (i === 0) {
      maxLowPrice = low[0];
      minHighPrice = high[0];
    }
    const prevTrend = i === 0 ? null : trend;
    const prevLow = i === 0 ? low[0] : low[i - 1];
    const prevHigh = i === 0 ? high[0] : high[i - 1];
    const prevUp = i === 0 ? null : up;
    const prevDown = i === 0 ? null : down;

    const atr2 = rma[i] === null ? null : rma[i] / 2;
    const dev = atr2 === null ? null : channelDeviation * atr2;
    const highPrice = high[i - highestOffset(i)];
    const lowPrice = low[i - lowestOffset(i)];
    const highma = sma(high, amplitude, i);
    const lowma = sma(low, amplitude, i);

    let arrowUp = null;
    let arrowDown = null;

    if (nextTrend === 1) {
      maxLowPrice = Math.max(lowPrice, maxLowPrice);
      if (highma !== null && highma < maxLowPrice && close[i] < prevLow) {
        trend = 1;
        nextTrend = 0;
        minHighPrice = highPrice;
      }
    } else {
      minHighPrice = Math.min(highPrice, minHighPrice);
      if (lowma !== null && lowma > minHighPrice && close[i] > prevHigh) {
        trend = 0;
        nextTrend = 1;
        maxLowPrice = lowPrice;
      }
    }

    if (trend === 0) {
      if (prevTrend !== null && prevTrend !== 0) {
        up = prevDown === null ? down : prevDown;
        arrowUp = atr2 === null ? null : up - atr2;
      } else {
        up = prevUp === null ? maxLowPrice : Math.max(maxLowPrice, prevUp);
      }
      out.atrHigh[i] = dev === null ? null : up + dev;
      out.atrLow[i] = dev === null ? null : up - dev;
    } else {
      if (prevTrend !== null && prevTrend !== 1) {
        down = prevUp === null ? up : prevUp;
        arrowDown = atr2 === null ? null : down + atr2;
      } else {
        down = prevDown === null ? minHighPrice : Math.min(minHighPrice, prevDown);
      }
      out.atrHigh[i] = dev === null ? null : down + dev;
      out.atrLow[i] = dev === null ? null : down - dev;
    }

    out.trend[i] = trend;
    out.ht[i] = trend === 0 ? up : down;
    out.buy[i] = arrowUp !== null && trend === 0 && prevTrend === 1;
    out.sell[i] = arrowDown !== null && trend === 1 && prevTrend === 0;
  }
  return out;
}

/* ---------- storage & state ---------- */
function loadJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function saveJSON(file, obj) {
  try { fs.writeFileSync(file, JSON.stringify(obj, null, 2)); } catch (e) { console.error('save failed:', e.message); }
}

const config = loadJSON(CONFIG_FILE, {});
if (!config.webhookSecret) {
  config.webhookSecret = crypto.randomBytes(16).toString('hex');
  saveJSON(CONFIG_FILE, config);
}
const WEBHOOK_SECRET = process.env.TV_WEBHOOK_SECRET || config.webhookSecret;
if (process.env.TV_WEBHOOK_SECRET && config.webhookSecret !== WEBHOOK_SECRET) {
  config.webhookSecret = WEBHOOK_SECRET;
  saveJSON(CONFIG_FILE, config);
}

const smsEnabled = Boolean(process.env.SMS_WEBHOOK_URL && process.env.SMS_TO);

const state = {
  symbol: SYMBOL,
  interval: INTERVAL,
  amplitude: AMPLITUDE,
  channelDeviation: CHANNEL_DEVIATION,
  price: null,
  changePct: null,
  trend: null,
  trendText: null,
  htValue: null,
  lastClosedAt: null,
  lastSignal: null,
  signals: loadJSON(HISTORY_FILE, []).slice(0, 80),
  updatedAt: null,
  dataError: null,
  series: [],
  smsEnabled,
  smsText: smsEnabled ? 'پیامک فعال است' : 'پیامک: فعلاً خاموش',
};
let processedCloseTime = null;
let baselineDone = false;
let polling = false;

/* ---------- SSE ---------- */
const sseClients = new Set();

function publicState() {
  return { ...state, webhookPath: '/api/webhook/tv', webhookSecret: WEBHOOK_SECRET };
}
function sseSend(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
function broadcast(event, data) {
  for (const res of sseClients) {
    try { sseSend(res, event, data); } catch { sseClients.delete(res); }
  }
}

/* ---------- SMS hook (off until configured) ---------- */
async function sendSms(sig) {
  if (!smsEnabled) return;
  const text = `${sig.action === 'buy' ? 'BUY' : 'SELL'} ${sig.symbol} @ ${sig.price} (HalfTrend ${sig.source})`;
  try {
    await fetch(process.env.SMS_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ to: process.env.SMS_TO, text }),
    });
  } catch (e) {
    console.error('sms failed:', e.message);
  }
}

/* ---------- signals ---------- */
function addSignal(input) {
  const sig = {
    id: crypto.randomUUID(),
    action: input.action === 'sell' ? 'sell' : 'buy',
    price: input.price != null && Number.isFinite(Number(input.price)) ? Number(input.price) : state.price,
    time: input.time || new Date().toISOString(),
    symbol: String(input.symbol || state.symbol).toUpperCase(),
    source: input.source || 'محاسبه داخلی (HalfTrend)',
    message: input.message || '',
    test: Boolean(input.test),
  };
  state.lastSignal = sig;
  state.signals.unshift(sig);
  state.signals = state.signals.slice(0, 80);
  saveJSON(HISTORY_FILE, state.signals);
  broadcast('signal', sig);
  broadcast('state', publicState());
  sendSms(sig);
  console.log(`[signal] ${sig.action.toUpperCase()} ${sig.symbol} @ ${sig.price} (${sig.source})`);
  return sig;
}

/* ---------- Binance data + poll ---------- */
async function fetchKlines() {
  const q = `/api/v3/klines?symbol=${encodeURIComponent(SYMBOL)}&interval=${encodeURIComponent(INTERVAL)}&limit=500`;
  let lastErr;
  for (const host of BINANCE_HOSTS) {
    try {
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 8000);
      const r = await fetch(host + q, { signal: ctrl.signal, headers: { 'user-agent': 'sol-halftrend/1.0' } });
      clearTimeout(to);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const raw = await r.json();
      if (!Array.isArray(raw) || raw.length < 120) throw new Error('not enough candles');
      return raw.map(k => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], closeTime: k[6] }));
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('no data');
}

async function poll() {
  if (polling) return;
  polling = true;
  try {
    const all = await fetchKlines();
    const closed = all.slice(0, -1); // drop the candle that is still forming
    const live = all[all.length - 1];
    const calc = calcHalfTrend(closed, AMPLITUDE, CHANNEL_DEVIATION);
    const li = closed.length - 1;
    const lastC = closed[li];

    state.price = live ? live.c : lastC.c;
    state.changePct = closed.length > 1 ? ((lastC.c - closed[closed.length - 2].c) / closed[closed.length - 2].c) * 100 : null;
    state.trend = calc.trend[li];
    state.trendText = state.trend === 0 ? 'صعودی' : 'نزولی';
    state.htValue = calc.ht[li];
    state.lastClosedAt = new Date(lastC.closeTime || lastC.t + 900000).toISOString();
    state.updatedAt = new Date().toISOString();
    state.dataError = null;

    const start = Math.max(0, closed.length - 120);
    state.series = closed.slice(start).map((c, i) => {
      const idx = start + i;
      return {
        t: c.t, o: c.o, h: c.h, l: c.l, c: c.c,
        ht: calc.ht[idx],
        trend: calc.trend[idx],
        buy: calc.buy[idx],
        sell: calc.sell[idx],
      };
    });

    if (!baselineDone) {
      baselineDone = true;
      processedCloseTime = lastC.t;
    } else if (lastC.t > processedCloseTime) {
      processedCloseTime = lastC.t;
      if (calc.buy[li] || calc.sell[li]) {
        addSignal({
          action: calc.buy[li] ? 'buy' : 'sell',
          price: lastC.c,
          time: new Date(lastC.closeTime || lastC.t + 900000).toISOString(),
          symbol: SYMBOL,
          source: 'محاسبه داخلی (HalfTrend)',
        });
      }
    }
    broadcast('state', publicState());
  } catch (e) {
    state.dataError = e.message || 'خطا در دریافت داده';
    state.updatedAt = new Date().toISOString();
    console.error('[poll]', state.dataError);
    broadcast('state', publicState());
  } finally {
    polling = false;
  }
}

/* ---------- webhook parsing ---------- */
function detectAction(body, rawText) {
  const candidates = [];
  if (body && typeof body === 'object') {
    for (const key of ['action', 'signal', 'side', 'order_action', 'orderAction', 'direction', 'type', 'title', 'message', 'text']) {
      if (body[key] != null) candidates.push(String(body[key]));
    }
  }
  candidates.push(String(rawText || ''));
  for (const c of candidates) {
    const s = c.toLowerCase();
    if (/(^|[^a-z])(sell|short|فروش)([^a-z]|$)/.test(s)) return 'sell';
    if (/(^|[^a-z])(buy|long|خرید)([^a-z]|$)/.test(s)) return 'buy';
  }
  return null;
}

function readBody(req, limit = 100000) {
  return new Promise((resolve, reject) => {
    let data = '';
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) { reject(new Error('too large')); req.destroy(); return; }
      data += chunk;
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

/* ---------- HTTP ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  if (p === '/api/state' && req.method === 'GET') return json(res, 200, publicState());

  if (p === '/api/events' && req.method === 'GET') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    sseSend(res, 'state', publicState());
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  if (p === '/api/webhook/tv' && req.method === 'POST') {
    let raw = '';
    try { raw = await readBody(req); } catch { return json(res, 413, { ok: false, error: 'body too large' }); }
    let body = null;
    try { body = JSON.parse(raw); } catch { body = null; }
    const obj = body && typeof body === 'object' ? body : {};
    const secret = obj.secret || obj.token || obj.password || req.headers['x-webhook-secret'] || url.searchParams.get('secret') || '';
    if (String(secret) !== WEBHOOK_SECRET) {
      return json(res, 401, { ok: false, error: 'invalid secret' });
    }
    const action = detectAction(body, raw);
    if (!action) {
      return json(res, 400, { ok: false, error: 'action not found; send "action":"buy" or "action":"sell"' });
    }
    const ticker = String(obj.ticker || obj.symbol || '').trim();
    const rawPrice = obj.price ?? obj.close ?? obj.close_price;
    const price = rawPrice != null && Number.isFinite(Number(rawPrice)) ? Number(rawPrice) : state.price;
    const rawTime = obj.time || obj.timenow;
    let time;
    if (rawTime) {
      const d = new Date(rawTime);
      time = Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
    } else {
      time = new Date().toISOString();
    }
    const sig = addSignal({
      action,
      price,
      time,
      symbol: ticker || state.symbol,
      source: 'TradingView',
      message: obj.message || (typeof body === 'string' ? body : ''),
    });
    return json(res, 200, { ok: true, signal: sig });
  }

  if (p === '/api/test-signal' && req.method === 'POST') {
    let raw = '';
    try { raw = await readBody(req); } catch { return json(res, 413, { ok: false, error: 'body too large' }); }
    let body = {};
    try { body = JSON.parse(raw) || {}; } catch { body = {}; }
    const secret = body.secret || req.headers['x-webhook-secret'] || url.searchParams.get('secret') || '';
    if (String(secret) !== WEBHOOK_SECRET) return json(res, 401, { ok: false, error: 'invalid secret' });
    const action = body.action === 'sell' ? 'sell' : 'buy';
    const base = state.price || 61.5;
    const price = Number((base * (1 + (action === 'buy' ? 0.0021 : -0.0018))).toFixed(3));
    const sig = addSignal({
      action,
      price,
      time: new Date().toISOString(),
      symbol: state.symbol,
      source: 'سیگنال آزمایشی',
      message: 'تست اعلان بالای صفحه و نوتیفیکیشن مرورگر',
      test: true,
    });
    return json(res, 200, { ok: true, signal: sig });
  }

  // static files
  if (req.method === 'GET' || req.method === 'HEAD') {
    const rel = p === '/' ? '/index.html' : decodeURIComponent(p);
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); res.end('forbidden'); return; }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('not found');
        return;
      }
      res.writeHead(200, {
        'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'cache-control': 'no-cache',
      });
      res.end(data);
    });
    return;
  }

  res.writeHead(405);
  res.end('method not allowed');
});

function start() {
  const hb = setInterval(() => {
    for (const res of sseClients) {
      try { res.write(': ping\n\n'); } catch { sseClients.delete(res); }
    }
  }, 20000);
  hb.unref();

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`HalfTrend signal app: http://localhost:${PORT}  (${SYMBOL} ${INTERVAL})`);
    console.log(`Webhook: POST /api/webhook/tv  secret=${WEBHOOK_SECRET}`);
    poll();
    setInterval(poll, 15000);
  });
}

if (require.main === module) start();

module.exports = { calcHalfTrend, server };
