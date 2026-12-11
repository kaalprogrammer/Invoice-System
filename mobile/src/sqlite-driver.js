// Android data driver: @capacitor-community/sqlite behind the same tiny interface the
// desktop sqlite3 driver offers (run / get / all), so src/core/db-core.js runs unchanged.
import { CapacitorSQLite, SQLiteConnection } from '@capacitor-community/sqlite';

const DB_NAME = 'invoice_system';

export async function openDriver() {
  const sqlite = new SQLiteConnection(CapacitorSQLite);
  await sqlite.checkConnectionsConsistency().catch(() => {});
  const isConn = (await sqlite.isConnection(DB_NAME, false)).result;
  const conn = isConn
    ? await sqlite.retrieveConnection(DB_NAME, false)
    : await sqlite.createConnection(DB_NAME, false, 'no-encryption', 1, false);
  await conn.open();
  await conn.execute('PRAGMA foreign_keys = ON;', false);

  // The plugin keeps transactions on the Android side; raw BEGIN/COMMIT must go through it.
  const TX = {
    'BEGIN IMMEDIATE': () => conn.beginTransaction(),
    BEGIN: () => conn.beginTransaction(),
    COMMIT: () => conn.commitTransaction(),
    ROLLBACK: () => conn.rollbackTransaction(),
  };

  const clean = (params) => (params || []).map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));

  return {
    async run(sql, params) {
      const key = sql.trim().toUpperCase();
      if (TX[key]) {
        await TX[key]();
        return { lastID: 0, changes: 0 };
      }
      if (/^PRAGMA/i.test(key)) {
        await conn.execute(`${sql};`, false);
        return { lastID: 0, changes: 0 };
      }
      const res = await conn.run(sql, clean(params), false);
      const ch = (res && res.changes) || {};
      return { lastID: ch.lastId, changes: ch.changes };
    },
    async get(sql, params) {
      const res = await conn.query(sql, clean(params));
      return (res.values || [])[0];
    },
    async all(sql, params) {
      const res = await conn.query(sql, clean(params));
      return res.values || [];
    },
  };
}
