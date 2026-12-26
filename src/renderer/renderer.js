/* global api, fmt, fmtQty, round2, esc, todayISO, fmtDate, numberToWordsIN, INDIAN_STATES, GSTIN_RE,
   getLayout, sampleInvoice, resolveQr, UPI_RE */

const GST_RATES = [0, 0.25, 3, 5, 12, 18, 28, 40];
const PAY_MODES = ['Cash', 'UPI', 'Card', 'Bank Transfer', 'Cheque', 'Other'];
const STATUS_LABEL = { paid: 'Paid', partial: 'Partial Paid', unpaid: 'Unpaid' };
const statusPill = (s) => `<span class="status ${s}">${STATUS_LABEL[s] || s}</span>`;
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const state = {
  company: null,
  editingId: null,      // invoice id when editing an existing invoice
  taxMode: 'invoice',   // tax mode of the invoice currently in the editor
  grandTotal: 0,        // live grand total of the editor
  products: [],         // product catalogue (cached, refreshed after changes)
};

// ---------------------------------------------------------------- utilities
let toastTimer;
function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('error', isError);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), isError ? 4000 : 2200);
}

// In-app replacement for window.confirm(). Native confirm/alert on Linux Electron make the window
// lose keyboard focus afterwards (the caret blinks but typing does nothing) - worse when opened over
// a modal <dialog>. This HTML dialog keeps focus inside the page. Returns a Promise<boolean>.
function confirmDialog(message, { okText = 'OK', danger = false, title = 'Please confirm' } = {}) {
  const dlg = $('#confirmDialog');
  $('#cfMsg').textContent = message;
  $('#cfTitle').textContent = title;
  const ok = $('#cfOk');
  ok.textContent = okText;
  ok.classList.toggle('danger', !!danger);
  dlg.returnValue = '';
  dlg.showModal();
  ok.focus();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
  });
}
$('#cfOk').addEventListener('click', () => $('#confirmDialog').close('ok'));
$('#cfCancel').addEventListener('click', () => $('#confirmDialog').close('cancel'));

function rateOptions(selected) {
  const sel = Number(selected);
  const rates = GST_RATES.includes(sel) ? GST_RATES : [...GST_RATES, sel].sort((a, b) => a - b);
  return rates.map((r) => `<option value="${r}" ${r === sel ? 'selected' : ''}>${r}%</option>`).join('');
}

// ---------------------------------------------------------------- navigation
function showView(name) {
  $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  document.body.dataset.view = name;
  if (name === 'home') refreshHome();
  if (name === 'list') loadList();
  if (name === 'company') fillCompanyForm();
  if (name === 'products') loadProducts().then(renderProducts);
  closeMenu();
}
$$('.nav-btn').forEach((b) => b.addEventListener('click', async () => {
  // "New Invoice" while an existing invoice is open starts a blank one (asks first if there are unsaved edits).
  if (b.dataset.view === 'invoice' && state.editingId) {
    if (invoiceFormDirty() && !await confirmDialog('Discard unsaved changes to this invoice?', { okText: 'Discard', danger: true })) return;
    resetInvoice();
  }
  showView(b.dataset.view);
}));

// ---------------------------------------------------------------- home dashboard
function goTo(where) {
  if (where === 'due') {
    $('#fStatus').value = 'due';
    return showView('list');
  }
  if (where === 'backup') {
    showView('company');
    return setTimeout(() => $('.backup-card').scrollIntoView({ behavior: 'smooth', block: 'start' }), 120);
  }
  if (where === 'list') $('#fStatus').value = '';
  showView(where);
}
$('#view-home').addEventListener('click', (e) => {
  const b = e.target.closest('[data-go]');
  if (b) return goTo(b.dataset.go);
  const inv = e.target.closest('[data-inv]');
  if (inv) api.previewInvoice(Number(inv.dataset.inv)).catch((err) => toast(err.message, true));
});

let homeLoading = false;
async function refreshHome() {
  if (homeLoading || isLocked()) return;
  homeLoading = true;
  const money = (n) => `₹ ${fmt(n)}`;
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  try {
    const h = new Date().getHours();
    $('#hGreet').textContent = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
    $('#hDate').textContent = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const [company, d] = await Promise.all([api.getCompany(), api.getDashboard({ today: todayISO() })]);
    $('#hCompany').textContent = company.name || 'Your Store';
    $('#hLogo').src = company.logo || $('.brand img').getAttribute('src');
    $('#hSetup').hidden = !!company.name;
    $('#hToday').textContent = money(d.today.total);
    $('#hTodayCount').textContent = d.today.count ? `${plural(d.today.count, 'invoice')} today` : 'No invoices yet today';
    $('#hMonth').textContent = money(d.month.total);
    $('#hMonthCount').textContent = plural(d.month.count, 'invoice');
    $('#hCollected').textContent = money(d.month.collected);
    $('#hDue').textContent = money(d.due.total);
    $('#hDueCount').textContent = d.due.count ? `${plural(d.due.count, 'invoice')} pending` : 'All paid 🎉';
    $('#hProducts').textContent = String(d.products);
    const label = { paid: 'Paid', partial: 'Partial', unpaid: 'Unpaid' };
    $('#hRecent').innerHTML = d.recent.length
      ? d.recent.map((r) => `
        <button type="button" class="h-inv" data-inv="${r.id}" title="View / print ${esc(r.invoice_no)}">
          <span class="h-av">${esc((r.customer_name || 'W').trim().charAt(0).toUpperCase() || 'W')}</span>
          <span class="h-inv-main"><b>${esc(r.customer_name || 'Walk-in Customer')}</b>
            <small>${esc(r.invoice_no)} · ${esc(fmtDate(r.invoice_date))}</small></span>
          <span class="h-inv-amt"><b>${money(r.grand_total)}</b><span class="status ${r.status}">${label[r.status] || r.status}</span></span>
        </button>`).join('')
      : '<div class="h-empty"><span>🧾</span>No invoices yet.<br />Click <b>New Invoice</b> to make your first bill.</div>';
  } catch (e) {
    // Locked or not ready yet: refreshed on unlock / next visit.
  } finally {
    homeLoading = false;
  }
}
// Keep the numbers fresh when coming back to the app.
document.addEventListener('visibilitychange', () => { if (!document.hidden && $('#view-home').classList.contains('active')) refreshHome(); });
window.addEventListener('focus', () => { if ($('#view-home').classList.contains('active')) refreshHome(); });

// ---------------------------------------------------------------- company
function applyBranding() {
  const c = state.company;
  $('#brandCompany').textContent = c.name || '';
  $('#taxModeBadge').textContent =
    `Tax mode: ${c.tax_mode === 'line' ? 'Per line item' : 'Whole invoice'} · Print: ${c.print_format === 'thermal' ? '80mm' : 'A4'}`;
}

let pendingLogo = '';
let pendingQr = '';
function renderLogoPreview() {
  $('#logoPreview').innerHTML = pendingLogo ? `<img src="${pendingLogo}" alt="Logo" />` : '<span>No logo</span>';
}
function renderQrPreview() {
  $('#qrPreview').innerHTML = pendingQr ? `<img src="${pendingQr}" alt="QR" />` : '<span>No QR image</span>';
}

const ACCENTS = ['#1f3b6e', '#1f5fbf', '#0f766e', '#15803d', '#b45309', '#b91c1c', '#7c3aed', '#111827'];
$('#swatches').innerHTML = ACCENTS.map((c) => `<button type="button" title="${c}" data-color="${c}" style="background:${c}"></button>`).join('');
$('#swatches').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-color]');
  if (!b) return;
  $('[data-layout=accent]').value = b.dataset.color;
  schedulePreview();
});

function fillLayout(L) {
  $$('[data-layout]').forEach((el) => {
    const v = L[el.dataset.layout];
    if (el.type === 'radio') el.checked = v === el.value;
    else if (el.type === 'checkbox') el.checked = !!v;
    else el.value = v ?? '';
  });
}

function collectLayout() {
  const L = {};
  $$('[data-layout]').forEach((el) => {
    const k = el.dataset.layout;
    if (el.type === 'radio') { if (el.checked) L[k] = el.value; }
    else if (el.type === 'checkbox') L[k] = el.checked;
    else L[k] = el.value;
  });
  return L;
}

/** Everything on the settings form, unvalidated (used for saving and for the live preview). */
function collectCompanyForm() {
  const data = {};
  for (const el of $('#companyForm').elements) {
    if (!el.name || el.dataset.layout) continue;
    if (el.type === 'radio') { if (el.checked) data[el.name] = el.value; }
    else if (el.type === 'checkbox') data[el.name] = el.checked ? 1 : 0;
    else data[el.name] = el.value.trim();
  }
  data.gstin = (data.gstin || '').toUpperCase();
  data.pan = (data.pan || '').toUpperCase();
  data.default_tax_rate = Number(data.default_tax_rate) || 0;
  data.next_invoice_no = Math.max(1, parseInt(data.next_invoice_no, 10) || 1);
  data.logo = pendingLogo;
  data.qr_image = pendingQr;
  data.upi_id = (data.upi_id || '').trim();
  data.layout = collectLayout();
  const st = INDIAN_STATES.find(([, n]) => n === data.state);
  data.state_code = st ? st[0] : '';
  return data;
}

function updateQrUi() {
  const L = collectLayout();
  const upi = $('#upiId').value.trim();
  $('#qrUploadBox').classList.toggle('hidden', L.qr_mode !== 'image');
  const hint = $('#qrHint');
  let msg = '';
  let warn = false;
  if (L.qr_mode === 'upi') {
    if (!upi) { msg = 'Enter your UPI ID to generate the QR code.'; warn = true; }
    else if (!UPI_RE.test(upi)) { msg = 'This UPI ID does not look right. It should look like name@bank.'; warn = true; }
    else msg = 'Customers can scan with any UPI app (GPay, PhonePe, Paytm, BHIM). The amount due is filled in automatically. Make one small test payment to confirm it reaches your account.';
  } else if (L.qr_mode === 'image') {
    if (!pendingQr) { msg = 'Upload your QR image (PNG/JPG, under 1 MB).'; warn = true; }
    else msg = upi ? 'Your UPI ID is printed under the QR.' : 'Tip: add your UPI ID to print it under the QR.';
  }
  hint.textContent = msg;
  hint.classList.toggle('warn', warn);
}

function fillCompanyForm() {
  const c = state.company;
  const f = $('#companyForm');
  $('#stateSelect').innerHTML = '<option value="">— Select State —</option>' +
    INDIAN_STATES.map(([code, name]) => `<option value="${esc(name)}" ${name === c.state ? 'selected' : ''}>${code} - ${esc(name)}</option>`).join('');
  $('#defaultRateSelect').innerHTML = rateOptions(c.default_tax_rate);

  for (const el of f.elements) {
    if (!el.name || el.dataset.layout || el.name === 'state' || el.name === 'default_tax_rate') continue;
    if (el.type === 'radio') el.checked = c[el.name] === el.value;
    else if (el.type === 'checkbox') el.checked = !!c[el.name];
    else el.value = c[el.name] ?? '';
  }
  fillLayout(getLayout(c));
  pendingLogo = c.logo || '';
  pendingQr = c.qr_image || '';
  renderLogoPreview();
  renderQrPreview();
  updateQrUi();
  renderSecurity();
  schedulePreview();
}

$('#btnPickLogo').addEventListener('click', async () => {
  try {
    const dataUrl = await api.pickLogo();
    if (dataUrl) { pendingLogo = dataUrl; renderLogoPreview(); schedulePreview(); }
  } catch (e) { toast(e.message, true); }
});
$('#btnRemoveLogo').addEventListener('click', () => { pendingLogo = ''; renderLogoPreview(); schedulePreview(); });
$('#btnPickQr').addEventListener('click', async () => {
  try {
    const dataUrl = await api.pickQr();
    if (dataUrl) { pendingQr = dataUrl; renderQrPreview(); updateQrUi(); schedulePreview(); }
  } catch (e) { toast(e.message, true); }
});
$('#btnRemoveQr').addEventListener('click', () => { pendingQr = ''; renderQrPreview(); updateQrUi(); schedulePreview(); });

$('#companyForm').addEventListener('input', () => { updateQrUi(); schedulePreview(); });
$('#companyForm').addEventListener('change', () => { updateQrUi(); schedulePreview(); });

$('#btnSaveCompany').addEventListener('click', async () => {
  const data = collectCompanyForm();
  const st = INDIAN_STATES.find(([, n]) => n === data.state);

  if (!data.name) return toast('Company name is required.', true);
  if (data.gstin && !GSTIN_RE.test(data.gstin)) return toast('GSTIN format looks invalid (15 characters, e.g. 27ABCDE1234F1Z5).', true);
  if (data.gstin && st && data.gstin.slice(0, 2) !== st[0]) {
    return toast(`GSTIN starts with ${data.gstin.slice(0, 2)} but state code of ${data.state} is ${st[0]}.`, true);
  }
  if (data.upi_id && !UPI_RE.test(data.upi_id)) return toast('UPI ID looks invalid. It should look like name@bank.', true);
  if (data.layout.qr_mode === 'upi' && !data.upi_id) return toast('Enter your UPI ID for the auto UPI QR code.', true);
  if (data.layout.qr_mode === 'image' && !data.qr_image) return toast('Upload a QR image, or choose "No QR code".', true);

  try {
    state.company = await api.saveCompany(data);
    applyBranding();
    if (!state.editingId) resetInvoice();
    toast('Company settings saved.');
  } catch (e) { toast(e.message, true); }
});

// ---------------------------------------------------------------- live invoice preview
const previewFrame = $('#previewFrame');
const previewBox = $('#previewFrameBox');
const sizer = document.createElement('div');
sizer.className = 'preview-sizer';
previewFrame.replaceWith(sizer);
sizer.appendChild(previewFrame);

let previewTimer;
let previewSeq = 0;
let frameReady = false;
let lastRender = null; // { width, height } of the last rendered page

const previewVisible = () => $('#view-company').classList.contains('active') &&
  !$('#settingsWrap').classList.contains('no-preview');

function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(updatePreview, 150);
}

async function updatePreview() {
  if (!frameReady || !previewVisible()) return;
  const seq = ++previewSeq;
  const company = collectCompanyForm();
  const invoice = sampleInvoice(company);
  let qrSrc = null;
  try { qrSrc = await resolveQr(company, invoice); } catch { qrSrc = null; }
  if (seq !== previewSeq) return; // a newer change is already rendering
  const thermal = company.print_format === 'thermal';
  lastRender = { width: thermal ? 302 : 794, height: lastRender ? lastRender.height : 1123 };
  previewFrame.style.width = `${lastRender.width}px`;
  $('#previewInfo').textContent = `Sample invoice · ${thermal ? '80mm thermal' : 'A4'} · updates as you type`;
  previewFrame.contentWindow.postMessage({ type: 'render', company, invoice, qrSrc }, '*');
}

function fitPreview() {
  if (!lastRender) return;
  const avail = previewBox.clientWidth - 20;
  const scale = Math.min(1, avail / lastRender.width);
  previewFrame.style.height = `${lastRender.height}px`;
  previewFrame.style.transform = `scale(${scale})`;
  sizer.style.width = `${lastRender.width * scale}px`;
  sizer.style.height = `${lastRender.height * scale}px`;
}

window.addEventListener('message', (e) => {
  if (e.source !== previewFrame.contentWindow || !e.data) return;
  if (e.data.type === 'ready') { frameReady = true; schedulePreview(); }
  if (e.data.type === 'rendered' && lastRender) { lastRender.height = Math.max(200, e.data.height); fitPreview(); }
});
window.addEventListener('resize', fitPreview);

function setPreviewVisible(show) {
  $('#settingsWrap').classList.toggle('no-preview', !show);
  $('#btnTogglePreview').textContent = show ? '👁 Hide Preview' : '👁 Show Preview';
  try { localStorage.setItem('settingsPreview', show ? '1' : '0'); } catch { /* storage unavailable */ }
  if (show) schedulePreview();
}
$('#btnTogglePreview').addEventListener('click', () =>
  setPreviewVisible($('#settingsWrap').classList.contains('no-preview')));
try { if (localStorage.getItem('settingsPreview') === '0') setPreviewVisible(false); } catch { /* ignore */ }

$('#btnFullPreview').addEventListener('click', async () => {
  try {
    const company = collectCompanyForm();
    await api.openSamplePreview({ company, invoice: sampleInvoice(company) });
  } catch (e) { toast(e.message, true); }
});

// ---------------------------------------------------------------- invoice editor
const tbody = $('#itemsTable tbody');

function addRow(item = {}) {
  const tr = document.createElement('tr');
  const rate = item.tax_rate ?? state.company.default_tax_rate;
  tr.innerHTML = `
    <td class="c-sn"></td>
    <td class="name-cell"><input class="f-name" value="${esc(item.product_name)}" placeholder="Search or type product" autocomplete="off" />
      <button type="button" class="pick-btn" tabindex="-1" title="Choose from product list">▾</button></td>
    <td><input class="f-desc" value="${esc(item.description)}" placeholder="Optional" /></td>
    <td class="c-hsn"><input class="f-hsn" value="${esc(item.hsn)}" placeholder="HSN/SAC" maxlength="64" /></td>
    <td class="c-num"><input class="f-price" type="number" min="0" step="0.01" value="${item.unit_price ?? ''}" /></td>
    <td class="c-qty"><input class="f-qty" type="number" min="0" step="any" value="${item.qty ?? 1}" /></td>
    <td class="c-num"><input class="f-disc" type="number" min="0" step="0.01" value="${item.discount ?? ''}" placeholder="0" /></td>
    <td class="c-num calc f-sub">0.00</td>
    <td class="c-tax line-only"><select class="f-rate">${rateOptions(rate)}</select></td>
    <td class="c-num calc f-tax line-only">0.00</td>
    <td class="c-num calc f-total line-only">0.00</td>
    <td class="c-del"><button class="del-btn" title="Remove">×</button></td>`;
  if (item.product_id) tr.dataset.productId = item.product_id;
  tr.querySelector('.del-btn').addEventListener('click', () => {
    tr.remove();
    if (!tbody.children.length) addRow();
    recalc();
  });
  tbody.appendChild(tr);
  markLinked(tr);
  recalc();
  return tr;
}

function readItems() {
  return $$('tr', tbody).map((tr) => ({
    product_name: $('.f-name', tr).value.trim(),
    description: $('.f-desc', tr).value.trim(),
    hsn: $('.f-hsn', tr).value.trim(),
    unit_price: Number($('.f-price', tr).value) || 0,
    qty: Number($('.f-qty', tr).value) || 0,
    discount: Number($('.f-disc', tr).value) || 0,
    tax_rate: Number($('.f-rate', tr).value) || 0,
    product_id: Number(tr.dataset.productId) || null,
  }));
}

function recalc() {
  const exportMode = $('#invExport').checked;
  const lineMode = state.taxMode === 'line' && !exportMode;
  document.body.classList.toggle('mode-export', exportMode);
  document.body.classList.toggle('mode-line', lineMode);
  document.body.classList.toggle('mode-invoice', !lineMode && !exportMode);
  // GST fields are irrelevant on an export / international invoice.
  $('#invIgst').closest('label').hidden = exportMode;

  // First pass: gather each named line's gross, discount and taxable value (after the line discount).
  const lines = [];
  let subtotal = 0;
  let lineDiscTotal = 0;
  $$('tr', tbody).forEach((tr, i) => {
    $('.c-sn', tr).textContent = i + 1;
    const price = round2($('.f-price', tr).value || 0);
    const qty = Number($('.f-qty', tr).value) || 0;
    const gross = round2(price * qty);
    let disc = round2($('.f-disc', tr).value || 0);
    if (disc < 0) disc = 0;
    if (disc > gross) disc = gross;
    const taxableLine = round2(gross - disc);
    const rate = Number($('.f-rate', tr).value) || 0;
    const named = !!$('.f-name', tr).value.trim();
    tr._gross = gross; tr._taxableLine = taxableLine; tr._rate = rate;
    $('.f-sub', tr).textContent = fmt(gross);
    if (named) {
      subtotal = round2(subtotal + gross);
      lineDiscTotal = round2(lineDiscTotal + disc);
      lines.push(tr);
    } else {
      $('.f-tax', tr).textContent = fmt(0);
      $('.f-total', tr).textContent = fmt(taxableLine);
    }
  });

  const afterLine = round2(subtotal - lineDiscTotal);
  let invDisc = round2($('#invDiscount').value || 0);
  if (invDisc < 0) invDisc = 0;
  if (invDisc > afterLine) invDisc = afterLine;
  const taxableBase = round2(afterLine - invDisc);

  // Apportion the invoice-level discount across lines (proportional to taxable value) for correct GST.
  let taxTotal = 0;
  let allocated = 0;
  const byRate = new Map();
  lines.forEach((tr, idx) => {
    const net = (idx === lines.length - 1 || afterLine <= 0)
      ? round2(taxableBase - allocated)
      : round2(tr._taxableLine - invDisc * (tr._taxableLine / afterLine));
    allocated = round2(allocated + net);
    const rate = lineMode ? tr._rate : 0;
    const tax = round2((net * rate) / 100);
    $('.f-tax', tr).textContent = fmt(tax);
    $('.f-total', tr).textContent = fmt(round2(net + tax));
    if (lineMode) {
      taxTotal = round2(taxTotal + tax);
      if (rate > 0) byRate.set(rate, round2((byRate.get(rate) || 0) + tax));
    }
  });

  if (!lineMode && !exportMode) {
    const rate = Number($('#invTaxRate').value) || 0;
    taxTotal = round2((taxableBase * rate) / 100);
    if (rate > 0) byRate.set(rate, taxTotal);
  }
  taxTotal = exportMode ? 0 : round2(taxTotal);

  const igst = $('#invIgst').checked;
  let taxHtml = '';
  for (const [rate, tax] of [...byRate.entries()].sort((a, b) => a[0] - b[0])) {
    if (igst) {
      taxHtml += `<div class="row"><span>IGST @ ${rate}%</span><b>${fmt(tax)}</b></div>`;
    } else {
      const [c, s] = splitTax(tax);
      taxHtml += `<div class="row"><span>CGST @ ${rate / 2}%</span><b>${fmt(c)}</b></div>` +
                 `<div class="row"><span>SGST @ ${rate / 2}%</span><b>${fmt(s)}</b></div>`;
    }
  }
  if (!taxHtml && !exportMode) taxHtml = '<div class="row"><span>Tax</span><b>0.00</b></div>';

  const raw = round2(taxableBase + taxTotal);
  const grand = state.company.round_off ? Math.round(raw) : raw;
  $('#tSubtotal').textContent = fmt(subtotal);
  // Item-discount and Taxable rows only appear when a discount is in play.
  const hasDisc = lineDiscTotal > 0 || invDisc > 0;
  $('#tItemDiscRow').hidden = lineDiscTotal <= 0;
  $('#tItemDisc').textContent = `− ${fmt(lineDiscTotal)}`;
  $('#tTaxableRow').hidden = !hasDisc;
  $('#tTaxable').textContent = fmt(taxableBase);
  $('#tTaxRows').innerHTML = taxHtml;
  $('#tRound').textContent = fmt(round2(grand - raw));
  $('#tGrand').textContent = `₹ ${fmt(grand)}`;
  $('#tWords').textContent = grand > 0 ? numberToWordsIN(grand) : '';
  state.grandTotal = grand;
  updatePayUI();
}

// ---------------------------------------------------------------- payment (new invoice)
const payStatus = () => $('input[name=payStatus]:checked').value;

function updatePayUI() {
  const st = payStatus();
  const amt = $('#payAmount');
  $('.pay-fields').classList.toggle('disabled', st === 'unpaid');
  amt.readOnly = st === 'paid';
  if (st === 'paid') amt.value = state.grandTotal.toFixed(2);
  if (st === 'unpaid') amt.value = '';
  const paid = st === 'unpaid' ? 0 : round2(amt.value || 0);
  const bal = round2(state.grandTotal - paid);
  $('#payBalance').innerHTML = st === 'paid'
    ? '<span class="status paid">Fully paid</span>'
    : `Balance due: <span class="bal-due">₹ ${fmt(bal)}</span>`;
}

$('#payMode').innerHTML = PAY_MODES.map((m) => `<option>${m}</option>`).join('');
$$('input[name=payStatus]').forEach((r) => r.addEventListener('change', () => {
  if (payStatus() === 'partial') { $('#payAmount').value = ''; $('#payAmount').focus(); }
  updatePayUI();
}));
$('#payAmount').addEventListener('input', updatePayUI);

tbody.addEventListener('input', recalc);
tbody.addEventListener('change', recalc);
$('#invTaxRate').addEventListener('change', recalc);
$('#invIgst').addEventListener('change', recalc);
$('#invExport').addEventListener('change', recalc);
$('#invDiscount').addEventListener('input', recalc);
$('#btnAddRow').addEventListener('click', () => $('.f-name', addRow()).focus());

// Enter on the last qty field adds a new row; Ctrl+Enter anywhere adds a row.
document.addEventListener('keydown', (e) => {
  if (!$('#view-invoice').classList.contains('active')) return;
  const inRow = e.target.closest && e.target.closest('#itemsTable tbody tr');
  if (e.key === 'Enter' && (e.ctrlKey || (inRow && e.target.classList.contains('f-qty') && inRow === tbody.lastElementChild))) {
    e.preventDefault();
    $('.f-name', addRow()).focus();
  }
});

function previewNextNumber() {
  const c = state.company;
  return `${c.invoice_prefix || ''}${String(c.next_invoice_no || 1).padStart(4, '0')}`;
}

/** Show/hide the optional customer-email field and export toggle per Settings. */
function applyInvoiceFormLayout() {
  const L = getLayout(state.company);
  $('#custEmailWrap').hidden = !L.show_customer_email;
  $('#invExportWrap').hidden = !L.enable_export;
  if (!L.enable_export) $('#invExport').checked = false;
}

// ---- Prev / Next navigation between invoices while editing one ----
let invNavIds = []; // ids in the same order as the Invoices list (newest first)

function updateInvoiceNav() {
  const nav = $('#invNav');
  const idx = state.editingId ? invNavIds.indexOf(state.editingId) : -1;
  if (!state.editingId || idx < 0 || invNavIds.length <= 1) { nav.hidden = true; return; }
  nav.hidden = false;
  $('#btnPrevInvoice').disabled = idx <= 0;
  $('#btnNextInvoice').disabled = idx >= invNavIds.length - 1;
}

async function refreshInvoiceNav() {
  try { invNavIds = (await api.listInvoices()).map((r) => Number(r.id)); }
  catch { invNavIds = []; }
  updateInvoiceNav();
}

async function navInvoice(delta) {
  const idx = invNavIds.indexOf(state.editingId);
  const next = invNavIds[idx + delta];
  if (idx < 0 || next == null) return;
  await editInvoice(next);
}
$('#btnPrevInvoice').addEventListener('click', () => navInvoice(-1));
$('#btnNextInvoice').addEventListener('click', () => navInvoice(1));

function resetInvoice() {
  state.editingId = null;
  state.taxMode = state.company.tax_mode;
  $('#invoiceTitle').textContent = 'New Invoice';
  $('#invNo').value = previewNextNumber();
  $('#invDate').value = todayISO();
  ['#custName', '#custPhone', '#custAddress', '#custEmail', '#custGstin', '#invNotes'].forEach((s) => { $(s).value = ''; });
  $('#custGstin').classList.remove('invalid');
  $('#invIgst').checked = false;
  $('#invExport').checked = false;
  $('#invDiscount').value = '';
  applyInvoiceFormLayout();
  $('#invTaxRate').innerHTML = rateOptions(state.company.default_tax_rate);
  $('input[name=payStatus][value=paid]').checked = true;
  $('#payMode').value = 'Cash';
  $('#payRef').value = '';
  $('#payNew').hidden = false;
  $('#payEdit').hidden = true;
  tbody.innerHTML = '';
  addRow();
  updateInvoiceNav();
}
$('#btnResetInvoice').addEventListener('click', async () => {
  if (state.editingId && !await confirmDialog('Discard changes to this invoice?', { okText: 'Discard', danger: true })) return;
  resetInvoice();
});

/** Snapshot of everything the user can change on the invoice form, to detect unsaved edits. */
function invoiceFormSnapshot() {
  const ids = ['#invDate', '#custName', '#custPhone', '#custAddress', '#custEmail', '#custGstin', '#invNotes', '#invTaxRate', '#invDiscount'];
  return JSON.stringify([ids.map((s) => $(s).value), $('#invIgst').checked, $('#invExport').checked, readItems()]);
}
let invoiceSavedSnapshot = '';
function invoiceFormDirty() { return invoiceFormSnapshot() !== invoiceSavedSnapshot; }

async function editInvoice(id) {
  try {
    const inv = await api.getInvoice(id);
    if (!inv) return toast('Invoice not found.', true);
    state.editingId = inv.id;
    state.taxMode = inv.tax_mode;
    $('#invoiceTitle').textContent = `Edit Invoice ${inv.invoice_no}`;
    $('#invNo').value = inv.invoice_no;
    $('#invDate').value = inv.invoice_date;
    $('#custName').value = inv.customer_name;
    $('#custPhone').value = inv.customer_phone;
    $('#custAddress').value = inv.customer_address;
    $('#custEmail').value = inv.customer_email || '';
    $('#custGstin').value = inv.customer_gstin;
    $('#invNotes').value = inv.notes;
    $('#invIgst').checked = !!inv.igst;
    applyInvoiceFormLayout();
    $('#invExport').checked = !!inv.export_invoice;
    $('#invDiscount').value = inv.discount ? inv.discount : '';
    // An invoice saved before a toggle was turned off should still reveal its stored values.
    if (inv.customer_email) $('#custEmailWrap').hidden = false;
    if (inv.export_invoice) $('#invExportWrap').hidden = false;
    $('#invTaxRate').innerHTML = rateOptions(inv.tax_mode === 'invoice' ? inv.tax_rate : state.company.default_tax_rate);
    tbody.innerHTML = '';
    inv.items.forEach((it) => addRow(it));
    $('#payNew').hidden = true;
    $('#payEdit').hidden = false;
    $('#payEditInfo').innerHTML =
      `<p>${statusPill(inv.status)} &nbsp; Paid <b>₹ ${fmt(inv.amount_paid)}</b> · Balance <b>₹ ${fmt(inv.balance)}</b></p>`;
    showView('invoice');
    invoiceSavedSnapshot = invoiceFormSnapshot();
    // Populate / refresh the Prev-Next list only if we don't already know this invoice's place.
    if (invNavIds.indexOf(inv.id) < 0) await refreshInvoiceNav();
    else updateInvoiceNav();
  } catch (e) { toast(e.message, true); }
}

async function saveInvoice(andPrint) {
  const items = readItems().filter((it) => it.product_name);
  if (!items.length) return toast('Add at least one product.', true);
  const bad = items.find((it) => it.qty <= 0);
  if (bad) return toast(`Quantity must be greater than 0 for "${bad.product_name}".`, true);
  if (!$('#invDate').value) return toast('Select invoice date.', true);

  const gstin = $('#custGstin').value.trim().toUpperCase();
  $('#custGstin').classList.toggle('invalid', !!gstin && !GSTIN_RE.test(gstin));
  if (gstin && !GSTIN_RE.test(gstin)) return toast('Customer GSTIN format looks invalid.', true);

  let payment = null;
  if (!state.editingId) {
    const st = payStatus();
    const amount = st === 'paid' ? state.grandTotal : round2($('#payAmount').value || 0);
    if (st === 'partial' && !(amount > 0 && amount < state.grandTotal)) {
      return toast(`Partial amount must be more than 0 and less than ₹ ${fmt(state.grandTotal)}.`, true);
    }
    if (st !== 'unpaid' && amount > 0) {
      payment = { amount, mode: $('#payMode').value, reference: $('#payRef').value.trim() };
    }
  }

  const payload = {
    payment,
    id: state.editingId,
    invoice_date: $('#invDate').value,
    customer_name: $('#custName').value.trim(),
    customer_phone: $('#custPhone').value.trim(),
    customer_address: $('#custAddress').value.trim(),
    customer_email: $('#custEmail').value.trim(),
    customer_gstin: gstin,
    igst: $('#invIgst').checked,
    export_invoice: $('#invExport').checked ? 1 : 0,
    discount: Number($('#invDiscount').value) || 0,
    tax_mode: state.taxMode,
    tax_rate: Number($('#invTaxRate').value) || 0,
    notes: $('#invNotes').value.trim(),
    items,
  };

  const buttons = [$('#btnSaveInvoice'), $('#btnSavePrint')];
  buttons.forEach((b) => { b.disabled = true; });
  try {
    const id = await api.saveInvoice(payload);
    state.company = await api.getCompany(); // next_invoice_no has advanced
    toast(state.editingId ? 'Invoice updated.' : 'Invoice saved.');
    // Stay on the saved invoice (reloaded in edit mode) instead of jumping to a blank New Invoice.
    // Use "New" / the reset button to start the next invoice.
    await editInvoice(id);
    if (andPrint) await api.previewInvoice(id);
  } catch (e) {
    toast(e.message, true);
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
  }
}
$('#btnSaveInvoice').addEventListener('click', () => saveInvoice(false));
$('#btnSavePrint').addEventListener('click', () => saveInvoice(true));

// Auto-select IGST when customer's GSTIN state differs from ours.
$('#custGstin').addEventListener('change', () => {
  const g = $('#custGstin').value.trim().toUpperCase();
  const ours = state.company.state_code;
  if (GSTIN_RE.test(g) && ours) {
    $('#invIgst').checked = g.slice(0, 2) !== ours;
    recalc();
  }
});

// ---------------------------------------------------------------- products
async function loadProducts() {
  try { state.products = await api.listProducts(); } catch (e) { toast(e.message, true); }
}

const norm = (s) => String(s || '').toLowerCase().trim();
const findByName = (name) => state.products.find((p) => norm(p.name) === norm(name));

/** Products whose name or SKU contains every typed word. */
function searchProducts(query) {
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (!words.length) return state.products;
  return state.products.filter((p) => {
    const hay = `${norm(p.name)} ${norm(p.sku)}`;
    return words.every((w) => hay.includes(w));
  });
}

function highlight(text, query) {
  const words = norm(query).split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!words.length) return esc(text);
  const re = new RegExp(`(${words.join('|')})`, 'gi');
  return esc(text).replace(re, '<mark>$1</mark>');
}

function renderProducts() {
  const rows = searchProducts($('#pSearch').value);
  $('#productBody').innerHTML = rows.length
    ? rows.map((p) => `
      <tr>
        <td><b>${highlight(p.name, $('#pSearch').value)}</b></td>
        <td class="sku">${highlight(p.sku, $('#pSearch').value) || '—'}</td>
        <td class="c-num">${fmt(p.sales_price)}</td>
        <td class="c-num">${p.times_sold || 0}</td>
        <td>
          <button class="btn small ghost" data-pact="edit" data-id="${p.id}">Edit</button>
          <button class="btn small ghost danger" data-pact="delete" data-id="${p.id}">Delete</button>
        </td>
      </tr>`).join('')
    : `<tr><td colspan="5" class="empty">${state.products.length ? 'No products match your search.' : 'No products yet. Click <b>+ Add Product</b> to create your first one.'}</td></tr>`;
  $('#productCount').textContent = state.products.length;
}

$('#pSearch').addEventListener('input', renderProducts);
$('#btnAddProduct').addEventListener('click', () => openProductDialog({ mode: 'add' }));
$('#productBody').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-pact]');
  if (!btn) return;
  const p = state.products.find((x) => x.id === Number(btn.dataset.id));
  if (!p) return;
  if (btn.dataset.pact === 'edit') openProductDialog({ mode: 'edit', product: p });
  if (btn.dataset.pact === 'delete') {
    const used = p.times_sold ? `\n\nIt is used in ${p.times_sold} invoice line(s). Those invoices will NOT change.` : '';
    if (!await confirmDialog(`Delete product "${p.name}"?${used}`, { okText: 'Delete', danger: true })) return;
    try {
      await api.deleteProduct(p.id);
      await loadProducts();
      renderProducts();
      toast('Product deleted.');
    } catch (err) { toast(err.message, true); }
  }
});

// ---------------------------------------------------------------- product dialog
// mode 'add' / 'edit': one step (Products page).
// mode 'quick': created from an invoice row; two steps (details → confirm).
const prodDlg = $('#prodDialog');
let prodCtx = null;

function setProdStep(step) {
  $('#prodStep1').hidden = step !== 1;
  $('#prodStep2').hidden = step !== 2;
  $$('#prodSteps .step').forEach((s, i) => s.classList.toggle('active', i === step - 1));
}

function prodHint(msg) {
  const h = $('#prodHint');
  h.textContent = msg || '';
  h.classList.toggle('warn', !!msg);
}

function openProductDialog(ctx) {
  prodCtx = ctx;
  const p = ctx.product || {};
  const quick = ctx.mode === 'quick';
  $('#prodTitle').textContent = ctx.mode === 'edit' ? 'Edit Product' : quick ? 'Create New Product' : 'Add Product';
  $('#prodSteps').hidden = !quick;
  $('#prodNext').textContent = quick ? 'Next →' : 'Save Product';
  $('#prodName').value = p.name ?? ctx.name ?? '';
  $('#prodSku').value = p.sku ?? '';
  $('#prodPrice').value = p.sales_price ?? ctx.price ?? '';
  prodHint('');
  setProdStep(1);
  prodDlg.showModal();
  (quick && $('#prodName').value ? $('#prodSku') : $('#prodName')).focus();
}

function readProdForm() {
  return {
    id: prodCtx.mode === 'edit' ? prodCtx.product.id : undefined,
    name: $('#prodName').value.trim().replace(/\s+/g, ' '),
    sku: $('#prodSku').value.trim(),
    sales_price: $('#prodPrice').value === '' ? NaN : round2($('#prodPrice').value),
  };
}

/** Same rules as the database, checked early so the user sees problems before confirming. */
function validateProd(d) {
  if (!d.name) return 'Product name is required.';
  if (!Number.isFinite(d.sales_price) || d.sales_price < 0) return 'Enter a sales price of 0 or more.';
  const dupName = state.products.find((p) => norm(p.name) === norm(d.name) && p.id !== d.id);
  if (dupName) return `A product named "${dupName.name}" already exists.`;
  // HSN/SAC codes are shared by many products, so they need not be unique.
  return '';
}

async function commitProduct(d) {
  const saved = await api.saveProduct(d);
  await loadProducts();
  if ($('#view-products').classList.contains('active')) renderProducts();
  return saved;
}

$('#prodForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const d = readProdForm();
  const err = validateProd(d);
  if (err) return prodHint(err);
  prodHint('');
  if (prodCtx.mode === 'quick') {
    // Step 2: ask the user to confirm before anything is saved.
    $('#cfName').textContent = d.name;
    $('#cfSku').textContent = d.sku || '— (none)';
    $('#cfPrice').textContent = `₹ ${fmt(d.sales_price)}`;
    setProdStep(2);
    $('#prodConfirm').focus();
    return;
  }
  try {
    await commitProduct(d);
    prodDlg.close();
    toast(prodCtx.mode === 'edit' ? 'Product updated.' : 'Product added.');
  } catch (ex) { prodHint(ex.message); }
});

$('#prodBack').addEventListener('click', () => { setProdStep(1); $('#prodName').focus(); });
$('#prodConfirm').addEventListener('click', async () => {
  const btn = $('#prodConfirm');
  btn.disabled = true;
  try {
    const saved = await commitProduct(readProdForm());
    const row = prodCtx.row;
    prodDlg.close();
    if (row && row.isConnected) applyProductToRow(row, saved);
    toast(`Product "${saved.name}" created and added to the invoice.`);
  } catch (ex) {
    setProdStep(1);
    prodHint(ex.message);
  } finally {
    btn.disabled = false;
  }
});
$('#prodCancel').addEventListener('click', () => prodDlg.close());
$('#prodClose').addEventListener('click', () => prodDlg.close());
prodDlg.addEventListener('close', () => {
  const row = prodCtx && prodCtx.row;
  if (row && row.isConnected) $('.f-name', row).focus();
});

// ---------------------------------------------------------------- product picker on invoice rows
const menu = $('#prodMenu');
let menuInput = null;   // the .f-name input the menu belongs to
let menuOpts = [];      // [{ type: 'product', product } | { type: 'create', name }]
let menuActive = -1;

function applyProductToRow(tr, p) {
  const name = $('.f-name', tr);
  name.value = p.name;
  $('.f-price', tr).value = p.sales_price;
  if (p.sku) $('.f-hsn', tr).value = p.sku;   // the product's HSN/SAC code
  tr.dataset.productId = p.id;
  markLinked(tr);
  recalc();
  closeMenu();
  const qty = $('.f-qty', tr);
  qty.focus();
  qty.select();
}

function markLinked(tr) {
  const id = Number(tr.dataset.productId);
  const p = id && state.products.find((x) => x.id === id);
  const name = $('.f-name', tr);
  name.classList.toggle('linked', !!id);
  name.title = id ? `From product list${p && p.sku ? ` · SKU ${p.sku}` : ''}` : '';
}

function positionMenu() {
  if (!menuInput) return;
  const r = menuInput.getBoundingClientRect();
  const width = Math.max(r.width, 360);
  menu.style.left = `${Math.min(r.left, window.innerWidth - width - 8)}px`;
  menu.style.width = `${width}px`;
  const below = window.innerHeight - r.bottom - 8;
  if (below < 200 && r.top > below) {
    menu.style.top = '';
    menu.style.bottom = `${window.innerHeight - r.top + 4}px`;
    menu.style.maxHeight = `${Math.min(320, r.top - 12)}px`;
  } else {
    menu.style.bottom = '';
    menu.style.top = `${r.bottom + 4}px`;
    menu.style.maxHeight = `${Math.min(320, below)}px`;
  }
}

function openMenu(input, showAll = false) {
  menuInput = input;
  const q = showAll ? '' : input.value;
  const matches = searchProducts(q).slice(0, 50);
  menuOpts = matches.map((p) => ({ type: 'product', product: p }));
  const typed = input.value.trim();
  if (typed && !findByName(typed)) menuOpts.push({ type: 'create', name: typed });

  if (!menuOpts.length) {
    menu.innerHTML = `<div class="empty-opt">${state.products.length
      ? 'No matching products.' : 'No products yet. Type a product name to create one.'}</div>`;
  } else {
    menu.innerHTML = menuOpts.map((o, i) => (o.type === 'product'
      ? `<div class="opt" data-i="${i}"><span class="nm">${highlight(o.product.name, q)}</span>
           ${o.product.sku ? `<span class="sku">${highlight(o.product.sku, q)}</span>` : ''}
           <span class="pr">₹ ${fmt(o.product.sales_price)}</span></div>`
      : `<div class="opt create" data-i="${i}">＋ Create product “${esc(o.name)}”</div>`)).join('');
  }
  menuActive = menuOpts.length && q ? 0 : -1;
  paintActive();
  menu.hidden = false;
  positionMenu();
}

function closeMenu() {
  menu.hidden = true;
  menuInput = null;
  menuOpts = [];
  menuActive = -1;
}

function paintActive() {
  $$('.opt', menu).forEach((el) => el.classList.toggle('active', Number(el.dataset.i) === menuActive));
  const act = $(`.opt[data-i="${menuActive}"]`, menu);
  if (act) act.scrollIntoView({ block: 'nearest' });
}

function chooseOption(i) {
  const o = menuOpts[i];
  const input = menuInput;
  if (!o || !input) return;
  const tr = input.closest('tr');
  if (o.type === 'product') { applyProductToRow(tr, o.product); return; }
  closeMenu();
  const price = $('.f-price', tr).value;
  openProductDialog({ mode: 'quick', name: o.name, price: price === '' ? '' : Number(price), row: tr });
}

// Keep focus in the input while clicking the menu.
menu.addEventListener('mousedown', (e) => e.preventDefault());
menu.addEventListener('click', (e) => {
  const opt = e.target.closest('.opt');
  if (opt) chooseOption(Number(opt.dataset.i));
});

tbody.addEventListener('input', (e) => {
  if (!e.target.classList.contains('f-name')) return;
  const tr = e.target.closest('tr');
  // Typing over a picked product un-links it (it becomes a free-text line).
  if (tr.dataset.productId) {
    const p = state.products.find((x) => x.id === Number(tr.dataset.productId));
    if (!p || norm(p.name) !== norm(e.target.value)) { delete tr.dataset.productId; markLinked(tr); }
  }
  openMenu(e.target);
});
tbody.addEventListener('focusin', (e) => {
  if (e.target.classList.contains('f-name') && e.target.value.trim() === '' && state.products.length) openMenu(e.target, true);
});
tbody.addEventListener('focusout', (e) => {
  if (e.target === menuInput) setTimeout(() => { if (document.activeElement !== menuInput) closeMenu(); }, 120);
});
tbody.addEventListener('click', (e) => {
  const btn = e.target.closest('.pick-btn');
  if (!btn) return;
  const input = $('.f-name', btn.closest('tr'));
  if (!menu.hidden && menuInput === input) { closeMenu(); return; }
  input.focus();
  openMenu(input, true);
});
tbody.addEventListener('keydown', (e) => {
  if (!e.target.classList.contains('f-name')) return;
  if (menu.hidden || menuInput !== e.target) {
    if (e.key === 'ArrowDown') { e.preventDefault(); openMenu(e.target, !e.target.value.trim()); }
    return;
  }
  if (e.key === 'ArrowDown') { e.preventDefault(); menuActive = Math.min(menuOpts.length - 1, menuActive + 1); paintActive(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); menuActive = Math.max(0, menuActive - 1); paintActive(); }
  else if (e.key === 'Enter' && !e.ctrlKey && menuActive >= 0) { e.preventDefault(); e.stopPropagation(); chooseOption(menuActive); }
  else if (e.key === 'Escape') { e.preventDefault(); closeMenu(); }
  else if (e.key === 'Tab') closeMenu();
});
$('main').addEventListener('scroll', () => { if (!menu.hidden) positionMenu(); });
window.addEventListener('resize', () => { if (!menu.hidden) positionMenu(); });

// ---------------------------------------------------------------- invoice list
let listTimer;
async function loadList() {
  try {
    const rows = await api.listInvoices({
      search: $('#fSearch').value.trim(),
      status: $('#fStatus').value,
      from: $('#fFrom').value,
      to: $('#fTo').value,
    });
    // Prev/Next while editing walks this same (possibly filtered) list, in the same order.
    invNavIds = rows.map((r) => Number(r.id));
    const body = $('#listBody');
    body.innerHTML = rows.length
      ? rows.map((r) => {
        const named = (r.customer_name || '').trim();
        const key = named ? `${named}\u0000${(r.customer_phone || '').trim()}` : '';
        return `
        <tr>
          <td class="c-sel">${named
            ? `<input type="checkbox" class="sel-inv" data-id="${r.id}" data-key="${esc(key)}" data-cust="${esc(named)}" data-bal="${r.balance}" title="Select for a customer statement" />`
            : '<span class="sel-na" title="Walk-in: no statement">—</span>'}</td>
          <td><b>${esc(r.invoice_no)}</b></td>
          <td>${fmtDate(r.invoice_date)}</td>
          <td>${esc(r.customer_name) || '<span style="color:#999">Walk-in</span>'}</td>
          <td>${esc(r.customer_phone)}</td>
          <td class="c-num">${fmt(r.tax_total)}</td>
          <td class="c-num"><b>${fmt(r.grand_total)}</b></td>
          <td class="c-num">${fmt(r.amount_paid)}</td>
          <td class="c-num ${r.balance > 0 ? 'bal-due' : ''}">${fmt(r.balance)}</td>
          <td>${statusPill(r.status)}</td>
          <td>
            <button class="btn small" data-act="pay" data-id="${r.id}">Payment</button>
            <button class="btn small" data-act="print" data-id="${r.id}">Print</button>
            <button class="btn small ghost" data-act="edit" data-id="${r.id}">Edit</button>
            <button class="btn small ghost danger" data-act="delete" data-id="${r.id}" data-no="${esc(r.invoice_no)}">Delete</button>
          </td>
        </tr>`;
      }).join('')
      : '<tr><td colspan="11" class="empty">No invoices found.</td></tr>';
    applyStatementSelection();

    const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
    $('#listCount').textContent = rows.length;
    $('#listTax').textContent = fmt(sum('tax_total'));
    $('#listTotal').textContent = fmt(sum('grand_total'));
    $('#listPaid').textContent = fmt(sum('amount_paid'));
    $('#listBal').textContent = fmt(sum('balance'));
  } catch (e) { toast(e.message, true); }
}

$('#fSearch').addEventListener('input', () => { clearTimeout(listTimer); listTimer = setTimeout(loadList, 250); });
$('#fFrom').addEventListener('change', loadList);
$('#fStatus').addEventListener('change', loadList);
$('#fTo').addEventListener('change', loadList);

$('#listBody').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const id = Number(btn.dataset.id);
  try {
    if (btn.dataset.act === 'pay') await openPayments(id);
    if (btn.dataset.act === 'print') await api.previewInvoice(id);
    if (btn.dataset.act === 'edit') await editInvoice(id);
    if (btn.dataset.act === 'delete') {
      if (!await confirmDialog(`Delete invoice ${btn.dataset.no}? This cannot be undone.`, { okText: 'Delete', danger: true })) return;
      await api.deleteInvoice(id);
      if (state.editingId === id) resetInvoice();
      toast('Invoice deleted.');
      loadList();
    }
  } catch (err) { toast(err.message, true); }
});

// ---------------------------------------------------------------- customer statement selection
// Select several invoices of ONE customer, then make a single combined statement PDF.
const stmtSelected = new Map(); // id -> { key, cust, bal }
let stmtKey = null;             // locked to the first selected customer (name + phone)

function updateStmtBar() {
  const bar = $('#stmtBar');
  const n = stmtSelected.size;
  if (!n) { bar.hidden = true; stmtKey = null; return; }
  let due = 0;
  let cust = '';
  for (const v of stmtSelected.values()) { due += Number(v.bal) || 0; cust = v.cust; }
  $('#stmtCount').textContent = n;
  $('#stmtCust').textContent = cust ? `· ${cust}` : '';
  $('#stmtDue').textContent = fmt(due);
  bar.hidden = false;
}

// Re-apply selection + same-customer locking after the list is (re)rendered.
function applyStatementSelection() {
  document.querySelectorAll('#listBody .sel-inv').forEach((cb) => {
    const id = Number(cb.dataset.id);
    cb.checked = stmtSelected.has(id);
    const mismatch = stmtKey && cb.dataset.key !== stmtKey && !cb.checked;
    cb.disabled = !!mismatch;
    cb.closest('td').classList.toggle('sel-locked', !!mismatch);
  });
  updateStmtBar();
}

function clearStatementSelection() {
  stmtSelected.clear();
  stmtKey = null;
  applyStatementSelection();
}

$('#listBody').addEventListener('change', (e) => {
  const cb = e.target.closest('.sel-inv');
  if (!cb) return;
  const id = Number(cb.dataset.id);
  if (cb.checked) {
    if (!stmtKey) stmtKey = cb.dataset.key;
    if (cb.dataset.key !== stmtKey) {
      cb.checked = false;
      toast('A statement can only combine invoices of the same customer. Clear the selection to pick another customer.', true);
      return;
    }
    stmtSelected.set(id, { key: cb.dataset.key, cust: cb.dataset.cust, bal: Number(cb.dataset.bal) || 0 });
  } else {
    stmtSelected.delete(id);
  }
  applyStatementSelection();
});

$('#btnStmtClear').addEventListener('click', clearStatementSelection);
$('#btnStatement').addEventListener('click', async () => {
  const ids = [...stmtSelected.keys()];
  if (!ids.length) return;
  try {
    await api.previewStatement(ids);
  } catch (e) { toast(e.message, true); }
});

// ---------------------------------------------------------------- payment dialog
const dlg = $('#payDialog');
let dlgInvoice = null;
let dlgChanged = false;
$('#pdMode').innerHTML = PAY_MODES.map((m) => `<option>${m}</option>`).join('');

function renderPayDialog(inv) {
  dlgInvoice = inv;
  $('#pdTitle').textContent = `Payments · ${inv.invoice_no}${inv.customer_name ? ' · ' + inv.customer_name : ''}`;
  $('#pdTotal').textContent = `₹ ${fmt(inv.grand_total)}`;
  $('#pdPaid').textContent = `₹ ${fmt(inv.amount_paid)}`;
  $('#pdBal').textContent = `₹ ${fmt(inv.balance)}`;
  $('#pdStatus').innerHTML = statusPill(inv.status);
  $('#pdRows').innerHTML = inv.payments.length
    ? inv.payments.map((p) => `
      <tr><td>${fmtDate(p.payment_date)}</td><td>${esc(p.mode)}</td><td>${esc(p.reference)}</td>
        <td class="c-num">${fmt(p.amount)}</td>
        <td><button class="btn small ghost danger" data-pay-del="${p.id}">Remove</button></td></tr>`).join('')
    : '<tr><td colspan="5" class="empty">No payments recorded yet.</td></tr>';
  const due = inv.balance > 0.005;
  $('#pdForm').hidden = !due;
  $('#pdDone').hidden = due;
  $('#pdDate').value = todayISO();
  $('#pdAmount').value = due ? inv.balance.toFixed(2) : '';
  $('#pdAmount').max = inv.balance;
  $('#pdRef').value = '';
}

async function openPayments(id) {
  const inv = await api.getInvoice(id);
  if (!inv) return toast('Invoice not found.', true);
  dlgChanged = false;
  renderPayDialog(inv);
  dlg.showModal();
  if (!$('#pdForm').hidden) $('#pdAmount').select();
}

$('#pdFull').addEventListener('click', () => { $('#pdAmount').value = dlgInvoice.balance.toFixed(2); });
$('#pdClose').addEventListener('click', () => dlg.close());
dlg.addEventListener('close', () => { if (dlgChanged) loadList(); });

$('#pdForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const inv = await api.addPayment({
      invoice_id: dlgInvoice.id,
      payment_date: $('#pdDate').value,
      amount: Number($('#pdAmount').value),
      mode: $('#pdMode').value,
      reference: $('#pdRef').value.trim(),
    });
    dlgChanged = true;
    renderPayDialog(inv);
    toast(inv.status === 'paid' ? 'Payment recorded. Invoice is fully paid.' : 'Payment recorded.');
  } catch (err) { toast(err.message, true); }
});

$('#pdRows').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-pay-del]');
  if (!btn) return;
  if (!await confirmDialog('Remove this payment?', { okText: 'Remove', danger: true })) return;
  try {
    renderPayDialog(await api.deletePayment(Number(btn.dataset.payDel)));
    dlgChanged = true;
    toast('Payment removed.');
  } catch (err) { toast(err.message, true); }
});

// ---------------------------------------------------------------- app lock
// The main process decides whether the app is locked and refuses data requests while it is;
// this screen just collects the PIN.
let booted = false;
let pinBuf = '';
let lockBusy = false;
let blockTimer = null;
let recoveryAvailable = false; // whether an owner master/recovery PIN is configured

const isLocked = () => document.body.classList.contains('is-locked');

function paintDots(cls = '') {
  const dots = $('#pinDots');
  dots.className = `pin-dots ${cls}`;
  $$('span', dots).forEach((d, i) => d.classList.toggle('on', i < pinBuf.length));
}

function lockMsg(text) { $('#lockMsg').textContent = text || ' '; }

function setKeypadEnabled(on) { $$('#keypad button').forEach((b) => { b.disabled = !on; }); }

function startBlock(seconds) {
  clearInterval(blockTimer);
  let left = seconds;
  setKeypadEnabled(false);
  const tick = () => {
    if (left <= 0) { clearInterval(blockTimer); blockTimer = null; setKeypadEnabled(true); lockMsg(''); return; }
    lockMsg(`Too many wrong attempts. Try again in ${left} s.`);
    left -= 1;
  };
  blockTimer = setInterval(tick, 1000);
  tick();
}

function showLock(info = {}) {
  document.body.classList.add('is-locked');
  $$('dialog[open]').forEach((d) => d.close());
  closeMenu();
  pinBuf = '';
  paintDots();
  lockMsg('');
  $('#lockCompany').textContent = info.company || (state.company && state.company.name) || '';
  $('#lockPrompt').textContent = info.reason === 'idle'
    ? 'Locked after no activity. Enter your PIN to continue.'
    : 'Enter your 4-digit PIN to unlock';
  if (info.blockedFor) startBlock(info.blockedFor);
  else setKeypadEnabled(true);
  if (typeof info.hasRecovery === 'boolean') recoveryAvailable = info.hasRecovery;
  closeRecovery();
  $('#btnRecovery').hidden = !recoveryAvailable;
  $('#lockCard').focus();
}

// Recovery (owner master PIN) entry: for when a shop forgets its own PIN.
function openRecovery() {
  $('#keypad').hidden = true;
  $('#pinDots').hidden = true;
  $('#lockMsg').hidden = true;
  $('#btnRecovery').hidden = true;
  $('#lockHelp').hidden = true;
  $('#recoveryBox').hidden = false;
  $('#recoveryMsg').textContent = ' ';
  $('#recoveryInput').value = '';
  $('#recoveryInput').focus();
}
function closeRecovery() {
  $('#keypad').hidden = false;
  $('#pinDots').hidden = false;
  $('#lockMsg').hidden = false;
  $('#lockHelp').hidden = false;
  $('#recoveryBox').hidden = true;
  $('#btnRecovery').hidden = !recoveryAvailable;
}
async function submitRecovery() {
  if (lockBusy) return;
  const code = $('#recoveryInput').value.trim();
  if (!/^\d{4,12}$/.test(code)) { $('#recoveryMsg').textContent = 'Enter the 4-12 digit recovery PIN.'; return; }
  lockBusy = true;
  try {
    const res = await api.unlock(code);
    if (res.ok) { closeRecovery(); hideLock(); if (!booted) await boot(); return; }
    $('#recoveryInput').value = '';
    if (res.blockedFor) { closeRecovery(); startBlock(res.blockedFor); }
    else $('#recoveryMsg').textContent = `Wrong recovery PIN. ${res.attemptsLeft} attempt${res.attemptsLeft === 1 ? '' : 's'} left.`;
  } catch (e) {
    $('#recoveryMsg').textContent = e.message;
  } finally {
    lockBusy = false;
  }
}
$('#btnRecovery').addEventListener('click', openRecovery);
$('#btnRecoveryCancel').addEventListener('click', closeRecovery);
$('#btnRecoveryGo').addEventListener('click', submitRecovery);
$('#recoveryInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); submitRecovery(); }
  e.stopPropagation(); // don't let the global lock-screen key handler grab it
});

function hideLock() {
  document.body.classList.remove('is-locked');
  pinBuf = '';
  paintDots();
  if ($('#view-home').classList.contains('active')) refreshHome();
}

async function submitPin() {
  if (lockBusy) return;
  lockBusy = true;
  try {
    const res = await api.unlock(pinBuf);
    if (res.ok) {
      hideLock();
      if (!booted) await boot();
      return;
    }
    paintDots('error shake');
    setTimeout(() => { pinBuf = ''; paintDots(); }, 450);
    if (res.blockedFor) startBlock(res.blockedFor);
    else lockMsg(`Wrong PIN. ${res.attemptsLeft} attempt${res.attemptsLeft === 1 ? '' : 's'} left.`);
  } catch (e) {
    lockMsg(e.message);
    pinBuf = '';
    paintDots();
  } finally {
    lockBusy = false;
  }
}

function pressKey(k) {
  if (lockBusy || blockTimer) return;
  if (k === 'clear') pinBuf = '';
  else if (k === 'back') pinBuf = pinBuf.slice(0, -1);
  else if (/^\d$/.test(k) && pinBuf.length < 4) pinBuf += k;
  paintDots();
  if (pinBuf.length === 4) submitPin();
}

$('#keypad').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-k]');
  if (b) pressKey(b.dataset.k);
});

// While locked, the keyboard only drives the PIN pad (nothing reaches the app behind it).
document.addEventListener('keydown', (e) => {
  if (!isLocked() || isUnlicensed()) return;
  if (e.target === $('#recoveryInput')) return; // recovery field handles its own typing
  if (/^F\d+$/.test(e.key)) return; // let F1 (help) through
  if (/^\d$/.test(e.key)) pressKey(e.key);
  else if (e.key === 'Backspace') pressKey('back');
  else if (e.key === 'Escape' || e.key === 'Delete') pressKey('clear');
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);

async function lockApp() {
  if (isLocked()) return;
  if (!state.company || !state.company.has_pin) {
    toast('Set a 4-digit PIN in Company Settings → Security first.', true);
    showView('company');
    setTimeout(() => $('#pinState').closest('.card').scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    return;
  }
  try { await api.lock(); } catch (e) { toast(e.message, true); }
}

$('#btnLock').addEventListener('click', lockApp);
api.onLockRequest(lockApp);
api.onLockChanged(({ locked, reason }) => (locked ? showLock({ reason }) : hideLock()));

// ---------------------------------------------------------------- backup & restore
function fmtWhen(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'unknown date' : d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
}
const countText = (c) => `${c.invoices} invoices, ${c.products} products, ${c.payments} payments`;

$('#btnBackup').addEventListener('click', async () => {
  const btn = $('#btnBackup');
  btn.disabled = true;
  try {
    const res = await api.exportBackup();
    if (res) toast(res.file ? `Backup saved (${countText(res.counts)}): ${res.file}` : `Backup ready (${countText(res.counts)}).`);
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
});

$('#btnRestore').addEventListener('click', async () => {
  const btn = $('#btnRestore');
  btn.disabled = true;
  try {
    const info = await api.pickBackup();
    if (!info) return;
    const what = `Backup of "${info.company || 'no company name'}" from ${fmtWhen(info.created_at)}` +
      `${info.source ? ` (${info.source})` : ''}\nContains: ${countText(info.counts)}.`;
    if (!await confirmDialog(`${what}\n\nRestore this backup?`, { okText: 'Continue' })) return;
    if (!await confirmDialog('Are you sure? ALL invoices, products, payments and company settings currently on this device ' +
      'will be REPLACED by the backup. This cannot be undone.', { okText: 'Replace & Restore', danger: true })) return;
    const res = await api.restoreBackup();
    toast(`Backup restored: ${countText(res.counts)}.`);
    setTimeout(() => location.reload(), 900);
  } catch (e) {
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
});

// ---------------------------------------------------------------- security settings
function renderSecurity() {
  const has = !!state.company.has_pin;
  const st = $('#pinState');
  st.textContent = has ? 'PIN lock ON' : 'PIN lock OFF';
  st.className = `pin-state ${has ? 'on' : 'off'}`;
  $('#curPinWrap').hidden = !has;
  $('#btnSetPin').textContent = has ? 'Change PIN' : 'Set PIN';
  $('#btnRemovePin').hidden = !has;
  ['#curPin', '#newPin', '#newPin2'].forEach((s) => { $(s).value = ''; });
}

['#curPin', '#newPin', '#newPin2'].forEach((s) => $(s).addEventListener('input', (e) => {
  e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4);
}));

$('#btnSetPin').addEventListener('click', async () => {
  const had = !!state.company.has_pin;
  try {
    await api.setPin({ current: $('#curPin').value, pin: $('#newPin').value, confirm: $('#newPin2').value });
    state.company = await api.getCompany();
    renderSecurity();
    toast(had ? 'PIN changed.' : 'PIN set. The app will ask for it every time it opens or is locked.');
  } catch (e) { toast(e.message, true); }
});

$('#btnRemovePin').addEventListener('click', async () => {
  if (!$('#curPin').value) { toast('Enter your current PIN to remove it.', true); $('#curPin').focus(); return; }
  if (!await confirmDialog('Remove the PIN?\n\nAnyone using this computer will be able to open the app and see your invoices.', { okText: 'Remove PIN', danger: true })) return;
  try {
    await api.removePin({ current: $('#curPin').value });
    state.company = await api.getCompany();
    renderSecurity();
    toast('PIN removed. The app no longer locks.');
  } catch (e) { toast(e.message, true); }
});

// ---------------------------------------------------------------- boot
async function boot() {
  try {
    state.company = await api.getCompany();
    await loadProducts();
    applyBranding();
    resetInvoice();
    booted = true;
    if (!state.company.name) {
      showView('company');
      toast('Welcome! Please set up your company details first.');
    } else {
      showView('home');
    }
  } catch (e) {
    toast(`Failed to load: ${e.message}`, true);
  }
}

// ---------------------------------------------------------------- license (kill switch)
// The main process (Android: api-mobile.js) checks the license with the developer's server and
// refuses data requests while it does not allow use; this screen explains why and how to fix it.
let appStarted = false;
let licInfo = { allowed: true };
let developerP = null;

const isUnlicensed = () => document.body.classList.contains('is-unlicensed');
const DAY_MS = 86400000;

const LIC_SCREENS = {
  checking: {
    title: 'Checking your license…',
    text: 'Connecting to the license server. The first start needs an internet connection.',
  },
  activate: {
    badge: 'Not activated',
    title: 'Connect to the internet',
    text: 'This app has to be activated once with an internet connection. Connect this device to the internet, then tap Check again.',
  },
  offline: {
    badge: 'License check needed',
    title: 'Connect to the internet',
    text: 'This app has not been able to reach the license server for more than {days} days. Connect to the internet and tap Check again. Your invoices and data are safe.',
  },
  payment: {
    badge: 'Payment Required',
    title: 'Your free trial has ended',
    text: 'The free trial on this device is over, so the app is locked. Please contact the developer to activate it. Your invoices and data are safe and will be back as soon as it is activated.',
  },
  pause: {
    badge: 'Paused',
    title: 'This app is paused',
    text: 'The developer has paused this app on this device. Please contact the developer to continue. Your invoices and data are safe.',
  },
  block: {
    badge: 'Blocked',
    title: 'This copy is blocked',
    text: 'This copy of Invoice System is not licensed for this device, so it cannot be used. Please contact the developer.',
  },
};

const fmtWhenShort = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
};

async function renderDeveloperBox() {
  developerP = developerP || api.appInfo().then((i) => i.developer || {}).catch(() => ({}));
  const d = await developerP;
  const website = d.website && !/^https?:\/\//i.test(d.website) ? `https://${d.website}` : d.website;
  const rows = [
    ['Phone', d.phone, d.phone && `tel:${String(d.phone).replace(/[^\d+]/g, '')}`],
    ['Email', d.email, d.email && `mailto:${d.email}`],
    ['Website', d.website, website],
  ].filter(([, v]) => v);
  $('#licDevName').textContent = d.name || '';
  $('#licDevRows').innerHTML = rows
    .map(([k, v, href]) => `<div class="row"><span class="k">${k}</span><a data-href="${esc(href)}">${esc(v)}</a></div>`)
    .join('');
  $('#licDev').hidden = !d.name && !rows.length;
}

function renderTrialBanner() {
  const b = $('#trialBanner');
  const show = licInfo.allowed && licInfo.status === 'Free Tier' && licInfo.msLeft != null;
  b.hidden = !show;
  if (!show) return;
  const hours = Math.max(1, Math.ceil(licInfo.msLeft / 3600000));
  const days = Math.ceil(licInfo.msLeft / DAY_MS);
  $('#trialText').textContent = hours < 24
    ? `Free trial: ends in ${hours} hour${hours === 1 ? '' : 's'}.`
    : `Free trial: ${days} day${days === 1 ? '' : 's'} left.`;
  b.classList.toggle('ending', hours < 24);
}

function renderLicense(info) {
  licInfo = info || { allowed: true };
  const wasBlocked = isUnlicensed();
  document.body.classList.toggle('is-unlicensed', !licInfo.allowed);
  renderTrialBanner();
  if (licInfo.allowed) return;

  if (!wasBlocked) {
    $$('dialog[open]').forEach((d) => d.close());
    closeMenu();
  }
  const reason = LIC_SCREENS[licInfo.reason] ? licInfo.reason : 'block';
  const scr = LIC_SCREENS[reason];
  const badge = $('#licBadge');
  badge.hidden = !scr.badge;
  badge.textContent = scr.badge || '';
  badge.className = `lic-badge ${reason}`;
  $('#licTitle').textContent = scr.title;
  $('#licText').textContent = scr.text.replace('{days}', licInfo.offlineDays || 7);
  if (reason === 'checking') $('#licDev').hidden = true;
  else renderDeveloperBox();
  $('#licMsg').textContent = reason !== 'checking' && licInfo.error ? licInfo.error : '';
  const btn = $('#btnLicCheck');
  btn.disabled = !!licInfo.checking;
  btn.textContent = licInfo.checking ? 'Checking…' : 'Check again';
  const meta = [];
  if (licInfo.deviceCode) meta.push(`Device ID: <code>${esc(licInfo.deviceCode)}</code>`);
  if (licInfo.lastCheck) meta.push(`Last checked: ${esc(fmtWhenShort(licInfo.lastCheck))}`);
  $('#licMeta').innerHTML = meta.join(' · ');
  if (!wasBlocked) $('#licenseCard').focus();
}

$('#btnLicCheck').addEventListener('click', async () => {
  const btn = $('#btnLicCheck');
  btn.disabled = true;
  btn.textContent = 'Checking…';
  try {
    const info = await api.licenseCheck();
    onLicense(info);
    if (info.allowed) toast(info.status === 'Free Tier' ? 'Free trial is active.' : 'License active. Welcome back!');
  } catch (e) {
    $('#licMsg').textContent = e.message;
  } finally {
    if (isUnlicensed()) { btn.disabled = false; btn.textContent = 'Check again'; }
  }
});
$('#licDevRows').addEventListener('click', (e) => {
  const a = e.target.closest('a[data-href]');
  if (a) api.openExternal(a.dataset.href).catch(() => {});
});
$('#btnTrialContact').addEventListener('click', () => api.openDeveloper().catch(() => {}));

// While the license screen is up, the keyboard only reaches it.
document.addEventListener('keydown', (e) => {
  if (!isUnlicensed()) return;
  if (/^F\d+$/.test(e.key)) return;
  if (e.target.closest && e.target.closest('#licenseCard') && ['Tab', 'Enter', ' '].includes(e.key)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);

function onLicense(info) {
  const wasBlocked = isUnlicensed();
  renderLicense(info);
  if (!licInfo.allowed) return;
  if (!appStarted) startApp();
  else if (wasBlocked && booted && !isLocked() && $('#view-home').classList.contains('active')) refreshHome();
}
api.onLicenseChanged(onLicense);

// ---------------------------------------------------------------- start
async function startApp() {
  if (appStarted) return;
  appStarted = true;
  try {
    const st = await api.lockStatus();
    recoveryAvailable = !!st.hasRecovery; // fixed at build/config time; cache for later locks
    if (st.locked) showLock(st);
    else { hideLock(); await boot(); }
  } catch (e) {
    hideLock();
    toast(`Failed to start: ${e.message}`, true);
  }
}

(async function start() {
  let info;
  // The main process enforces the license on every data call anyway, so if this fails the UI just carries on.
  try { info = await api.licenseStatus(); } catch (e) { info = { allowed: true }; }
  onLicense(info);
})();
