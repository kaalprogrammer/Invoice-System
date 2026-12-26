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
  // The five main screens get a thumb-friendly bar at the bottom; each tab just drives the matching
  // sidebar button so all the existing view logic (loading, title, active state) keeps working.
  const svg = (d) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const TABS = [
    { view: 'home', label: 'Home', icon: svg('<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/>') },
    { view: 'list', label: 'Invoices', icon: svg('<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>') },
    { view: 'invoice', label: 'New', icon: svg('<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>') },
    { view: 'products', label: 'Products', icon: svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>') },
    { view: 'company', label: 'Settings', icon: svg('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>') },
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
    <button type="button" class="m-navlink" data-page="tutorial"><svg class="ic" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.4M12 17h.01"/></svg><span>How to Use</span></button>
    <button type="button" class="m-navlink" data-page="developer"><svg class="ic" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg><span>Developer Details</span></button>`;
  nav.after(help);
  help.addEventListener('click', (e) => {
    const b = e.target.closest('[data-page]');
    if (!b) return;
    toggleNav(false);
    api.__openPage(b.dataset.page);
  });

  // ---------------------------------------------------------------- Invoices: one-tap status chips
  const status = $('#fStatus');
  const chips = document.createElement('div');
  chips.className = 'm-chips';
  chips.innerHTML = [['', 'All'], ['due', 'Due'], ['unpaid', 'Unpaid'], ['partial', 'Partial'], ['paid', 'Paid']]
    .map(([v, t]) => `<button type="button" class="m-chip" data-status="${v}">${t}</button>`).join('');
  status.after(chips);
  const syncChips = () => chips.querySelectorAll('.m-chip')
    .forEach((c) => c.classList.toggle('active', c.dataset.status === status.value));
  chips.addEventListener('click', (e) => {
    const c = e.target.closest('.m-chip');
    if (!c) return;
    status.value = c.dataset.status;
    syncChips();
    status.dispatchEvent(new Event('change'));
  });
  syncChips();
  // The whole "Add to statement" row ticks the box, not only the small square.
  $('#listBody').addEventListener('click', (e) => {
    if (!e.target.matches('td.c-sel')) return;
    const box = e.target.querySelector('.sel-inv');
    if (box) box.click(); // a locked (disabled) box ignores this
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
    syncChips(); // Home's "Collect Due" sets the filter before opening the list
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
  // New Invoice: show the running total in the bottom bar, so it is visible while adding items.
  const invBar = $('#view-invoice .m-actionbar');
  if (invBar) {
    const total = document.createElement('div');
    total.className = 'm-total';
    total.innerHTML = '<span></span><b></b>';
    invBar.prepend(total);
    const syncTotal = () => {
      const n = [...document.querySelectorAll('#itemsTable .f-name')].filter((i) => i.value.trim()).length;
      total.firstElementChild.textContent = `Total · ${n} item${n === 1 ? '' : 's'}`;
      total.lastElementChild.textContent = $('#tGrand').textContent;
    };
    new MutationObserver(syncTotal).observe($('#tGrand'), { childList: true, characterData: true, subtree: true });
    syncTotal();
  }

  // Only fields that open the keyboard hide the bars. A dropdown or date keeps focus after choosing,
  // which used to leave the bars hidden until one extra tap somewhere else.
  const typing = (el) => el && el.matches('input:not([type=checkbox]):not([type=radio]):not([type=color]):not([type=date]), textarea');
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
