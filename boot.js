// Загрузчик: запускает самую новую версию приложения — встроенную или скачанную обновлением.
// Если обновление битое и падает при запуске, удаляем его и запускаем встроенную версию.
const { app } = require('electron');
const path = require('path');
const fs = require('fs');
const ofs = require('original-fs');
const cmp = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); } return 0; };
const bundled = path.join(__dirname, 'app');
let dir = bundled;
let upDir = null;
try {
  let best = JSON.parse(fs.readFileSync(path.join(bundled, 'package.json'), 'utf8')).version;
  upDir = path.join(app.getPath('userData'), 'update');
  const files = ofs.existsSync(upDir) ? ofs.readdirSync(upDir).filter((f) => /^app-[\d.]+\.asar$/.test(f)) : [];
  for (const f of files) {
    try {
      const p = path.join(upDir, f);
      const v = JSON.parse(fs.readFileSync(path.join(p, 'package.json'), 'utf8')).version;
      if (!fs.existsSync(path.join(p, 'main.js'))) continue;
      if (cmp(v, best) > 0) { best = v; dir = p; }
    } catch {}
  }
  // старые версии удаляем (текущую не трогаем)
  for (const f of files) { const p = path.join(upDir, f); if (p !== dir) { try { ofs.unlinkSync(p); } catch {} } }
} catch (e) { /* битое обновление — запускаем встроенную версию */ }

global.FPSOPT_BOOT = { dir, bootDir: __dirname, bundled };
try {
  require(path.join(dir, 'main.js'));
} catch (e) {
  if (dir === bundled) throw e;
  try { ofs.renameSync(dir, dir + '.broken'); } catch {}
  global.FPSOPT_BOOT = { dir: bundled, bootDir: __dirname, bundled, failedUpdate: String(e && e.message || e) };
  require(path.join(bundled, 'main.js'));
}
