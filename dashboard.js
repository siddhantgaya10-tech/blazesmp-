'use strict';
/* Live admin dashboard. Talks to the Minecraft server only through the shared database:
   reads server_status / chat_log, and queues actions in admin_commands that the BlazeCore plugin executes. */
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');

module.exports = function mount(app, pool, { page, esc, safeEq, uid, env }) {
  const MOD_ACTIONS = new Set(['kick', 'mute', 'tempmute', 'unmute', 'warn', 'tempban']);
  const ADMIN_ACTIONS = new Set([...MOD_ACTIONS, 'ban', 'unban', 'broadcast', 'givecoins', 'setrank', 'givekey']);
  const BAD_RANKS = new Set(['OWNER']);

  // optional IP allow-list for the whole admin area, e.g. ADMIN_ALLOWED_IPS=1.2.3.4,5.6.7.8
  const allow = (env.ADMIN_ALLOWED_IPS || '').split(',').map(s => s.trim()).filter(Boolean);
  app.use(['/admin', '/dashboard', '/dash'], (req, res, next) => (!allow.length || allow.includes(req.ip) ? next() : res.sendStatus(403)));

  // two roles: admin (ADMIN_*) and optional moderator (MOD_*)
  const creds = [{ role: 'admin', user: env.ADMIN_USER || 'admin', pass: env.ADMIN_PASSWORD }];
  if (env.MOD_USER && env.MOD_PASSWORD && env.MOD_PASSWORD.length >= 10) creds.push({ role: 'mod', user: env.MOD_USER, pass: env.MOD_PASSWORD });
  const auth = (req, res, next) => {
    const h = req.get('Authorization') || '';
    if (h.startsWith('Basic ')) {
      const [u, p] = Buffer.from(h.slice(6), 'base64').toString().split(/:(.*)/s);
      const c = creds.find(x => safeEq(u || '', x.user) && safeEq(p || '', x.pass));
      if (c) { req.role = c.role; req.actor = c.user; return next(); }
    }
    res.set('WWW-Authenticate', 'Basic realm="BLAZE dashboard"').sendStatus(401);
  };
  const needHeader = (req, res, next) => (req.get('X-Requested-With') === 'blaze-admin' ? next() : res.sendStatus(403));
  const api = rateLimit({ windowMs: 60 * 1000, limit: 240 });

  app.get('/dashboard', auth, (req, res) => res.send(page('Dashboard', `<div id="app" data-role="${esc(req.role)}"><p class="note">Loading…</p></div>`, '/dash.js')));
  app.get('/dash/api/status', auth, api, async (req, res) => {
    const [r] = await pool.query('SELECT updated, data FROM server_status WHERE id=1');
    if (!r.length) return res.json({ up: false });
    let d = {}; try { d = JSON.parse(r[0].data); } catch {}
    const age = Date.now() - Number(r[0].updated);
    res.json({ ...d, up: age < 20000, ageMs: age, role: req.role });
  });
  app.get('/dash/api/chat', auth, api, async (req, res) => {
    const since = Number(req.query.since) || 0;
    const [r] = await pool.query('SELECT ts, name, msg FROM chat_log WHERE ts > ? ORDER BY ts DESC LIMIT 80', [since]);
    res.json(r.reverse());
  });
  app.get('/dash/api/reports', auth, api, async (req, res) => {
    const [r] = await pool.query('SELECT pid, reporter, target_name, reason, ts FROM reports WHERE open=1 ORDER BY ts DESC LIMIT 50'); res.json(r);
  });
  app.post('/dash/api/reports/:id/close', auth, needHeader, api, async (req, res) => {
    const [u] = await pool.query('UPDATE reports SET open=0 WHERE pid=?', [req.params.id]);
    await pool.query('INSERT INTO audit (ts, staff, action, detail) VALUES (?,?,?,?)', [Date.now(), 'web:' + req.actor, 'REPORT_CLOSE', String(req.params.id).slice(0, 36)]);
    res.json({ ok: !!u.affectedRows });
  });
  app.get('/dash/api/search', auth, api, async (req, res) => {
    const q = String(req.query.q || '').replace(/[%_\\]/g, '').slice(0, 16); if (q.length < 2) return res.json([]);
    const [r] = await pool.query('SELECT name, rank, coins, hearts, kills, deaths, playtime, last_seen FROM players WHERE name LIKE ? ORDER BY last_seen DESC LIMIT 15', [q + '%']); res.json(r);
  });
  app.get('/dash/api/player/:name', auth, api, async (req, res) => {
    const [p] = await pool.query('SELECT uuid, name, rank, rank_expire, coins, hearts, kills, deaths, playtime, first_join, last_seen FROM players WHERE LOWER(name)=LOWER(?)', [req.params.name]);
    if (!p.length) return res.sendStatus(404);
    const [h] = await pool.query('SELECT type, reason, staff, created, expires, active FROM punishments WHERE target=? ORDER BY created DESC LIMIT 15', [p[0].uuid]);
    res.json({ player: p[0], history: h });
  });
  app.get('/dash/api/audit', auth, api, async (req, res) => {
    const [r] = await pool.query('SELECT ts, staff, action, detail FROM audit ORDER BY ts DESC LIMIT 30'); res.json(r);
  });

  // ---- queue an action for the plugin
  const NAME = /^[A-Za-z0-9_]{3,16}$/;
  app.post('/dash/api/action', auth, needHeader, rateLimit({ windowMs: 60 * 1000, limit: 40 }), async (req, res) => {
    const { action, args } = req.body || {};
    const allowed = req.role === 'admin' ? ADMIN_ACTIONS : MOD_ACTIONS;
    if (!allowed.has(action)) return res.status(403).json({ error: 'Your role cannot do that.' });
    const a = {}; const src = args && typeof args === 'object' ? args : {};
    if (action === 'broadcast') { a.message = String(src.message || '').slice(0, 200); if (!a.message.trim()) return res.status(400).json({ error: 'Message required.' }); }
    else {
      if (!NAME.test(src.player || '')) return res.status(400).json({ error: 'Valid player name required.' }); a.player = src.player;
      a.reason = String(src.reason || '').slice(0, 120);
      if (['tempban', 'tempmute'].includes(action)) { if (!/^(\d+[smhdw])+$/i.test(src.duration || '')) return res.status(400).json({ error: 'Duration like 30m, 12h, 7d.' }); a.duration = src.duration; }
      if (action === 'givecoins') { const n = Number.parseInt(src.amount, 10); if (!(n >= 1 && n <= 1000000)) return res.status(400).json({ error: 'Amount 1 - 1,000,000.' }); a.amount = n; }
      if (action === 'setrank') { const r = String(src.rank || '').toUpperCase(); if (!/^[A-Z+]{2,12}$/.test(r) || BAD_RANKS.has(r)) return res.status(400).json({ error: 'Rank not allowed.' }); a.rank = r; if (src.duration) { if (!/^(\d+[smhdw])+$/i.test(src.duration)) return res.status(400).json({ error: 'Bad duration.' }); a.duration = src.duration; } }
      if (action === 'givekey') { a.crate = String(src.crate || '').toLowerCase().replace(/[^a-z]/g, '').slice(0, 20); a.amount = Math.min(64, Math.max(1, Number.parseInt(src.amount, 10) || 1)); }
    }
    const id = uid();
    await pool.query("INSERT INTO admin_commands (id, created, actor, action, args, status) VALUES (?,?,?,?,?, 'pending')", [id, Date.now(), req.actor, action, JSON.stringify(a)]);
    res.json({ id });
  });
  app.get('/dash/api/action/:id', auth, api, async (req, res) => {
    const [r] = await pool.query('SELECT status, result FROM admin_commands WHERE id=?', [req.params.id]); res.json(r[0] || { status: 'unknown' });
  });
};
