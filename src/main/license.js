// Desktop license check: shared logic (src/core/license-core.js) + Node pieces
// (machine ID, signature check, cache file in the userData folder, HTTPS request).
const fs = require('fs');
const os = require('os');
const path = require('path');
const nodeCrypto = require('crypto');
const { execFileSync } = require('child_process');
const core = require('../core/license-core');

function readConfig() {
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'license.json'), 'utf8'));
  } catch {
    return { enabled: false };
  }
  // For testing against a local server (npm run dev in secure_payments_app). Safe to leave in:
  // replies must still be signed with the server's private key.
  if (process.env.LICENSE_SERVER_URL) cfg.serverUrl = process.env.LICENSE_SERVER_URL;
  return cfg;
}

// The operating system's own machine ID, so reinstalling the app does not start a new free trial.
function machineId() {
  try {
    if (process.platform === 'linux') {
      for (const f of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
        if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').trim();
      }
    } else if (process.platform === 'win32') {
      const out = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
        { encoding: 'utf8', windowsHide: true, timeout: 5000 });
      const m = /MachineGuid\s+REG_SZ\s+([\w-]+)/i.exec(out);
      if (m) return m[1];
    } else if (process.platform === 'darwin') {
      const out = execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { encoding: 'utf8', timeout: 5000 });
      const m = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(out);
      if (m) return m[1];
    }
  } catch { /* fall back to a random ID kept in the cache file */ }
  return '';
}

function localIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return '';
}

const PLATFORM = { win32: 'Windows', linux: 'Linux', darwin: 'macOS' };

function createLicense({ app, db, onChanged }) {
  const config = readConfig();
  const file = () => path.join(app.getPath('userData'), 'license.json');
  const readFile = () => { try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return {}; } };
  const writeFile = (obj) => {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), JSON.stringify(obj));
  };

  let publicKey = null;
  try {
    publicKey = config.publicKey
      ? nodeCrypto.createPublicKey({ key: Buffer.from(config.publicKey, 'base64'), format: 'der', type: 'spki' })
      : null;
  } catch (e) {
    console.error('license.json: invalid publicKey', e.message);
  }

  return core.createLicense({
    config: { ...config, enabled: config.enabled && !!publicKey },
    onChanged,
    async deviceInfo() {
      let seed = machineId();
      if (!seed) {
        const saved = readFile();
        seed = saved.installId || nodeCrypto.randomUUID();
        if (!saved.installId) writeFile({ ...saved, installId: seed });
      }
      return {
        deviceId: nodeCrypto.createHash('sha256').update(`invoice-system|desktop|${seed}`).digest('hex').slice(0, 32),
        deviceType: 'Desktop',
        platform: `${PLATFORM[process.platform] || process.platform} ${os.release()}`,
        deviceName: os.hostname(),
        appVersion: require('../../package.json').version,
        localIp: localIp(),
      };
    },
    getCompany: () => db.getCompany(),
    loadCache: async () => readFile().cache || null,
    saveCache: async (cache) => writeFile({ ...readFile(), cache }),
    async verify(payload, sig) {
      try {
        return nodeCrypto.verify('sha256', Buffer.from(payload, 'utf8'), { key: publicKey, dsaEncoding: 'ieee-p1363' },
          Buffer.from(String(sig), 'base64'));
      } catch {
        return false;
      }
    },
    async post(url, body, timeoutMs) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      let json = null;
      try { json = await res.json(); } catch { /* not JSON */ }
      if (!res.ok) throw new Error((json && json.error) || `License server error (${res.status}).`);
      return json;
    },
  });
}

module.exports = { createLicense };
