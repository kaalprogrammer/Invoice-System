const { app, BrowserWindow, ipcMain, dialog, Menu, shell, powerMonitor } = require('electron');
const path = require('path');
const fs = require('fs');
const QRCode = require('qrcode');
const db = require('./db');
const { createSecurity } = require('./security');
const { createLicense } = require('./license');

const RENDERER = path.join(__dirname, '..', 'renderer');
const PRELOAD = path.join(__dirname, '..', 'preload', 'preload.js');
const ICON = path.join(__dirname, '..', 'assets', 'icon.png');
const MAX_BACKUP_BYTES = 300 * 1024 * 1024;
const MAX_LOGO_BYTES = 1024 * 1024; // 1 MB

const APP_NAME = 'Invoice System';
const DATA_DIR = 'invoice-system';
const LEGACY_DATA_DIRS = ['kismat-billing', 'Kismat Billing']; // names used before the rename

app.setName(APP_NAME);
// Pin the data folder so the database location never depends on the display name.
app.setPath('userData', path.join(app.getPath('appData'), DATA_DIR));

// Copy the database from an older install (pre-rename) if this folder has none yet.
function migrateLegacyData() {
  const target = app.getPath('userData');
  if (fs.existsSync(path.join(target, 'billing.db'))) return;
  for (const dir of LEGACY_DATA_DIRS) {
    const src = path.join(app.getPath('appData'), dir);
    if (!fs.existsSync(path.join(src, 'billing.db'))) continue;
    fs.mkdirSync(target, { recursive: true });
    for (const f of ['billing.db', 'billing.db-wal', 'billing.db-shm']) {
      if (fs.existsSync(path.join(src, f))) fs.copyFileSync(path.join(src, f), path.join(target, f));
    }
    console.log(`Migrated database from ${src}`);
    return;
  }
}

let mainWindow;

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1000,
    minHeight: 640,
    title: APP_NAME,
    icon: ICON,
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  mainWindow.loadFile(path.join(RENDERER, 'index.html'));
}

function openPrintWindow(query) {
  const win = new BrowserWindow({
    width: 960,
    height: 1000,
    parent: mainWindow,
    title: `Invoice Preview - ${APP_NAME}`,
    icon: ICON,
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(RENDERER, 'print.html'), { query });
  // Return keyboard focus to the main window when the preview closes (on Linux the parent can
  // otherwise stay unfocused, so typing in the next field does nothing until you click the window).
  win.on('closed', () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus(); });
}

let developerWindow;
function openDeveloperWindow() {
  if (developerWindow && !developerWindow.isDestroyed()) return developerWindow.focus();
  developerWindow = new BrowserWindow({
    width: 460,
    height: 560,
    resizable: false,
    minimizable: false,
    maximizable: false,
    parent: mainWindow,
    modal: true,
    title: `Developer Details - ${APP_NAME}`,
    icon: ICON,
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  developerWindow.setMenuBarVisibility(false);
  developerWindow.loadFile(path.join(RENDERER, 'developer.html'));
}

let tutorialWindow;
function openTutorialWindow() {
  if (tutorialWindow && !tutorialWindow.isDestroyed()) return tutorialWindow.focus();
  tutorialWindow = new BrowserWindow({
    width: 1020,
    height: 740,
    minWidth: 760,
    minHeight: 500,
    title: `How to Use - ${APP_NAME}`,
    icon: ICON,
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  tutorialWindow.setMenuBarVisibility(false);
  tutorialWindow.loadFile(path.join(RENDERER, 'tutorial.html'));
}

// ---------- App lock ----------
function readRecovery() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'recovery.json'), 'utf8'));
  } catch {
    return { enabled: false };
  }
}
const security = createSecurity({
  db,
  recovery: readRecovery(),
  onLockChanged(locked, reason) {
    if (locked) {
      // Close every window that could show business data (print previews etc.).
      for (const w of BrowserWindow.getAllWindows()) {
        if (w !== mainWindow && w !== developerWindow && w !== tutorialWindow) w.close();
      }
    }
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('lock:changed', { locked, reason });
  },
});

// ---------- License (kill switch): see src/core/license-core.js ----------
const license = createLicense({
  app,
  db,
  onChanged(info) {
    if (!info.allowed) {
      // Same as locking: close every window that could show business data.
      for (const w of BrowserWindow.getAllWindows()) {
        if (w !== mainWindow && w !== developerWindow && w !== tutorialWindow) w.close();
      }
    }
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('license:changed', info);
  },
});

function readDeveloper() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'developer.json'), 'utf8'));
  } catch {
    return {};
  }
}

function registerIpc() {
  const handle = (channel, fn) =>
    ipcMain.handle(channel, async (_e, ...args) => {
      try {
        if (!license.isAllowed(channel)) throw new Error('This app is not activated on this device. Please contact the developer.');
        if (!security.isAllowedWhileLocked(channel)) throw new Error('App is locked. Enter your PIN to continue.');
        return { ok: true, data: await fn.apply({ win: BrowserWindow.fromWebContents(_e.sender) }, args) };
      } catch (err) {
        return { ok: false, error: err.message || String(err) };
      }
    });

  handle('app:info', () => ({
    name: APP_NAME,
    version: require('../../package.json').version,
    electron: process.versions.electron,
    dataPath: path.join(app.getPath('userData'), 'billing.db'),
    developer: readDeveloper(),
  }));
  // Only links to the web, mail and phone are allowed out of the app.
  handle('app:openExternal', (url) => {
    if (!/^(https?:|mailto:|tel:)/i.test(String(url))) throw new Error('Blocked link.');
    return shell.openExternal(url);
  });

  handle('app:openDeveloper', () => openDeveloperWindow());
  handle('license:status', () => license.status());
  handle('license:check', () => license.check());

  handle('lock:status', () => security.status());
  handle('lock:unlock', (pin) => security.unlock(pin));
  handle('lock:lock', () => security.lock('manual'));
  handle('lock:activity', () => security.activity());
  handle('security:setPin', (data) => security.setPin(data || {}));
  handle('security:removePin', (data) => security.removePin(data || {}));

  handle('company:get', () => db.getCompany());
  handle('company:save', async (data) => {
    const saved = await db.saveCompany(data);
    await security.refresh(); // picks up a changed auto-lock interval
    license.companyChanged(); // sends the new company details to the license server (throttled)
    return saved;
  });

  handle('company:pickLogo', async (kind) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: kind === 'qr' ? 'Select QR code image' : 'Select company logo',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'svg'] }],
    });
    if (res.canceled || !res.filePaths.length) return null;
    const file = res.filePaths[0];
    const buf = fs.readFileSync(file);
    if (buf.length > MAX_LOGO_BYTES) throw new Error('Image must be smaller than 1 MB.');
    const ext = path.extname(file).slice(1).toLowerCase();
    const mime = ext === 'svg' ? 'image/svg+xml' : ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
    return `data:${mime};base64,${buf.toString('base64')}`;
  });

  handle('invoice:save', (data) => db.saveInvoice(data));
  handle('invoice:get', (id) => db.getInvoice(Number(id)));
  handle('invoice:list', (filters) => db.listInvoices(filters));
  handle('invoice:delete', (id) => db.deleteInvoice(Number(id)));
  handle('invoice:preview', (id) => openPrintWindow({ id: String(Number(id)) }));
  handle('invoice:statement', (ids) => openPrintWindow({
    statement: '1',
    ids: (Array.isArray(ids) ? ids : []).map((n) => Number(n)).filter((n) => n > 0).join(','),
  }));

  // Sample-invoice preview from Company Settings, using settings that may not be saved yet.
  let previewDraft = null;
  handle('preview:open', (draft) => {
    previewDraft = draft;
    openPrintWindow({ sample: '1' });
  });
  handle('preview:draft', () => previewDraft);

  handle('qr:make', (text) => QRCode.toDataURL(String(text), { margin: 1, width: 360, errorCorrectionLevel: 'M' }));
  handle('product:list', () => db.listProducts());
  handle('product:save', (data) => db.saveProduct(data));
  handle('product:delete', (id) => db.deleteProduct(id));
  handle('payment:add', (data) => db.addPayment({ ...data, invoice_id: Number(data.invoice_id) }));
  handle('payment:delete', (id) => db.deletePayment(Number(id)));

  // Called from the print preview window.
  // ---- Backup / restore (same file format as the Android app)
  handle('dashboard:get', (opts) => db.getDashboard(opts || {}));
  handle('backup:export', async () => {
    const stamp = new Date().toISOString().slice(0, 10);
    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Save backup',
      defaultPath: path.join(app.getPath('documents'), `InvoiceSystem-backup-${stamp}.json`),
      filters: [{ name: 'Invoice System backup', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return null;
    const data = await db.exportData(`Desktop ${process.platform}`);
    fs.writeFileSync(res.filePath, JSON.stringify(data));
    return { file: res.filePath, counts: data.counts };
  });
  let pendingRestore = null;
  handle('backup:pick', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose a backup file to restore',
      properties: ['openFile'],
      filters: [{ name: 'Invoice System backup', extensions: ['json'] }, { name: 'All files', extensions: ['*'] }],
    });
    if (res.canceled || !res.filePaths.length) return null;
    const file = res.filePaths[0];
    if (fs.statSync(file).size > MAX_BACKUP_BYTES) throw new Error('This file is too large to be a backup.');
    let data;
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error('This file is not an Invoice System backup (not JSON).'); }
    const summary = db.checkBackup(data);
    pendingRestore = data;
    return { ...summary, file: path.basename(file) };
  });
  handle('backup:restore', async () => {
    if (!pendingRestore) throw new Error('Choose a backup file first.');
    const data = pendingRestore;
    pendingRestore = null;
    // Safety copy of the current data, in case the wrong file was restored.
    const dir = path.join(app.getPath('userData'), 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const safety = path.join(dir, `before-restore-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(safety, JSON.stringify(await db.exportData('Automatic copy before restore')));
    const summary = await db.importData(data);
    await security.refresh();
    return { ...summary, safetyCopy: safety };
  });

  handle('print:print', function () {
    const { win } = this;
    return new Promise((resolve, reject) => {
      win.webContents.print({ printBackground: true }, (success, reason) => {
        if (success || reason === 'cancelled') resolve(success);
        else reject(new Error(reason));
      });
    });
  });

  handle('print:pdf', async function ({ fileName, thermal }) {
    const { win } = this;
    const res = await dialog.showSaveDialog(win, {
      title: 'Save invoice as PDF',
      defaultPath: path.join(app.getPath('documents'), `${fileName || 'invoice'}.pdf`),
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (res.canceled || !res.filePath) return null;
    const pdf = await win.webContents.printToPDF({
      printBackground: true,
      pageSize: thermal ? { width: 3.15, height: 11.69 } : 'A4', // 80mm roll ≈ 3.15in
      margins: { marginType: 'none' },
    });
    fs.writeFileSync(res.filePath, pdf);
    return res.filePath;
  });
}

app.whenReady().then(async () => {
  migrateLegacyData();
  const dbPath = path.join(app.getPath('userData'), 'billing.db');
  await db.init(dbPath);
  console.log('Database:', dbPath);
  await security.start();
  await license.start();
  powerMonitor.on('resume', () => license.resumed()); // timers sleep with the computer
  registerIpc();

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'File',
        submenu: [
          {
            label: 'Lock App',
            accelerator: 'CmdOrCtrl+L',
            click: () => mainWindow && mainWindow.webContents.send('lock:request'),
          },
          { type: 'separator' },
          { role: 'quit' },
        ],
      },
      { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
      { label: 'View', submenu: [{ role: 'reload' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }] },
      {
        label: 'Help',
        submenu: [
          { label: 'How to Use (Tutorial)', accelerator: 'F1', click: openTutorialWindow },
          { type: 'separator' },
          { label: 'Developer Details', click: openDeveloperWindow },
        ],
      },
    ])
  );

  createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', async () => {
  await db.close();
  if (process.platform !== 'darwin') app.quit();
});
