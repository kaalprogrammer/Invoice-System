/* global api, esc */

(async () => {
  const info = await api.appInfo();
  const d = info.developer || {};
  document.getElementById('appName').textContent = info.name;
  document.getElementById('appVer').textContent = `Version ${info.version}`;
  document.getElementById('devName').textContent = d.name || '';
  document.getElementById('devSub').textContent = [d.role, d.company].filter(Boolean).join(' · ');
  document.getElementById('devNote').textContent = d.support_note || '';

  const website = d.website && !/^https?:\/\//i.test(d.website) ? `https://${d.website}` : d.website;
  const rows = [
    ['Phone', d.phone, d.phone && `tel:${d.phone.replace(/[^\d+]/g, '')}`],
    ['Email', d.email, d.email && `mailto:${d.email}`],
    ['Website', d.website, website],
  ].filter(([, v]) => v);

  document.getElementById('devRows').innerHTML = rows
    .map(([k, v, href]) => `<div class="row"><span class="k">${k}</span><a data-href="${esc(href)}">${esc(v)}</a></div>`)
    .join('');
})();

document.getElementById('devRows').addEventListener('click', (e) => {
  const a = e.target.closest('a[data-href]');
  if (a) api.openExternal(a.dataset.href).catch(() => {});
});
document.getElementById('btnClose').addEventListener('click', () => window.close());
