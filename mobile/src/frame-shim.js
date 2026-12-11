// Loaded first in pages that open as overlays on Android (print, tutorial, developer) and in
// the settings preview iframe. They share the main screen's window.api, "Close" closes the
// overlay, taps count as activity for the auto-lock, and invoices are zoomed to fit.
(function () {
  const parentApi = window.parent && window.parent !== window ? window.parent.api : null;
  if (!parentApi) return;
  window.api = parentApi;
  window.close = () => parentApi.__closeOverlay();

  let last = 0;
  const ping = () => {
    const now = Date.now();
    if (now - last < 10000) return;
    last = now;
    parentApi.__activity();
  };
  ['pointerdown', 'keydown', 'touchstart', 'scroll'].forEach((ev) =>
    window.addEventListener(ev, ping, { capture: true, passive: true }));

  document.addEventListener('DOMContentLoaded', () => {
    document.body.classList.add('is-mobile');

    // Full-screen pages without their own Close button (tutorial) get one.
    const isOverlay = window.frameElement && window.frameElement.classList.contains('m-overlay');
    if (isOverlay && !document.getElementById('btnClose')) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'm-close';
      b.textContent = '✕ Close';
      b.addEventListener('click', () => window.close());
      document.body.appendChild(b);
    }

    // Print page: "Save PDF" becomes "Share PDF" (Android share sheet), and fit the page.
    const pdf = document.getElementById('btnPdf');
    if (pdf) pdf.textContent = 'Share PDF';
    const sheet = document.getElementById('sheet');
    if (!sheet || !document.getElementById('btnPrint')) return;
    const fit = () => {
      const page = sheet.firstElementChild;
      if (!page) return;
      const w = page.classList.contains('thermal') ? 303 : 794; // 80mm or 210mm in CSS px
      const z = Math.min(1, (window.innerWidth - 12) / w);
      document.body.style.setProperty('--fit', String(z));
    };
    document.body.classList.add('m-fit');
    new MutationObserver(fit).observe(sheet, { childList: true });
    window.addEventListener('resize', fit);
    window.addEventListener('load', fit);
    fit(); // the invoice may already be drawn
  });
})();
