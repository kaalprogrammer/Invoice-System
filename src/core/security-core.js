// App PIN lock, shared by desktop and Android. On desktop it runs in the main process:
// - only a salted hash of the PIN is stored (hashing is injected: scrypt / PBKDF2),
// - while locked, calls that read or change data are refused (see isAllowedWhileLocked),
// - wrong attempts are rate-limited,
// - the inactivity timer lives here, so a frozen or tampered page cannot skip it.

const PIN_RE = /^\d{4}$/;
const MAX_TRIES = 5;          // wrong PINs before a pause
const PAUSE_SECONDS = 30;     // first pause; doubles each time it happens again
const CHECK_EVERY_MS = 5000;

// Channels the lock screen itself needs (no business data behind them).
const OPEN_CHANNELS = new Set(['lock:status', 'lock:unlock', 'lock:lock', 'lock:activity', 'app:info', 'app:openExternal']);

function isWeakPin(pin) {
  if (/^(\d)\1{3}$/.test(pin)) return true; // 0000, 1111 …
  const d = pin.split('').map(Number);
  const up = d.every((x, i) => i === 0 || x === d[i - 1] + 1);
  const down = d.every((x, i) => i === 0 || x === d[i - 1] - 1);
  return up || down; // 1234, 4321 …
}

const MASTER_RE = /^\d{4,12}$/; // recovery / master PIN: 4-12 digits

// crypto:    { hashPin(pin, saltHex) -> Promise<hex>, randomSalt() -> hex, equalHex(a, b) -> bool,
//              hashMaster(code, saltHex) -> Promise<hex> }   (hashMaster is platform-neutral PBKDF2)
// recovery:  { enabled, hash, salt } from src/config/recovery.json, or undefined/{enabled:false}
function createSecurity({ db, onLockChanged, crypto, recovery }) {
  const st = {
    locked: false,
    hasPin: false,
    lockMinutes: 5,
    lastActivity: Date.now(),
    failed: 0,
    pauses: 0,
    blockedUntil: 0,
  };

  async function refresh() {
    const rec = await db.getPinRecord();
    st.hasPin = !!(rec && rec.pin_hash);
    st.lockMinutes = rec ? Number(rec.lock_minutes) || 0 : 5;
    if (!st.hasPin) st.locked = false;
    return rec;
  }

  async function verify(pin) {
    const rec = await db.getPinRecord();
    if (!rec || !rec.pin_hash) return false;
    return crypto.equalHex(await crypto.hashPin(String(pin), rec.pin_salt), rec.pin_hash);
  }

  const hasRecovery = () => !!(recovery && recovery.enabled && recovery.hash && recovery.salt && crypto.hashMaster);

  // Master / recovery PIN: the owner's fixed code that opens ANY device, for when a shop
  // forgets its own PIN. Configured in src/config/recovery.json (see scripts/set-master-pin.js).
  async function verifyMaster(code) {
    if (!hasRecovery()) return false;
    const s = String(code);
    if (!MASTER_RE.test(s)) return false;
    return crypto.equalHex(await crypto.hashMaster(s, recovery.salt), recovery.hash);
  }

  function lock(reason = 'manual') {
    if (!st.hasPin || st.locked) return false;
    st.locked = true;
    onLockChanged(true, reason);
    return true;
  }

  function blockedFor() {
    return Math.max(0, Math.ceil((st.blockedUntil - Date.now()) / 1000));
  }

  async function status() {
    const rec = await refresh();
    return {
      locked: st.locked,
      hasPin: st.hasPin,
      lockMinutes: st.lockMinutes,
      blockedFor: blockedFor(),
      company: (rec && rec.name) || '',
      hasRecovery: hasRecovery(),
    };
  }

  async function unlock(pin) {
    const wait = blockedFor();
    if (wait) return { ok: false, blockedFor: wait };
    if (!st.locked) return { ok: true };
    const s = String(pin);
    const normalOk = PIN_RE.test(s) && (await verify(s));
    const masterOk = !normalOk && (await verifyMaster(s));
    if (!normalOk && !masterOk) {
      st.failed += 1;
      if (st.failed >= MAX_TRIES) {
        st.blockedUntil = Date.now() + PAUSE_SECONDS * 1000 * 2 ** st.pauses;
        st.pauses += 1;
        st.failed = 0;
        return { ok: false, blockedFor: blockedFor() };
      }
      return { ok: false, attemptsLeft: MAX_TRIES - st.failed };
    }
    st.locked = false;
    st.failed = 0;
    st.pauses = 0;
    st.lastActivity = Date.now();
    onLockChanged(false, masterOk ? 'recovery' : 'unlock');
    return { ok: true, recovery: masterOk };
  }

  async function setPin({ current, pin, confirm }) {
    await refresh();
    if (st.hasPin && !(await verify(current))) throw new Error('Current PIN is wrong.');
    pin = String(pin || '');
    if (!PIN_RE.test(pin)) throw new Error('PIN must be exactly 4 digits.');
    if (pin !== String(confirm || '')) throw new Error('The two new PINs do not match.');
    if (isWeakPin(pin)) throw new Error('This PIN is too easy to guess (like 0000 or 1234). Choose another.');
    const salt = crypto.randomSalt();
    await db.setPinRecord(await crypto.hashPin(pin, salt), salt);
    st.lastActivity = Date.now();
    await refresh();
    return { hasPin: true };
  }

  async function removePin({ current }) {
    await refresh();
    if (!st.hasPin) return { hasPin: false };
    if (!(await verify(current))) throw new Error('Current PIN is wrong.');
    await db.setPinRecord('', '');
    await refresh();
    return { hasPin: false };
  }

  function activity() {
    if (!st.locked) st.lastActivity = Date.now();
  }

  function isAllowedWhileLocked(channel) {
    return !st.locked || OPEN_CHANNELS.has(channel);
  }

  async function start() {
    await refresh();
    st.locked = st.hasPin; // always start locked when a PIN is set
    const timer = setInterval(checkIdle, CHECK_EVERY_MS);
    if (timer && timer.unref) timer.unref();
  }

  // Also called directly on Android when the app returns from the background.
  function checkIdle() {
    if (st.locked || !st.hasPin || st.lockMinutes <= 0) return;
    if (Date.now() - st.lastActivity >= st.lockMinutes * 60000) lock('idle');
  }

  return { start, status, unlock, lock, setPin, removePin, activity, refresh, isAllowedWhileLocked, checkIdle };
}

module.exports = { createSecurity, isWeakPin, OPEN_CHANNELS };
