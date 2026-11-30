'use strict';
/*
 * Хранилище данных теста.
 *  - Если задана переменная DATABASE_URL, данные лежат в Postgres (Neon, Supabase и т.п.).
 *  - Если нет, данные лежат в файле data/db.json. Это только для проверки на своём компьютере:
 *    на бесплатном Render файлы стираются при каждом перезапуске.
 *
 * Оба варианта отдают одинаковые методы:
 *   getConfig(), setConfig(cfg), addResponse(r), listResponses(), deleteResponse(id)
 */
const fs = require('node:fs');
const path = require('node:path');

function isLocalUrl(u) {
  try {
    const h = new URL(u).hostname;
    return h === 'localhost' || h === '127.0.0.1' || h === '::1';
  } catch (e) {
    return false;
  }
}

function isTransient(e) {
  const m = String((e && (e.code || e.message)) || '');
  return /ECONNRESET|ETIMEDOUT|EPIPE|terminated|Connection|timeout/i.test(m);
}

async function createPgStorage(url) {
  const { Pool } = require('pg');
  const cfg = { connectionString: url, max: 4, idleTimeoutMillis: 20000, connectionTimeoutMillis: 20000 };
  if (!/sslmode=/.test(url) && !isLocalUrl(url)) cfg.ssl = { rejectUnauthorized: false };
  const pool = new Pool(cfg);
  pool.on('error', function (e) { console.error('[db] ошибка неактивного соединения:', e.message); });

  // Бесплатная база Neon засыпает; первый запрос после паузы иногда обрывается. Повторяем один раз.
  async function q(text, params) {
    try {
      return await pool.query(text, params);
    } catch (e) {
      if (isTransient(e)) return await pool.query(text, params);
      throw e;
    }
  }

  await q('create table if not exists quiz (id int primary key, data jsonb not null, updated_at timestamptz not null default now())');
  await q('create table if not exists responses (id text primary key, data jsonb not null, created_at timestamptz not null default now())');

  return {
    kind: 'postgres',
    async getConfig() {
      const r = await q('select data from quiz where id = 1');
      return r.rows[0] ? r.rows[0].data : null;
    },
    async setConfig(cfg) {
      await q(
        'insert into quiz (id, data) values (1, $1::jsonb) on conflict (id) do update set data = excluded.data, updated_at = now()',
        [JSON.stringify(cfg)]
      );
    },
    async addResponse(r) {
      await q('insert into responses (id, data) values ($1, $2::jsonb)', [r.id, JSON.stringify(r)]);
    },
    async listResponses() {
      const r = await q('select data from responses order by created_at desc limit 5000');
      return r.rows.map(function (row) { return row.data; });
    },
    async deleteResponse(id) {
      await q('delete from responses where id = $1', [id]);
    }
  };
}

function createFileStorage() {
  const dir = path.join(__dirname, 'data');
  const file = path.join(dir, 'db.json');
  let db = { config: null, responses: [] };
  try {
    db = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) { /* файла ещё нет */ }
  if (!db || typeof db !== 'object') db = { config: null, responses: [] };
  if (!Array.isArray(db.responses)) db.responses = [];

  function persist() {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, file);
  }

  return {
    kind: 'file',
    async getConfig() { return db.config || null; },
    async setConfig(cfg) { db.config = cfg; persist(); },
    async addResponse(r) { db.responses.push(r); persist(); },
    async listResponses() {
      return db.responses.slice().sort(function (a, b) { return String(b.submittedAt).localeCompare(String(a.submittedAt)); });
    },
    async deleteResponse(id) {
      db.responses = db.responses.filter(function (r) { return r.id !== id; });
      persist();
    }
  };
}

async function createStorage() {
  const url = process.env.DATABASE_URL;
  if (url) return createPgStorage(url);
  console.warn('[db] DATABASE_URL не задан: данные хранятся во временном файле и пропадут при перезапуске на Render.');
  return createFileStorage();
}

module.exports = { createStorage };
