#!/usr/bin/env node
// Clears a forgotten app PIN. Invoices, products and settings are NOT touched.
// Close Invoice System first, then run:   npm run reset-pin -- --yes
// Optional: pass the database path if it is not in the default location:
//   npm run reset-pin -- --yes "/path/to/billing.db"

const fs = require('fs');
const os = require('os');
const path = require('path');
const sqlite3 = require('sqlite3');

function defaultDbPath() {
  const home = os.homedir();
  const base = process.platform === 'win32'
    ? process.env.APPDATA || path.join(home, 'AppData', 'Roaming')
    : process.platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support')
      : process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  return path.join(base, 'invoice-system', 'billing.db');
}

const args = process.argv.slice(2);
const dbPath = args.find((a) => !a.startsWith('--')) || defaultDbPath();

if (!args.includes('--yes')) {
  console.log(`This will remove the app PIN from:\n  ${dbPath}\n\nClose Invoice System, then run again with --yes:\n  npm run reset-pin -- --yes`);
  process.exit(1);
}
if (!fs.existsSync(dbPath)) {
  console.error(`Database not found: ${dbPath}`);
  process.exit(1);
}

const db = new sqlite3.Database(dbPath);
db.run("UPDATE company SET pin_hash = '', pin_salt = '' WHERE id = 1", function done(err) {
  if (err) {
    console.error('Failed:', err.message);
    process.exitCode = 1;
  } else {
    console.log(this.changes ? 'PIN removed. Open the app and set a new PIN in Company Settings → Security.' : 'No company record found.');
  }
  db.close();
});
