#!/usr/bin/env node
// Sets (or removes) the OWNER MASTER / RECOVERY PIN that can unlock ANY device, for when a
// shop forgets its own PIN. Only a PBKDF2 hash is written to src/config/recovery.json, never
// the PIN itself. The same file works in the desktop app and the Android app (rebuild the APK
// after changing it: cd mobile && npm run apk).
//
//   npm run set-master-pin -- 835217        set the master PIN to 835217
//   npm run set-master-pin -- --off         turn the master PIN off
//
// Choose 8+ digits, especially if the GitHub repo is public (see SETUP.txt PART 10).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const OUT = path.join(__dirname, '..', 'src', 'config', 'recovery.json');
const arg = process.argv[2];

function write(obj) {
  fs.writeFileSync(OUT, JSON.stringify(obj, null, 2) + '\n');
}

if (!arg || arg === '--help' || arg === '-h') {
  console.log('Usage:\n  npm run set-master-pin -- <PIN>     (4-12 digits, 8+ recommended)\n  npm run set-master-pin -- --off');
  process.exit(arg ? 0 : 1);
}

if (arg === '--off' || arg === 'off') {
  write({ enabled: false, note: 'Master PIN is OFF. Set one with: npm run set-master-pin -- <PIN>' });
  console.log('Master/recovery PIN turned OFF.');
  process.exit(0);
}

const pin = String(arg).trim();
if (!/^\d{4,12}$/.test(pin)) {
  console.error('ERROR: the master PIN must be 4 to 12 digits.');
  process.exit(1);
}
const salt = crypto.randomBytes(16).toString('hex');
const hash = crypto.pbkdf2Sync(pin, Buffer.from(salt, 'hex'), 150000, 32, 'sha256').toString('hex');
write({
  enabled: true,
  hash,
  salt,
  iterations: 150000,
  note: 'Owner master/recovery PIN (PBKDF2 hash only). Set with scripts/set-master-pin.js.',
});

console.log(`Master/recovery PIN set (${pin.length} digits). Hash written to src/config/recovery.json`);
if (pin.length < 8) console.log('TIP: 8+ digits are safer, especially if the GitHub repo is public.');
console.log('Desktop: restart the app.   Android: cd mobile && npm run apk   then reinstall.');
