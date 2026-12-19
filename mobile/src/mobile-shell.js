// Android UI glue for the main screen (index.html): top bar + slide-in menu, bottom action bar,
// Help links (desktop: window menu) and touch-friendly label tweaks. Home itself is shared (renderer.js).
// Runs before renderer.js, so the nav buttons added here get the normal click handling.
/* global api */
(function () {
  const $ = (s, el = document) => el.querySelector(s);
  const body = document.body;
  body.classList.add('is-mobile');

  // ---------------------------------------------------------------- top bar
  const bar = document.createElement('header');
  bar.className = 'm-topbar';
  bar.innerHTML = `
    <button type="button" class="m-icon" id="mNavBtn" aria-label="Menu"><span class="m-burger"><i></i><i></i><i></i></span></button>
    <span class="m-title" id="mTitle">Home</span>
    <button type="button" class="m-icon" id="mLockBtn" aria-label="Lock app">
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2.5"/><path d="M8 11V7.5a4 4 0 0 1 8 0V11"/></svg>
    </button>`;
  body.insertBefore(bar, body.firstChild.nextSibling);

  const backdrop = document.createElement('div');
  backdrop.className = 'm-backdrop';
  body.appendChild(backdrop);

  const toggleNav = (open) => body.classList.toggle('nav-open', open);
  $('#mNavBtn').addEventListener('click', () => toggleNav(!body.classList.contains('nav-open')));
  backdrop.addEventListener('click', () => toggleNav(false));
  $('#mLockBtn').addEventListener('click', () => $('#btnLock').click());

  // ---------------------------------------------------------------- bottom tab bar (phones + tablets)
  // The four main screens get a thumb-friendly bar at the bottom; each tab just drives the matching
  // sidebar button so all the existing view logic (loading, title, active state) keeps working.
  const TABS = [
    { view: 'home', label: 'Home', icon: '🏠' },
    { view: 'invoice', label: 'New', icon: '➕' },
    { view: 'list', label: 'Invoices', icon: '📄' },
    { view: 'products', label: 'Products', icon: '📦' },
  ];
  const tabbar = document.createElement('nav');
  tabbar.className = 'm-tabbar';
  tabbar.setAttribute('aria-label', 'Main');
  tabbar.innerHTML = TABS.map((t) => `
    <button type="button" class="m-tab" data-view="${t.view}">
      <span class="m-tab-ic" aria-hidden="true">${t.icon}</span>
      <span class="m-tab-lb">${t.label}</span>
    </button>`).join('');
  body.appendChild(tabbar);
  tabbar.addEventListener('click', (e) => {
    const b = e.target.closest('.m-tab');
    if (!b) return;
    const target = $(`aside.sidebar .nav-btn[data-view="${b.dataset.view}"]`);
    if (target) target.click();
  });
  const syncTabs = (view) => {
    tabbar.querySelectorAll('.m-tab').forEach((t) => t.classList.toggle('active', t.dataset.view === view));
  };
  syncTabs('home');

  // ---------------------------------------------------------------- menu: Help entries
  const nav = $('aside.sidebar nav');

  const help = document.createElement('div');
  help.className = 'm-help';
  help.innerHTML = `
    <button type="button" class="m-navlink" data-page="tutorial">❓ How to Use</button>
    <button type="button" class="m-navlink" data-page="developer">👨‍💻 Developer Details</button>`;
  nav.after(help);
  help.addEventListener('click', (e) => {
    const b = e.target.closest('[data-page]');
    if (!b) return;
    toggleNav(false);
    api.__openPage(b.dataset.page);
  });

  // Title follows the active screen; the menu closes after choosing one.
  const TITLES = { home: 'Home', invoice: 'New Invoice', list: 'Invoices', products: 'Products', company: 'Company Settings' };
  const syncTitle = () => {
    const active = $('.nav-btn.active[data-view]');
    const view = active ? active.dataset.view : 'home';
    const editing = view === 'invoice' && /edit/i.test(($('#invoiceTitle') || {}).textContent || '');
    $('#mTitle').textContent = editing ? $('#invoiceTitle').textContent : (TITLES[view] || '');
    body.dataset.view = view;
    syncTabs(view);
  };
  nav.addEventListener('click', (e) => {
    if (e.target.closest('.nav-btn')) setTimeout(() => { syncTitle(); toggleNav(false); }, 0);
  });
  new MutationObserver(syncTitle).observe(nav, { subtree: true, attributes: true, attributeFilter: ['class'] });

  body.dataset.view = 'home';

  // ---------------------------------------------------------------- bottom action bar
  // Invoice + Settings actions move to a thumb-friendly bar; it hides while typing.
  for (const id of ['view-invoice', 'view-company']) {
    const actions = $(`#${id} .view-head .actions`);
    if (actions) actions.classList.add('m-actionbar');
  }
  const typing = (el) => el && el.matches('input:not([type=checkbox]):not([type=radio]):not([type=color]), textarea, select');
  document.addEventListener('focusin', (e) => { if (typing(e.target)) body.classList.add('m-typing'); });
  document.addEventListener('focusout', () => setTimeout(() => {
    if (!typing(document.activeElement)) body.classList.remove('m-typing');
  }, 80));

  // ---------------------------------------------------------------- lock screen + wording
  const lockHelp = $('.lock-help');
  if (lockHelp) {
    lockHelp.innerHTML = 'Forgot your PIN? <a href="#" id="mDevLink">Contact the developer</a>';
    $('#mDevLink').addEventListener('click', (e) => { e.preventDefault(); api.__openPage('developer'); });
  }
  const addRow = $('#btnAddRow');
  if (addRow) addRow.textContent = '+ Add Item';
  const lockBtn = $('#btnLock');
  if (lockBtn) lockBtn.title = 'Lock the app';
  document.querySelectorAll('[title*="Ctrl+"]').forEach((el) => { el.title = el.title.replace(/\s*\(Ctrl\+[^)]*\)/, ''); });
})();
