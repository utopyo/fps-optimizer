// Оверлей: только показывает данные, которые присылает программа
const $ = (id) => document.getElementById(id);
let cfg = { show: {}, scale: 1 };
window.ovApi.onCfg((c) => {
  cfg = c; const o = document.getElementById('ov'); o.style.transform = `scale(${c.scale || 1})`;
  o.classList.toggle('bottom', /^b/.test(c.pos || '')); o.classList.toggle('right', /r$/.test(c.pos || ''));
  document.querySelectorAll('[data-k]').forEach((el) => { el.hidden = c.show && c.show[el.dataset.k] === false; });
  fit();
});
// окно оверлея подгоняется под содержимое: иначе нижние строки обрезаются, а лишнее место перекрывает игру
let lastSize = '';
function fit() {
  const o = document.getElementById('ov'); const w = o.offsetWidth, h = o.offsetHeight; const k = w + 'x' + h;
  if (k !== lastSize && w && h) { lastSize = k; window.ovApi.size(w, h); }
}
const pct = (v) => (v == null ? '—' : Math.round(v) + '%');
window.ovApi.onData((d) => {
  $('game').textContent = d.game ? d.game : d.mode === 'nofps' ? 'FPS недоступен: нет разрешения' : 'ожидаю игру…';
  const f = $('fps'); f.textContent = d.fps != null ? d.fps : '—';
  f.className = d.fps == null ? '' : d.fps < 30 ? 'bad' : d.fps < 55 ? 'warn' : '';
  $('low').textContent = d.low != null ? d.low : '—';
  $('ft').textContent = d.ft != null ? d.ft + ' мс' : '—';
  $('gpu').textContent = pct(d.gpu); $('gpu').className = d.gpu >= 97 ? 'warm' : '';
  $('cpu').textContent = pct(d.cpu); $('cpu').className = d.cpu >= 90 ? 'warm' : '';
  $('ram').textContent = pct(d.ram); $('ram').className = d.ram >= 90 ? 'hot' : '';
  $('vram').textContent = d.vram != null ? d.vram + ' ГБ' : '—';
  $('temp').textContent = d.temp != null ? Math.round(d.temp) + '°' : '—'; $('temp').className = d.temp >= 83 ? 'hot' : d.temp >= 76 ? 'warm' : '';
  const why = $('why'); why.textContent = d.why || ''; why.hidden = !d.why || (cfg.show && cfg.show.why === false);
  fit();
  const cv = $('graph'); const c = cv.getContext('2d'); c.clearRect(0, 0, cv.width, cv.height);
  const g = d.graph || []; if (!g.length) return;
  const sorted = [...g].sort((a, b) => a - b); const med = sorted[Math.floor(sorted.length / 2)]; const top = Math.max(med * 2.5, 20);
  c.strokeStyle = 'rgba(255,85,52,.5)'; c.beginPath(); const yt = cv.height - Math.min(Math.max(50, med * 3), top) / top * cv.height; c.moveTo(0, yt); c.lineTo(cv.width, yt); c.stroke();
  c.strokeStyle = '#66d1ff'; c.lineWidth = 1.3; c.beginPath();
  g.forEach((v, i) => { const x = i / (g.length - 1 || 1) * cv.width, y = cv.height - Math.min(v, top) / top * (cv.height - 2) - 1; i ? c.lineTo(x, y) : c.moveTo(x, y); }); c.stroke();
});
