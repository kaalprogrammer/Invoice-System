// Platform-neutral data layer: schema, migrations and all business rules (tax maths,
// invoice numbering, payments, products). Used by the desktop app (Node sqlite3 driver,
// src/main/db.js) and the Android app (Capacitor SQLite driver, mobile/src/sqlite-driver.js),
// so both behave exactly the same.
//
// A driver provides:  run(sql, params) -> { lastID, changes },  get(sql, params) -> row,
//                     all(sql, params) -> rows
function createStore(driver) {
  const run = (sql, params = []) => driver.run(sql, params);
  const get = (sql, params = []) => driver.get(sql, params);
  const all = (sql, params = []) => driver.all(sql, params);

  async function tx(fn) {
    await run('BEGIN IMMEDIATE');
    try {
      const result = await fn();
      await run('COMMIT');
      return result;
    } catch (e) {
      await run('ROLLBACK');
      throw e;
    }
  }

  const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

  async function init() {

    await run(`CREATE TABLE IF NOT EXISTS company (
      id               INTEGER PRIMARY KEY CHECK (id = 1),
      name             TEXT NOT NULL DEFAULT '',
      address          TEXT DEFAULT '',
      city             TEXT DEFAULT '',
      state            TEXT DEFAULT '',
      state_code       TEXT DEFAULT '',
      pincode          TEXT DEFAULT '',
      phone            TEXT DEFAULT '',
      email            TEXT DEFAULT '',
      gstin            TEXT DEFAULT '',
      pan              TEXT DEFAULT '',
      logo             TEXT DEFAULT '',          -- data URL (base64)
      invoice_prefix   TEXT DEFAULT 'INV-',
      next_invoice_no  INTEGER DEFAULT 1,
      tax_mode         TEXT DEFAULT 'invoice' CHECK (tax_mode IN ('line','invoice')),
      default_tax_rate REAL DEFAULT 18,
      round_off        INTEGER DEFAULT 1,
      print_format     TEXT DEFAULT 'A4' CHECK (print_format IN ('A4','thermal')),
      terms            TEXT DEFAULT '',
      footer_note      TEXT DEFAULT 'Thank you for shopping with us!'
    )`);
    await run('INSERT OR IGNORE INTO company (id) VALUES (1)');

    await run(`CREATE TABLE IF NOT EXISTS invoices (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_no       TEXT NOT NULL UNIQUE,
      invoice_date     TEXT NOT NULL,
      customer_name    TEXT DEFAULT '',
      customer_phone   TEXT DEFAULT '',
      customer_address TEXT DEFAULT '',
      customer_email   TEXT DEFAULT '',
      customer_gstin   TEXT DEFAULT '',
      tax_mode         TEXT NOT NULL CHECK (tax_mode IN ('line','invoice')),
      tax_rate         REAL DEFAULT 0,           -- used when tax_mode = 'invoice'
      igst             INTEGER DEFAULT 0,        -- 1 = inter-state (IGST), 0 = CGST+SGST
      export_invoice   INTEGER DEFAULT 0,        -- 1 = export / international (no GST shown)
      discount         REAL DEFAULT 0,           -- invoice-level discount amount (₹), off the subtotal
      subtotal         REAL NOT NULL,
      tax_total        REAL NOT NULL,
      round_off        REAL DEFAULT 0,
      grand_total      REAL NOT NULL,
      notes            TEXT DEFAULT '',
      created_at       TEXT DEFAULT (datetime('now','localtime')),
      updated_at       TEXT
    )`);

    await run(`CREATE TABLE IF NOT EXISTS invoice_items (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id    INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      sort          INTEGER NOT NULL,
      product_name  TEXT NOT NULL,
      description   TEXT DEFAULT '',
      hsn           TEXT DEFAULT '',
      unit_price    REAL NOT NULL,
      qty           REAL NOT NULL,
      subtotal      REAL NOT NULL,
      discount      REAL DEFAULT 0,
      tax_rate      REAL DEFAULT 0,
      tax_amount    REAL DEFAULT 0,
      total         REAL NOT NULL
    )`);
    await run('CREATE INDEX IF NOT EXISTS idx_items_invoice ON invoice_items(invoice_id)');

    await run(`CREATE TABLE IF NOT EXISTS products (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      name         TEXT NOT NULL,
      sku          TEXT DEFAULT '',
      sales_price  REAL NOT NULL DEFAULT 0 CHECK (sales_price >= 0),
      created_at   TEXT DEFAULT (datetime('now','localtime')),
      updated_at   TEXT
    )`);
    await run('CREATE UNIQUE INDEX IF NOT EXISTS idx_products_name ON products(name COLLATE NOCASE)');
    // Note: the `sku` column now holds an HSN/SAC code, which is NOT unique
    // (many products legitimately share the same HSN/SAC), so no unique index.

    await run(`CREATE TABLE IF NOT EXISTS payments (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id    INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      payment_date  TEXT NOT NULL,
      amount        REAL NOT NULL CHECK (amount > 0),
      mode          TEXT DEFAULT 'Cash',
      reference     TEXT DEFAULT '',
      created_at    TEXT DEFAULT (datetime('now','localtime'))
    )`);
    await run('CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments(invoice_id)');

    // Migration for databases created before payment tracking existed.
    const cols = await all('PRAGMA table_info(invoices)');
    if (!cols.some((c) => c.name === 'amount_paid')) {
      await run('ALTER TABLE invoices ADD COLUMN amount_paid REAL DEFAULT 0');
    }
    // Migration: customer email and export / international (no-GST) invoices.
    if (!cols.some((c) => c.name === 'customer_email')) {
      await run("ALTER TABLE invoices ADD COLUMN customer_email TEXT DEFAULT ''");
    }
    if (!cols.some((c) => c.name === 'export_invoice')) {
      await run('ALTER TABLE invoices ADD COLUMN export_invoice INTEGER DEFAULT 0');
    }
    // Migration: invoice-level discount amount.
    if (!cols.some((c) => c.name === 'discount')) {
      await run('ALTER TABLE invoices ADD COLUMN discount REAL DEFAULT 0');
    }

    // Migration: invoice layout options and QR code.
    const ccols = (await all('PRAGMA table_info(company)')).map((c) => c.name);
    if (!ccols.includes('layout')) await run("ALTER TABLE company ADD COLUMN layout TEXT DEFAULT '{}'");
    if (!ccols.includes('qr_image')) await run("ALTER TABLE company ADD COLUMN qr_image TEXT DEFAULT ''");
    if (!ccols.includes('upi_id')) await run("ALTER TABLE company ADD COLUMN upi_id TEXT DEFAULT ''");
    // Migration: app PIN lock (only a salted scrypt hash is stored) and auto-lock interval.
    if (!ccols.includes('pin_hash')) await run("ALTER TABLE company ADD COLUMN pin_hash TEXT DEFAULT ''");
    if (!ccols.includes('pin_salt')) await run("ALTER TABLE company ADD COLUMN pin_salt TEXT DEFAULT ''");
    if (!ccols.includes('lock_minutes')) await run('ALTER TABLE company ADD COLUMN lock_minutes INTEGER DEFAULT 5');

    // Migration: link invoice lines to the product they were picked from (name/price are still copied).
    const icols = (await all('PRAGMA table_info(invoice_items)')).map((c) => c.name);
    if (!icols.includes('product_id')) {
      await run('ALTER TABLE invoice_items ADD COLUMN product_id INTEGER REFERENCES products(id) ON DELETE SET NULL');
    }
    // Migration: per-line HSN/SAC code and per-line discount amount.
    if (!icols.includes('hsn')) await run("ALTER TABLE invoice_items ADD COLUMN hsn TEXT DEFAULT ''");
    if (!icols.includes('discount')) await run('ALTER TABLE invoice_items ADD COLUMN discount REAL DEFAULT 0');
    // Migration: HSN/SAC codes are not unique, so drop the old unique SKU index if present.
    await run('DROP INDEX IF EXISTS idx_products_sku');
    // Speeds up the product list's "used in invoices" count and product deletes.
    await run('CREATE INDEX IF NOT EXISTS idx_items_product ON invoice_items(product_id)');
    // Speeds up the invoice list/dashboard date filters at thousands of invoices.
    await run('CREATE INDEX IF NOT EXISTS idx_invoices_date ON invoices(invoice_date)');
  }

  // ---------- Products ----------
  function listProducts() {
    // LEFT JOIN + GROUP BY (with idx_items_product) instead of a per-product subquery,
    // so this stays fast with thousands of products and invoice lines.
    return all(
      `SELECT p.id, p.name, p.sku, p.sales_price, COUNT(i.id) AS times_sold
         FROM products p
         LEFT JOIN invoice_items i ON i.product_id = p.id
        GROUP BY p.id
        ORDER BY p.name COLLATE NOCASE`
    );
  }

  async function saveProduct(input) {
    const name = String(input.name || '').trim().replace(/\s+/g, ' ');
    const sku = String(input.sku || '').trim();
    const price = round2(input.sales_price);
    if (!name) throw new Error('Product name is required.');
    if (name.length > 200) throw new Error('Product name is too long (max 200 characters).');
    if (sku.length > 64) throw new Error('HSN/SAC code is too long (max 64 characters).');
    if (!Number.isFinite(price) || price < 0) throw new Error('Sales price must be 0 or more.');

    const id = input.id ? Number(input.id) : null;
    const dupName = await get('SELECT id FROM products WHERE name = ? COLLATE NOCASE AND id IS NOT ?', [name, id]);
    if (dupName) throw new Error(`A product named "${name}" already exists.`);
    // HSN/SAC codes are shared by many products, so they are not required to be unique.

    if (id) {
      const res = await run(
        "UPDATE products SET name = ?, sku = ?, sales_price = ?, updated_at = datetime('now','localtime') WHERE id = ?",
        [name, sku, price, id]
      );
      if (!res.changes) throw new Error('Product not found.');
      return get('SELECT id, name, sku, sales_price FROM products WHERE id = ?', [id]);
    }
    const { lastID } = await run('INSERT INTO products (name, sku, sales_price) VALUES (?,?,?)', [name, sku, price]);
    return get('SELECT id, name, sku, sales_price FROM products WHERE id = ?', [lastID]);
  }

  function deleteProduct(id) {
    // Past invoices keep their own copy of the name and price, so they are not affected.
    return run('DELETE FROM products WHERE id = ?', [Number(id)]);
  }

  // ---------- Payments ----------
  const EPS = 0.005;

  function paymentStatus(grandTotal, paid) {
    if (paid <= EPS) return 'unpaid';
    if (paid + EPS >= grandTotal) return 'paid';
    return 'partial';
  }

  async function refreshPaid(invoiceId) {
    const row = await get('SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE invoice_id = ?', [invoiceId]);
    await run('UPDATE invoices SET amount_paid = ? WHERE id = ?', [round2(row.paid), invoiceId]);
    return round2(row.paid);
  }

  async function insertPayment(invoiceId, p, grandTotal, alreadyPaid) {
    const amount = round2(p.amount);
    if (!(amount > 0)) throw new Error('Payment amount must be greater than 0.');
    const balance = round2(grandTotal - alreadyPaid);
    if (amount > balance + EPS) throw new Error(`Payment ₹${amount} is more than the balance due ₹${balance}.`);
    await run(
      'INSERT INTO payments (invoice_id, payment_date, amount, mode, reference) VALUES (?,?,?,?,?)',
      [invoiceId, p.payment_date, amount, p.mode || 'Cash', String(p.reference || '').trim()]
    );
    return refreshPaid(invoiceId);
  }

  function addPayment(p) {
    return tx(async () => {
      const inv = await get('SELECT id, grand_total, amount_paid FROM invoices WHERE id = ?', [p.invoice_id]);
      if (!inv) throw new Error('Invoice not found.');
      if (!p.payment_date) throw new Error('Select payment date.');
      await insertPayment(inv.id, p, inv.grand_total, inv.amount_paid);
      return getInvoice(inv.id);
    });
  }

  function deletePayment(id) {
    return tx(async () => {
      const pay = await get('SELECT invoice_id FROM payments WHERE id = ?', [id]);
      if (!pay) throw new Error('Payment not found.');
      await run('DELETE FROM payments WHERE id = ?', [id]);
      await refreshPaid(pay.invoice_id);
      return getInvoice(pay.invoice_id);
    });
  }

  // ---------- Company ----------
  async function getCompany() {
    const c = await get('SELECT * FROM company WHERE id = 1');
    try { c.layout = JSON.parse(c.layout || '{}'); } catch { c.layout = {}; }
    // Never hand the PIN hash to the UI; it only needs to know whether a PIN is set.
    c.has_pin = !!c.pin_hash;
    delete c.pin_hash;
    delete c.pin_salt;
    return c;
  }

  function getPinRecord() {
    return get('SELECT pin_hash, pin_salt, lock_minutes, name FROM company WHERE id = 1');
  }

  function setPinRecord(hash, salt) {
    return run('UPDATE company SET pin_hash = ?, pin_salt = ? WHERE id = 1', [hash, salt]);
  }

  const COMPANY_FIELDS = [
    'name', 'address', 'city', 'state', 'state_code', 'pincode', 'phone', 'email',
    'gstin', 'pan', 'logo', 'invoice_prefix', 'next_invoice_no', 'tax_mode',
    'default_tax_rate', 'round_off', 'print_format', 'terms', 'footer_note',
    'layout', 'qr_image', 'upi_id', 'lock_minutes',
  ];

  async function saveCompany(data) {
    const fields = COMPANY_FIELDS.filter((f) => f in data);
    if (!fields.length) return getCompany();
    const sets = fields.map((f) => `${f} = ?`).join(', ');
    const values = fields.map((f) => (f === 'layout' && typeof data[f] === 'object' ? JSON.stringify(data[f]) : data[f]));
    await run(`UPDATE company SET ${sets} WHERE id = 1`, values);
    return getCompany();
  }

  // ---------- Invoice calculation ----------
  function computeInvoice(input, roundOffEnabled) {
    // Export / international invoices carry no GST at all.
    const exportInvoice = input.export_invoice ? 1 : 0;
    const taxMode = input.tax_mode === 'line' ? 'line' : 'invoice';
    // First pass: per-line gross, line discount and the taxable value after the line discount.
    const items = (input.items || [])
      .filter((it) => String(it.product_name || '').trim())
      .map((it, i) => {
        const unitPrice = round2(it.unit_price || 0);
        const qty = Number(it.qty) || 0;
        const subtotal = round2(unitPrice * qty);
        let discount = round2(it.discount || 0);
        if (discount < 0) discount = 0;
        if (discount > subtotal) discount = subtotal;      // a line discount cannot exceed the line
        const taxableLine = round2(subtotal - discount);
        const taxRate = exportInvoice ? 0 : (taxMode === 'line' ? Number(it.tax_rate) || 0 : 0);
        return {
          sort: i,
          product_name: String(it.product_name).trim(),
          description: String(it.description || '').trim(),
          hsn: String(it.hsn || '').trim(),
          unit_price: unitPrice,
          qty,
          subtotal,
          discount,
          taxableLine,
          tax_rate: taxRate,
          product_id: Number(it.product_id) > 0 ? Number(it.product_id) : null,
        };
      });

    if (!items.length) throw new Error('Add at least one product.');
    for (const it of items) {
      if (it.qty <= 0) throw new Error(`Quantity must be greater than 0 for "${it.product_name}".`);
      if (it.unit_price < 0) throw new Error(`Unit price cannot be negative for "${it.product_name}".`);
    }

    const subtotal = round2(items.reduce((s, it) => s + it.subtotal, 0));
    const afterLine = round2(items.reduce((s, it) => s + it.taxableLine, 0)); // subtotal - all line discounts
    let invoiceDiscount = round2(input.discount || 0);
    if (invoiceDiscount < 0) invoiceDiscount = 0;
    if (invoiceDiscount > afterLine) invoiceDiscount = afterLine;             // cannot exceed the taxable amount
    const taxableBase = round2(afterLine - invoiceDiscount);

    // Apportion the invoice-level discount across lines (proportional to each line's taxable value)
    // so GST stays correct per rate. The last line absorbs any rounding remainder.
    let allocatedNet = 0;
    items.forEach((it, idx) => {
      let net;
      if (idx === items.length - 1 || afterLine <= 0) {
        net = round2(taxableBase - allocatedNet);
      } else {
        const share = it.taxableLine / afterLine;
        net = round2(it.taxableLine - invoiceDiscount * share);
      }
      it.net_taxable = net;
      it.tax_amount = round2((net * it.tax_rate) / 100);
      it.total = round2(net + it.tax_amount);
      allocatedNet = round2(allocatedNet + net);
      delete it.taxableLine;
      delete it.net_taxable;
    });

    const taxRate = exportInvoice ? 0 : (taxMode === 'invoice' ? Number(input.tax_rate) || 0 : 0);
    const taxTotal = exportInvoice
      ? 0
      : taxMode === 'line'
        ? round2(items.reduce((s, it) => s + it.tax_amount, 0))
        : round2((taxableBase * taxRate) / 100);
    const raw = round2(taxableBase + taxTotal);
    const grand = roundOffEnabled ? Math.round(raw) : raw;

    return {
      tax_mode: taxMode,
      tax_rate: taxRate,
      export_invoice: exportInvoice,
      discount: invoiceDiscount,
      subtotal,
      tax_total: taxTotal,
      round_off: round2(grand - raw),
      grand_total: grand,
      items,
    };
  }

  async function insertItems(invoiceId, items) {
    for (const it of items) {
      await run(
        `INSERT INTO invoice_items
          (invoice_id, sort, product_name, description, hsn, unit_price, qty, subtotal, discount, tax_rate, tax_amount, total, product_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [invoiceId, it.sort, it.product_name, it.description, it.hsn || '', it.unit_price, it.qty,
          it.subtotal, it.discount || 0, it.tax_rate, it.tax_amount, it.total, it.product_id]
      );
    }
  }

  // ---------- Invoices ----------
  async function saveInvoice(input) {
    return tx(async () => {
      const company = await getCompany();
      const calc = computeInvoice(input, !!company.round_off);
      const header = [
        input.invoice_date,
        input.customer_name || '',
        input.customer_phone || '',
        input.customer_address || '',
        (input.customer_email || '').trim(),
        (input.customer_gstin || '').toUpperCase(),
        calc.tax_mode,
        calc.tax_rate,
        input.igst ? 1 : 0,
        calc.export_invoice,
        calc.discount,
        calc.subtotal,
        calc.tax_total,
        calc.round_off,
        calc.grand_total,
        input.notes || '',
      ];

      if (input.id) {
        const existing = await get('SELECT id, amount_paid FROM invoices WHERE id = ?', [input.id]);
        if (!existing) throw new Error('Invoice not found.');
        if (existing.amount_paid > calc.grand_total + EPS) {
          throw new Error(
            `New total ₹${calc.grand_total} is less than the amount already paid ₹${existing.amount_paid}. ` +
            'Remove payments from this invoice first.'
          );
        }
        await run(
          `UPDATE invoices SET invoice_date=?, customer_name=?, customer_phone=?, customer_address=?,
             customer_email=?, customer_gstin=?, tax_mode=?, tax_rate=?, igst=?, export_invoice=?,
             discount=?, subtotal=?, tax_total=?, round_off=?,
             grand_total=?, notes=?, updated_at=datetime('now','localtime')
           WHERE id = ?`,
          [...header, input.id]
        );
        await run('DELETE FROM invoice_items WHERE invoice_id = ?', [input.id]);
        await insertItems(input.id, calc.items);
        return input.id;
      }

      // Allocate the next free invoice number (skips any already used).
      let n = Number(company.next_invoice_no) || 1;
      let invoiceNo;
      for (;;) {
        invoiceNo = `${company.invoice_prefix || ''}${String(n).padStart(4, '0')}`;
        const clash = await get('SELECT 1 FROM invoices WHERE invoice_no = ?', [invoiceNo]);
        if (!clash) break;
        n += 1;
      }

      const { lastID } = await run(
        `INSERT INTO invoices (invoice_date, customer_name, customer_phone, customer_address,
           customer_email, customer_gstin, tax_mode, tax_rate, igst, export_invoice,
           discount, subtotal, tax_total, round_off, grand_total,
           notes, invoice_no)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [...header, invoiceNo]
      );
      await insertItems(lastID, calc.items);
      if (input.payment && Number(input.payment.amount) > 0) {
        const p = { ...input.payment, payment_date: input.payment.payment_date || input.invoice_date };
        await insertPayment(lastID, p, calc.grand_total, 0);
      }
      await run('UPDATE company SET next_invoice_no = ? WHERE id = 1', [n + 1]);
      return lastID;
    });
  }

  async function getInvoice(id) {
    const invoice = await get('SELECT * FROM invoices WHERE id = ?', [id]);
    if (!invoice) return null;
    invoice.items = await all('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY sort', [id]);
    invoice.payments = await all('SELECT * FROM payments WHERE invoice_id = ? ORDER BY payment_date, id', [id]);
    invoice.balance = round2(invoice.grand_total - invoice.amount_paid);
    invoice.status = paymentStatus(invoice.grand_total, invoice.amount_paid);
    return invoice;
  }

  const STATUS_SQL = {
    unpaid: `amount_paid <= ${EPS}`,
    partial: `amount_paid > ${EPS} AND amount_paid + ${EPS} < grand_total`,
    paid: `amount_paid > ${EPS} AND amount_paid + ${EPS} >= grand_total`,
    due: `amount_paid + ${EPS} < grand_total`,
  };

  async function listInvoices({ search = '', from = '', to = '', status = '' } = {}) {
    const where = [];
    const params = [];
    if (search) {
      where.push('(invoice_no LIKE ? OR customer_name LIKE ? OR customer_phone LIKE ?)');
      const s = `%${search}%`;
      params.push(s, s, s);
    }
    if (from) { where.push('invoice_date >= ?'); params.push(from); }
    if (to) { where.push('invoice_date <= ?'); params.push(to); }
    if (STATUS_SQL[status]) where.push(STATUS_SQL[status]);
    const rows = await all(
      `SELECT id, invoice_no, invoice_date, customer_name, customer_phone, tax_mode,
              subtotal, tax_total, grand_total, amount_paid
         FROM invoices ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY id DESC LIMIT 500`,
      params
    );
    for (const r of rows) {
      r.balance = round2(r.grand_total - r.amount_paid);
      r.status = paymentStatus(r.grand_total, r.amount_paid);
    }
    return rows;
  }

  function deleteInvoice(id) {
    return run('DELETE FROM invoices WHERE id = ?', [id]);
  }

  // ---------------------------------------------------------------- home dashboard
  // today = 'YYYY-MM-DD' from the device's local clock.
  async function getDashboard({ today } = {}) {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(today)) ? today : new Date().toISOString().slice(0, 10);
    const month = `${day.slice(0, 7)}-%`;
    const sales = (where, p) => get(
      `SELECT COUNT(*) AS count, COALESCE(SUM(grand_total), 0) AS total FROM invoices WHERE ${where}`, p);
    const [todayRow, monthRow, dueRow, collected, products, recent] = await Promise.all([
      sales('invoice_date = ?', [day]),
      sales('invoice_date LIKE ?', [month]),
      get(`SELECT COUNT(*) AS count, COALESCE(SUM(grand_total - amount_paid), 0) AS total
             FROM invoices WHERE ${STATUS_SQL.due}`),
      get('SELECT COALESCE(SUM(amount), 0) AS total FROM payments WHERE payment_date LIKE ?', [month]),
      get('SELECT COUNT(*) AS count FROM products'),
      listRecent(),
    ]);
    return {
      today: { count: todayRow.count, total: round2(todayRow.total) },
      month: { count: monthRow.count, total: round2(monthRow.total), collected: round2(collected.total) },
      due: { count: dueRow.count, total: round2(dueRow.total) },
      products: products.count,
      recent,
    };
  }

  async function listRecent() {
    const rows = await all(
      `SELECT id, invoice_no, invoice_date, customer_name, grand_total, amount_paid
         FROM invoices ORDER BY id DESC LIMIT 6`);
    for (const r of rows) {
      r.balance = round2(r.grand_total - r.amount_paid);
      r.status = paymentStatus(r.grand_total, r.amount_paid);
    }
    return rows;
  }

  // ---------------------------------------------------------------- backup / restore
  // One JSON file with every table. The same file restores on desktop and Android.
  // The device's own PIN and auto-lock time are never exported or overwritten.
  const BACKUP_APP = 'Invoice System';
  const BACKUP_FORMAT = 1;
  const BACKUP_TABLES = ['company', 'products', 'invoices', 'invoice_items', 'payments'];
  const PRIVATE_COMPANY_COLS = ['pin_hash', 'pin_salt', 'lock_minutes'];

  async function columnsOf(table) {
    return (await all(`PRAGMA table_info(${table})`)).map((c) => c.name);
  }

  // Insert many rows with few statements (multi-row VALUES), so restoring a large backup is
  // fast: one database round-trip per ~80 rows instead of one per row. Rows are grouped by
  // their column set (a backup's rows all share one), and chunked to stay under SQLite's
  // 999-parameter limit.
  async function bulkInsert(table, prepared) {
    let i = 0;
    while (i < prepared.length) {
      const names = prepared[i].names;
      const sig = names.join(',');
      const maxRows = Math.max(1, Math.floor(900 / Math.max(1, names.length)));
      const group = [];
      while (i < prepared.length && prepared[i].names.join(',') === sig && group.length < maxRows) {
        group.push(prepared[i].row);
        i += 1;
      }
      const oneRow = `(${names.map(() => '?').join(',')})`;
      const params = [];
      for (const r of group) for (const n of names) params.push(r[n]);
      await run(`INSERT INTO ${table} (${names.join(',')}) VALUES ${group.map(() => oneRow).join(',')}`, params);
    }
  }

  async function exportData(source = '') {
    const tables = {};
    for (const t of BACKUP_TABLES) {
      const rows = await all(`SELECT * FROM ${t} ORDER BY id`);
      if (t === 'company') rows.forEach((r) => PRIVATE_COMPANY_COLS.forEach((c) => delete r[c]));
      tables[t] = rows;
    }
    return {
      app: BACKUP_APP,
      format: BACKUP_FORMAT,
      created_at: new Date().toISOString(),
      source,
      counts: backupCounts(tables),
      tables,
    };
  }

  function backupCounts(tables) {
    return {
      products: tables.products.length,
      invoices: tables.invoices.length,
      payments: tables.payments.length,
    };
  }

  // Checks a parsed backup file and returns a short summary to show before restoring.
  function checkBackup(data) {
    const bad = (why) => { throw new Error(`This is not a valid Invoice System backup file (${why}).`); };
    if (!data || typeof data !== 'object') bad('not JSON data');
    if (data.app !== BACKUP_APP) bad('made by another app');
    if (!Number.isInteger(data.format) || data.format > BACKUP_FORMAT) bad('made by a newer version of the app; update the app first');
    const t = data.tables;
    if (!t || typeof t !== 'object') bad('no data');
    for (const name of BACKUP_TABLES) {
      if (!Array.isArray(t[name])) bad(`missing ${name}`);
      for (const row of t[name]) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) bad(`damaged ${name} row`);
        if (!Number.isInteger(row.id) || row.id < 1) bad(`damaged ${name} id`);
        for (const v of Object.values(row)) {
          if (v !== null && !['string', 'number'].includes(typeof v)) bad(`damaged value in ${name}`);
        }
      }
    }
    const company = t.company[0] || {};
    return {
      created_at: String(data.created_at || ''),
      source: String(data.source || ''),
      company: String(company.name || ''),
      counts: backupCounts(t),
    };
  }

  // Replaces ALL data on this device with the backup (one transaction: all or nothing).
  async function importData(data) {
    const summary = checkBackup(data);
    const t = data.tables;
    const productIds = new Set(t.products.map((r) => r.id));
    const invoiceIds = new Set(t.invoices.map((r) => r.id));

    await tx(async () => {
      const keep = await get(`SELECT ${PRIVATE_COMPANY_COLS.join(', ')} FROM company WHERE id = 1`);
      await run('DELETE FROM payments');
      await run('DELETE FROM invoice_items');
      await run('DELETE FROM invoices');
      await run('DELETE FROM products');
      await run('DELETE FROM company');

      for (const table of BACKUP_TABLES) {
        const cols = new Set(await columnsOf(table)); // only columns this version knows (safe names)
        const prepared = [];
        for (const src of t[table]) {
          const row = { ...src };
          if (table === 'company') {
            if (row.id !== 1) continue;
            PRIVATE_COMPANY_COLS.forEach((c) => { row[c] = keep ? keep[c] : null; });
            if (row.lock_minutes == null) row.lock_minutes = 5;
            if (row.pin_hash == null) { row.pin_hash = ''; row.pin_salt = ''; }
          }
          if ((table === 'invoice_items' || table === 'payments') && !invoiceIds.has(row.invoice_id)) {
            throw new Error(`Backup file is damaged: ${table} row ${row.id} has no invoice.`);
          }
          if (table === 'invoice_items' && row.product_id != null && !productIds.has(row.product_id)) row.product_id = null;
          prepared.push({ names: Object.keys(row).filter((k) => cols.has(k)), row });
        }
        await bulkInsert(table, prepared);
      }
      // A backup always has the company row; make sure one exists anyway.
      await run(`INSERT OR IGNORE INTO company (id, pin_hash, pin_salt, lock_minutes) VALUES (1, ?, ?, ?)`,
        [keep ? keep.pin_hash : '', keep ? keep.pin_salt : '', keep ? keep.lock_minutes : 5]);
    });
    return summary;
  }

  return {
    init, getCompany, saveCompany, saveInvoice, getInvoice, listInvoices, deleteInvoice,
    computeInvoice, addPayment, deletePayment, listProducts, saveProduct, deleteProduct,
    getPinRecord, setPinRecord, getDashboard, exportData, checkBackup, importData,
  };
}

module.exports = { createStore };
