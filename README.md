# Invoice System

> **New computer?** Follow [SETUP.txt](SETUP.txt): install, build and troubleshooting for the desktop and Android apps.

An Electron desktop app that creates GST invoices for Indian retail outlets. It stores data in SQLite3.

## Run

```bash
npm install
npm start            # Windows / macOS
npm run start:linux  # Linux dev (avoids the chrome-sandbox SUID error)
npm run dist         # build an installer (AppImage/deb on Linux, NSIS on Windows)
```

If the app fails to load `sqlite3` under Electron, run `npm run rebuild`.

### Linux: dock icon and app menu (when running from source)

```bash
npm run desktop:install   # adds "Invoice System" to the app menu, with the logo in the dock
npm run desktop:remove    # removes it
```

GNOME/KDE take the dock icon from a `.desktop` launcher whose `StartupWMClass` matches the window class (`Invoice System`), not from the window itself. Without a launcher you see a generic gear icon. Builds installed from the `.deb` or AppImage create their own launcher, so they don't need this.

## Features

- **Company Settings**: name, address, state (sets the GST state code), PIN code, phone, email, GSTIN, PAN, and a logo (PNG/JPG/SVG/WebP under 1 MB, stored in the DB).
- **Invoice layout & live preview**: the Company Settings screen shows a live preview of a sample invoice that updates as you change settings. **Full Preview / Test PDF** opens that sample so you can test-print it or save it as a PDF.
  - Layout options: template (Classic / Modern / Minimal), accent colour, font size, logo position and size, invoice title, signature label, which sections to show, and bank details.
  - The settings preview and real printouts use the same code ([invoice-render.js](src/renderer/invoice-render.js)), so they always match.
- **QR code on invoices**: either upload your own QR image, or have the app make a UPI QR for each invoice with the amount due filled in (needs your UPI ID). The QR can be hidden on fully paid invoices.
- **Tax configuration**:
  - *Whole invoice*: one GST rate applied to the subtotal.
  - *Per line item*: each product has its own GST rate. The printout shows tax for each line and a summary by rate.
  - Every invoice keeps the tax mode it was created with, so reprints of old invoices look the same after you change the setting.
  - Tax is split as CGST + SGST, or shown as IGST for inter-state supply. IGST is ticked automatically when the customer's GSTIN is from another state.
  - You can turn on rounding of the grand total to the nearest rupee.
- **PIN lock**: set a 4-digit PIN in Company Settings → Security. Once set, the app opens on an unlock screen, can be locked from the sidebar (🔒 Lock App) or with Ctrl+L, and locks itself after a chosen idle time (1–60 minutes or never; default 5).
  - The PIN is stored only as a salted scrypt hash.
  - While locked, the main process refuses every data request and closes print windows ([src/main/security.js](src/main/security.js)).
  - Easy PINs like 0000 or 1234 are rejected. After 5 wrong tries, PIN entry pauses for 30 seconds, and the pause doubles each time it happens again.
  - **Forgot PIN:** close the app and run `npm run reset-pin -- --yes`. This clears only the PIN; invoices, products and settings are kept.
- **Products**: a product list (Name, SKU, Sales Price) on its own screen, with search, add, edit and delete. Names and SKUs must be unique, ignoring upper/lower case. Each invoice keeps its own copy of the name and price, so editing or deleting a product never changes past invoices.
  - On the invoice, the Product Name box is a searchable dropdown (by name or SKU, keyboard-friendly). Picking a product fills in the name and price.
  - If a typed name isn't in the list, you can create the product right there. It takes two steps (enter details, then confirm), and nothing is saved until you confirm.
- **Invoice entry**: product name, description (optional), unit price, qty, and a subtotal that is calculated for you. Ctrl+Enter, or Enter in the last Qty box, adds a row.
- **Payments**: each invoice is **Unpaid**, **Partial Paid** or **Paid**. The status is worked out from the payments recorded against it (date, amount, mode, reference).
  - When creating an invoice, choose Paid, Partial (enter the amount received) or Unpaid. Paid is the default.
  - When more money comes in later, open **Invoices → Payment** and record it. You can record several part-payments, and a wrong entry can be removed.
  - An invoice can't be overpaid, and it can't be edited to a total below what has already been paid.
  - The printout shows a PAID / PARTIALLY PAID / UNPAID stamp, plus Amount Paid and Balance Due.
- **Invoices list**: search by number, customer or mobile, and filter by date or payment status. "Balance due" shows Unpaid and Partial together. The list shows Paid and Balance columns with totals. Each invoice can be printed, edited or deleted.
- **Print**: A4 tax invoice or an 80mm thermal receipt. You can print directly or save as a PDF. The amount is also printed in words using the Indian system (lakh/crore).

## Backup & Restore

**Company Settings → Backup & Restore** saves everything in one JSON file: company settings, products, invoices and payments.

- **Same file on both apps.** A backup made on the phone restores on the desktop, and the other way round.
- **Restore replaces all data** on that device, after two confirmations.
- **Automatic safety copy.** Before restoring, the app saves a copy of the current data to `backups/before-restore-*.json` in its data folder.
- **The PIN stays on the device.** The PIN hash and auto-lock time are never exported, and each device keeps its own.
- **On the phone**, Create Backup saves to `Documents/InvoiceSystem` and opens the share sheet.
- The format and checks are in [src/core/db-core.js](src/core/db-core.js) (`exportData`, `checkBackup`, `importData`).

## Tutorial

**Help → How to Use (Tutorial)** (or **F1**) opens a built-in user guide. It covers setup, tax modes, creating invoices, payments, printing, managing invoices, keyboard shortcuts, backup and FAQs, and has a search box. The content is in [src/renderer/tutorial.html](src/renderer/tutorial.html). Update it when features change.

## Developer details

**Help → Developer Details** shows the app version and the developer's contact details, which are read from [src/config/developer.json](src/config/developer.json). Phone, email and website are clickable. Leave a field empty to hide that row.

## License check (kill switch)

Both apps check their license with the **License Control** site (`../../secure_payments_app`, hosted on Vercel) when they start and once a day. They send the device ID, device type (Desktop/APK), device name, app version and the company details (name, address, phone, email, GSTIN, PAN), and get back a signed status:

- **Free Tier**: the first check starts a 3-day trial. A banner shows the days left.
- **Payment Required** (trial over), **Pause**, **Permanent Block**: a full-screen page explains the problem and shows the developer's contact details from `developer.json`. **Check again** asks the server right away. All data calls are refused, but no data is deleted.
- **Active**: normal use.
- Without internet the last signed status is used for up to 7 days.

Settings are in [src/config/license.json](src/config/license.json): `enabled`, `serverUrl` (the Vercel URL), `publicKey` (from `npm run keys` in secure_payments_app), `offlineGraceDays`, `checkEveryHours`. **The check is off until `serverUrl` is set.** The Android build adds the server to the page's CSP automatically.

Code: [src/core/license-core.js](src/core/license-core.js) (shared), [src/main/license.js](src/main/license.js) (desktop), `mobile/src/api-mobile.js` + `DeviceInfoPlugin.java` (Android). To test the desktop app against a local server: `LICENSE_SERVER_URL=http://localhost:3000 npm run start:linux`.

## Data

The database file is `billing.db` in the Electron userData folder:
- Linux: `~/.config/invoice-system/`
- Windows: `%APPDATA%\invoice-system\`
- Android: inside the app's private storage (`invoice_systemSQLite.db`). Uninstalling the app deletes it.

## Android app (APK)

The `mobile/` folder builds the same app for Android phones with Capacitor. It has the same screens and business rules, and keeps its **own offline database on the phone** (no sync with the desktop).

- The app opens on a Home dashboard showing today's sales, this month's totals, balance due, quick actions and recent invoices. Save buttons sit in a bottom action bar.
- On the phone, Print opens the Android print service, and Share PDF creates the PDF and opens the share sheet.
- The ☰ menu also has How to Use and Developer Details.
- The PIN lock, idle lock and rate limit work the same as on desktop. The PIN is stored as a PBKDF2 hash.

Build it with the following commands. It needs JDK 21 and the Android SDK. The build uses `JAVA_HOME` / `ANDROID_HOME` if they are set, otherwise `~/Android/jdk-21` and `~/Android/Sdk`.

```bash
cd mobile
npm install
npm run apk          # -> mobile/InvoiceSystem.apk
```

Other mobile commands:
- `npm run build:web` rebuilds `mobile/www` from `src/renderer`. Run it, or `npm run sync`, after any change to the screens.
- `npm run icons` regenerates the launcher icons and splash from `src/assets/icon.png`.

Install the APK on a phone with `adb install -r app-debug.apk`, or copy the file to the phone and open it.

The debug APK works on any phone but is signed with a debug key. For the Play Store, or so that later updates install over the current one on every phone, create a release keystore and build with `npm run apk:release`. **Keep the keystore safe**: an update signed with a different key cannot install over the old app without uninstalling it, and uninstalling deletes its data.

## Structure

```
src/core/db-core.js       SQLite schema, invoice calculation, queries  (shared: desktop + Android)
src/core/security-core.js PIN lock, rate limit, idle lock              (shared: desktop + Android)
src/core/license-core.js  license check / kill switch                 (shared: desktop + Android)
src/main/main.js          window, IPC, logo picker, print/PDF
src/main/db.js            desktop driver (node sqlite3) for db-core
src/main/security.js      desktop PIN hashing (scrypt) for security-core
src/preload/preload.js    safe API bridge (contextIsolation on)
src/renderer/             UI (index.*), print preview (print.*), shared helpers (common.js)  (shared)
mobile/src/api-mobile.js  Android version of the preload + main process (same window.api)
mobile/src/sqlite-driver.js  Android driver (@capacitor-community/sqlite) for db-core
mobile/src/*.css, mobile-shell.js, frame-shim.js  phone layout, menu, overlays
mobile/scripts/build-web.js  copies src/renderer into mobile/www and injects the Android layer
mobile/android/           native project (InvoicePrintPlugin.java = Android printing)
```
