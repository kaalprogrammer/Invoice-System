/* global api */
const main = document.getElementById('content');
const sections = [...main.querySelectorAll('section')];
const links = [...document.querySelectorAll('#nav a')];

// App version and the real database path.
api.appInfo().then((info) => {
  document.getElementById('appVer').textContent = `${info.name} · v${info.version}`;
  document.getElementById('dataPath').textContent = info.dataPath;
}).catch(() => {});

// Highlight the section currently in view.
function syncActive() {
  const top = main.scrollTop + 80;
  let current = sections.find((s) => !s.classList.contains('hidden'));
  for (const s of sections) {
    if (!s.classList.contains('hidden') && s.offsetTop <= top) current = s;
  }
  links.forEach((a) => a.classList.toggle('active', current && a.getAttribute('href') === `#${current.id}`));
}
main.addEventListener('scroll', syncActive);
syncActive();

links.forEach((a) => a.addEventListener('click', (e) => {
  e.preventDefault();
  const target = document.querySelector(a.getAttribute('href'));
  main.scrollTop = target.offsetTop - 10;
  links.forEach((l) => l.classList.toggle('active', l === a)); // last sections may not reach the top
}));

// Search: show only sections containing all typed words, and open matching FAQ entries.
const noResults = document.createElement('p');
noResults.className = 'no-results';
noResults.textContent = 'No help topics match your search.';
noResults.hidden = true;
main.appendChild(noResults);

document.getElementById('search').addEventListener('input', (e) => {
  const words = e.target.value.toLowerCase().split(/\s+/).filter(Boolean);
  let shown = 0;
  for (const s of sections) {
    const match = words.every((w) => s.textContent.toLowerCase().includes(w));
    s.classList.toggle('hidden', !match);
    links.find((a) => a.getAttribute('href') === `#${s.id}`).classList.toggle('hidden', !match);
    if (match) shown += 1;
    s.querySelectorAll('details').forEach((d) => {
      d.open = words.length > 0 && words.every((w) => d.textContent.toLowerCase().includes(w));
    });
  }
  noResults.hidden = shown > 0;
  main.scrollTop = 0;
  syncActive();
});
