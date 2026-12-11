#!/usr/bin/env node
// Installs (or removes) a Linux desktop launcher for running Invoice System from this
// source folder, so GNOME/KDE show the app's logo in the dock and app menu instead of a
// generic gear. The packaged .deb/AppImage builds create their own launcher.
//
//   node scripts/desktop-entry.js            install
//   node scripts/desktop-entry.js --remove   uninstall

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

if (process.platform !== 'linux') {
  console.log('Desktop launcher is only needed on Linux.');
  process.exit(0);
}

const ROOT = path.resolve(__dirname, '..');
const APP_ID = 'invoice-system';
const WM_CLASS = 'Invoice System'; // must equal the app name set in src/main/main.js

const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
const desktopFile = path.join(dataHome, 'applications', `${APP_ID}.desktop`);
const iconFile = path.join(dataHome, 'icons', 'hicolor', '512x512', 'apps', `${APP_ID}.png`);

function refreshCaches() {
  const run = (cmd, args) => { try { execFileSync(cmd, args, { stdio: 'ignore' }); } catch { /* optional */ } };
  run('update-desktop-database', [path.dirname(desktopFile)]);
  run('gtk-update-icon-cache', ['-f', '-t', path.join(dataHome, 'icons', 'hicolor')]);
}

if (process.argv.includes('--remove')) {
  for (const f of [desktopFile, iconFile]) {
    if (fs.existsSync(f)) { fs.unlinkSync(f); console.log(`Removed ${f}`); }
  }
  refreshCaches();
  process.exit(0);
}

const electronBin = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron');
if (!fs.existsSync(electronBin)) {
  console.error('Electron is not installed. Run "npm install" first.');
  process.exit(1);
}

fs.mkdirSync(path.dirname(iconFile), { recursive: true });
fs.copyFileSync(path.join(ROOT, 'src', 'assets', 'icon.png'), iconFile);

const q = (s) => `"${s.replace(/(["`$\\])/g, '\\$1')}"`;
fs.mkdirSync(path.dirname(desktopFile), { recursive: true });
fs.writeFileSync(desktopFile, [
  '[Desktop Entry]',
  'Type=Application',
  'Name=Invoice System',
  'Comment=GST invoice generator for retail outlets',
  `Exec=${q(electronBin)} ${q(ROOT)} --no-sandbox`,
  `Path=${ROOT}`,
  `Icon=${APP_ID}`,
  'Terminal=false',
  'Categories=Office;Finance;',
  'Keywords=invoice;billing;gst;',
  `StartupWMClass=${WM_CLASS}`,
  '',
].join('\n'));
fs.chmodSync(desktopFile, 0o755);
refreshCaches();

console.log(`Installed launcher: ${desktopFile}`);
console.log(`Installed icon:     ${iconFile}`);
console.log('Open "Invoice System" from the app menu, or restart it if it is already running.');
