/* global api, renderInvoice, renderStatement, resolveStatementQr, pageCss, resolveQr */

const params = new URLSearchParams(location.search);
const isSample = params.get('sample') === '1';
const isStatement = params.get('statement') === '1';
const sheet = document.getElementById('sheet');

let thermal = false;
let fileName = 'invoice';

async function renderStatementPage() {
  const ids = (params.get('ids') || '').split(',').map((n) => Number(n)).filter((n) => n > 0);
  if (!ids.length) { sheet.textContent = 'No invoices selected.'; return; }
  const [company, invoices] = await Promise.all([
    api.getCompany(),
    Promise.all(ids.map((id) => api.getInvoice(id))).then((list) => list.filter(Boolean)),
  ]);
  if (!invoices.length) { sheet.textContent = 'Invoices not found.'; return; }

  thermal = company.print_format === 'thermal';
  const who = (invoices[0].customer_name || 'customer').trim();
  fileName = `Statement-${who.replace(/[^\w.-]+/g, '_') || 'customer'}`;
  const label = `Statement · ${who || 'Customer'}`;
  document.title = label;
  document.getElementById('tbTitle').textContent = `${label} · ${thermal ? '80mm' : 'A4'}`;
  document.getElementById('pageStyle').textContent = pageCss(company);
  document.body.classList.add(thermal ? 'is-thermal' : 'is-a4');

  const totalDue = invoices.reduce((s, i) => s + (Number(i.balance) || 0), 0);
  const qrSrc = await resolveStatementQr(company, totalDue).catch(() => null);
  sheet.innerHTML = renderStatement(company, invoices, qrSrc);
}

async function renderInvoicePage() {
  let company;
  let inv;
  if (isSample) {
    const draft = await api.getPreviewDraft();
    if (!draft) { sheet.textContent = 'Nothing to preview.'; return; }
    ({ company, invoice: inv } = draft);
  } else {
    [company, inv] = await Promise.all([api.getCompany(), api.getInvoice(params.get('id'))]);
    if (!inv) { sheet.textContent = 'Invoice not found.'; return; }
  }

  thermal = company.print_format === 'thermal';
  fileName = isSample ? 'sample-invoice' : inv.invoice_no.replace(/[^\w.-]+/g, '_');
  const label = isSample ? 'Sample Invoice (layout preview)' : `Invoice ${inv.invoice_no}`;
  document.title = label;
  document.getElementById('tbTitle').textContent = `${label} · ${thermal ? '80mm' : 'A4'}`;
  document.getElementById('pageStyle').textContent = pageCss(company);
  document.body.classList.add(thermal ? 'is-thermal' : 'is-a4');

  const qrSrc = await resolveQr(company, inv).catch(() => null);
  sheet.innerHTML = renderInvoice(company, inv, qrSrc);
}

(async () => {
  try {
    if (isStatement) await renderStatementPage();
    else await renderInvoicePage();
  } catch (e) {
    sheet.textContent = `Error: ${e.message}`;
  }
})();

document.getElementById('btnPrint').addEventListener('click', () => api.print().catch((e) => alert(e.message)));
document.getElementById('btnPdf').addEventListener('click', async () => {
  try {
    const file = await api.savePdf({ fileName, thermal });
    if (file) alert(`Saved: ${file}`);
  } catch (e) { alert(e.message); }
});
document.getElementById('btnClose').addEventListener('click', () => window.close());
