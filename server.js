// server.js
// Full backend for new_index_edit.html (auth + DB operations)

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const mysqlPromise = require('mysql2/promise');
const mysqlUtil = require('mysql2'); // escapeId
const path = require("path");

// ================== CONFIG ==================
const PORT = Number(process.env.PORT || 3000);

const MYSQL_CONFIG = {
  host: process.env.MYSQL_HOST || 'localhost',
  port: Number(process.env.MYSQL_PORT || 3306),
  user: process.env.MYSQL_USER || 'root',
  password: process.env.MYSQL_PASSWORD || '',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  multipleStatements: false // IMPORTANT: safety
};

const AUTH_DB = (process.env.AUTH_DB || 'dbclient_auth').trim();

const JWT_SECRET = process.env.JWT_SECRET || 'CHANGE_THIS_SECRET';
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '8h';

const ADMIN_USERNAME = (process.env.ADMIN_USERNAME || 'admin').trim();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin12345';

const ROWS_LIMIT_DEFAULT = clampInt(process.env.ROWS_LIMIT_DEFAULT, 200, 1, 2000);
const ROWS_LIMIT_MAX = clampInt(process.env.ROWS_LIMIT_MAX, 2000, 50, 10000);

const SEARCH_TABLE_LIMIT = clampInt(process.env.SEARCH_TABLE_LIMIT, 80, 1, 500);
const SEARCH_ROW_LIMIT = clampInt(process.env.SEARCH_ROW_LIMIT, 50, 1, 500);

// Disallow some truly dangerous stuff in routine definitions
const DANGEROUS_PATTERN = /\b(DROP\s+DATABASE|DROP\s+SCHEMA|TRUNCATE\s+TABLE|TRUNCATE\b|ALTER\s+DATABASE|DROP\s+TABLE)\b/i;

const ALLOWED_COLUMN_TYPES = new Set([
  'INT',
  'VARCHAR(255)',
  'DECIMAL(10,2)',
  'DATE',
  'DATETIME',
  'TEXT'
]);

// ================== APP INIT ==================
const app = express();
app.use(helmet({
  // We don't set CSP here to avoid breaking custom inline UI.
  contentSecurityPolicy: false
}));
app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(morgan('dev'));

const pool = mysqlPromise.createPool(MYSQL_CONFIG);

// ================== HELPERS ==================
function clampInt(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function logError(err, ctx) {
  const msg = (err && err.message) ? err.message : String(err);
  console.error('[ERROR]', ctx, msg);
}

async function withConnection(fn) {
  const conn = await pool.getConnection();
  try {
    return await fn(conn);
  } finally {
    conn.release();
  }
}

function authRequired(req, res, next) {
  const header = req.headers['authorization'];
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Требуется авторизация' });
  }
  const token = header.slice(7);
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = payload; // { id, username, role }
    next();
  } catch {
    return res.status(401).json({ message: 'Неверный или просроченный токен' });
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ message: 'Требуются права администратора' });
  }
  next();
}

function signToken(user) {
  const payload = { id: user.id, username: user.username, role: user.role };
  return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
}

function isSafeIdentifierLike(s) {
  // soft check (we still escapeId everywhere)
  if (!s || typeof s !== 'string') return false;
  return s.length <= 128;
}

function stripDelimiters(sqlText) {
  if (!sqlText) return '';
  let s = String(sqlText);
  // remove DELIMITER lines
  s = s.replace(/^\s*DELIMITER\s+\S+\s*$/gim, '');
  // common ending tokens ( $$, // )
  s = s.replace(/(\$\$|\/\/)+\s*$/g, '');
  return s.trim();
}

function containsDangerousSql(definition) {
  return DANGEROUS_PATTERN.test(definition || '');
}

function normalizeObjectType(t) {
  if (t === 'triggers' || t === 'procedures' || t === 'functions') return t;
  return null;
}

function normalizeDbName(dbName) {
  if (!isSafeIdentifierLike(dbName)) return null;
  // prevent exposing internal auth DB in UI
  if (dbName === AUTH_DB) return null;
  return dbName;
}

async function ensureAuthStorage() {
  await withConnection(async (conn) => {
    // create DB
    await conn.query(
      `CREATE DATABASE IF NOT EXISTS ${mysqlUtil.escapeId(AUTH_DB)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
    await conn.query('USE ' + mysqlUtil.escapeId(AUTH_DB));

    await conn.query(`
      CREATE TABLE IF NOT EXISTS users (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        username VARCHAR(190) NOT NULL UNIQUE,
        email VARCHAR(190) NULL,
        password_hash VARCHAR(255) NOT NULL,
        role ENUM('admin','user') NOT NULL DEFAULT 'user',
        status ENUM('active','disabled') NOT NULL DEFAULT 'active',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS registration_requests (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        username VARCHAR(190) NOT NULL UNIQUE,
        email VARCHAR(190) NULL,
        password_hash VARCHAR(255) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    // create admin if missing
    const [rows] = await conn.query('SELECT id FROM users WHERE username = ? LIMIT 1', [ADMIN_USERNAME]);
    if (!rows.length) {
      const password_hash = bcrypt.hashSync(String(ADMIN_PASSWORD), 10);
      await conn.query(
        'INSERT INTO users (username, email, password_hash, role, status) VALUES (?, NULL, ?, \'admin\', \'active\')',
        [ADMIN_USERNAME, password_hash]
      );
      console.log(`[INIT] Admin user created: ${ADMIN_USERNAME}`);
    }
  });
}

async function getTableMeta(conn, dbName, tableName) {
  const [colRows] = await conn.query(
    `SELECT COLUMN_NAME AS name, DATA_TYPE AS dataType, COLUMN_TYPE AS columnType, IS_NULLABLE AS isNullable, EXTRA AS extra, ORDINAL_POSITION AS pos
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
     ORDER BY ORDINAL_POSITION`,
    [dbName, tableName]
  );

  const columns = colRows.map(r => r.name);

  const [pkRows] = await conn.query(
    `SELECT COLUMN_NAME AS name
     FROM information_schema.KEY_COLUMN_USAGE
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND CONSTRAINT_NAME = 'PRIMARY'
     ORDER BY ORDINAL_POSITION
     LIMIT 1`,
    [dbName, tableName]
  );

  const primaryKey = pkRows.length ? pkRows[0].name : null;

  const colMap = new Map();
  for (const r of colRows) {
    colMap.set(r.name, {
      dataType: String(r.dataType || '').toLowerCase(),
      columnType: String(r.columnType || '').toLowerCase(),
      isNullable: String(r.isNullable || '').toUpperCase() === 'YES',
      isAutoIncrement: String(r.extra || '').toLowerCase().includes('auto_increment')
    });
  }

  return { columns, primaryKey, colMap };
}

function coerceCellValue(val, colInfo) {
  if (val === undefined) return null;
  if (val === null) return null;
  const s = String(val);

  if (s === '') {
    // empty string in UI
    if (!colInfo) return '';

    const dt = colInfo.dataType;
    const numericTypes = new Set(['int','tinyint','smallint','mediumint','bigint','decimal','numeric','float','double','bit']);
    const dateTypes = new Set(['date','datetime','timestamp','time','year']);

    if (numericTypes.has(dt) || dateTypes.has(dt)) return null;
    // for char/text types keep ''
    return '';
  }

  return s;
}

function pickRowData(row, allowedColumns) {
  const out = {};
  for (const col of allowedColumns) {
    if (Object.prototype.hasOwnProperty.call(row, col)) {
      out[col] = row[col];
    }
  }
  return out;
}

// ================== HEALTH ==================
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

// ================== AUTH ==================
app.post('/api/login', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    const u = String(username || '').trim();
    const p = String(password || '');

    if (!u || !p) {
      return res.status(400).json({ message: 'Укажите логин и пароль' });
    }

    const user = await withConnection(async (conn) => {
      await conn.query('USE ' + mysqlUtil.escapeId(AUTH_DB));
      const [rows] = await conn.query(
        'SELECT id, username, password_hash, role, status FROM users WHERE username = ? LIMIT 1',
        [u]
      );
      return rows[0] || null;
    });

    if (!user || user.status !== 'active') {
      return res.status(401).json({ message: 'Неверный логин или пароль' });
    }

    const ok = await bcrypt.compare(p, user.password_hash);
    if (!ok) {
      return res.status(401).json({ message: 'Неверный логин или пароль' });
    }

    const token = signToken(user);
    res.json({ token, user: { id: user.id, username: user.username, role: user.role } });
  } catch (err) {
    logError(err, 'POST /api/login');
    res.status(500).json({ message: 'Внутренняя ошибка сервера' });
  }
});

app.post('/api/register', async (req, res) => {
  try {
    const { name, email, password } = req.body || {};
    const username = String(name || '').trim();
    const mail = String(email || '').trim();
    const pass = String(password || '');

    if (!username || !pass) {
      return res.status(400).json({ message: 'Заполните все поля' });
    }
    if (username.length < 2) {
      return res.status(400).json({ message: 'Слишком короткое имя' });
    }

    const result = await withConnection(async (conn) => {
      await conn.query('USE ' + mysqlUtil.escapeId(AUTH_DB));

      const [[uRow]] = await conn.query('SELECT id FROM users WHERE username = ? LIMIT 1', [username]);
      if (uRow) {
        return { ok: false, message: 'Пользователь с таким именем уже существует' };
      }

      const [[rRow]] = await conn.query('SELECT id FROM registration_requests WHERE username = ? LIMIT 1', [username]);
      if (rRow) {
        return { ok: false, message: 'Заявка с таким именем уже отправлена' };
      }

      const password_hash = bcrypt.hashSync(pass, 10);
      await conn.query(
        'INSERT INTO registration_requests (username, email, password_hash) VALUES (?, ?, ?)',
        [username, mail || null, password_hash]
      );

      return { ok: true };
    });

    if (!result.ok) {
      return res.status(400).json({ message: result.message || 'Ошибка регистрации' });
    }

    res.json({ message: 'Заявка отправлена на рассмотрение администратору' });
  } catch (err) {
    logError(err, 'POST /api/register');
    res.status(500).json({ message: 'Внутренняя ошибка сервера' });
  }
});

// ================== ADMIN: REGISTRATION REQUESTS ==================
// Важно: фронт ожидает МАССИВ (а не {requests: [...]})
app.get('/api/admin/registration-requests', authRequired, requireAdmin, async (req, res) => {
  try {
    const requests = await withConnection(async (conn) => {
      await conn.query('USE ' + mysqlUtil.escapeId(AUTH_DB));
      const [rows] = await conn.query(
        'SELECT id, username, email, created_at FROM registration_requests ORDER BY created_at ASC'
      );
      return rows.map(r => ({
        id: r.id,
        username: r.username,
        email: r.email,
        created_at: r.created_at
      }));
    });

    res.json(requests);
  } catch (err) {
    logError(err, 'GET /api/admin/registration-requests');
    res.status(500).json([]);
  }
});

// Approve
app.post('/api/admin/registration-requests/:id', authRequired, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ message: 'Bad id' });

  try {
    await withConnection(async (conn) => {
      await conn.query('USE ' + mysqlUtil.escapeId(AUTH_DB));
      await conn.beginTransaction();
      try {
        const [rows] = await conn.query(
          'SELECT id, username, email, password_hash FROM registration_requests WHERE id = ? LIMIT 1 FOR UPDATE',
          [id]
        );
        if (!rows.length) {
          throw new Error('Заявка не найдена');
        }
        const r = rows[0];

        const [[uRow]] = await conn.query('SELECT id FROM users WHERE username = ? LIMIT 1', [r.username]);
        if (!uRow) {
          await conn.query(
            'INSERT INTO users (username, email, password_hash, role, status) VALUES (?, ?, ?, \'user\', \'active\')',
            [r.username, r.email || null, r.password_hash]
          );
        }

        await conn.query('DELETE FROM registration_requests WHERE id = ? LIMIT 1', [id]);

        await conn.commit();
      } catch (e) {
        await conn.rollback();
        throw e;
      }
    });

    res.json({ message: 'Заявка одобрена' });
  } catch (err) {
    logError(err, 'POST /api/admin/registration-requests/:id');
    res.status(400).json({ message: err.message || 'Ошибка одобрения заявки' });
  }
});

// Reject
app.delete('/api/admin/registration-requests/:id', authRequired, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ message: 'Bad id' });

  try {
    await withConnection(async (conn) => {
      await conn.query('USE ' + mysqlUtil.escapeId(AUTH_DB));
      await conn.query('DELETE FROM registration_requests WHERE id = ? LIMIT 1', [id]);
    });

    res.json({ message: 'Заявка отклонена' });
  } catch (err) {
    logError(err, 'DELETE /api/admin/registration-requests/:id');
    res.status(400).json({ message: err.message || 'Ошибка отклонения заявки' });
  }
});

// ================== DATABASES ==================
app.get('/api/databases', authRequired, async (_req, res) => {
  try {
    const dbs = await withConnection(async (conn) => {
      const [rows] = await conn.query(
        `SELECT SCHEMA_NAME AS name
         FROM information_schema.SCHEMATA
         WHERE SCHEMA_NAME NOT IN ('information_schema','mysql','performance_schema','sys', ?)
         ORDER BY SCHEMA_NAME`,
        [AUTH_DB]
      );
      return rows.map(r => r.name);
    });

    res.json({ databases: dbs });
  } catch (err) {
    logError(err, 'GET /api/databases');
    res.status(500).json({ message: 'Не удалось получить список баз данных' });
  }
});

app.get('/api/databases/:db/tables', authRequired, async (req, res) => {
  const dbName = normalizeDbName(req.params.db);
  if (!dbName) return res.status(400).json({ message: 'Неверное имя БД' });

  try {
    const tables = await withConnection(async (conn) => {
      const [rows] = await conn.query(
        `SELECT TABLE_NAME AS name
         FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = ? AND TABLE_TYPE IN ('BASE TABLE','VIEW')
         ORDER BY TABLE_NAME`,
        [dbName]
      );
      return rows.map(r => r.name);
    });

    res.json({ tables });
  } catch (err) {
    logError(err, 'GET /api/databases/:db/tables');
    res.status(500).json({ message: 'Не удалось получить список таблиц' });
  }
});

app.get('/api/databases/:db/tables/:table/rows', authRequired, async (req, res) => {
  const dbName = normalizeDbName(req.params.db);
  const tableName = req.params.table;
  if (!dbName || !isSafeIdentifierLike(tableName)) {
    return res.status(400).json({ message: 'Неверные параметры' });
  }

  const limit = clampInt(req.query.limit, ROWS_LIMIT_DEFAULT, 1, ROWS_LIMIT_MAX);

  try {
    const data = await withConnection(async (conn) => {
      const meta = await getTableMeta(conn, dbName, tableName);

      const dbEsc = mysqlUtil.escapeId(dbName);
      const tblEsc = mysqlUtil.escapeId(tableName);

      const [rows] = await conn.query(
        `SELECT * FROM ${dbEsc}.${tblEsc} LIMIT ?`,
        [limit]
      );

      return {
        columns: meta.columns,
        primaryKey: meta.primaryKey,
        rows
      };
    });

    res.json(data);
  } catch (err) {
    logError(err, 'GET /api/databases/:db/tables/:table/rows');
    res.status(500).json({ message: 'Ошибка загрузки данных таблицы' });
  }
});

app.put('/api/databases/:db/tables/:table/rows', authRequired, requireAdmin, async (req, res) => {
  const dbName = normalizeDbName(req.params.db);
  const tableName = req.params.table;
  const { primaryKey, rows } = req.body || {};

  if (!dbName || !isSafeIdentifierLike(tableName)) {
    return res.status(400).json({ message: 'Неверные параметры' });
  }
  if (!primaryKey || typeof primaryKey !== 'string') {
    return res.status(400).json({ message: 'Не указан первичный ключ' });
  }
  if (!Array.isArray(rows)) {
    return res.status(400).json({ message: 'rows должен быть массивом' });
  }

  try {
    const result = await withConnection(async (conn) => {
      const meta = await getTableMeta(conn, dbName, tableName);
      if (!meta.primaryKey || meta.primaryKey !== primaryKey) {
        throw new Error('PK не совпадает с PK таблицы');
      }

      const dbEsc = mysqlUtil.escapeId(dbName);
      const tblEsc = mysqlUtil.escapeId(tableName);
      const pkEsc = mysqlUtil.escapeId(primaryKey);

      let inserted = 0;
      let updated = 0;
      let deleted = 0;

      await conn.beginTransaction();
      try {
        for (const row of rows) {
          if (!row || typeof row !== 'object') continue;

          const pkOriginal = row.__pkOriginal != null ? String(row.__pkOriginal) : null;
          const isNew = !!row.__isNew;
          const isDeleted = !!row.__isDeleted;

          // prepare data
          const clean = pickRowData(row, meta.columns);

          // coerce
          for (const col of Object.keys(clean)) {
            clean[col] = coerceCellValue(clean[col], meta.colMap.get(col));
          }

          if (isDeleted) {
            if (!pkOriginal) continue;
            await conn.query(
              `DELETE FROM ${dbEsc}.${tblEsc} WHERE ${pkEsc} = ? LIMIT 1`,
              [pkOriginal]
            );
            deleted++;
            continue;
          }

          if (isNew) {
            // If PK is auto-increment and empty -> omit
            const pkInfo = meta.colMap.get(primaryKey);
            const pkVal = clean[primaryKey];
            if (pkInfo && pkInfo.isAutoIncrement && (pkVal === null || pkVal === '')) {
              delete clean[primaryKey];
            }

            const cols = Object.keys(clean);
            if (!cols.length) continue;

            const colsEsc = cols.map(c => mysqlUtil.escapeId(c)).join(', ');
            const placeholders = cols.map(() => '?').join(', ');
            const values = cols.map(c => clean[c]);

            await conn.query(
              `INSERT INTO ${dbEsc}.${tblEsc} (${colsEsc}) VALUES (${placeholders})`,
              values
            );
            inserted++;
            continue;
          }

          // update existing
          if (!pkOriginal) continue;

          const cols = Object.keys(clean).filter(c => c !== primaryKey);
          if (!cols.length) continue;

          const setSql = cols.map(c => `${mysqlUtil.escapeId(c)} = ?`).join(', ');
          const values = cols.map(c => clean[c]);
          values.push(pkOriginal);

          await conn.query(
            `UPDATE ${dbEsc}.${tblEsc} SET ${setSql} WHERE ${pkEsc} = ? LIMIT 1`,
            values
          );
          updated++;
        }

        await conn.commit();
      } catch (e) {
        await conn.rollback();
        throw e;
      }

      return { inserted, updated, deleted };
    });

    res.json({
      message: `Сохранено. Добавлено: ${result.inserted}, обновлено: ${result.updated}, удалено: ${result.deleted}`,
      ...result
    });
  } catch (err) {
    logError(err, 'PUT /api/databases/:db/tables/:table/rows');
    res.status(400).json({ message: err.message || 'Ошибка при сохранении изменений' });
  }
});

// Add column (supports BOTH payload variants used by the front)
app.post('/api/databases/:db/tables/:table/columns', authRequired, requireAdmin, async (req, res) => {
  const dbName = normalizeDbName(req.params.db);
  const tableName = req.params.table;

  const columnName = (req.body && (req.body.columnName || req.body.name)) ? String(req.body.columnName || req.body.name).trim() : '';
  const columnType = (req.body && (req.body.columnType || req.body.type)) ? String(req.body.columnType || req.body.type).trim() : '';
  const afterColumn = (req.body && req.body.afterColumn) ? String(req.body.afterColumn).trim() : null;

  if (!dbName || !isSafeIdentifierLike(tableName)) {
    return res.status(400).json({ message: 'Неверные параметры' });
  }
  if (!columnName || !/^[a-zA-Z0-9_]+$/.test(columnName)) {
    return res.status(400).json({ message: 'Некорректное имя столбца' });
  }

  const t = columnType.toUpperCase();
  if (!ALLOWED_COLUMN_TYPES.has(t)) {
    return res.status(400).json({ message: 'Недопустимый тип столбца' });
  }

  try {
    await withConnection(async (conn) => {
      // validate afterColumn if provided
      if (afterColumn) {
        const [rows] = await conn.query(
          `SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
          [dbName, tableName, afterColumn]
        );
        if (!rows.length) {
          throw new Error('afterColumn не найден в таблице');
        }
      }

      const dbEsc = mysqlUtil.escapeId(dbName);
      const tblEsc = mysqlUtil.escapeId(tableName);
      const colEsc = mysqlUtil.escapeId(columnName);
      const afterEsc = afterColumn ? mysqlUtil.escapeId(afterColumn) : null;

      const sql = afterEsc
        ? `ALTER TABLE ${dbEsc}.${tblEsc} ADD COLUMN ${colEsc} ${t} AFTER ${afterEsc}`
        : `ALTER TABLE ${dbEsc}.${tblEsc} ADD COLUMN ${colEsc} ${t}`;

      await conn.query(sql);
    });

    res.json({ message: 'Столбец успешно добавлен' });
  } catch (err) {
    logError(err, 'POST /columns');
    res.status(400).json({ message: err.message || 'Ошибка при добавлении столбца' });
  }
});

app.delete('/api/databases/:db/tables/:table/columns/:column', authRequired, requireAdmin, async (req, res) => {
  const dbName = normalizeDbName(req.params.db);
  const tableName = req.params.table;
  const columnName = req.params.column;

  if (!dbName || !isSafeIdentifierLike(tableName) || !isSafeIdentifierLike(columnName)) {
    return res.status(400).json({ message: 'Неверные параметры' });
  }

  try {
    await withConnection(async (conn) => {
      const [cols] = await conn.query(
        `SELECT COLUMN_KEY AS k
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ?
         LIMIT 1`,
        [dbName, tableName, columnName]
      );

      if (!cols.length) throw new Error('Столбец не найден');
      if (cols[0].k === 'PRI') throw new Error('Нельзя удалить столбец первичного ключа');

      const dbEsc = mysqlUtil.escapeId(dbName);
      const tblEsc = mysqlUtil.escapeId(tableName);
      const colEsc = mysqlUtil.escapeId(columnName);
      await conn.query(`ALTER TABLE ${dbEsc}.${tblEsc} DROP COLUMN ${colEsc}`);
    });

    res.json({ message: 'Столбец успешно удалён' });
  } catch (err) {
    logError(err, 'DELETE /columns');
    res.status(400).json({ message: err.message || 'Ошибка при удалении столбца' });
  }
});

// ================== ROUTINES (triggers/procedures/functions) ==================

// Эндпоинт для получения аргументов процедуры
app.get('/api/databases/:db/procedures/:name/args', async (req, res) => {
  const dbName = normalizeDbName(req.params.db);
  const procedureName = req.params.name;

  try {
    const params = await getFunctionArgumentsFromDB(dbName, procedureName);
    res.json({ args: params });
  } catch (err) {
    res.status(500).json({ message: 'Ошибка получения аргументов процедуры', error: err.message });
  }
});

// Эндпоинт для выполнения процедуры
app.post('/api/databases/:db/procedures/:name/execute', authRequired, async (req, res) => {
  const dbName = normalizeDbName(req.params.db);  // Извлекаем название базы данных
  const procedureName = req.params.name;  // Извлекаем название процедуры
  const { args } = req.body || {};  // Получаем аргументы функции из запроса

  // Логируем полученные аргументы
  console.log(`Получены аргументы для процедуры ${procedureName}:`, args);

  // Проверка на правильность имени базы данных и процедуры
  if (!dbName || !isSafeIdentifierLike(procedureName)) {
    return res.status(400).json({ message: 'Неверные параметры' });
  }

  try {
    // Проверяем, что аргументы переданы в виде массива
    if (!Array.isArray(args)) {
      throw new Error("Аргументы должны быть массивом");
    }

    // Подключаемся к базе данных
    const conn = await pool.getConnection();
    try {
      // Логирование подключения
      console.log(`Используем соединение с базой данных: ${dbName}`);

      // Устанавливаем базу данных перед выполнением запроса
      await conn.query(`USE ${mysqlUtil.escapeId(dbName)}`);

      // Получаем количество параметров для процедуры из метаданных
      const [pRows] = await conn.query(
        `SELECT COUNT(*) AS cnt
         FROM information_schema.PARAMETERS
         WHERE SPECIFIC_SCHEMA = ? AND SPECIFIC_NAME = ?`,
        [dbName, procedureName]
      );
      const cnt = pRows?.[0]?.cnt ?? 0;  // Количество ожидаемых аргументов процедуры

      console.log(`Процедура ${procedureName} требует ${cnt} аргументов. Передано: ${args.length}`);

      if (cnt !== args.length) {
        throw new Error(`Процедура требует ${cnt} аргументов. Передано: ${args.length}`);
      }

      // Формируем SQL запрос для вызова процедуры с аргументами
      const sqlQuery = `CALL ${mysqlUtil.escapeId(procedureName)}(${args.map(arg => mysqlUtil.escape(arg)).join(', ')})`;

      // Логирование SQL запроса
      console.log(`Выполняем SQL запрос: ${sqlQuery}`);

      const [rows] = await conn.query(sqlQuery);
      // Логируем результат
      console.log(`Результат выполнения процедуры: ${JSON.stringify(rows)}`);

      const result = rows && rows.length ? rows[0].result : null;

      // Возвращаем результат выполнения процедуры в ответе
      res.json({
        result: result,  // Отправляем результат процедуры
        resultType: 'procedure',  // Указываем тип ответа
      });

    } finally {
      conn.release();  // Обязательно освобождаем соединение
    }
  } catch (err) {
    logError(err, 'POST /api/databases/:db/procedures/:name/execute');  // Логируем ошибку
    res.status(400).json({ message: err.message || 'Ошибка выполнения процедуры' });  // Отправляем ошибку клиенту
  }
});

app.get('/api/databases/:db/:type', authRequired, async (req, res) => {
  const dbName = normalizeDbName(req.params.db);
  const type = normalizeObjectType(req.params.type);
  if (!dbName || !type) return res.status(400).json({ message: 'Неверные параметры' });

  try {
    const names = await withConnection(async (conn) => {
      if (type === 'triggers') {
        const [rows] = await conn.query(
          `SELECT TRIGGER_NAME AS name
           FROM information_schema.TRIGGERS
           WHERE TRIGGER_SCHEMA = ?
           ORDER BY TRIGGER_NAME`,
          [dbName]
        );
        return rows.map(r => r.name);
      }

      const routineType = (type === 'procedures') ? 'PROCEDURE' : 'FUNCTION';
      const [rows] = await conn.query(
        `SELECT ROUTINE_NAME AS name
         FROM information_schema.ROUTINES
         WHERE ROUTINE_SCHEMA = ? AND ROUTINE_TYPE = ?
         ORDER BY ROUTINE_NAME`,
        [dbName, routineType]
      );
      return rows.map(r => r.name);
    });

    // IMPORTANT: The front expects `names`.
    // Additionally, search modal expects `functions: [{name}]` for type=functions.
    const out = { names };
    if (type === 'triggers') out.triggers = names.map(n => ({ name: n }));
    if (type === 'procedures') out.procedures = names.map(n => ({ name: n }));
    if (type === 'functions') out.functions = names.map(n => ({ name: n }));

    res.json(out);
  } catch (err) {
    logError(err, 'GET /api/databases/:db/:type');
    res.status(500).json({ message: 'Ошибка при загрузке списка объектов' });
  }
});

app.get('/api/databases/:db/:type/:name', authRequired, async (req, res) => {
  const dbName = normalizeDbName(req.params.db);
  const type = normalizeObjectType(req.params.type);
  const name = req.params.name;
  if (!dbName || !type || !isSafeIdentifierLike(name)) return res.status(400).json({ message: 'Неверные параметры' });

  try {
    const definition = await withConnection(async (conn) => {
      await conn.query('USE ' + mysqlUtil.escapeId(dbName));

      if (type === 'triggers') {
        const [rows] = await conn.query('SHOW CREATE TRIGGER ' + mysqlUtil.escapeId(name));
        if (!rows.length) return null;
        const row = rows[0];
        return row['SQL Original Statement'] || row['Create Trigger'] || null;
      }

      if (type === 'procedures') {
        const [rows] = await conn.query('SHOW CREATE PROCEDURE ' + mysqlUtil.escapeId(name));
        if (!rows.length) return null;
        return rows[0]['Create Procedure'] || null;
      }

      const [rows] = await conn.query('SHOW CREATE FUNCTION ' + mysqlUtil.escapeId(name));
      if (!rows.length) return null;
      return rows[0]['Create Function'] || null;
    });

    if (!definition) return res.status(404).json({ message: 'Объект не найден' });
    res.json({ definition });
  } catch (err) {
    logError(err, 'GET routine definition');
    res.status(500).json({ message: 'Ошибка при загрузке определения объекта' });
  }
});

app.put('/api/databases/:db/:type/:name', authRequired, requireAdmin, async (req, res) => {
  const dbName = normalizeDbName(req.params.db);
  const type = normalizeObjectType(req.params.type);
  const name = req.params.name;
  let { definition } = req.body || {};

  if (!dbName || !type || !isSafeIdentifierLike(name)) return res.status(400).json({ message: 'Неверные параметры' });
  if (!definition || typeof definition !== 'string') return res.status(400).json({ message: 'Не передано определение объекта' });

  definition = stripDelimiters(definition);

  if (containsDangerousSql(definition)) {
    return res.status(400).json({
      message: 'Определение содержит потенциально опасные операции (DROP DATABASE/TABLE, TRUNCATE, ALTER DATABASE)'
    });
  }

  try {
    await withConnection(async (conn) => {
      await conn.query('USE ' + mysqlUtil.escapeId(dbName));

      if (type === 'triggers') {
        await conn.query('DROP TRIGGER IF EXISTS ' + mysqlUtil.escapeId(name));
        await conn.query(definition);
      } else if (type === 'procedures') {
        await conn.query('DROP PROCEDURE IF EXISTS ' + mysqlUtil.escapeId(name));
        await conn.query(definition);
      } else {
        await conn.query('DROP FUNCTION IF EXISTS ' + mysqlUtil.escapeId(name));
        await conn.query(definition);
      }
    });

    res.json({ message: 'Объект успешно сохранён' });
  } catch (err) {
    logError(err, 'PUT routine');
    res.status(400).json({ message: 'Ошибка при сохранении объекта: ' + (err.message || '') });
  }
});

app.delete('/api/databases/:db/:type/:name', authRequired, requireAdmin, async (req, res) => {
  const dbName = normalizeDbName(req.params.db);
  const type = normalizeObjectType(req.params.type);
  const name = req.params.name;
  if (!dbName || !type || !isSafeIdentifierLike(name)) return res.status(400).json({ message: 'Неверные параметры' });

  try {
    await withConnection(async (conn) => {
      await conn.query('USE ' + mysqlUtil.escapeId(dbName));

      if (type === 'triggers') {
        await conn.query('DROP TRIGGER IF EXISTS ' + mysqlUtil.escapeId(name));
      } else if (type === 'procedures') {
        await conn.query('DROP PROCEDURE IF EXISTS ' + mysqlUtil.escapeId(name));
      } else {
        await conn.query('DROP FUNCTION IF EXISTS ' + mysqlUtil.escapeId(name));
      }
    });

    res.json({ message: 'Объект удалён' });
  } catch (err) {
    logError(err, 'DELETE routine');
    res.status(400).json({ message: 'Ошибка при удалении объекта: ' + (err.message || '') });
  }
});

// ================== SEARCH ==================
app.post('/api/databases/:db/search', authRequired, async (req, res) => {
  const dbName = normalizeDbName(req.params.db);
  if (!dbName) return res.status(400).json({ message: 'Неверное имя БД' });

  const terms = Array.isArray(req.body?.terms) ? req.body.terms.map(t => String(t || '').trim()).filter(Boolean) : [];
  if (terms.length < 2) {
    return res.status(400).json({ message: 'Укажите минимум две непустые строки для поиска' });
  }

  try {
    const results = await withConnection(async (conn) => {
      // table list
      const [tRows] = await conn.query(
        `SELECT TABLE_NAME AS name
         FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'
         ORDER BY TABLE_NAME
         LIMIT ?`,
        [dbName, SEARCH_TABLE_LIMIT]
      );

      const out = [];

      for (const t of tRows) {
        const tableName = t.name;

        const meta = await getTableMeta(conn, dbName, tableName);
        const cols = meta.columns;
        if (!cols.length) continue;

        // Build WHERE:
        // For each term -> (col1 LIKE ? OR col2 LIKE ? ...)
        const termClauses = [];
        const params = [];
        for (const term of terms) {
          const like = `%${term}%`;
          const orParts = cols.map(c => `CAST(${mysqlUtil.escapeId(c)} AS CHAR) LIKE ?`).join(' OR ');
          termClauses.push(`(${orParts})`);
          for (let i = 0; i < cols.length; i++) params.push(like);
        }

        const whereSql = termClauses.join(' AND ');

        const dbEsc = mysqlUtil.escapeId(dbName);
        const tblEsc = mysqlUtil.escapeId(tableName);

        try {
          const [rows] = await conn.query(
            `SELECT * FROM ${dbEsc}.${tblEsc} WHERE ${whereSql} LIMIT ?`,
            [...params, SEARCH_ROW_LIMIT]
          );

          if (rows && rows.length) {
            out.push({ table: tableName, rows });
          }
        } catch (e) {
          // If some table/column is not searchable (binary, permission, etc.) skip it
          continue;
        }
      }

      return out;
    });

    res.json({ results });
  } catch (err) {
    logError(err, 'POST /api/databases/:db/search');
    res.status(500).json({ message: 'Ошибка поиска' });
  }
});

// Execute 0-arg function
// Функция для получения аргументов функции из базы данных
async function getFunctionArgumentsFromDB(dbName, fnName) {
  const sql = `
    SELECT PARAMETER_NAME
    FROM information_schema.PARAMETERS
    WHERE SPECIFIC_SCHEMA = ? AND SPECIFIC_NAME = ?
  `;

  try {
    const [rows] = await pool.query(sql, [dbName, fnName]);
    const params = rows.map(row => row.PARAMETER_NAME);
    return params;  // Возвращаем список параметров функции
  } catch (error) {
    console.error('Ошибка получения параметров функции:', error);
    return [];
  }
}

app.post('/api/databases/:db/functions/:name/execute', authRequired, async (req, res) => {
  const dbName = normalizeDbName(req.params.db);  // Извлекаем название базы данных
  const fnName = req.params.name;  // Извлекаем название функции
  const { args } = req.body || {};  // Получаем аргументы функции из запроса

  // Логируем полученные аргументы
  console.log(`Получены аргументы для функции ${fnName}:`, args);

  // Проверка на правильность имени базы данных и функции
  if (!dbName || !isSafeIdentifierLike(fnName)) {
    return res.status(400).json({ message: 'Неверные параметры' });
  }

  try {
    // Проверяем, что аргументы переданы в виде массива
    if (!Array.isArray(args)) {
      throw new Error("Аргументы должны быть массивом");
    }

    // Подключаемся к базе данных
    const conn = await pool.getConnection();
    try {
      // Логирование подключения
      console.log(`Используем соединение с базой данных: ${dbName}`);

      // Устанавливаем базу данных перед выполнением запроса
      await conn.query(`USE ${mysqlUtil.escapeId(dbName)}`);

      // Получаем количество параметров для функции из метаданных
      const [pRows] = await conn.query(
        `SELECT COUNT(*) AS cnt
         FROM information_schema.PARAMETERS
         WHERE SPECIFIC_SCHEMA = ? AND SPECIFIC_NAME = ?`,
        [dbName, fnName]
      );
      const cnt = pRows?.[0]?.cnt ?? 0;  // Количество ожидаемых аргументов функции

      console.log(`Функция ${fnName} требует ${cnt} аргументов. Передано: ${args.length}`);

      if ((cnt - 1) !== args.length) {
        throw new Error(`Функция требует ${cnt} аргументов. Передано: ${args.length}`);
      }

      // Формируем SQL запрос для вызова функции с аргументами
      const sqlQuery = `SELECT ${mysqlUtil.escapeId(fnName)}(${args.map(arg => mysqlUtil.escape(arg)).join(', ')}) AS result`;

      // Логирование SQL запроса
      console.log(`Выполняем SQL запрос: ${sqlQuery}`);

      const [rows] = await conn.query(sqlQuery);
      // Логируем результат
      console.log(`Результат выполнения функции: ${JSON.stringify(rows)}`);

      const result = rows && rows.length ? rows[0].result : null;

      // Возвращаем результат выполнения функции в ответе
      res.json({
        result,
        resultType: 'function',
      });
    } finally {
      conn.release();  // Обязательно освобождаем соединение
    }

  } catch (err) {
    logError(err, 'POST /api/databases/:db/functions/:name/execute');  // Логируем ошибку
    res.status(400).json({ message: err.message || 'Ошибка выполнения функции' });  // Отправляем ошибку клиенту
  }
});


// Эндпоинт для получения параметров функции
app.get('/api/databases/:db/functions/:name/args', async (req, res) => {
  const dbName = normalizeDbName(req.params.db);
  const fnName = req.params.name;

  try {
    const params = await getFunctionArgumentsFromDB(dbName, fnName);
    res.json({ args: params });
  } catch (err) {
    res.status(500).json({ message: 'Ошибка получения аргументов функции', error: err.message });
  }
});

// ================== PROCEDURE EXECUTION ==================

// Get procedure parameters
app.get('/api/databases/:db/procedures/:name/args', authRequired, async (req, res) => {
  const dbName = normalizeDbName(req.params.db);
  const procName = req.params.name;

  if (!dbName || !isSafeIdentifierLike(procName)) {
    return res.status(400).json({ message: 'Неверные параметры' });
  }

  try {
    const params = await withConnection(async (conn) => {
      const [rows] = await conn.query(
        `SELECT PARAMETER_NAME
         FROM information_schema.PARAMETERS
         WHERE SPECIFIC_SCHEMA = ? AND SPECIFIC_NAME = ? AND ROUTINE_TYPE = 'PROCEDURE'
         ORDER BY ORDINAL_POSITION`,
        [dbName, procName]
      );
      return rows.map(row => row.PARAMETER_NAME);
    });

    res.json({ args: params });
  } catch (err) {
    logError(err, 'GET procedure args');
    res.status(500).json({ message: 'Ошибка получения аргументов процедуры', error: err.message });
  }
});

// Execute procedure
app.post('/api/databases/:db/procedures/:name/execute', authRequired, async (req, res) => {
  const dbName = normalizeDbName(req.params.db);
  const procName = req.params.name;
  const { args } = req.body || {};

  console.log(`Получены аргументы для процедуры ${procName}:`, args);

  if (!dbName || !isSafeIdentifierLike(procName)) {
    return res.status(400).json({ message: 'Неверные параметры' });
  }

  try {
    if (!Array.isArray(args)) {
      throw new Error("Аргументы должны быть массивом");
    }

    const result = await withConnection(async (conn) => {
      await conn.query(`USE ${mysqlUtil.escapeId(dbName)}`);

      console.log(`Используем соединение с базой данных: ${dbName}`);

      // Get expected parameter count
      const [pRows] = await conn.query(
        `SELECT COUNT(*) AS cnt
         FROM information_schema.PARAMETERS
         WHERE SPECIFIC_SCHEMA = ? AND SPECIFIC_NAME = ? AND ROUTINE_TYPE = 'PROCEDURE'`,
        [dbName, procName]
      );
      const cnt = pRows?.[0]?.cnt ?? 0;

      console.log(`Процедура ${procName} требует ${cnt} аргументов. Передано: ${args.length}`);

      if (cnt !== args.length) {
        throw new Error(`Процедура требует ${cnt} аргументов. Передано: ${args.length}`);
      }

      // Build CALL statement
      const placeholders = args.map(() => '?').join(', ');
      const sqlQuery = `CALL ${mysqlUtil.escapeId(procName)}(${placeholders})`;

      console.log(`Выполняем SQL запрос: ${sqlQuery}`);
      console.log(`С аргументами:`, args);

      const [rows] = await conn.query(sqlQuery, args);

      console.log(`Результат выполнения процедуры:`, rows);

      return rows;
    });

    // Procedures can return multiple result sets
    // Return the first result set (if any) or success message
    res.json({
      result: result,
      resultType: 'procedure',
      message: 'Процедура выполнена успешно'
    });

  } catch (err) {
    logError(err, 'POST /api/databases/:db/procedures/:name/execute');
    res.status(400).json({ message: err.message || 'Ошибка выполнения процедуры' });
  }
});

// ================== FRONTEND (STATIC) ==================
// Если хочешь, чтобы бэк на :3000 отдавал HTML (как в старом проекте)
const FRONTEND_DIR =
  process.env.FRONTEND_DIR || path.join(__dirname, '..', 'frontend');

app.use(express.static(FRONTEND_DIR));

// Главная страница
app.get('/', (req, res) => {
  res.sendFile(path.join(FRONTEND_DIR, 'index.html'));
});

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(FRONTEND_DIR, 'index.html'));
});

// ================== 404 (API ONLY) ==================
app.use((req, res) => {
  res.status(404).json({ message: 'Not found' });
});

// ================== START ==================
(async () => {
  try {
    await ensureAuthStorage();
  } catch (err) {
    // If auth storage can't be created, login/registration will fail.
    // We still start server to allow DB read-only work (if user provides token some other way).
    logError(err, 'INIT auth storage');
    console.error('[INIT] Failed to ensure auth storage. Check MySQL rights & AUTH_DB.');
  }

  app.listen(PORT, () => {
    console.log(`DB client backend listening on http://localhost:${PORT}`);
  });
})();
