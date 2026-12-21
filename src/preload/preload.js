const { contextBridge, ipcRenderer } = require('electron');

// Every call resolves to the data or throws an Error with the main-process message.
const call = async (channel, ...args) => {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (!res.ok) throw new Error(res.error);
  return res.data;
};

contextBridge.exposeInMainWorld('api', {
  appInfo: () => call('app:info'),
  openExternal: (url) => call('app:openExternal', url),
  openDeveloper: () => call('app:openDeveloper'),

  getCompany: () => call('company:get'),
  saveCompany: (data) => call('company:save', data),
  pickLogo: () => call('company:pickLogo', 'logo'),
  pickQr: () => call('company:pickLogo', 'qr'),
  makeQr: (text) => call('qr:make', text),
  openSamplePreview: (draft) => call('preview:open', draft),
  getPreviewDraft: () => call('preview:draft'),

  saveInvoice: (data) => call('invoice:save', data),
  getInvoice: (id) => call('invoice:get', id),
  listInvoices: (filters) => call('invoice:list', filters),
  deleteInvoice: (id) => call('invoice:delete', id),
  previewInvoice: (id) => call('invoice:preview', id),
  previewStatement: (ids) => call('invoice:statement', ids),
  listProducts: () => call('product:list'),
  saveProduct: (data) => call('product:save', data),
  deleteProduct: (id) => call('product:delete', id),
  addPayment: (data) => call('payment:add', data),
  deletePayment: (id) => call('payment:delete', id),

  getDashboard: (opts) => call('dashboard:get', opts),
  exportBackup: () => call('backup:export'),
  pickBackup: () => call('backup:pick'),
  restoreBackup: () => call('backup:restore'),

  print: () => call('print:print'),
  savePdf: (opts) => call('print:pdf', opts),

  // License (kill switch)
  licenseStatus: () => call('license:status'),
  licenseCheck: () => call('license:check'),
  onLicenseChanged: (cb) => ipcRenderer.on('license:changed', (_e, info) => cb(info)),

  // App lock
  lockStatus: () => call('lock:status'),
  unlock: (pin) => call('lock:unlock', pin),
  lock: () => call('lock:lock'),
  setPin: (data) => call('security:setPin', data),
  removePin: (data) => call('security:removePin', data),
  onLockChanged: (cb) => ipcRenderer.on('lock:changed', (_e, info) => cb(info)),
  onLockRequest: (cb) => ipcRenderer.on('lock:request', () => cb()),
});

// Report user activity (from every window) to the auto-lock timer, at most every 10 seconds.
let lastPing = 0;
const ping = () => {
  const now = Date.now();
  if (now - lastPing < 10000) return;
  lastPing = now;
  ipcRenderer.invoke('lock:activity').catch(() => {});
};
for (const ev of ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart']) {
  window.addEventListener(ev, ping, { capture: true, passive: true });
}
