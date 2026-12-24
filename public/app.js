'use strict';

const $ = (id) => document.getElementById(id);
const S = {
  data: null,
  secret: '',
  audio: null,
  shown: new Set(),
  bannerTimer: null,
};

const TZ = 'Asia/Tehran';
const nf2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function fmtPrice(v) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  return nf2.format(Number(v));
}
function fmtTime(iso, withDate = false) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const opt = { timeZone: TZ, hour: '2-digit', minute: '2-digit' };
  if (withDate) { opt.month = '2-digit'; opt.day = '2-digit'; }
  try { return new Intl.DateTimeFormat('fa-IR', opt).format(d); } catch { return d.toISOString().slice(11, 16); }
}
function fmtTimeShort(ms) {
  try { return new Intl.DateTimeFormat('fa-IR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(ms)); } catch { return ''; }
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function tickClock() {
  const el = $('clock');
  if (el) {
    try { el.textContent = new Intl.DateTimeFormat('fa-IR', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date()); }
    catch { el.textContent = new Date().toTimeString().slice(0, 8); }
  }
}

function setConn(kind, text) {
  const chip = $('conn');
  chip.classList.remove('live', 'warn');
  if (kind) chip.classList.add(kind);
  $('connText').textContent = text;
}

/* ---------- state rendering ---------- */
function applyState(s) {
  S.data = s;
  S.secret = s.webhookSecret || S.secret || '';

  $('price').textContent = fmtPrice(s.price);
  const ch = $('change');
  if (s.changePct == null) {
    ch.textContent = '—';
    ch.className = 'change mono';
  } else {
    const up = s.changePct >= 0;
    ch.textContent = (up ? '+' : '') + s.changePct.toFixed(2) + '٪';
    ch.className = 'change mono ' + (up ? 'up' : 'down');
  }

  const tr = $('trend');
  if (s.trend == null) {
    tr.textContent = '—';
    tr.className = 'trend';
  } else {
    const up = s.trend === 0;
    tr.textContent = up ? '↑ صعودی' : '↓ نزولی';
    tr.className = 'trend ' + (up ? 'up' : 'down');
  }
  $('htval').textContent = fmtPrice(s.htValue);
  $('lastCandle').textContent = s.lastClosedAt ? fmtTime(s.lastClosedAt, true) : '—';
  $('updated').textContent = s.updatedAt ? fmtTime(s.updatedAt, true) : '—';

  if (s.dataError) setConn('warn', 'خطای داده — تلاش مجدد');
  else if (s.updatedAt) setConn('live', 'داده زنده');

  renderLastSignal(s.lastSignal);
  renderHistory(s.signals || []);
  renderSetup(s);
  renderSms(s);
  renderNotifyStatus();
  try { drawChart(s.series || []); } catch (e) { console.error('chart:', e); }
}

function renderLastSignal(sig) {
  const box = $('lastSignal');
  if (!sig) {
    box.className = 'last-signal empty';
    box.textContent = 'هنوز سیگنالی ثبت نشده است';
    return;
  }
  const buy = sig.action === 'buy';
  box.className = 'last-signal';
  box.innerHTML = `
    <div class="ls-main">
      <div class="ls-action ${buy ? 'buy' : 'sell'}">
        <strong>${buy ? 'خرید' : 'فروش'}</strong>
        <span>${esc(sig.symbol)}${sig.test ? '<span class="ls-tag">تست</span>' : ''}</span>
      </div>
      <div class="ls-meta">
        <span>قیمت: <b class="mono">${fmtPrice(sig.price)}</b> USDT</span>
        <span>زمان: <b class="mono">${esc(fmtTime(sig.time, true))}</b></span>
        <span>منبع: <b>${esc(sig.source)}</b></span>
      </div>
    </div>`;
}

function renderHistory(list) {
  const box = $('history');
  if (!list.length) {
    box.className = 'history empty';
    box.textContent = 'هنوز سیگنالی نیست';
    return;
  }
  box.className = 'history';
  box.innerHTML = list.slice(0, 40).map(sig => {
    const buy = sig.action === 'buy';
    return `<div class="hrow">
      <span class="htime mono">${esc(fmtTime(sig.time, true))}</span>
      <span class="sig-badge ${buy ? 'buy' : 'sell'}">${buy ? 'خرید' : 'فروش'}</span>
      <span class="hprice mono">${fmtPrice(sig.price)}</span>
      <span class="hsrc">${esc(sig.source)}${sig.test ? ' · تست' : ''}</span>
    </div>`;
  }).join('');
}

function renderSetup(s) {
  const base = location.origin;
  $('hookUrl').textContent = base + '/api/webhook/tv';
  $('hookSecret').textContent = s.webhookSecret || '';
  const secret = s.webhookSecret || '';
  $('hookMsgBuy').textContent = `{"secret":"${secret}","action":"buy","ticker":"{{ticker}}","price":{{close}},"time":"{{timenow}}"}`;
  $('hookMsgSell').textContent = `{"secret":"${secret}","action":"sell","ticker":"{{ticker}}","price":{{close}},"time":"{{timenow}}"}`;
}

function renderSms(s) {
  const badge = $('smsBadge');
  const text = $('smsText');
  if (s.smsEnabled) {
    badge.className = 'badge on';
    badge.textContent = 'پیامک فعال';
    text.textContent = 'هنگام سیگنال جدید پیامک ارسال می‌شود.';
  } else {
    badge.className = 'badge off';
    badge.textContent = 'پیامک';
    text.textContent = 'فعلاً خاموش است. بعداً با اتصال سرویس پیامک فعال می‌شود.';
  }
}

/* ---------- notifications ---------- */
function notifPermission() {
  if (!('Notification' in window)) return 'unsupported';
  return Notification.permission;
}
function renderNotifyStatus() {
  const el = $('notifyStatus');
  const p = notifPermission();
  el.className = 'status-line';
  if (p === 'granted') { el.textContent = 'وضعیت نوتیفیکیشن: فعال است ✓'; el.classList.add('ok'); }
  else if (p === 'denied') { el.textContent = 'وضعیت نوتیفیکیشن: مسدود است — از تنظیمات مرورگر برای این سایت اجازه بده'; el.classList.add('bad'); }
  else if (p === 'unsupported') { el.textContent = 'وضعیت نوتیفیکیشن: این مرورگر پشتیبانی نمی‌کند'; el.classList.add('warn'); }
  else { el.textContent = 'وضعیت نوتیفیکیشن: فعال نشده'; }
}
async function enableNotify() {
  unlockAudio();
  if (!('Notification' in window)) { renderNotifyStatus(); return; }
  if (window.self !== window.top) {
    const el = $('notifyStatus');
    el.className = 'status-line warn';
    el.textContent = 'در پنل پیش‌نمایش ممکن است اعلان مسدود باشد؛ صفحه را در تب جداگانه باز کن';
  }
  try {
    await Notification.requestPermission();
  } catch (e) {
    const el = $('notifyStatus');
    el.className = 'status-line bad';
    el.textContent = 'اجازهٔ نوتیفیکیشن در این محیط مسدود است؛ صفحه را در تب جداگانه باز کن';
    return;
  }
  renderNotifyStatus();
}
function notifyDesktop(sig) {
  if (notifPermission() !== 'granted') return;
  const buy = sig.action === 'buy';
  try {
    const n = new Notification(`سیگنال ${buy ? 'خرید' : 'فروش'} ${sig.symbol}`, {
      body: `قیمت: ${fmtPrice(sig.price)} USDT\n${sig.source}`,
      tag: 'halftrend-' + sig.id,
      lang: 'fa',
      dir: 'rtl',
    });
    n.onclick = () => { window.focus(); n.close(); };
  } catch (e) { /* iframe/permission edge */ }
}

/* ---------- sound ---------- */
function unlockAudio() {
  if (!S.audio) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) S.audio = new AC();
    } catch (e) { S.audio = null; }
  }
  if (S.audio && S.audio.state === 'suspended') S.audio.resume().catch(() => {});
}
function beep(action) {
  const ac = S.audio;
  if (!ac) return;
  const now = ac.currentTime;
  const notes = action === 'buy' ? [660, 880] : [520, 360];
  notes.forEach((f, i) => {
    const o = ac.createOscillator();
    const g = ac.createGain();
    o.type = 'triangle';
    o.frequency.value = f;
    const t = now + i * 0.17;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.2, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
    o.connect(g);
    g.connect(ac.destination);
    o.start(t);
    o.stop(t + 0.32);
  });
}

/* ---------- banner ---------- */
function showBanner(sig) {
  const b = $('banner');
  const buy = sig.action === 'buy';
  b.className = 'banner ' + sig.action;
  $('bannerIcon').textContent = buy ? '↑' : '↓';
  $('bannerTitle').textContent = sig.test
    ? `سیگنال آزمایشی ${buy ? 'خرید' : 'فروش'}`
    : `سیگنال ${buy ? 'خرید' : 'فروش'} ${sig.symbol}`;
  $('bannerSub').textContent = `قیمت: ${fmtPrice(sig.price)} USDT · ${sig.source}`;
  $('bannerTime').textContent = fmtTime(sig.time);
  // restart entrance transition
  b.classList.remove('show');
  void b.offsetWidth;
  b.classList.add('show');
  clearTimeout(S.bannerTimer);
  S.bannerTimer = setTimeout(hideBanner, 45000);
}
function hideBanner() {
  $('banner').classList.remove('show');
  clearTimeout(S.bannerTimer);
}

function onSignal(sig) {
  if (!sig || !sig.id) return;
  if (S.shown.has(sig.id)) return;
  S.shown.add(sig.id);
  if (S.shown.size > 200) S.shown.clear();
  showBanner(sig);
  unlockAudio();
  beep(sig.action);
  notifyDesktop(sig);
}

/* ---------- chart ---------- */
function drawChart(series) {
  const cv = $('chart');
  if (!cv) return;
  const box = cv.parentElement;
  const W = Math.max(200, box.clientWidth);
  const H = Math.max(160, box.clientHeight);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  cv.width = Math.round(W * dpr);
  cv.height = Math.round(H * dpr);
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);

  if (!series || !series.length) {
    g.fillStyle = 'rgba(132,146,171,.8)';
    g.font = '12px Vazirmatn, Tahoma, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('در انتظار دادهٔ بازار…', W / 2, H / 2);
    return;
  }

  const padL = 10, padR = 62, padT = 18, padB = 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  let lo = Infinity, hi = -Infinity;
  for (const c of series) {
    lo = Math.min(lo, c.l);
    hi = Math.max(hi, c.h);
    if (c.ht != null) { lo = Math.min(lo, c.ht); hi = Math.max(hi, c.ht); }
  }
  const span = hi - lo || Math.abs(hi) * 0.01 || 1;
  lo -= span * 0.07;
  hi += span * 0.07;
  const y = (v) => padT + ((hi - v) / (hi - lo)) * plotH;
  const n = series.length;
  const slot = plotW / n;
  const x = (i) => padL + slot * (i + 0.5);

  // grid + price labels
  g.font = '10.5px ui-monospace, Menlo, Consolas, monospace';
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  for (let k = 0; k <= 4; k++) {
    const v = lo + ((hi - lo) * k) / 4;
    const yy = y(v);
    g.strokeStyle = 'rgba(255,255,255,.055)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(padL, yy);
    g.lineTo(W - padR + 4, yy);
    g.stroke();
    g.fillStyle = 'rgba(160,175,200,.6)';
    g.fillText(v.toFixed(2), W - padR + 8, yy);
  }

  // candles
  const cw = Math.max(1.4, slot * 0.58);
  series.forEach((c, i) => {
    const up = c.c >= c.o;
    const col = up ? 'rgba(46,230,168,.9)' : 'rgba(255,84,112,.9)';
    const xx = x(i);
    g.strokeStyle = col;
    g.fillStyle = col;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(xx, y(c.h));
    g.lineTo(xx, y(c.l));
    g.stroke();
    const yo = y(c.o), yc = y(c.c);
    const top = Math.min(yo, yc);
    const hgt = Math.max(1, Math.abs(yc - yo));
    g.fillRect(xx - cw / 2, top, cw, hgt);
  });

  // HalfTrend line, colored by trend
  g.lineWidth = 2;
  g.lineJoin = 'round';
  let prev = null;
  for (let i = 0; i < n; i++) {
    const v = series[i].ht;
    if (v == null) { prev = null; continue; }
    const pt = { x: x(i), y: y(v), col: series[i].trend === 0 ? '#2ee6a8' : '#ff5470' };
    if (prev) {
      g.strokeStyle = pt.col;
      g.beginPath();
      g.moveTo(prev.x, prev.y);
      g.lineTo(pt.x, pt.y);
      g.stroke();
    }
    prev = pt;
  }

  // buy / sell markers
  series.forEach((c, i) => {
    if (!c.buy && !c.sell) return;
    const xx = x(i);
    const buy = c.buy;
    const col = buy ? '#2ee6a8' : '#ff5470';
    let yy = buy ? y(c.l) + 14 : y(c.h) - 14;
    yy = Math.max(padT + 8, Math.min(H - padB - 8, yy));
    g.fillStyle = col;
    g.shadowColor = col;
    g.shadowBlur = 10;
    g.beginPath();
    if (buy) {
      g.moveTo(xx, yy + 7);
      g.lineTo(xx - 5, yy + 15);
      g.lineTo(xx + 5, yy + 15);
    } else {
      g.moveTo(xx, yy - 7);
      g.lineTo(xx - 5, yy - 15);
      g.lineTo(xx + 5, yy - 15);
    }
    g.closePath();
    g.fill();
    g.shadowBlur = 0;
  });

  // last price line + tag
  const last = series[n - 1];
  const ly = y(last.c);
  g.setLineDash([4, 4]);
  g.strokeStyle = 'rgba(255,181,71,.55)';
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(padL, ly);
  g.lineTo(W - padR + 4, ly);
  g.stroke();
  g.setLineDash([]);
  g.fillStyle = '#ffb547';
  g.fillRect(W - padR + 6, ly - 9, 54, 18);
  g.fillStyle = '#0a0d14';
  g.font = 'bold 10px ui-monospace, Menlo, Consolas, monospace';
  g.textAlign = 'left';
  g.fillText(last.c.toFixed(2), W - padR + 10, ly + 0.5);

  // time labels
  g.fillStyle = 'rgba(160,175,200,.6)';
  g.font = '10px ui-monospace, Menlo, Consolas, monospace';
  g.textAlign = 'left';
  g.fillText(fmtTimeShort(series[0].t), padL, H - 9);
  g.textAlign = 'right';
  g.fillText(fmtTimeShort(last.t), W - padR, H - 9);
}

/* ---------- actions ---------- */
async function sendTest(action) {
  unlockAudio();
  try {
    const r = await fetch('/api/test-signal', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ secret: S.secret, action }),
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
  } catch (e) {
    console.error('test signal failed:', e.message);
  }
}

async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch {}
    ta.remove();
  }
  const old = btn.textContent;
  btn.textContent = 'کپی شد';
  setTimeout(() => { btn.textContent = old; }, 1200);
}

function bindUI() {
  $('bannerClose').addEventListener('click', hideBanner);
  $('btnNotify').addEventListener('click', enableNotify);
  $('btnTestBuy').addEventListener('click', () => sendTest('buy'));
  $('btnTestSell').addEventListener('click', () => sendTest('sell'));
  document.querySelectorAll('[data-copy]').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = $(btn.dataset.copy);
      if (target) copyText(target.textContent, btn);
    });
  });
  window.addEventListener('pointerdown', unlockAudio, { once: true });
  document.addEventListener('keydown', unlockAudio, { once: true });
  let rz = null;
  window.addEventListener('resize', () => {
    clearTimeout(rz);
    rz = setTimeout(() => { if (S.data) { try { drawChart(S.data.series || []); } catch {} } }, 120);
  });
}

function connectSSE() {
  let es;
  try {
    es = new EventSource('/api/events');
  } catch {
    setConn('warn', 'پشتیبانی نمی‌شود');
    return;
  }
  es.addEventListener('state', ev => {
    try { applyState(JSON.parse(ev.data)); } catch (e) { console.error(e); }
  });
  es.addEventListener('signal', ev => {
    try { onSignal(JSON.parse(ev.data)); } catch (e) { console.error(e); }
  });
  es.onopen = () => setConn('live', 'داده زنده');
  es.onerror = () => setConn('warn', 'اتصال قطع شد — تلاش مجدد');
}

async function boot() {
  bindUI();
  tickClock();
  setInterval(tickClock, 1000);
  try {
    const r = await fetch('/api/state');
    applyState(await r.json());
  } catch (e) {
    setConn('warn', 'سرور در دسترس نیست');
  }
  connectSSE();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
