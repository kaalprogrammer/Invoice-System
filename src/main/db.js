// Desktop data layer: Node sqlite3 driver + the shared store (src/core/db-core.js).
const sqlite3 = require('sqlite3');
const { createStore } = require('../core/db-core');

let db;
let store;

function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function get(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
  });
}

function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
  });
}

async function init(filePath) {
  db = await new Promise((resolve, reject) => {
    const d = new sqlite3.Database(filePath, (err) => (err ? reject(err) : resolve(d)));
  });
  await run('PRAGMA foreign_keys = ON');
  await run('PRAGMA journal_mode = WAL');
  store = createStore({ run, get, all });
  await store.init();
  // Expose the store's methods on this module (same API as before the split).
  Object.assign(module.exports, store, { init, close });
}

function close() {
  return new Promise((resolve) => (db ? db.close(() => resolve()) : resolve()));
}

module.exports = { init, close };
