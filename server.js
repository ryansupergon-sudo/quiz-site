'use strict';
/*
 * Сервер сайта-теста. Зависимость одна: pg (для Postgres), всё остальное встроено в Node.
 *
 * Страницы:   /        участник проходит тест
 *             /admin   автор: вход по паролю, редактор вопросов, результаты
 * API участника:  GET /api/quiz, POST /api/submit
 * API автора:     /api/admin/*  (нужен вход)
 *
 * Правильные ответы хранятся только на сервере и уходят участнику лишь после отправки ответов,
 * и только если автор включил показ результата.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createStorage } = require('./storage');

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const PUBLIC_DIR = path.join(__dirname, 'public');
const STATIC_DIR = path.join(PUBLIC_DIR, 'static');
const MAX_BODY = 200 * 1024;
const MAX_QUESTIONS = 100;
const MAX_OPTIONS = 10;
const SESSION_DAYS = 7;
const SECRET = process.env.SESSION_SECRET ||
  crypto.createHash('sha256').update('quiz-session|' + ADMIN_PASSWORD).digest('hex');

let storage = null;

/* ---------- утилиты ---------- */
function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function sendJson(res, status, obj, extraHeaders) {
  const body = JSON.stringify(obj);
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  }, extraHeaders || {}));
  res.end(body);
}

function readBody(req) {
  return new Promise(function (resolve, reject) {
    let size = 0;
    const chunks = [];
    req.on('data', function (c) {
      size += c.length;
      if (size > MAX_BODY) { reject(httpError(413, 'Слишком большой запрос')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', function () { resolve(Buffer.concat(chunks).toString('utf8')); });
    req.on('error', reject);
  });
}

async function readJson(req) {
  const ct = String(req.headers['content-type'] || '');
  if (ct.indexOf('application/json') < 0) throw httpError(415, 'Ожидается JSON');
  const raw = await readBody(req);
  try { return raw ? JSON.parse(raw) : {}; }
  catch (e) { throw httpError(400, 'Некорректный JSON'); }
}

function clientIp(req) {
  const xf = req.headers['x-forwarded-for'];
  if (xf) return String(xf).split(',')[0].trim();
  return req.socket.remoteAddress || '';
}

function makeLimiter(max, windowMs) {
  const hits = new Map();
  return function allow(key) {
    const now = Date.now();
    const arr = (hits.get(key) || []).filter(function (t) { return now - t < windowMs; });
    if (arr.length >= max) { hits.set(key, arr); return false; }
    arr.push(now);
    hits.set(key, arr);
    if (hits.size > 5000) {
      hits.forEach(function (v, k) { if (!v.length || now - v[v.length - 1] > windowMs) hits.delete(k); });
    }
    return true;
  };
}
const loginPerIp = makeLimiter(8, 15 * 60 * 1000);
const loginGlobal = makeLimiter(60, 15 * 60 * 1000);
const submitPerIp = makeLimiter(120, 10 * 60 * 1000);

/* ---------- вход автора ---------- */
function digest(s) { return crypto.createHash('sha256').update(String(s)).digest(); }
function passwordOk(p) {
  if (!ADMIN_PASSWORD) return false;
  return crypto.timingSafeEqual(digest(p), digest(ADMIN_PASSWORD));
}
function sign(p) { return crypto.createHmac('sha256', SECRET).update(p).digest('base64url'); }
function makeToken() {
  const p = String(Date.now() + SESSION_DAYS * 86400000);
  return p + '.' + sign(p);
}
function tokenOk(t) {
  if (!t || !ADMIN_PASSWORD) return false;
  const i = t.indexOf('.');
  if (i < 1) return false;
  const p = t.slice(0, i);
  const a = Buffer.from(t.slice(i + 1));
  const b = Buffer.from(sign(p));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  return Number(p) > Date.now();
}
function cookies(req) {
  const out = {};
  String(req.headers.cookie || '').split(';').forEach(function (part) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  });
  return out;
}
function isAdmin(req) { return tokenOk(cookies(req).sid); }
function requireAdmin(req) { if (!isAdmin(req)) throw httpError(401, 'Нужно войти'); }
function cookieHeader(req, value, maxAge) {
  const secure = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  return 'sid=' + value + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAge + (secure ? '; Secure' : '');
}

/* ---------- данные теста ---------- */
function str(v, max) { return typeof v === 'string' ? v.slice(0, max) : ''; }

function sanitizeConfig(c) {
  if (!c || typeof c !== 'object') throw httpError(400, 'Некорректные данные теста');
  const list = Array.isArray(c.questions) ? c.questions.slice(0, MAX_QUESTIONS) : [];
  const seen = new Set();
  const questions = list.map(function (q) {
    q = q && typeof q === 'object' ? q : {};
    let id = typeof q.id === 'string' && /^[A-Za-z0-9_-]{1,24}$/.test(q.id) ? q.id : '';
    while (!id || seen.has(id)) id = 'q' + crypto.randomBytes(4).toString('hex');
    seen.add(id);
    const type = ['single', 'multi', 'text'].indexOf(q.type) >= 0 ? q.type : 'single';
    const options = type === 'text' ? [] : (Array.isArray(q.options) ? q.options.slice(0, MAX_OPTIONS).map(function (o) { return str(o, 200); }) : []);
    let correct = Array.isArray(q.correct)
      ? Array.from(new Set(q.correct.filter(function (n) { return Number.isInteger(n) && n >= 0 && n < options.length; })))
      : [];
    correct.sort(function (a, b) { return a - b; });
    if (type === 'single') correct = correct.slice(0, 1);
    return { id: id, type: type, text: str(q.text, 500), options: options, correct: correct };
  });
  return {
    title: str(c.title, 120),
    description: str(c.description, 600),
    open: c.open !== false,
    showResult: c.showResult !== false,
    questions: questions,
    updatedAt: new Date().toISOString()
  };
}

function publicQuiz(cfg) {
  if (!cfg) return { configured: false };
  return {
    configured: true,
    title: cfg.title,
    description: cfg.description,
    open: cfg.open,
    showResult: cfg.showResult,
    questions: cfg.questions.map(function (q) { return { id: q.id, type: q.type, text: q.text, options: q.options }; })
  };
}

function gradable(q) { return q.type !== 'text' && q.correct.length > 0; }

function cleanAnswer(q, a) {
  if (q.type === 'single') return Number.isInteger(a) && a >= 0 && a < q.options.length && q.options[a].trim() ? a : null;
  if (q.type === 'multi') {
    if (!Array.isArray(a)) return [];
    return Array.from(new Set(a.filter(function (n) { return Number.isInteger(n) && n >= 0 && n < q.options.length && q.options[n].trim(); })))
      .sort(function (x, y) { return x - y; });
  }
  return typeof a === 'string' ? a.trim().slice(0, 2000) : '';
}

function isCorrect(q, a) {
  if (q.type === 'single') return a !== null && q.correct[0] === a;
  return a.length === q.correct.length && a.every(function (v, i) { return v === q.correct[i]; });
}

function scoreOf(cfg, answers) {
  let got = 0, max = 0;
  cfg.questions.forEach(function (q) {
    if (!gradable(q)) return;
    max++;
    if (isCorrect(q, cleanAnswer(q, (answers || {})[q.id]))) got++;
  });
  return { got: got, max: max };
}

function answerText(q, a) {
  const L = ['А', 'Б', 'В', 'Г', 'Д', 'Е', 'Ж', 'З', 'И', 'К', 'Л', 'М'];
  if (q.type === 'text') return typeof a === 'string' ? a : '';
  const idx = q.type === 'single' ? (Number.isInteger(a) ? [a] : []) : (Array.isArray(a) ? a : []);
  return idx.map(function (i) { return (L[i] || '?') + '. ' + (q.options[i] || ''); }).join('; ');
}

function csvCell(v) {
  let s = String(v == null ? '' : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // защита от формул в Excel
  return '"' + s.replace(/"/g, '""') + '"';
}

function buildCsv(cfg, rs) {
  const head = ['Имя', 'Время отправки', 'Верных', 'Из'].concat(cfg.questions.map(function (q, i) { return (i + 1) + '. ' + q.text; }));
  const rows = rs.map(function (r) {
    const sc = scoreOf(cfg, r.answers);
    return [r.name, r.submittedAt, sc.max ? sc.got : '', sc.max ? sc.max : '']
      .concat(cfg.questions.map(function (q) { return answerText(q, cleanAnswer(q, (r.answers || {})[q.id])); }));
  });
  return '﻿' + [head].concat(rows).map(function (r) { return r.map(csvCell).join(';'); }).join('\r\n');
}

/* ---------- статические файлы ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png', '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.mp4': 'video/mp4', '.webm': 'video/webm'
};

// Отдаёт файл целиком или кусками (Range). Куски нужны Safari на iPhone, иначе видео не играет.
async function serveFile(req, res, file, cache) {
  let data;
  try { data = await fs.promises.readFile(file); }
  catch (e) { throw httpError(404, 'Не найдено'); }
  const headers = {
    'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': cache
  };
  const range = req.headers.range;
  const mt = range ? /^bytes=(\d*)-(\d*)$/.exec(String(range).trim()) : null;
  if (mt && (mt[1] !== '' || mt[2] !== '')) {
    let start, end;
    if (mt[1] === '') { start = Math.max(0, data.length - Number(mt[2])); end = data.length - 1; }
    else { start = Number(mt[1]); end = mt[2] === '' ? data.length - 1 : Math.min(Number(mt[2]), data.length - 1); }
    if (start > end || start >= data.length) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + data.length });
      res.end();
      return;
    }
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + data.length;
    headers['Content-Length'] = end - start + 1;
    res.writeHead(206, headers);
    res.end(data.subarray(start, end + 1));
    return;
  }
  headers['Content-Length'] = data.length;
  res.writeHead(200, headers);
  res.end(data);
}

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    "font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
}

/* ---------- маршруты ---------- */
async function handle(req, res) {
  securityHeaders(res);
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  const m = req.method;

  if (p === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok'); return; }

  if (m === 'GET' && (p === '/' || p === '/index.html')) return serveFile(req, res, path.join(PUBLIC_DIR, 'index.html'), 'no-cache');
  if (m === 'GET' && (p === '/admin' || p === '/admin/')) return serveFile(req, res, path.join(PUBLIC_DIR, 'admin.html'), 'no-cache');
  if (m === 'GET' && p.indexOf('/static/') === 0) {
    let rel;
    try { rel = decodeURIComponent(p.slice('/static/'.length)); } catch (e) { throw httpError(400, 'Некорректный адрес'); }
    const full = path.join(STATIC_DIR, rel);
    if (full.indexOf(STATIC_DIR + path.sep) !== 0) throw httpError(404, 'Не найдено');
    return serveFile(req, res, full, 'public, max-age=60');
  }

  /* участник */
  if (m === 'GET' && p === '/api/quiz') {
    return sendJson(res, 200, publicQuiz(await storage.getConfig()));
  }
  if (m === 'POST' && p === '/api/submit') {
    if (!submitPerIp(clientIp(req))) throw httpError(429, 'Слишком много отправок. Подождите несколько минут.');
    const body = await readJson(req);
    const cfg = await storage.getConfig();
    if (!cfg || !cfg.questions.length) throw httpError(409, 'В тесте пока нет вопросов');
    if (!cfg.open) throw httpError(403, 'Автор закрыл приём ответов');
    const name = str(body.name, 80).trim();
    if (!name) throw httpError(400, 'Укажите имя');
    const given = body.answers && typeof body.answers === 'object' ? body.answers : {};
    const answers = {};
    cfg.questions.forEach(function (q) {
      const a = cleanAnswer(q, given[q.id]);
      const ok = q.type === 'single' ? a !== null : q.type === 'multi' ? a.length > 0 : a.length > 0;
      if (!ok) throw httpError(400, 'Ответьте на все вопросы');
      answers[q.id] = a;
    });
    const record = { id: crypto.randomBytes(8).toString('hex'), name: name, answers: answers, submittedAt: new Date().toISOString() };
    await storage.addResponse(record);
    const out = { ok: true };
    if (cfg.showResult) {
      out.result = {
        score: scoreOf(cfg, answers),
        review: cfg.questions.filter(gradable).map(function (q) { return { id: q.id, correct: q.correct }; })
      };
    }
    return sendJson(res, 200, out);
  }

  /* автор */
  if (m === 'POST' && p === '/api/admin/login') {
    if (!ADMIN_PASSWORD) throw httpError(503, 'На сервере не задан ADMIN_PASSWORD');
    if (!loginGlobal('all') || !loginPerIp(clientIp(req))) throw httpError(429, 'Слишком много попыток. Подождите 15 минут.');
    const body = await readJson(req);
    if (typeof body.password !== 'string' || !passwordOk(body.password)) throw httpError(401, 'Неверный пароль');
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookieHeader(req, makeToken(), SESSION_DAYS * 86400) });
  }
  if (m === 'POST' && p === '/api/admin/logout') {
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookieHeader(req, '', 0) });
  }
  if (p.indexOf('/api/admin/') === 0) {
    requireAdmin(req);
    if (m === 'GET' && p === '/api/admin/me') return sendJson(res, 200, { ok: true, storage: storage.kind });
    if (m === 'GET' && p === '/api/admin/quiz') return sendJson(res, 200, { config: await storage.getConfig() });
    if (m === 'PUT' && p === '/api/admin/quiz') {
      const cfg = sanitizeConfig(await readJson(req));
      await storage.setConfig(cfg);
      return sendJson(res, 200, { ok: true, config: cfg });
    }
    if (m === 'GET' && p === '/api/admin/responses') return sendJson(res, 200, { responses: await storage.listResponses() });
    if (m === 'DELETE' && p.indexOf('/api/admin/responses/') === 0) {
      const id = p.slice('/api/admin/responses/'.length);
      if (!/^[a-f0-9]{8,32}$/.test(id)) throw httpError(400, 'Некорректный номер ответа');
      await storage.deleteResponse(id);
      return sendJson(res, 200, { ok: true });
    }
    if (m === 'GET' && p === '/api/admin/export.csv') {
      const cfg = (await storage.getConfig()) || sanitizeConfig({ questions: [] });
      const csv = buildCsv(cfg, await storage.listResponses());
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="otvety-testa.csv"',
        'Cache-Control': 'no-store'
      });
      res.end(csv);
      return;
    }
  }

  throw httpError(404, 'Не найдено');
}

const server = http.createServer(function (req, res) {
  handle(req, res).catch(function (e) {
    if (res.headersSent) { res.end(); return; }
    if (e && e.status) return sendJson(res, e.status, { error: e.message });
    console.error('[ошибка]', e);
    sendJson(res, 500, { error: 'Внутренняя ошибка сервера' });
  });
});

process.on('unhandledRejection', function (e) { console.error('[unhandledRejection]', e); });

(async function start() {
  try {
    storage = await createStorage();
  } catch (e) {
    console.error('Не удалось подключиться к базе данных. Проверьте DATABASE_URL.', e.message);
    process.exit(1);
  }
  if (!ADMIN_PASSWORD) console.warn('ADMIN_PASSWORD не задан: войти на страницу /admin будет нельзя.');
  server.listen(PORT, '0.0.0.0', function () {
    console.log('Сайт-тест запущен на порту ' + PORT + ' (хранилище: ' + storage.kind + ')');
  });
})();
