// Android replacement for the Electron preload (src/preload/preload.js) + main process.
// It exposes exactly the same window.api, backed by the shared core:
//   src/core/db-core.js        - schema, tax maths, invoice numbers, payments, products
//   src/core/security-core.js  - PIN lock, rate limit, idle lock
// Pages that open as separate windows on desktop (print, tutorial, developer) open here as
// full-screen overlays (iframes) that share this window.api (see frame-shim.js).
import { Capacitor, registerPlugin } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import QRCode from 'qrcode';
import { openDriver } from './sqlite-driver';

const { createStore } = require('../../src/core/db-core');
const { createSecurity } = require('../../src/core/security-core');
const { createLicense } = require('../../src/core/license-core');
const licenseConfig = require('../../src/config/license.json');
const developer = require('../../src/config/developer.json');
const recovery = require('../../src/config/recovery.json');

const APP_VERSION = process.env.APP_VERSION;
const InvoicePrint = registerPlugin('InvoicePrint');
const DeviceInfo = registerPlugin('DeviceInfo');
const MAX_IMAGE_BYTES = 1024 * 1024;

// ---------------------------------------------------------------- PIN hashing (WebCrypto)
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (h) => new Uint8Array((String(h).match(/../g) || []).map((x) => parseInt(x, 16)));
const pinCrypto = {
  async hashPin(pin, saltHex) {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(pin)), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: fromHex(saltHex), iterations: 150000 }, key, 256);
    return hex(bits);
  },
  // Master/recovery code: same PBKDF2 as hashPin, so the one recovery.json works on both apps.
  hashMaster(code, saltHex) {
    return this.hashPin(code, saltHex);
  },
  randomSalt: () => hex(crypto.getRandomValues(new Uint8Array(16))),
  equalHex(a, b) {
    a = String(a); b = String(b);
    if (!a || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
  },
};

// ---------------------------------------------------------------- license (kill switch)
// Shared logic in src/core/license-core.js; these are the Android pieces.
const LICENSE_FILE = 'license.json';
const fromB64 = (b) => Uint8Array.from(atob(String(b)), (c) => c.charCodeAt(0));
let licenseKeyP = null;

async function readLicenseFile() {
  try {
    const { data } = await Filesystem.readFile({ path: LICENSE_FILE, directory: Directory.Data, encoding: Encoding.UTF8 });
    return JSON.parse(data);
  } catch { return {}; }
}
async function writeLicenseFile(obj) {
  await Filesystem.writeFile({ path: LICENSE_FILE, data: JSON.stringify(obj), directory: Directory.Data, encoding: Encoding.UTF8 });
}

const licensePlatform = {
  async deviceInfo() {
    let d = {};
    try { d = await DeviceInfo.get(); } catch (e) { /* plugin missing: random ID below */ }
    let seed = d.androidId;
    if (!seed) {
      const saved = await readLicenseFile();
      seed = saved.installId || hex(crypto.getRandomValues(new Uint8Array(16)));
      if (!saved.installId) await writeLicenseFile({ ...saved, installId: seed });
    }
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`invoice-system|android|${seed}`));
    const maker = String(d.manufacturer || '').replace(/^./, (c) => c.toUpperCase());
    return {
      deviceId: hex(digest).slice(0, 32),
      deviceType: 'APK',
      platform: d.androidVersion ? `Android ${d.androidVersion}` : 'Android',
      deviceName: [maker, d.model].filter(Boolean).join(' '),
      appVersion: APP_VERSION,
      localIp: '',
    };
  },
  loadCache: async () => (await readLicenseFile()).cache || null,
  saveCache: async (cache) => writeLicenseFile({ ...(await readLicenseFile()), cache }),
  async verify(payload, sig) {
    try {
      licenseKeyP = licenseKeyP || crypto.subtle.importKey('spki', fromB64(licenseConfig.publicKey),
        { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, await licenseKeyP, fromB64(sig),
        new TextEncoder().encode(payload));
    } catch { return false; }
  },
  async post(url, body, timeoutMs) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal,
      });
      let json = null;
      try { json = await res.json(); } catch { /* not JSON */ }
      if (!res.ok) throw new Error((json && json.error) || `License server error (${res.status}).`);
      return json;
    } finally { clearTimeout(t); }
  },
};

// ---------------------------------------------------------------- start-up
let store;
let security;
let license;
const lockListeners = [];
const licenseListeners = [];

// One operation at a time, like the single desktop connection (keeps transactions clean).
let queue = Promise.resolve();
const serial = (fn) => {
  const p = queue.then(fn, fn);
  queue = p.catch(() => {});
  return p;
};

const ready = (async () => {
  const driver = await openDriver();
  store = createStore(driver);
  await store.init();
  // Test-only hook for load testing; removed from normal builds (TEST_HOOKS unset -> dead code).
  if (process.env.TEST_HOOKS === '1') window.__test = { store, driver, serial };
  security = createSecurity({
    db: store,
    crypto: pinCrypto,
    recovery,
    onLockChanged(locked, reason) {
      if (locked) closeOverlay({ keep: ['tutorial', 'developer'] });
      lockListeners.forEach((cb) => { try { cb({ locked, reason }); } catch (e) { console.error(e); } });
    },
  });
  await security.start();
  license = createLicense({
    config: licenseConfig,
    ...licensePlatform,
    getCompany: () => serial(() => store.getCompany()),
    onChanged(info) {
      if (!info.allowed) closeOverlay({ keep: ['tutorial', 'developer'] });
      licenseListeners.forEach((cb) => { try { cb(info); } catch (e) { console.error(e); } });
    },
  });
  await license.start();
})();

const NOT_LICENSED = 'This app is not activated on this device. Please contact the developer.';
// For the file pickers, which must open inside the tap (no awaiting first).
const blocked = (channel) => (license && !license.isAllowed(channel) ? NOT_LICENSED
  : security && !security.isAllowedWhileLocked(channel) ? 'App is locked.' : '');

// Every API call: wait for the database, refuse data while locked (same rule as desktop).
function call(channel, fn) {
  return ready.then(() => {
    if (!license.isAllowed(channel)) throw new Error(NOT_LICENSED);
    if (!security.isAllowedWhileLocked(channel)) throw new Error('App is locked. Enter your PIN to continue.');
    return serial(fn);
  });
}

// ---------------------------------------------------------------- overlays (print / help pages)
let overlay = null;
let previewDraft = null;

function openOverlay(page, query = {}) {
  closeOverlay();
  const qs = new URLSearchParams(query).toString();
  const frame = document.createElement('iframe');
  frame.className = 'm-overlay';
  frame.dataset.page = page;
  frame.src = `${page}.html${qs ? `?${qs}` : ''}`;
  document.body.appendChild(frame);
  document.body.classList.add('has-overlay');
  overlay = frame;
  return true;
}

function closeOverlay({ keep = [] } = {}) {
  if (!overlay || keep.includes(overlay.dataset.page)) return false;
  overlay.remove();
  overlay = null;
  document.body.classList.remove('has-overlay');
  return true;
}

function printFrame() {
  if (!overlay || overlay.dataset.page !== 'print') throw new Error('Open an invoice first.');
  const w = overlay.contentWindow;
  const sheet = w.document.getElementById('sheet');
  if (!sheet || !sheet.innerHTML.trim()) throw new Error('The invoice is still loading.');
  return { w, doc: w.document, sheet };
}

// Self-contained HTML of the open invoice (CSS inlined, images are data: URLs).
async function invoiceHtml() {
  const { w, doc, sheet } = printFrame();
  const css = await (await w.fetch('print.css')).text();
  const pageCss = doc.getElementById('pageStyle').textContent;
  const bodyClass = doc.body.className.replace(/\bm-fit\b/g, '');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>${css}</style><style>${pageCss}</style></head>
<body class="${bodyClass}"><div id="sheet">${sheet.innerHTML}</div></body></html>`;
}

// ---------------------------------------------------------------- image picker
function pickImage(kind) {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp,image/svg+xml';
    input.addEventListener('cancel', () => resolve(null));
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      if (!file) return resolve(null);
      try { resolve(await imageToDataUrl(file, kind)); } catch (e) { reject(e); }
    });
    input.click();
  });
}

function readAsDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error('Could not read the image.'));
    r.readAsDataURL(blob);
  });
}

// Phone photos are large: shrink them instead of refusing (desktop limit is 1 MB).
async function imageToDataUrl(file, kind) {
  if (!/^image\/(png|jpeg|webp|svg\+xml)$/.test(file.type)) throw new Error('Choose a PNG, JPG, WEBP or SVG image.');
  const original = await readAsDataUrl(file);
  if (file.type === 'image/svg+xml') {
    if (file.size > MAX_IMAGE_BYTES) throw new Error('Image must be smaller than 1 MB.');
    return original;
  }
  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error('This image could not be opened.'));
    i.src = original;
  });
  const maxSide = kind === 'qr' ? 1000 : 800;
  if (file.size <= MAX_IMAGE_BYTES && Math.max(img.width, img.height) <= maxSide) return original;
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = kind !== 'qr';
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  let out = canvas.toDataURL('image/png');
  if (out.length * 0.75 > MAX_IMAGE_BYTES) out = canvas.toDataURL('image/jpeg', 0.9);
  if (out.length * 0.75 > MAX_IMAGE_BYTES) throw new Error('Image is too large. Choose a smaller one.');
  return out;
}

// ---------------------------------------------------------------- backup file picker
const MAX_BACKUP_BYTES = 300 * 1024 * 1024;
let pendingRestore = null;

function pickBackupFile() {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file'; // no type filter: Android often labels .json files as "octet-stream"
    input.addEventListener('cancel', () => resolve(null));
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      if (!file) return resolve(null);
      try {
        if (file.size > MAX_BACKUP_BYTES) throw new Error('This file is too large to be a backup.');
        let data;
        try { data = JSON.parse(await file.text()); } catch { throw new Error('This file is not an Invoice System backup (not JSON).'); }
        await ready;
        const summary = store.checkBackup(data);
        pendingRestore = data;
        resolve({ ...summary, file: file.name });
      } catch (e) { reject(e); }
    });
    input.click();
  });
}

const stampNow = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

// ---------------------------------------------------------------- the API
const api = {
  appInfo: () => call('app:info', () => ({
    name: 'Invoice System',
    version: APP_VERSION,
    platform: `Android (${Capacitor.getPlatform()})`,
    dataPath: 'Stored only on this phone (app storage: invoice_systemSQLite.db)',
    developer,
  })),
  openExternal: (url) => call('app:openExternal', () => {
    if (!/^(https?:|mailto:|tel:)/i.test(String(url))) throw new Error('Blocked link.');
    window.location.href = url; // Capacitor hands non-app URLs to Android (dialer, mail, browser)
    return true;
  }),

  getCompany: () => call('company:get', () => store.getCompany()),
  saveCompany: (data) => call('company:save', async () => {
    const res = await store.saveCompany(data);
    await security.refresh();
    license.companyChanged(); // sends the new company details to the license server (throttled)
    return res;
  }),
  // Must open the file chooser synchronously inside the tap, so no awaiting first.
  pickLogo: () => (blocked('company:pickLogo') ? Promise.reject(new Error(blocked('company:pickLogo'))) : pickImage('logo')),
  pickQr: () => (blocked('company:pickLogo') ? Promise.reject(new Error(blocked('company:pickLogo'))) : pickImage('qr')),
  makeQr: (text) => call('qr:make', () => QRCode.toDataURL(String(text), { margin: 1, width: 360, errorCorrectionLevel: 'M' })),
  openSamplePreview: (draft) => call('preview:open', () => {
    previewDraft = draft;
    return openOverlay('print', { sample: '1' });
  }),
  getPreviewDraft: () => call('preview:draft', () => previewDraft),

  saveInvoice: (data) => call('invoice:save', () => store.saveInvoice(data)),
  getInvoice: (id) => call('invoice:get', () => store.getInvoice(Number(id))),
  listInvoices: (filters) => call('invoice:list', () => store.listInvoices(filters)),
  deleteInvoice: (id) => call('invoice:delete', () => store.deleteInvoice(Number(id))),
  previewInvoice: (id) => call('invoice:preview', () => openOverlay('print', { id: String(Number(id)) })),
  previewStatement: (ids) => call('invoice:statement', () => openOverlay('print', {
    statement: '1',
    ids: (Array.isArray(ids) ? ids : []).map((n) => Number(n)).filter((n) => n > 0).join(','),
  })),
  listProducts: () => call('product:list', () => store.listProducts()),
  saveProduct: (data) => call('product:save', () => store.saveProduct(data)),
  deleteProduct: (id) => call('product:delete', () => store.deleteProduct(id)),
  addPayment: (data) => call('payment:add', () => store.addPayment({ ...data, invoice_id: Number(data.invoice_id) })),
  deletePayment: (id) => call('payment:delete', () => store.deletePayment(Number(id))),

  getDashboard: (opts) => call('dashboard:get', () => store.getDashboard(opts || {})),

  // Backup: save to Documents/InvoiceSystem (when allowed) and open the share sheet.
  exportBackup: () => call('backup:export', async () => {
    const data = await store.exportData('Android phone');
    const name = `InvoiceSystem-backup-${new Date().toISOString().slice(0, 10)}.json`;
    const text = JSON.stringify(data);
    let savedTo = '';
    try {
      await Filesystem.writeFile({ path: `InvoiceSystem/${name}`, data: text, directory: Directory.Documents,
        encoding: Encoding.UTF8, recursive: true });
      savedTo = `Documents/InvoiceSystem/${name}`;
    } catch (e) { /* older Android without storage permission: share only */ }
    await Filesystem.writeFile({ path: name, data: text, directory: Directory.Cache, encoding: Encoding.UTF8 });
    const { uri } = await Filesystem.getUri({ path: name, directory: Directory.Cache });
    try {
      await Share.share({ title: name, files: [uri], dialogTitle: 'Save or send the backup file' });
    } catch (e) {
      if (!/cancel/i.test(e.message || '')) throw e;
    }
    return { file: savedTo, counts: data.counts };
  }),
  // Must open the file chooser inside the tap, so no awaiting first.
  pickBackup: () => (blocked('backup:pick') ? Promise.reject(new Error(blocked('backup:pick'))) : pickBackupFile()),
  restoreBackup: () => call('backup:restore', async () => {
    if (!pendingRestore) throw new Error('Choose a backup file first.');
    const data = pendingRestore;
    pendingRestore = null;
    // Safety copy of the current data in app storage, in case the wrong file was restored.
    const safety = `backups/before-restore-${stampNow()}.json`;
    await Filesystem.writeFile({ path: safety, data: JSON.stringify(await store.exportData('Automatic copy before restore')),
      directory: Directory.Data, encoding: Encoding.UTF8, recursive: true });
    const summary = await store.importData(data);
    await security.refresh();
    return { ...summary, safetyCopy: safety };
  }),

  // Android print service (any installed printer, or "Save as PDF").
  print: () => call('print:print', async () => {
    const { doc } = printFrame();
    const thermal = doc.body.classList.contains('is-thermal');
    await InvoicePrint.print({ html: await invoiceHtml(), jobName: doc.title || 'Invoice', thermal });
    return true;
  }),

  // Make a PDF on the phone and open the Android share sheet (WhatsApp, Gmail, Drive …).
  savePdf: ({ fileName, thermal } = {}) => call('print:pdf', async () => {
    const { w, doc, sheet } = printFrame();
    const name = `${String(fileName || 'invoice').replace(/[^\w.-]+/g, '_')}.pdf`;
    doc.body.classList.remove('m-fit');
    doc.body.classList.add('m-pdf');
    let dataUri;
    try {
      const pxToMm = 25.4 / 96;
      const format = thermal ? [80, Math.max(100, Math.ceil(sheet.scrollHeight * pxToMm) + 4)] : 'a4';
      dataUri = await w.html2pdf().set({
        margin: 0,
        filename: name,
        image: { type: 'jpeg', quality: 0.95 },
        html2canvas: { scale: 2, backgroundColor: '#ffffff', logging: false },
        jsPDF: { unit: 'mm', format, orientation: 'portrait', compress: true },
        pagebreak: { mode: ['css', 'legacy'] },
      }).from(sheet).outputPdf('datauristring');
    } finally {
      doc.body.classList.remove('m-pdf');
      doc.body.classList.add('m-fit');
    }
    const data = dataUri.slice(dataUri.indexOf(',') + 1);
    await Filesystem.writeFile({ path: name, data, directory: Directory.Cache });
    const { uri } = await Filesystem.getUri({ path: name, directory: Directory.Cache });
    try {
      await Share.share({ title: name, files: [uri], dialogTitle: 'Share invoice PDF' });
    } catch (e) {
      if (!/cancel/i.test(e.message || '')) throw e;
    }
    return null; // nothing to report: the share sheet was the result
  }),

  openDeveloper: () => Promise.resolve(openOverlay('developer')),

  // License (kill switch)
  licenseStatus: () => call('license:status', () => license.status()),
  // Not serialised: a slow network must not hold up other calls.
  licenseCheck: () => ready.then(() => license.check()),
  onLicenseChanged: (cb) => { licenseListeners.push(cb); },

  // App lock
  lockStatus: () => call('lock:status', () => security.status()),
  unlock: (pin) => call('lock:unlock', () => security.unlock(pin)),
  lock: () => call('lock:lock', () => security.lock('manual')),
  setPin: (data) => call('security:setPin', () => security.setPin(data || {})),
  removePin: (data) => call('security:removePin', () => security.removePin(data || {})),
  onLockChanged: (cb) => { lockListeners.push(cb); },
  onLockRequest: () => {}, // desktop menu shortcut only

  // Android-only helpers used by mobile-shell.js and frame-shim.js
  __openPage: (page) => openOverlay(page),
  __closeOverlay: () => closeOverlay(),
  __hasOverlay: () => !!overlay,
  __activity: () => ready.then(() => security.activity()).catch(() => {}),
};

window.api = api;

// ---------------------------------------------------------------- activity + app lifecycle
let lastPing = 0;
const ping = () => {
  const now = Date.now();
  if (now - lastPing < 10000) return;
  lastPing = now;
  api.__activity();
};
for (const ev of ['pointerdown', 'keydown', 'touchstart', 'scroll', 'wheel']) {
  window.addEventListener(ev, ping, { capture: true, passive: true });
}

App.addListener('appStateChange', ({ isActive }) => {
  // Timers sleep while the app is in the background: check the idle time on return.
  if (isActive) ready.then(() => { security.checkIdle(); license.resumed(); }).catch(() => {});
});

App.addListener('backButton', () => {
  if (closeOverlay()) return;
  const dlg = document.querySelector('dialog[open]');
  if (dlg) return dlg.close();
  if (document.body.classList.contains('nav-open')) return document.body.classList.remove('nav-open');
  const menu = document.getElementById('prodMenu');
  if (menu && !menu.hidden) { menu.hidden = true; return; }
  App.minimizeApp();
});
