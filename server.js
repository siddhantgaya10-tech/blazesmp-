'use strict';
/* BLAZE SMP store. Prices are in INR and live server-side in prices.json (the browser never decides a price).
   Orders are written to the shared database; the BlazeCore plugin delivers rows with status='paid' to the player. */
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const mysql = require('mysql2/promise');
const crypto = require('crypto');
const prices = require('./prices.json');

const env = process.env;
const PORT = +env.PORT || 3000;
const MIN_SUBS = +env.YOUTUBER_MIN_SUBSCRIBERS || 100000;
const RZP = env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET ? { id: env.RAZORPAY_KEY_ID, secret: env.RAZORPAY_KEY_SECRET } : null;
if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 10) { console.error('Set a long ADMIN_PASSWORD in .env'); process.exit(1); }
const pool = mysql.createPool({ host: env.DB_HOST || 'localhost', port: +env.DB_PORT || 3306, user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME,
  connectionLimit: env.VERCEL ? 2 : 5, maxIdle: env.VERCEL ? 1 : 5, idleTimeout: 10000, enableKeepAlive: true, ssl: env.DB_SSL === 'true' ? { minVersion: 'TLSv1.2', rejectUnauthorized: true } : undefined });

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = n => '₹' + Number(n).toLocaleString('en-IN');
const NAME = /^[A-Za-z0-9_]{3,16}$/;
const uid = () => crypto.randomUUID();
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

const q = sql => pool.query(sql).catch(e => console.warn('table check skipped (' + e.code + '): run schema.sql as the DB admin'));
async function init() {
  await q('CREATE TABLE IF NOT EXISTS store_orders (id VARCHAR(36) PRIMARY KEY, username VARCHAR(32), kind VARCHAR(8), item VARCHAR(32), amount BIGINT, duration_days INT, price_inr INT, status VARCHAR(20), created BIGINT, delivered INT, delivered_at BIGINT, payment_ref VARCHAR(64))');
  await q('CREATE TABLE IF NOT EXISTS server_status (id INT PRIMARY KEY, updated BIGINT, data MEDIUMTEXT)');
  await q('CREATE TABLE IF NOT EXISTS admin_commands (id VARCHAR(36) PRIMARY KEY, created BIGINT, actor VARCHAR(40), action VARCHAR(20), args TEXT, status VARCHAR(12), result VARCHAR(255))');
  await q('CREATE TABLE IF NOT EXISTS chat_log (ts BIGINT, name VARCHAR(32), msg VARCHAR(256))');
  await q('CREATE TABLE IF NOT EXISTS yt_applications (id VARCHAR(36) PRIMARY KEY, username VARCHAR(32), channel_name VARCHAR(100), channel_url VARCHAR(200), subscribers INT, email VARCHAR(120), discord VARCHAR(60), videos TEXT, about TEXT, status VARCHAR(16), created BIGINT, reviewed_by VARCHAR(40))');
}

const app = express();
app.set('trust proxy', 1);
const ready = init();            // table check runs once per cold start
app.use((req, res, next) => ready.then(() => next(), next));
app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'", 'https://checkout.razorpay.com'], frameSrc: ['https://api.razorpay.com', 'https://checkout.razorpay.com'], connectSrc: ["'self'", 'https://api.razorpay.com', 'https://lumberjack.razorpay.com'], imgSrc: ["'self'", 'data:', 'https://*.razorpay.com'], styleSrc: ["'self'", "'unsafe-inline'"] } } }));

// Razorpay webhook needs the raw body, so it is registered before express.json()
app.post('/webhooks/razorpay', express.raw({ type: '*/*', limit: '200kb' }), async (req, res) => {
  const secret = env.RAZORPAY_WEBHOOK_SECRET; if (!secret) return res.sendStatus(404);
  const sig = crypto.createHmac('sha256', secret).update(req.body).digest('hex');
  if (!safeEq(sig, req.get('X-Razorpay-Signature') || '')) return res.sendStatus(400);
  try {
    const ev = JSON.parse(req.body.toString());
    if (ev.event === 'payment.captured' || ev.event === 'order.paid') {
      const orderId = ev.payload?.payment?.entity?.order_id || ev.payload?.order?.entity?.id;
      if (orderId) await pool.query("UPDATE store_orders SET status='paid' WHERE payment_ref=? AND status='created'", [orderId]);
    }
  } catch (e) { console.error('webhook', e.message); }
  res.sendStatus(200);
});
app.use(express.json({ limit: '20kb' }));
app.use(express.static('public', { maxAge: '1h' }));
app.use('/api', rateLimit({ windowMs: 10 * 60 * 1000, limit: 40, standardHeaders: true, legacyHeaders: false }));

const page = (title, body, script) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} - BLAZE SMP</title><link rel="stylesheet" href="/style.css"></head><body>
<header><a class="logo" href="/">🔥 <b>BLAZE</b> SMP <span>STORE</span></a><nav><a href="/">Store</a><a href="/youtuber">YouTuber Rank</a><a href="/dashboard">Dashboard</a></nav></header>
<main>${body}</main><footer>Prices are in Indian Rupees (INR) and include applicable taxes. Coins and ranks are digital items for the BLAZE SMP Minecraft server and are non-refundable once delivered. Not an official Minecraft product and not affiliated with Mojang or Microsoft. Staff ranks and OWNER are never for sale.</footer>${script ? `<script src="${script}"></script>` : ''}</body></html>`;

app.get('/', (req, res) => {
  const coins = prices.coins.map(c => `<div class="card"><h3>${c.coins.toLocaleString('en-IN')} Coins</h3><p class="price">${inr(c.price)}</p><button data-kind="coins" data-item="${esc(c.id)}" data-label="${c.coins.toLocaleString('en-IN')} coins">Buy</button></div>`).join('');
  const ranks = prices.ranks.map(r => `<div class="card rank" style="--c:${esc(r.color)}"><h3>${esc(r.name)}</h3><p class="price">${inr(r.price)} <small>one-time</small></p><ul>${r.perks.map(p => `<li>${esc(p)}</li>`).join('')}</ul><button data-kind="rank" data-item="${esc(r.id)}" data-label="${esc(r.name)} rank">Buy</button></div>`).join('');
  res.send(page('Store', `<section class="hero"><h1>BLAZE SMP Store</h1><p>Support the server and get coins and ranks instantly. All prices in <b>₹ INR</b>.</p></section>
  <section class="box"><label for="mc">Your Minecraft username <small>(join the server once first)</small></label><input id="mc" maxlength="16" placeholder="Steve" autocomplete="off"></section>
  <h2>Coins</h2><div class="grid">${coins}</div><h2>Ranks</h2><div class="grid">${ranks}</div>
  <p class="note">YouTuber rank is not for sale: creators with ${MIN_SUBS.toLocaleString('en-IN')}+ subscribers can <a href="/youtuber">apply here</a>.</p>
  <div id="modal" class="modal" hidden><div class="panel" id="panel"></div></div>`, '/app.js'));
});

// ---- orders
app.post('/api/order', async (req, res) => {
  try {
    const { username, kind, item } = req.body || {};
    if (!NAME.test(username || '')) return res.status(400).json({ error: 'Enter a valid Minecraft username (3-16 letters, numbers, _).' });
    let price, amount = 0, days = 0, code;
    if (kind === 'coins') { const c = prices.coins.find(x => x.id === item); if (!c) return res.status(400).json({ error: 'Unknown pack.' }); price = c.price; amount = c.coins; code = c.id; }
    else if (kind === 'rank') { const r = prices.ranks.find(x => x.id === item); if (!r) return res.status(400).json({ error: 'That rank is not available.' }); price = r.price; code = r.id; }
    else return res.status(400).json({ error: 'Invalid request.' });
    const [p] = await pool.query('SELECT name FROM players WHERE LOWER(name)=LOWER(?) LIMIT 1', [username]);
    if (!p.length) return res.status(400).json({ error: 'We could not find that player. Join the server once and try again.' });
    const id = uid(); const name = p[0].name; let ref = null;
    if (RZP) {
      const r = await fetch('https://api.razorpay.com/v1/orders', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(RZP.id + ':' + RZP.secret).toString('base64') }, body: JSON.stringify({ amount: price * 100, currency: 'INR', receipt: id.slice(0, 36) }) });
      if (!r.ok) throw new Error('Razorpay order failed ' + r.status); ref = (await r.json()).id;
    }
    await pool.query("INSERT INTO store_orders (id, username, kind, item, amount, duration_days, price_inr, status, created, delivered, payment_ref) VALUES (?,?,?,?,?,?,?,?,?,0,?)", [id, name, kind, kind === 'coins' ? 'COINS' : code, amount, days, price, 'created', Date.now(), ref]);
    res.json(RZP ? { mode: 'razorpay', id, keyId: RZP.id, orderId: ref, amount: price * 100, name } : { mode: 'manual', id, upi: env.UPI_ID || '', amount: price, name });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Could not create the order. Try again.' }); }
});
app.post('/api/verify', async (req, res) => {
  try {
    if (!RZP) return res.sendStatus(404);
    const { id, razorpay_payment_id: pid, razorpay_order_id: oid, razorpay_signature: sig } = req.body || {};
    const [o] = await pool.query("SELECT id FROM store_orders WHERE id=? AND payment_ref=? AND status='created'", [id, oid]);
    if (!o.length) return res.status(400).json({ error: 'Order not found.' });
    const expect = crypto.createHmac('sha256', RZP.secret).update(oid + '|' + pid).digest('hex');
    if (!safeEq(expect, sig || '')) return res.status(400).json({ error: 'Payment verification failed.' });
    await pool.query("UPDATE store_orders SET status='paid' WHERE id=?", [id]);
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Verification error.' }); }
});
app.post('/api/manual', async (req, res) => {
  try {
    if (RZP) return res.sendStatus(404);
    const { id, utr } = req.body || {};
    if (!/^[A-Za-z0-9]{8,22}$/.test(utr || '')) return res.status(400).json({ error: 'Enter the 12-digit UTR / transaction ID.' });
    const [r] = await pool.query("UPDATE store_orders SET status='pending_review', payment_ref=? WHERE id=? AND status='created'", ['UTR:' + utr, id]);
    if (!r.affectedRows) return res.status(400).json({ error: 'Order not found.' });
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Error.' }); }
});

// ---- YouTuber application
app.get('/youtuber', (req, res) => res.send(page('YouTuber rank', `<section class="hero"><h1>YouTuber Rank</h1><p>The YouTuber rank is free for creators with <b>${MIN_SUBS.toLocaleString('en-IN')}+ subscribers</b>. Fill in the form and our team will review it manually.</p></section>
<form id="yt" class="box form"><label>Minecraft username<input name="username" maxlength="16" required></label>
<label>Channel name<input name="channelName" maxlength="100" required></label>
<label>Channel URL<input name="channelUrl" type="url" placeholder="https://youtube.com/@yourchannel" required></label>
<label>Subscribers (exact number)<input name="subscribers" type="number" min="0" required></label>
<label>Email<input name="email" type="email" maxlength="120" required></label>
<label>Discord username<input name="discord" maxlength="60" required></label>
<label>Links to 3 videos about BLAZE SMP or Minecraft<textarea name="videos" rows="3" maxlength="600" required></textarea></label>
<label>Anything else we should know?<textarea name="about" rows="3" maxlength="600"></textarea></label>
<button type="submit">Submit application</button><p id="msg" class="note"></p></form>`, '/yt.js')));
const ytLimit = rateLimit({ windowMs: 60 * 60 * 1000, limit: 5 });
app.post('/api/youtuber', ytLimit, async (req, res) => {
  try {
    const b = req.body || {}; const subs = Number.parseInt(b.subscribers, 10);
    if (!NAME.test(b.username || '')) return res.status(400).json({ error: 'Invalid Minecraft username.' });
    if (!/^https:\/\/(www\.)?youtube\.com\/(@|channel\/|c\/|user\/)[\w\-.%]+\/?$/i.test(b.channelUrl || '')) return res.status(400).json({ error: 'Enter your YouTube channel URL (youtube.com/@name).' });
    if (!Number.isFinite(subs) || subs < MIN_SUBS) return res.status(400).json({ error: `The YouTuber rank needs at least ${MIN_SUBS.toLocaleString('en-IN')} subscribers.` });
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(b.email || '') || !(b.discord || '').trim() || !(b.channelName || '').trim() || !(b.videos || '').trim()) return res.status(400).json({ error: 'Please fill in every required field.' });
    const [p] = await pool.query('SELECT name FROM players WHERE LOWER(name)=LOWER(?) LIMIT 1', [b.username]);
    if (!p.length) return res.status(400).json({ error: 'Join the server once so we can find your account.' });
    const [dup] = await pool.query("SELECT id FROM yt_applications WHERE LOWER(username)=LOWER(?) AND status='pending'", [b.username]);
    if (dup.length) return res.status(400).json({ error: 'You already have a pending application.' });
    await pool.query('INSERT INTO yt_applications (id, username, channel_name, channel_url, subscribers, email, discord, videos, about, status, created) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [uid(), p[0].name, String(b.channelName).slice(0, 100), b.channelUrl.slice(0, 200), subs, b.email.slice(0, 120), String(b.discord).slice(0, 60), String(b.videos).slice(0, 600), String(b.about || '').slice(0, 600), 'pending', Date.now()]);
    res.json({ ok: true });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Could not submit. Try again later.' }); }
});

// ---- admin (HTTP basic auth; actions need the custom header so other sites cannot trigger them)
const admin = (req, res, next) => {
  const h = req.get('Authorization') || ''; const [u, p] = Buffer.from(h.replace(/^Basic /, ''), 'base64').toString().split(/:(.*)/s);
  if (h.startsWith('Basic ') && safeEq(u || '', env.ADMIN_USER || 'admin') && safeEq(p || '', env.ADMIN_PASSWORD)) return next();
  res.set('WWW-Authenticate', 'Basic realm="BLAZE admin"').sendStatus(401);
};
const needHeader = (req, res, next) => req.get('X-Requested-With') === 'blaze-admin' ? next() : res.sendStatus(403);
app.get('/admin', admin, async (req, res) => {
  const [orders] = await pool.query("SELECT * FROM store_orders WHERE status IN ('pending_review') ORDER BY created DESC LIMIT 100");
  const [yts] = await pool.query("SELECT * FROM yt_applications WHERE status='pending' ORDER BY created DESC LIMIT 100");
  const [recent] = await pool.query("SELECT id, username, kind, item, amount, price_inr, status, delivered FROM store_orders ORDER BY created DESC LIMIT 25");
  const o = orders.map(r => `<tr><td>${esc(r.username)}</td><td>${esc(r.kind)} ${esc(r.item)} ${r.kind === 'coins' ? esc(r.amount) : ''}</td><td>${inr(r.price_inr)}</td><td>${esc(r.payment_ref)}</td><td><button data-act="order/${esc(r.id)}/approve">Approve</button> <button class="red" data-act="order/${esc(r.id)}/reject">Reject</button></td></tr>`).join('');
  const y = yts.map(r => `<tr><td>${esc(r.username)}<br><small>${esc(r.discord)} · ${esc(r.email)}</small></td><td><a href="${esc(r.channel_url)}" target="_blank" rel="noopener noreferrer">${esc(r.channel_name)}</a><br>${Number(r.subscribers).toLocaleString('en-IN')} subs</td><td><pre>${esc(r.videos)}</pre><small>${esc(r.about)}</small></td><td><button data-act="yt/${esc(r.id)}/approve">Approve</button> <button class="red" data-act="yt/${esc(r.id)}/reject">Reject</button></td></tr>`).join('');
  const rc = recent.map(r => `<tr><td>${esc(r.username)}</td><td>${esc(r.kind)} ${esc(r.item)}</td><td>${inr(r.price_inr)}</td><td>${esc(r.status)}</td><td>${r.delivered ? 'delivered' : '-'}</td></tr>`).join('');
  res.send(page('Admin', `<h1>Admin</h1><p class="note">Check the real subscriber count on the channel before approving a YouTuber application. Approving queues the rank for in-game delivery.</p>
<h2>Manual payments to verify</h2><table>${o || '<tr><td>None</td></tr>'}</table><h2>YouTuber applications</h2><table>${y || '<tr><td>None</td></tr>'}</table><h2>Recent orders</h2><table>${rc}</table>`, '/admin.js'));
});
app.post('/admin/order/:id/:act', admin, needHeader, async (req, res) => {
  const st = req.params.act === 'approve' ? 'paid' : req.params.act === 'reject' ? 'rejected' : null; if (!st) return res.sendStatus(400);
  await pool.query("UPDATE store_orders SET status=? WHERE id=? AND status='pending_review'", [st, req.params.id]); res.json({ ok: true });
});
app.post('/admin/yt/:id/:act', admin, needHeader, async (req, res) => {
  const [a] = await pool.query("SELECT * FROM yt_applications WHERE id=? AND status='pending'", [req.params.id]); if (!a.length) return res.sendStatus(404);
  if (req.params.act === 'approve') {
    await pool.query("INSERT INTO store_orders (id, username, kind, item, amount, duration_days, price_inr, status, created, delivered, payment_ref) VALUES (?,?,?,?,?,?,?,?,?,0,?)", [uid(), a[0].username, 'yt', 'YOUTUBE', 0, 0, 0, 'paid', Date.now(), 'YT-APPROVED']);
    await pool.query("UPDATE yt_applications SET status='approved', reviewed_by='admin' WHERE id=?", [req.params.id]);
  } else if (req.params.act === 'reject') await pool.query("UPDATE yt_applications SET status='rejected', reviewed_by='admin' WHERE id=?", [req.params.id]);
  else return res.sendStatus(400);
  res.json({ ok: true });
});

require('./dashboard')(app, pool, { page, esc, safeEq, uid, env });

if (require.main === module) ready.then(() => app.listen(PORT, () => console.log(`BLAZE store on :${PORT} (${RZP ? 'Razorpay' : 'manual UPI'} mode)`))).catch(e => { console.error('Startup failed:', e.message); process.exit(1); });
module.exports = app;   // Vercel imports the app; nothing listens there
