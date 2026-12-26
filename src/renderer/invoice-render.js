/* Shared invoice renderer: used by the print window and the live preview in Company Settings,
   so what you see in the preview is exactly what prints. Requires common.js. */
/* global fmt, fmtQty, round2, esc, fmtDate, numberToWordsIN, todayISO */

const DEFAULT_LAYOUT = {
  template: 'classic',          // classic | modern | minimal
  accent: '#1f3b6e',
  font_size: 'normal',          // small | normal | large
  logo_position: 'left',        // left | center | right
  logo_size: 'medium',          // small | medium | large
  title: '',                    // empty = automatic (TAX INVOICE / INVOICE)
  signature_label: 'Authorised Signatory',
  show_logo: true,
  show_watermark: false,         // logo shown faintly in the page background
  show_customer_email: false,    // show the Customer Email field on invoices
  enable_export: false,          // allow export / international (no-GST) invoices
  show_description: true,
  show_words: true,
  show_tax_summary: true,
  show_stamp: true,
  show_signature: true,
  show_terms: true,
  show_footer: true,
  show_generated: true,
  bank_details: '',
  qr_mode: 'none',              // none | image | upi
  qr_caption: 'Scan & Pay',
  qr_size: 'medium',            // small | medium | large
  qr_hide_paid: true,
};

const UPI_RE = /^[\w.-]{2,256}@[a-zA-Z][a-zA-Z0-9.-]{1,64}$/;

function getLayout(company) {
  const L = { ...DEFAULT_LAYOUT, ...((company && company.layout) || {}) };
  if (!/^#[0-9a-f]{6}$/i.test(L.accent)) L.accent = DEFAULT_LAYOUT.accent;
  return L;
}

// ------------------------------------------------------------------ QR code
/** Which QR to print on this invoice: 'image', 'upi' or null. */
function qrKind(c, inv, L = getLayout(c)) {
  if (L.qr_mode === 'none') return null;
  if (L.qr_hide_paid && inv.status === 'paid') return null;
  if (L.qr_mode === 'image') return c.qr_image ? 'image' : null;
  if (L.qr_mode === 'upi') return UPI_RE.test(c.upi_id || '') ? 'upi' : null;
  return null;
}

function qrAmount(inv) {
  return inv.balance > 0 ? inv.balance : inv.grand_total;
}

/** UPI deep link with the amount due pre-filled (any UPI app can scan it). */
function upiLink(c, inv) {
  const params = [
    `pa=${c.upi_id.trim()}`,
    `pn=${encodeURIComponent(c.name || '')}`,
    `am=${qrAmount(inv).toFixed(2)}`,
    'cu=INR',
    `tn=${encodeURIComponent(`Invoice ${inv.invoice_no}`)}`,
  ];
  return `upi://pay?${params.join('&')}`;
}

/** Fetches the QR image source for an invoice (needs window.api for UPI QR). */
async function resolveQr(c, inv) {
  const kind = qrKind(c, inv);
  if (kind === 'image') return c.qr_image;
  if (kind === 'upi') return window.api.makeQr(upiLink(c, inv));
  return null;
}

function qrDetails(c, inv) {
  const L = getLayout(c);
  const lines = [];
  if (c.upi_id) lines.push(`UPI: ${esc(c.upi_id)}`);
  if (L.qr_mode === 'upi') lines.push(`Amount: ₹ ${fmt(qrAmount(inv))}`);
  return { caption: esc(L.qr_caption || ''), lines };
}

// ------------------------------------------------------------------ calculations
function splitTax(tax) {
  const half = round2(tax / 2);
  return [half, round2(tax - half)];
}

/** Discount figures for an invoice: total of per-line discounts, the invoice-level
    discount, and the final taxable amount (subtotal - all discounts). */
function invoiceDiscounts(inv) {
  const lineDisc = round2((inv.items || []).reduce((s, it) => s + (Number(it.discount) || 0), 0));
  const invDisc = round2(Number(inv.discount) || 0);
  const taxable = round2((Number(inv.subtotal) || 0) - lineDisc - invDisc);
  return { lineDisc, invDisc, taxable };
}

/** Net taxable value of a line after both the line discount and its share of the
    invoice-level discount (stored implicitly as total - tax). */
function lineNetTaxable(it) {
  return round2((Number(it.total) || 0) - (Number(it.tax_amount) || 0));
}

function taxSummary(inv) {
  if (inv.tax_mode === 'invoice') {
    return inv.tax_rate > 0 ? [{ rate: inv.tax_rate, taxable: invoiceDiscounts(inv).taxable, tax: inv.tax_total }] : [];
  }
  const map = new Map();
  for (const it of inv.items) {
    if (!(it.tax_rate > 0)) continue;
    const row = map.get(it.tax_rate) || { rate: it.tax_rate, taxable: 0, tax: 0 };
    row.taxable = round2(row.taxable + lineNetTaxable(it));
    row.tax = round2(row.tax + it.tax_amount);
    map.set(it.tax_rate, row);
  }
  return [...map.values()].sort((a, b) => a.rate - b.rate);
}

function taxLines(inv, summary) {
  const out = [];
  for (const s of summary) {
    if (inv.igst) out.push([`IGST @ ${s.rate}%`, s.tax]);
    else {
      const [c, g] = splitTax(s.tax);
      out.push([`CGST @ ${s.rate / 2}%`, c], [`SGST @ ${s.rate / 2}%`, g]);
    }
  }
  return out;
}

const STATUS_STAMP = { paid: 'PAID', partial: 'PARTIALLY PAID', unpaid: 'UNPAID' };

function paymentRows(inv) {
  if (!inv.payments.length && inv.status === 'paid') return [];
  const modes = [...new Set(inv.payments.map((p) => p.mode))].join(', ');
  return [
    [`Amount Paid${modes ? ` (${esc(modes)})` : ''}`, inv.amount_paid],
    ['Balance Due', inv.balance],
  ];
}

function companyLines(c) {
  return [
    c.address,
    [c.city, c.pincode].filter(Boolean).join(' - '),
    c.state ? `${c.state}${c.state_code ? ` (Code: ${c.state_code})` : ''}` : '',
    [c.phone && `Ph: ${c.phone}`, c.email].filter(Boolean).join(' | '),
  ].filter(Boolean);
}

const nl2br = (s) => esc(s).replace(/\n/g, '<br />');

// ------------------------------------------------------------------ A4
function renderA4(c, inv, qrSrc) {
  const L = getLayout(c);
  const exportInv = !!inv.export_invoice;
  const line = inv.tax_mode === 'line' && !exportInv;
  const summary = exportInv ? [] : taxSummary(inv);
  // Export / international invoices never carry GST wording.
  const title = esc(L.title.trim()) || (exportInv ? 'INVOICE' : (c.gstin ? 'TAX INVOICE' : 'INVOICE'));

  const disc = invoiceDiscounts(inv);
  const afterLine = round2(inv.subtotal - disc.lineDisc);
  // Only show the HSN/SAC and Discount columns when at least one line uses them.
  const anyHsn = inv.items.some((it) => (it.hsn || '').trim());
  const anyDisc = inv.items.some((it) => (Number(it.discount) || 0) > 0);
  const amountLabel = line ? 'Taxable Value' : 'Amount';

  const head = [
    '<th class="sn">#</th>', '<th>Product</th>',
    anyHsn ? '<th>HSN/SAC</th>' : '',
    '<th class="num">Unit Price</th>', '<th class="num">Qty</th>',
    anyDisc ? '<th class="num">Discount</th>' : '',
    `<th class="num">${amountLabel}</th>`,
    line ? '<th class="num">GST %</th><th class="num">GST Amt</th><th class="num">Total</th>' : '',
  ].join('');

  const rows = inv.items.map((it, i) => {
    const shown = line ? lineNetTaxable(it) : round2(it.subtotal - (Number(it.discount) || 0));
    return `
    <tr>
      <td class="sn">${i + 1}</td>
      <td><div class="pname">${esc(it.product_name)}</div>${L.show_description && it.description ? `<div class="pdesc">${esc(it.description)}</div>` : ''}</td>
      ${anyHsn ? `<td>${esc(it.hsn || '')}</td>` : ''}
      <td class="num">${fmt(it.unit_price)}</td>
      <td class="num">${fmtQty(it.qty)}</td>
      ${anyDisc ? `<td class="num">${(Number(it.discount) || 0) ? fmt(it.discount) : '—'}</td>` : ''}
      <td class="num">${fmt(shown)}</td>
      ${line ? `<td class="num">${it.tax_rate}%</td><td class="num">${fmt(it.tax_amount)}</td><td class="num">${fmt(it.total)}</td>` : ''}
    </tr>`;
  }).join('');

  const totalQty = inv.items.reduce((s, it) => s + it.qty, 0);
  const footAmount = line ? disc.taxable : afterLine;
  const foot = [
    '<td></td><td>Total</td>',
    anyHsn ? '<td></td>' : '',
    `<td></td><td class="num">${fmtQty(totalQty)}</td>`,
    anyDisc ? `<td class="num">${disc.lineDisc ? fmt(disc.lineDisc) : ''}</td>` : '',
    `<td class="num">${fmt(footAmount)}</td>`,
    line ? `<td></td><td class="num">${fmt(inv.tax_total)}</td><td class="num">${fmt(round2(disc.taxable + inv.tax_total))}</td>` : '',
  ].join('');

  const summaryTable = L.show_tax_summary && line && summary.length ? `
    <table class="tax-summary">
      <thead><tr><th>GST Rate</th><th class="num">Taxable</th>
        ${inv.igst ? '<th class="num">IGST</th>' : '<th class="num">CGST</th><th class="num">SGST</th>'}
        <th class="num">Total Tax</th></tr></thead>
      <tbody>${summary.map((s) => {
        const [cg, sg] = splitTax(s.tax);
        return `<tr><td>${s.rate}%</td><td class="num">${fmt(s.taxable)}</td>
          ${inv.igst ? `<td class="num">${fmt(s.tax)}</td>` : `<td class="num">${fmt(cg)}</td><td class="num">${fmt(sg)}</td>`}
          <td class="num">${fmt(s.tax)}</td></tr>`;
      }).join('')}</tbody>
    </table>` : '';

  const totals = [
    ['Subtotal', inv.subtotal],
    ...(disc.lineDisc ? [['Item Discount', -disc.lineDisc]] : []),
    ...(disc.invDisc ? [['Invoice Discount', -disc.invDisc]] : []),
    ...((disc.lineDisc || disc.invDisc) ? [['Taxable', disc.taxable]] : []),
    ...taxLines(inv, summary),
    ...(inv.round_off ? [['Round Off', inv.round_off]] : []),
  ];

  const custLines = [
    inv.customer_address,
    inv.customer_phone && `Mobile: ${inv.customer_phone}`,
    inv.customer_email && `Email: ${inv.customer_email}`,
    !exportInv && inv.customer_gstin && `GSTIN: ${inv.customer_gstin}`,
  ].filter(Boolean);

  let qrBlock = '';
  if (qrSrc) {
    const q = qrDetails(c, inv);
    qrBlock = `<div class="qr-box qr-${L.qr_size}"><img src="${qrSrc}" alt="QR" />
      <div>${q.caption ? `<b>${q.caption}</b>` : ''}${q.lines.map((l) => `<div>${l}</div>`).join('')}</div></div>`;
  }

  const cls = [`tpl-${L.template}`, `fs-${L.font_size}`, `logo-${L.logo_position}`, `logo-${L.logo_size}`].join(' ');
  const watermark = L.show_watermark && c.logo
    ? `<div class="watermark"><img src="${c.logo}" alt="" /></div>` : '';
  return `
  <div class="a4 ${cls}" style="--accent:${L.accent};--accent-6:${tint(L.accent, 0.06)};--accent-8:${tint(L.accent, 0.08)}">
    ${watermark}
    <header class="inv-head">
      <div class="company">
        ${L.show_logo && c.logo ? `<img class="logo" src="${c.logo}" alt="" />` : ''}
        <div class="company-info">
          <h1>${esc(c.name)}</h1>
          ${companyLines(c).map((l) => `<div>${esc(l)}</div>`).join('')}
          ${!exportInv && c.gstin ? `<div><b>GSTIN:</b> ${esc(c.gstin)}</div>` : ''}
          ${c.pan ? `<div><b>PAN:</b> ${esc(c.pan)}</div>` : ''}
        </div>
      </div>
      <div class="meta">
        <h2>${title}</h2>
        ${L.show_stamp ? `<div class="stamp ${inv.status}">${STATUS_STAMP[inv.status]}</div>` : ''}
        <table>
          <tr><td>Invoice No</td><td><b>${esc(inv.invoice_no)}</b></td></tr>
          <tr><td>Date</td><td>${fmtDate(inv.invoice_date)}</td></tr>
          ${exportInv ? '' : `<tr><td>Supply</td><td>${inv.igst ? 'Inter-state' : 'Intra-state'}</td></tr>`}
        </table>
      </div>
    </header>

    <section class="bill-to">
      <div class="label">Bill To</div>
      <div class="cname">${esc(inv.customer_name) || 'Walk-in Customer'}</div>
      ${custLines.map((l) => `<div>${esc(l)}</div>`).join('')}
    </section>

    <table class="items ${line ? 'line' : ''}">
      <thead><tr>${head}</tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr>${foot}</tr></tfoot>
    </table>

    <section class="summary">
      <div class="left">
        ${L.show_words ? `<div class="words"><b>Amount in words:</b><br />${numberToWordsIN(inv.grand_total)}</div>` : ''}
        ${summaryTable}
        ${qrBlock}
        ${L.bank_details.trim() ? `<div class="block bank"><b>Bank Details:</b><br />${nl2br(L.bank_details.trim())}</div>` : ''}
        ${inv.notes ? `<div class="block"><b>Notes:</b><br />${nl2br(inv.notes)}</div>` : ''}
        ${L.show_terms && c.terms ? `<div class="block terms"><b>Terms &amp; Conditions:</b><br />${nl2br(c.terms)}</div>` : ''}
      </div>
      <div class="right">
        <table class="totals">
          ${totals.map(([k, v]) => `<tr><td>${k}</td><td class="num">${v < 0 ? `− ${fmt(-v)}` : fmt(v)}</td></tr>`).join('')}
          <tr class="grand"><td>Grand Total</td><td class="num">₹ ${fmt(inv.grand_total)}</td></tr>
          ${paymentRows(inv).map(([k, v], i) => `<tr class="${i ? 'due' : 'paid-row'}"><td>${k}</td><td class="num">₹ ${fmt(v)}</td></tr>`).join('')}
        </table>
        ${L.show_signature ? `<div class="sign">
          <div>For <b>${esc(c.name)}</b></div>
          <div class="sign-line">${esc(L.signature_label || 'Authorised Signatory')}</div>
        </div>` : ''}
      </div>
    </section>

    ${L.show_footer && c.footer_note ? `<footer>${esc(c.footer_note)}</footer>` : '<footer class="empty"></footer>'}
    ${L.show_generated ? '<div class="gen">This is a computer generated invoice.</div>' : ''}
  </div>`;
}

// Light tint of the accent colour as plain hex (same as CSS color-mix with white). Plain hex is
// used because html2canvas (Android "Share PDF") cannot read color-mix()/color() values.
function tint(hex, amount) {
  const n = parseInt(String(hex).slice(1), 16);
  if (!/^#[0-9a-f]{6}$/i.test(hex) || Number.isNaN(n)) return '#f3f5f9';
  const mix = (c) => Math.round(c * amount + 255 * (1 - amount)).toString(16).padStart(2, '0');
  return `#${mix((n >> 16) & 255)}${mix((n >> 8) & 255)}${mix(n & 255)}`;
}

// ------------------------------------------------------------------ Thermal 80mm
function renderThermal(c, inv, qrSrc) {
  const L = getLayout(c);
  const exportInv = !!inv.export_invoice;
  const line = inv.tax_mode === 'line' && !exportInv;
  const summary = exportInv ? [] : taxSummary(inv);
  const title = esc(L.title.trim()) || (exportInv ? 'INVOICE' : (c.gstin ? 'TAX INVOICE' : 'INVOICE'));
  const disc = invoiceDiscounts(inv);
  const items = inv.items.map((it) => `
    <div class="t-item">
      <div class="t-name">${esc(it.product_name)}</div>
      ${it.hsn ? `<div class="t-desc">HSN/SAC: ${esc(it.hsn)}</div>` : ''}
      ${L.show_description && it.description ? `<div class="t-desc">${esc(it.description)}</div>` : ''}
      <div class="t-row"><span>${fmtQty(it.qty)} x ${fmt(it.unit_price)}</span><span>${fmt(it.subtotal)}</span></div>
      ${(Number(it.discount) || 0) > 0 ? `<div class="t-row t-desc"><span>Discount</span><span>− ${fmt(it.discount)}</span></div>` : ''}
      ${line && it.tax_rate > 0 ? `<div class="t-row t-desc"><span>GST ${it.tax_rate}%</span><span>${fmt(it.tax_amount)}</span></div>` : ''}
    </div>`).join('');

  const totals = [
    ['Subtotal', inv.subtotal],
    ...(disc.lineDisc ? [['Item Discount', -disc.lineDisc]] : []),
    ...(disc.invDisc ? [['Invoice Discount', -disc.invDisc]] : []),
    ...((disc.lineDisc || disc.invDisc) ? [['Taxable', disc.taxable]] : []),
    ...taxLines(inv, summary),
    ...(inv.round_off ? [['Round Off', inv.round_off]] : []),
  ];

  let qrBlock = '';
  if (qrSrc) {
    const q = qrDetails(c, inv);
    qrBlock = `<div class="t-center t-qr qr-${L.qr_size}">
      ${q.caption ? `<div class="t-name">${q.caption}</div>` : ''}
      <img src="${qrSrc}" alt="QR" />
      ${q.lines.map((l) => `<div class="t-desc">${l}</div>`).join('')}
    </div><div class="t-sep"></div>`;
  }

  return `
  <div class="thermal fs-${L.font_size}">
    <div class="t-center">
      ${L.show_logo && c.logo ? `<img class="t-logo" src="${c.logo}" alt="" />` : ''}
      <div class="t-company">${esc(c.name)}</div>
      ${companyLines(c).map((l) => `<div>${esc(l)}</div>`).join('')}
      ${!exportInv && c.gstin ? `<div>GSTIN: ${esc(c.gstin)}</div>` : ''}
      <div class="t-title">${title}</div>
    </div>
    <div class="t-row"><span>No: ${esc(inv.invoice_no)}</span><span>${fmtDate(inv.invoice_date)}</span></div>
    ${inv.customer_name ? `<div>Customer: ${esc(inv.customer_name)}</div>` : ''}
    ${inv.customer_phone ? `<div>Mobile: ${esc(inv.customer_phone)}</div>` : ''}
    ${inv.customer_email ? `<div>Email: ${esc(inv.customer_email)}</div>` : ''}
    ${!exportInv && inv.customer_gstin ? `<div>GSTIN: ${esc(inv.customer_gstin)}</div>` : ''}
    <div class="t-sep"></div>
    ${items}
    <div class="t-sep"></div>
    ${totals.map(([k, v]) => `<div class="t-row"><span>${k}</span><span>${v < 0 ? `− ${fmt(-v)}` : fmt(v)}</span></div>`).join('')}
    <div class="t-row t-grand"><span>TOTAL</span><span>₹ ${fmt(inv.grand_total)}</span></div>
    ${paymentRows(inv).map(([k, v]) => `<div class="t-row"><span>${k}</span><span>${fmt(v)}</span></div>`).join('')}
    ${L.show_stamp ? `<div class="t-center t-status">*** ${STATUS_STAMP[inv.status]} ***</div>` : ''}
    <div class="t-sep"></div>
    ${qrBlock}
    ${L.show_words ? `<div class="t-desc">${numberToWordsIN(inv.grand_total)}</div>` : ''}
    ${L.bank_details.trim() ? `<div class="t-desc">${nl2br(L.bank_details.trim())}</div>` : ''}
    ${inv.notes ? `<div class="t-desc">${esc(inv.notes)}</div>` : ''}
    ${L.show_terms && c.terms ? `<div class="t-desc">${nl2br(c.terms)}</div>` : ''}
    ${L.show_footer && c.footer_note ? `<div class="t-center t-footer">${esc(c.footer_note)}</div>` : ''}
  </div>`;
}

function renderInvoice(c, inv, qrSrc) {
  return c.print_format === 'thermal' ? renderThermal(c, inv, qrSrc) : renderA4(c, inv, qrSrc);
}

// ------------------------------------------------------------------ customer statement
/** One row per selected invoice + the combined totals (amounts still to collect). */
function statementData(invoices) {
  const rows = invoices.map((inv) => ({
    no: inv.invoice_no,
    date: inv.invoice_date,
    total: Number(inv.grand_total) || 0,
    paid: Number(inv.amount_paid) || 0,
    balance: Number(inv.balance) || 0,
    status: inv.status,
  }));
  const totals = rows.reduce((a, r) => ({
    total: round2(a.total + r.total),
    paid: round2(a.paid + r.paid),
    balance: round2(a.balance + r.balance),
  }), { total: 0, paid: 0, balance: 0 });
  return { rows, totals };
}

/** UPI deep link for an arbitrary amount (the statement's total due). */
function upiLinkAmount(c, amount, note) {
  const params = [
    `pa=${c.upi_id.trim()}`,
    `pn=${encodeURIComponent(c.name || '')}`,
    `am=${(Number(amount) || 0).toFixed(2)}`,
    'cu=INR',
    `tn=${encodeURIComponent(note || 'Account payment')}`,
  ];
  return `upi://pay?${params.join('&')}`;
}

/** QR for the whole outstanding amount (needs a valid UPI id and window.api). Null otherwise. */
async function resolveStatementQr(c, amount) {
  if (!(amount > 0) || !UPI_RE.test(c.upi_id || '')) return null;
  return window.api.makeQr(upiLinkAmount(c, amount, 'Account payment'));
}

function statementPeriod(invoices) {
  const dates = invoices.map((i) => i.invoice_date).filter(Boolean).sort();
  if (!dates.length) return '';
  return dates[0] === dates[dates.length - 1]
    ? fmtDate(dates[0])
    : `${fmtDate(dates[0])} to ${fmtDate(dates[dates.length - 1])}`;
}

function renderStatementA4(c, invoices, qrSrc) {
  const L = getLayout(c);
  const { rows, totals } = statementData(invoices);
  const first = invoices[0] || {};
  const period = statementPeriod(invoices);

  const custLines = [
    first.customer_address,
    first.customer_phone && `Mobile: ${first.customer_phone}`,
    first.customer_gstin && `GSTIN: ${first.customer_gstin}`,
  ].filter(Boolean);

  const body = rows.map((r, i) => `
    <tr>
      <td class="sn">${i + 1}</td>
      <td><div class="pname">${esc(r.no)}</div></td>
      <td>${fmtDate(r.date)}</td>
      <td class="num">${fmt(r.total)}</td>
      <td class="num">${fmt(r.paid)}</td>
      <td class="num ${r.balance > 0 ? 'st-due' : ''}">${fmt(r.balance)}</td>
    </tr>`).join('');

  let qrBlock = '';
  if (qrSrc) {
    qrBlock = `<div class="qr-box qr-${L.qr_size}"><img src="${qrSrc}" alt="QR" />
      <div><b>${esc(L.qr_caption || 'Scan & Pay')}</b><div>Pay total due: ₹ ${fmt(totals.balance)}</div>${c.upi_id ? `<div>UPI: ${esc(c.upi_id)}</div>` : ''}</div></div>`;
  }

  const cls = [`tpl-${L.template}`, `fs-${L.font_size}`, `logo-${L.logo_position}`, `logo-${L.logo_size}`].join(' ');
  return `
  <div class="a4 statement ${cls}" style="--accent:${L.accent};--accent-6:${tint(L.accent, 0.06)};--accent-8:${tint(L.accent, 0.08)}">
    <header class="inv-head">
      <div class="company">
        ${L.show_logo && c.logo ? `<img class="logo" src="${c.logo}" alt="" />` : ''}
        <div class="company-info">
          <h1>${esc(c.name)}</h1>
          ${companyLines(c).map((l) => `<div>${esc(l)}</div>`).join('')}
          ${c.gstin ? `<div><b>GSTIN:</b> ${esc(c.gstin)}</div>` : ''}
        </div>
      </div>
      <div class="meta">
        <h2>STATEMENT</h2>
        <table>
          <tr><td>Date</td><td><b>${fmtDate(todayISO())}</b></td></tr>
          ${period ? `<tr><td>Period</td><td>${period}</td></tr>` : ''}
          <tr><td>Invoices</td><td>${rows.length}</td></tr>
        </table>
      </div>
    </header>

    <section class="bill-to">
      <div class="label">Statement For</div>
      <div class="cname">${esc(first.customer_name) || 'Customer'}</div>
      ${custLines.map((l) => `<div>${esc(l)}</div>`).join('')}
    </section>

    <table class="items">
      <thead><tr>
        <th class="sn">#</th><th>Invoice No</th><th>Date</th>
        <th class="num">Total</th><th class="num">Paid</th><th class="num">Balance Due</th>
      </tr></thead>
      <tbody>${body}</tbody>
      <tfoot><tr>
        <td></td><td colspan="2">Total (${rows.length} invoices)</td>
        <td class="num">${fmt(totals.total)}</td><td class="num">${fmt(totals.paid)}</td><td class="num">${fmt(totals.balance)}</td>
      </tr></tfoot>
    </table>

    <section class="summary">
      <div class="left">
        <div class="words"><b>Total due in words:</b><br />${numberToWordsIN(totals.balance)}</div>
        ${qrBlock}
        ${L.show_terms && c.terms ? `<div class="block terms"><b>Terms &amp; Conditions:</b><br />${nl2br(c.terms)}</div>` : ''}
      </div>
      <div class="right">
        <table class="totals">
          <tr><td>Total Amount</td><td class="num">₹ ${fmt(totals.total)}</td></tr>
          <tr class="paid-row"><td>Amount Paid</td><td class="num">₹ ${fmt(totals.paid)}</td></tr>
          <tr class="grand"><td>Total Due</td><td class="num">₹ ${fmt(totals.balance)}</td></tr>
        </table>
        ${L.show_signature ? `<div class="sign">
          <div>For <b>${esc(c.name)}</b></div>
          <div class="sign-line">${esc(L.signature_label || 'Authorised Signatory')}</div>
        </div>` : ''}
      </div>
    </section>

    ${L.show_footer && c.footer_note ? `<footer>${esc(c.footer_note)}</footer>` : '<footer class="empty"></footer>'}
    ${L.show_generated ? '<div class="gen">This is a computer generated statement of account.</div>' : ''}
  </div>`;
}

function renderStatementThermal(c, invoices, qrSrc) {
  const L = getLayout(c);
  const { rows, totals } = statementData(invoices);
  const first = invoices[0] || {};
  const list = rows.map((r) => `
    <div class="t-item">
      <div class="t-row"><span class="t-name">${esc(r.no)}</span><span>${fmtDate(r.date)}</span></div>
      <div class="t-row t-desc"><span>Total ${fmt(r.total)} &middot; Paid ${fmt(r.paid)}</span><span>Due ${fmt(r.balance)}</span></div>
    </div>`).join('');

  let qrBlock = '';
  if (qrSrc) {
    qrBlock = `<div class="t-center t-qr qr-${L.qr_size}">
      <div class="t-name">${esc(L.qr_caption || 'Scan & Pay')}</div>
      <img src="${qrSrc}" alt="QR" />
      <div class="t-desc">Pay total due: ₹ ${fmt(totals.balance)}</div>
    </div><div class="t-sep"></div>`;
  }

  return `
  <div class="thermal fs-${L.font_size}">
    <div class="t-center">
      ${L.show_logo && c.logo ? `<img class="t-logo" src="${c.logo}" alt="" />` : ''}
      <div class="t-company">${esc(c.name)}</div>
      ${companyLines(c).map((l) => `<div>${esc(l)}</div>`).join('')}
      <div class="t-title">STATEMENT</div>
    </div>
    <div class="t-row"><span>Date: ${fmtDate(todayISO())}</span><span>${rows.length} inv</span></div>
    ${first.customer_name ? `<div>Customer: ${esc(first.customer_name)}</div>` : ''}
    ${first.customer_phone ? `<div>Mobile: ${esc(first.customer_phone)}</div>` : ''}
    <div class="t-sep"></div>
    ${list}
    <div class="t-sep"></div>
    <div class="t-row"><span>Total</span><span>${fmt(totals.total)}</span></div>
    <div class="t-row"><span>Paid</span><span>${fmt(totals.paid)}</span></div>
    <div class="t-row t-grand"><span>TOTAL DUE</span><span>₹ ${fmt(totals.balance)}</span></div>
    <div class="t-sep"></div>
    ${qrBlock}
    ${L.show_words ? `<div class="t-desc">${numberToWordsIN(totals.balance)}</div>` : ''}
    ${L.show_footer && c.footer_note ? `<div class="t-center t-footer">${esc(c.footer_note)}</div>` : ''}
  </div>`;
}

function renderStatement(c, invoices, qrSrc) {
  return c.print_format === 'thermal'
    ? renderStatementThermal(c, invoices, qrSrc)
    : renderStatementA4(c, invoices, qrSrc);
}

function pageCss(c) {
  return c.print_format === 'thermal'
    ? '@page { size: 80mm auto; margin: 0; }'
    : '@page { size: A4; margin: 10mm; }';
}

// ------------------------------------------------------------------ sample invoice
/** A realistic invoice built from the (possibly unsaved) settings, for previews. */
function sampleInvoice(c) {
  const lineMode = c.tax_mode === 'line';
  const defRate = Number(c.default_tax_rate) || 0;
  const src = [
    // name, description, price, qty, rate, hsn, line discount (₹)
    ['Basmati Rice 5kg', 'India Gate Classic', 549, 2, 5, '1006', 0],
    ['Sunflower Oil 1L', 'Fortune', 165.5, 3, 5, '1512', 46.5],
    ['Bath Soap (Pack of 4)', '', 180, 1, 18, '3401', 0],
  ];
  const items = src.map(([name, desc, price, qty, rate, hsn, disc]) => {
    const subtotal = round2(price * qty);
    const discount = round2(disc || 0);
    const taxable = round2(subtotal - discount);
    const taxRate = lineMode ? rate : 0;
    const tax = round2((taxable * taxRate) / 100);
    return {
      product_name: name, description: desc, hsn, unit_price: price, qty, subtotal, discount,
      tax_rate: taxRate, tax_amount: tax, total: round2(taxable + tax),
    };
  });
  const subtotal = round2(items.reduce((s, it) => s + it.subtotal, 0));
  const lineDisc = round2(items.reduce((s, it) => s + it.discount, 0));
  const taxableBase = round2(subtotal - lineDisc);     // the sample has no invoice-level discount
  const taxTotal = lineMode
    ? round2(items.reduce((s, it) => s + it.tax_amount, 0))
    : round2((taxableBase * defRate) / 100);
  const raw = round2(taxableBase + taxTotal);
  const grand = c.round_off ? Math.round(raw) : raw;
  const paid = 500;
  return {
    invoice_no: `${c.invoice_prefix || ''}${String(c.next_invoice_no || 1).padStart(4, '0')}`,
    invoice_date: todayISO(),
    customer_name: 'Sample Customer',
    customer_phone: '98765 43210',
    customer_address: '12, Station Road',
    customer_email: 'customer@example.com',
    customer_gstin: '',
    export_invoice: 0,
    discount: 0,
    tax_mode: lineMode ? 'line' : 'invoice',
    tax_rate: lineMode ? 0 : defRate,
    igst: 0,
    items,
    subtotal,
    tax_total: taxTotal,
    round_off: round2(grand - raw),
    grand_total: grand,
    amount_paid: paid,
    balance: round2(grand - paid),
    status: 'partial',
    payments: [{ mode: 'Cash', amount: paid }],
    notes: 'This is a sample invoice to preview your layout.',
  };
}
