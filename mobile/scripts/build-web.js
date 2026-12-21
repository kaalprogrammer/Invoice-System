// Builds mobile/www from the desktop screens (../src/renderer) + the Android layer (mobile/src).
// The desktop files are not modified: Android-only scripts/styles are injected into copies.
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const MOBILE = path.join(__dirname, '..');
const ROOT = path.join(MOBILE, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const WWW = path.join(MOBILE, 'www');
const version = require(path.join(ROOT, 'package.json')).version;

fs.rmSync(WWW, { recursive: true, force: true });
fs.mkdirSync(path.join(WWW, 'js'), { recursive: true });
fs.mkdirSync(path.join(WWW, 'css'), { recursive: true });
fs.mkdirSync(path.join(WWW, 'assets'), { recursive: true });

for (const f of fs.readdirSync(RENDERER)) fs.copyFileSync(path.join(RENDERER, f), path.join(WWW, f));
fs.copyFileSync(path.join(ROOT, 'src', 'assets', 'icon.png'), path.join(WWW, 'assets', 'icon.png'));
fs.copyFileSync(path.join(MOBILE, 'src', 'mobile.css'), path.join(WWW, 'css', 'mobile.css'));
fs.copyFileSync(path.join(MOBILE, 'src', 'frame-mobile.css'), path.join(WWW, 'css', 'frame-mobile.css'));
fs.copyFileSync(path.join(MOBILE, 'src', 'mobile-shell.js'), path.join(WWW, 'js', 'mobile-shell.js'));
fs.copyFileSync(path.join(MOBILE, 'src', 'frame-shim.js'), path.join(WWW, 'js', 'frame-shim.js'));
fs.copyFileSync(
  path.join(MOBILE, 'node_modules', 'html2pdf.js', 'dist', 'html2pdf.bundle.min.js'),
  path.join(WWW, 'js', 'html2pdf.js')
);

esbuild.buildSync({
  entryPoints: [path.join(MOBILE, 'src', 'api-mobile.js')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome100'],
  outfile: path.join(WWW, 'js', 'api.js'),
  define: {
    'process.env.APP_VERSION': JSON.stringify(version),
    'process.env.TEST_HOOKS': JSON.stringify(process.env.TEST_HOOKS || ''),
  },
  minify: true,
  legalComments: 'none',
  logLevel: 'warning',
});

const VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />';

function patch(file, fn) {
  const p = path.join(WWW, file);
  let html = fs.readFileSync(p, 'utf8');
  const before = html;
  html = fn(html)
    .replace(/\.\.\/assets\//g, 'assets/')
    .replace("img-src 'self' data:", "img-src 'self' data: blob:")
    .replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n  ${VIEWPORT}`);
  if (html === before) throw new Error(`Nothing injected into ${file}`);
  fs.writeFileSync(p, html);
}

function must(html, needle, file) {
  if (!html.includes(needle)) throw new Error(`${file}: expected "${needle}" (desktop file changed?)`);
  return html;
}

// The license check runs in the main page (api.js), so its CSP must allow that one server.
const licenseCfg = require(path.join(ROOT, 'src', 'config', 'license.json'));
let licenseOrigin = '';
if (licenseCfg.enabled && licenseCfg.serverUrl) {
  const u = new URL(licenseCfg.serverUrl);
  if (u.protocol !== 'https:') throw new Error('license.json: serverUrl must start with https://');
  licenseOrigin = u.origin;
} else {
  console.warn('License check is OFF in this build (src/config/license.json: enabled/serverUrl not set).');
}

patch('index.html', (h) => {
  must(h, '<link rel="stylesheet" href="styles.css" />', 'index.html');
  if (licenseOrigin) {
    must(h, "default-src 'self';", 'index.html');
    h = h.replace("default-src 'self';", `default-src 'self'; connect-src 'self' ${licenseOrigin};`);
  }
  must(h, '<script src="common.js"></script>', 'index.html');
  must(h, '<script src="renderer.js"></script>', 'index.html');
  return h
    .replace('<link rel="stylesheet" href="styles.css" />',
      '<link rel="stylesheet" href="styles.css" />\n  <link rel="stylesheet" href="css/mobile.css" />')
    .replace('<script src="common.js"></script>', '<script src="js/api.js"></script>\n  <script src="common.js"></script>')
    .replace('<script src="renderer.js"></script>', '<script src="js/mobile-shell.js"></script>\n  <script src="renderer.js"></script>');
});

for (const page of ['print.html', 'preview.html', 'tutorial.html', 'developer.html']) {
  patch(page, (h) => {
    must(h, '</title>', page);
    let extra = '\n  <script src="js/frame-shim.js"></script>\n  <link rel="stylesheet" href="css/frame-mobile.css" />';
    if (page === 'print.html') extra += '\n  <script src="js/html2pdf.js"></script>';
    return h.replace('</title>', `</title>${extra}`);
  });
}

// The frame-mobile.css link must come after the page's own stylesheet to win; move it to </head>.
for (const page of ['print.html', 'preview.html', 'tutorial.html', 'developer.html']) {
  const p = path.join(WWW, page);
  let h = fs.readFileSync(p, 'utf8');
  const link = '\n  <link rel="stylesheet" href="css/frame-mobile.css" />';
  h = h.replace(link, '').replace('</head>', `${link.trim()}\n</head>`);
  fs.writeFileSync(p, h);
}

// Android version = desktop version (package.json), so both apps always show the same number.
const gradleFile = path.join(MOBILE, 'android', 'app', 'build.gradle');
if (fs.existsSync(gradleFile)) {
  const [maj, min, pat] = version.split('.').map((n) => parseInt(n, 10) || 0);
  const code = maj * 10000 + min * 100 + pat; // 1.1.0 -> 10100 (must only go up)
  const gradle = fs.readFileSync(gradleFile, 'utf8')
    .replace(/versionCode \d+/, `versionCode ${code}`)
    .replace(/versionName "[^"]*"/, `versionName "${version}"`);
  fs.writeFileSync(gradleFile, gradle);
}

console.log(`www built (v${version}): ${fs.readdirSync(WWW).length} entries`);
