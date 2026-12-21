// License / kill switch, shared by desktop and Android (like security-core.js).
//
// The app checks in with the License Control server (secure_payments_app, on Vercel) when it starts
// and every `checkEveryHours`. The server registers a new device as "Free Tier" (a short trial) and
// answers with the device's status, signed with the server's private key. The app keeps the last
// signed answer, so it also knows its status while offline, and a hand-edited cache file is rejected.
//
//   Active            -> app works
//   Free Tier         -> app works until the trial ends, then behaves as Payment Required
//   Payment Required  -> app blocked, "contact the developer" screen
//   Pause             -> app blocked until the developer sets it back
//   Permanent Block   -> app blocked
//
// While the license does not allow use, every call that reads or changes business data is refused
// (isAllowed), the same way the PIN lock works, so it is not only the screen that is covered.
//
// Platform pieces are injected:
//   deviceInfo()           -> { deviceId, deviceType: 'Desktop'|'APK', platform, deviceName, appVersion, localIp }
//   getCompany()           -> company row (name, address, ...) or null
//   loadCache()/saveCache  -> { payload, sig } | null
//   verify(payload, sig)   -> Promise<boolean>   (ECDSA P-256 / SHA-256, public key from config)
//   post(url, body, ms)    -> Promise<json>

const STATUS = {
  ACTIVE: 'Active',
  FREE: 'Free Tier',
  PAYMENT: 'Payment Required',
  PAUSE: 'Pause',
  BLOCK: 'Permanent Block',
};

// Calls that work whatever the license says (no business data behind them).
const OPEN_CHANNELS = new Set([
  'app:info', 'app:openExternal', 'license:status', 'license:check',
  'lock:status', 'lock:unlock', 'lock:lock', 'lock:activity',
]);

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const TICK_MS = 60 * 1000;
const COMPANY_RECHECK_MS = 5 * 60 * 1000;

const deviceCode = (id) => String(id || '').slice(0, 8).toUpperCase().replace(/^(.{4})(.{4})$/, '$1-$2');

function createLicense({ config = {}, deviceInfo, getCompany, loadCache, saveCache, verify, post, onChanged, now = () => Date.now() }) {
  const enabled = !!(config.enabled && config.serverUrl && config.publicKey);
  const serverUrl = String(config.serverUrl || '').replace(/\/+$/, '');
  const graceMs = Math.max(1, Number(config.offlineGraceDays) || 7) * DAY;
  const everyMs = Math.max(1, Number(config.checkEveryHours) || 24) * HOUR;
  const timeoutMs = Math.max(5, Number(config.timeoutSeconds) || 20) * 1000;

  const st = {
    device: null,       // deviceInfo()
    verified: null,     // last trusted server answer { status, trialEndsAt, serverTime, ... }
    checking: false,
    lastAttempt: 0,
    error: '',
    inflight: null,
    lastKey: '',
  };

  async function trust(cache) {
    if (!cache || typeof cache.payload !== 'string' || typeof cache.sig !== 'string') return null;
    if (!(await verify(cache.payload, cache.sig))) return null;
    let p;
    try { p = JSON.parse(cache.payload); } catch { return null; }
    if (!p || p.deviceId !== st.device.deviceId || !p.status || !p.serverTime) return null;
    return p;
  }

  function evaluate() {
    const base = {
      enabled,
      checking: st.checking,
      error: st.error,
      deviceCode: st.device ? deviceCode(st.device.deviceId) : '',
    };
    if (!enabled) return { ...base, allowed: true, status: STATUS.ACTIVE, reason: 'ok' };
    const v = st.verified;
    if (!v) return { ...base, allowed: false, status: null, reason: st.checking || !st.lastAttempt ? 'checking' : 'activate' };

    const t = now();
    let status = v.status;
    const trialEnds = v.trialEndsAt ? Date.parse(v.trialEndsAt) : NaN;
    if (status === STATUS.FREE && Number.isFinite(trialEnds) && trialEnds <= t) status = STATUS.PAYMENT;
    const lastCheck = Date.parse(v.serverTime);
    const out = {
      ...base,
      status,
      lastCheck: v.serverTime,
      trialEndsAt: v.trialEndsAt || null,
      msLeft: status === STATUS.FREE && Number.isFinite(trialEnds) ? Math.max(0, trialEnds - t) : null,
    };
    const usable = status === STATUS.ACTIVE || status === STATUS.FREE;
    if (usable && t - lastCheck > graceMs) {
      return { ...out, allowed: false, reason: 'offline', offlineDays: Math.round(graceMs / DAY) };
    }
    if (usable) return { ...out, allowed: true, reason: 'ok' };
    const reason = { [STATUS.PAYMENT]: 'payment', [STATUS.PAUSE]: 'pause', [STATUS.BLOCK]: 'block' }[status] || 'block';
    return { ...out, allowed: false, reason };
  }

  // Tell the UI when anything it shows has changed.
  function emit(force) {
    const info = evaluate();
    const key = JSON.stringify([info.allowed, info.status, info.reason, info.checking, info.error, info.lastCheck,
      info.msLeft == null ? null : Math.ceil(info.msLeft / HOUR)]);
    if (!force && key === st.lastKey) return info;
    st.lastKey = key;
    try { onChanged(info); } catch (e) { console.error(e); }
    return info;
  }

  async function companyForServer() {
    try {
      const c = (await getCompany()) || {};
      const pick = ['name', 'address', 'city', 'state', 'pincode', 'phone', 'email', 'gstin', 'pan'];
      return Object.fromEntries(pick.map((k) => [k, c[k] == null ? '' : String(c[k])]));
    } catch {
      return {};
    }
  }

  function check() {
    if (!enabled) return Promise.resolve(evaluate());
    if (st.inflight) return st.inflight;
    st.inflight = (async () => {
      st.checking = true;
      st.lastAttempt = now();
      emit();
      try {
        const res = await post(`${serverUrl}/api/check`, { ...st.device, company: await companyForServer() }, timeoutMs);
        if (!res || typeof res.payload !== 'string') throw new Error((res && res.error) || 'Unexpected reply from the license server.');
        const p = await trust(res);
        if (!p) throw new Error('The license server reply could not be verified.');
        st.verified = p;
        st.error = '';
        await saveCache({ payload: res.payload, sig: res.sig });
      } catch (e) {
        st.error = /abort|timeout/i.test(String(e && (e.name || e.message)))
          ? 'The license server did not answer in time.'
          : /fetch|network|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT/i.test(String(e && e.message))
            ? 'No internet connection, or the license server could not be reached.'
            : String((e && e.message) || e);
      } finally {
        st.checking = false;
        st.inflight = null;
      }
      return emit();
    })();
    return st.inflight;
  }

  // Check again only if the last attempt is old enough (app resumed, company details saved, ...).
  function maybeCheck(minGapMs = everyMs) {
    if (!enabled || now() - st.lastAttempt < minGapMs) return Promise.resolve(evaluate());
    return check();
  }

  // Normally once a day. While blocked, every 15 minutes, so the app opens again soon after the
  // developer changes the status; after a failed check, retry within the hour.
  function nextGap() {
    if (!evaluate().allowed) return 15 * 60 * 1000;
    return st.error ? HOUR : everyMs;
  }

  async function start() {
    st.device = await deviceInfo();
    if (!enabled) return evaluate();
    try { st.verified = await trust(await loadCache()); } catch { st.verified = null; }
    check(); // in the background: the cached answer decides until it returns
    const a = setInterval(() => { maybeCheck(nextGap()); emit(); }, TICK_MS);
    if (a && a.unref) a.unref();
    return evaluate();
  }

  return {
    start,
    check,
    maybeCheck,
    companyChanged: () => maybeCheck(COMPANY_RECHECK_MS),
    resumed: () => { emit(); return maybeCheck(nextGap()); },
    status: () => evaluate(),
    isAllowed: (channel) => !enabled || OPEN_CHANNELS.has(channel) || evaluate().allowed,
    tick: () => emit(),
  };
}

module.exports = { createLicense, STATUS, OPEN_CHANNELS, deviceCode };
