/* global renderInvoice */
// Runs inside the <iframe> on the Company Settings screen. The parent window sends
// { company, invoice, qrSrc } and gets back the rendered page height.
const sheet = document.getElementById('sheet');

window.addEventListener('message', (e) => {
  if (e.source !== window.parent || !e.data || e.data.type !== 'render') return;
  const { company, invoice, qrSrc } = e.data;
  sheet.innerHTML = renderInvoice(company, invoice, qrSrc);
  const imgs = [...sheet.querySelectorAll('img')].filter((i) => !i.complete);
  const report = () => window.parent.postMessage({ type: 'rendered', height: sheet.scrollHeight }, '*');
  if (!imgs.length) report();
  else Promise.all(imgs.map((i) => new Promise((r) => { i.onload = r; i.onerror = r; }))).then(report);
});

window.parent.postMessage({ type: 'ready' }, '*');
