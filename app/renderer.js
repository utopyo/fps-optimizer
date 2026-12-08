// FPS Optimizer — интерфейс
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const API = window.api || {};
const LV = ['Картошка', 'Низкий', 'Средний', 'Высокий', 'Ультра'];

// ---------- состояние ----------
const DEF = {
  pc: { gpu: 'RTX 3060', vram: 12, cpu: 'Ryzen 5 5600', ram: 16, hz: '144', res: '1080', laptop: '0', disk: 'nvme' },
  goal: 'fps',
  o: { stutter: true, fights: true, net: false, input: false, outlines: true, showfps: true },
  dirs: {},
};
let ST = JSON.parse(JSON.stringify(DEF));
try { const s = JSON.parse(localStorage.getItem('fpsopt') || 'null'); if (s) { ST = { ...ST, ...s, pc: { ...ST.pc, ...s.pc }, o: { ...ST.o, ...s.o }, dirs: s.dirs || {} }; } } catch {}
const save = () => { try { localStorage.setItem('fpsopt', JSON.stringify(ST)); } catch {} };

let HW = null;      // данные автоопределения
let SCAN = null;    // найденные игры
let curGame = null; let cat = 'Все';

function toast(t, err) { const el = $('toast'); el.textContent = t; el.className = 'toast on' + (err ? ' err' : ''); clearTimeout(toast.t); toast.t = setTimeout(() => (el.className = 'toast'), 2600); }

// ---------- железо ----------
const gpuObj = () => GPUS.find((g) => g.name === ST.pc.gpu) || null;
const cpuObj = () => CPUS.find((c) => c.name === ST.pc.cpu) || (ST.pc.cpuCores ? cpuFromCores(ST.pc.cpuCores, ST.pc.cpuThreads) : null);

function ctxFor(game) {
  const g = gpuObj(), c = cpuObj();
  const gs = g ? g.score : 50, cs = c ? c.score : 80;
  const gt = gpuTier(gs), ct = cpuTier(cs);
  const ram = +ST.pc.ram, hz = +ST.pc.hz, res = +ST.pc.res, vram = +ST.pc.vram;
  const laptop = ST.pc.laptop === '1';
  let p = gt * 0.7 + ct * 0.25 + (ram >= 32 ? 4 : ram >= 16 ? 3 : ram >= 12 ? 2 : 1) * 0.12;
  if (res === 1440) p -= 0.6; if (res === 2160) p -= 1.4; if (res === 768) p += 0.4;
  if (laptop) p -= 0.2; if (vram < 4) p -= 0.3;
  if (ST.goal === 'fps') p -= 1; if (ST.goal === 'pretty') p += 0.8;
  if (game && game.cpuHeavy && ct < 1) p -= 0.3;
  const L = Math.max(0, Math.min(4, Math.round(p)));
  const vendor = g ? g.vendor : 'nvidia';
  const up = vendor === 'nvidia' && g && /RTX/.test(g.name) ? 'DLSS' : vendor === 'intel' && g && /Arc/.test(g.name) ? 'XeSS' : 'FSR';
  const cap = (ST.o.stutter || ST.goal !== 'fps') ? Math.max(30, hz - 3) : 0;
  const scale = Math.max(50, [55, 70, 85, 100, 100][L] - (res === 2160 ? 25 : res === 1440 ? 10 : 0));
  return { L, gt, ct, gs, cs, vendor, vram, ram, hz, res, laptop, goal: ST.goal, o: ST.o, cap, scale, up };
}
function fpsFor(game, c) {
  const b = game.base;
  let f = interp(c.gt, [0, 1, 2, 3, 4], b);
  if (c.gt > 4) f *= 1 + (c.gt - 4) * 0.25;
  f *= game.cpuHeavy ? interp(c.ct, [0, 1, 2, 3], [0.5, 0.75, 1, 1.3]) : interp(c.ct, [0, 1, 2, 3], [0.7, 0.88, 1, 1.08]);
  const rf = c.res === 1440 ? (game.cpuHeavy ? 0.82 : 0.72) : c.res === 2160 ? (game.cpuHeavy ? 0.6 : 0.45) : c.res === 768 ? 1.2 : 1;
  f *= rf * (c.goal === 'fps' ? 1.15 : c.goal === 'pretty' ? 0.8 : 1);
  if (c.ram <= 8) f *= 0.88;
  const max = Math.max(...b) === b[b.length - 1] && b[3] === b[4] ? b[4] : Infinity;
  const lo = Math.min(max, Math.round(f * 0.85)), hi = Math.min(max, Math.round(f * 1.15));
  return lo === hi ? String(lo) : lo + '–' + hi;
}
function fpsNums(game, c) { const t = fpsFor(game, c).split('–').map(Number); return { lo: t[0], hi: t[1] || t[0] }; }
// тахометр: полоса кадров и красная отметка на частоте монитора
function tacho(game, c, size = '') {
  const { lo, hi } = fpsNums(game, c); const hz = c.hz;
  const top = Math.max(hz * 1.6, hi * 1.15, 90);
  const pct = (v) => Math.max(0, Math.min(100, (v / top) * 100));
  const ticks = [30, 60, 120, 240, 480].filter((t) => t < top * 0.96 && Math.abs(t - hz) / top > 0.06);
  const title = hi >= hz ? `Хватает на твой монитор ${hz} Гц` : `Меньше, чем частота монитора ${hz} Гц`;
  return `<div class="tacho ${size}" title="${title}"><div class="track"></div><div class="zone" style="left:${pct(hz)}%;right:0"></div>` +
    `<div class="fill" style="left:${pct(lo)}%;width:${Math.max(1.5, pct(hi) - pct(lo))}%"></div>` +
    ticks.map((t) => `<div class="tick" style="left:${pct(t)}%">${t}</div>`).join('') +
    `<div class="hz" style="left:${pct(hz)}%"><span>${hz} Гц</span></div></div>`;
}

// ---------- сайдбар ----------
function renderSide() {
  const g = gpuObj(), c = cpuObj();
  $('pcSummary').innerHTML = `
    <div><i>GPU</i><b title="${esc(g ? g.full : ST.pc.gpu)}">${esc(g ? g.name : ST.pc.gpu || '—')}</b></div>
    <div><i>CPU</i><b title="${esc(c ? c.full : '')}">${esc(c ? c.name : '—')}</b></div>
    <div><i>RAM</i><b>${ST.pc.ram} ГБ</b></div>
    <div><i>VRAM</i><b>${ST.pc.vram} ГБ</b></div>
    <div><i>Экран</i><b>${ST.pc.res === '2160' ? '4K' : ST.pc.res === '768' ? '1366×768' : ST.pc.res + 'p'}, ${ST.pc.hz} Гц${ST.pc.laptop === '1' ? ', ноутбук' : ''}</b></div>`;
  document.querySelectorAll('.seg').forEach((seg) => {
    const k = seg.dataset.key; const val = k === 'goal' ? ST.goal : ST.pc[k];
    seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === String(val)));
  });
  document.querySelectorAll('[data-o]').forEach((i) => (i.checked = !!ST.o[i.dataset.o]));
  $('goalHint').textContent = { fps: 'Для онлайн-шутеров: максимум кадров, минимум задержки.', balance: 'Красиво, но играбельно.', pretty: 'Для сюжетных игр: картинка важнее.' }[ST.goal];
}

// ---------- навигация ----------
function nav(v) {
  document.querySelectorAll('.view').forEach((x) => x.classList.toggle('on', x.id === 'v-' + v));
  document.querySelectorAll('.nav button').forEach((b) => b.classList.toggle('on', b.dataset.nav === v || (v === 'game' && b.dataset.nav === 'games')));
  $('modeBar').classList.toggle('on', v === 'games' || v === 'game');
  if (v === 'pc') renderPc(); if (v === 'win') { renderWin(); renderTweaks(); } if (v === 'games') renderGames(); if (v === 'boost') { loadProcs(); if (!cleanLoaded) scanClean(); }
  if (v === 'home') renderHome();
  document.querySelector('.main').scrollTop = 0;
}
document.addEventListener('click', (e) => { const n = e.target.closest('[data-nav]'); if (n) nav(n.dataset.nav); });

document.querySelectorAll('.seg').forEach((seg) => seg.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (seg.dataset.key === 'goal') ST.goal = b.dataset.v; else ST.pc[seg.dataset.key] = b.dataset.v;
  save(); refresh();
}));
document.querySelectorAll('[data-o]').forEach((i) => i.addEventListener('change', () => { ST.o[i.dataset.o] = i.checked; save(); refresh(); }));

function refresh() { renderSide(); if ($('v-home').classList.contains('on')) renderHome(); if ($('v-game').classList.contains('on') && curGame) renderGame(); if ($('v-games').classList.contains('on')) renderGames(); if ($('v-pc').classList.contains('on')) renderPc(); }

// ---------- игры ----------
function gameDir(g) {
  if (ST.dirs[g.id]) return ST.dirs[g.id];
  if (!SCAN) return null;
  if (g.steam) for (const id of g.steam) if (SCAN.steam[id]) return SCAN.steam[id].dir;
  if (g.other && SCAN.other[g.other]) return SCAN.other[g.other].dir;
  if (SCAN.other[g.id]) return SCAN.other[g.id].dir;
  return null;
}
function renderGames() {
  const cats = ['Все', 'Установленные', ...new Set(GAMES.map((g) => g.cat))];
  $('catChips').innerHTML = cats.map((c) => `<button class="${c === cat ? 'on' : ''}" data-cat="${esc(c)}">${esc(c)}</button>`).join('');
  const q = $('gameSearch').value.trim().toLowerCase();
  const list = GAMES.filter((g) => (cat === 'Все' || (cat === 'Установленные' ? !!gameDir(g) : g.cat === cat)) && (!q || g.name.toLowerCase().includes(q)));
  list.sort((a, b) => (!!gameDir(b) - !!gameDir(a)) || (a.id === 'other') - (b.id === 'other'));
  $('gameGrid').innerHTML = list.map((g) => {
    const c = ctxFor(g); const inst = !!gameDir(g);
    return gameCard(g, c, inst);
  }).join('') || '<div class="empty">Ничего не найдено. Попробуй «Любая другая игра».</div>';
}
function gameCard(g, c, inst) {
  return `<button class="gcard" data-game="${g.id}">
      <div class="gn">${esc(g.name)}</div><div class="gc">${esc(g.cat)}, пресет «${LV[c.L]}»</div>
      <div class="gf">${fpsFor(g, c)}<small>FPS</small></div>
      ${tacho(g, c, 'mini')}
      <div class="gtags">${inst ? '<span class="tag ok">Установлена</span>' : ''}${g.cfg ? '<span class="tag cfg">Ставит конфиг</span>' : ''}</div>
    </button>`;
}
$('catChips').addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (b) { cat = b.dataset.cat; renderGames(); } });
$('gameSearch').addEventListener('input', renderGames);
const openGame = (e) => { const b = e.target.closest('[data-game]'); if (b) { curGame = GAMES.find((g) => g.id === b.dataset.game); nav('game'); renderGame(); } };
$('gameGrid').addEventListener('click', openGame);
$('homeGames').addEventListener('click', openGame);

document.querySelectorAll('#gTabs button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('#gTabs button').forEach((x) => x.classList.toggle('on', x === b));
  document.querySelectorAll('.tpane').forEach((p) => p.classList.toggle('on', p.id === 't-' + b.dataset.t));
}));

function buildCfg(g, c) {
  const lines = []; const add = (cmd, cm) => lines.push(cm ? `${cmd.padEnd(46)}// ${cm}` : cmd);
  const gp = gpuObj(), cp = cpuObj();
  lines.push('// ================================================', `//  ${g.name} — FPS Optimizer, пресет «${LV[c.L]}»`,
    `//  ${gp ? gp.name : '?'} | ${cp ? cp.name : '?'} | ${c.ram} ГБ | ${c.res === 2160 ? '4K' : c.res + 'p'} @ ${c.hz} Гц`, '// ================================================', '');
  g.cfg.build(c, add, lines);
  lines.push('', 'echo ">>> autoexec загружен (FPS Optimizer)"');
  return lines.join('\n');
}
const hl = (t) => t.split('\n').map((l) => { const i = l.indexOf('//'); return i < 0 ? esc(l) : esc(l.slice(0, i)) + '<span class="c">' + esc(l.slice(i)) + '</span>'; }).join('\n');

function driveType(dir) {
  if (!dir || !HW || !HW.drives) return null;
  const d = [].concat(HW.drives).find((x) => x && x.L && x.L.toUpperCase() === dir[0].toUpperCase());
  if (!d) return null;
  if (/hdd/i.test(d.T)) return 'hdd';
  if (/nvme/i.test(d.B)) return 'nvme';
  if (/ssd/i.test(d.T)) return 'ssd';
  return null;
}

async function renderGame() {
  const g = curGame; if (!g) return;
  const c = ctxFor(g); const dir = gameDir(g);
  $('gTitle').textContent = g.name;
  $('gPreset').textContent = LV[c.L]; $('gFps').textContent = fpsFor(g, c);
  $('gTacho').outerHTML = tacho(g, c, 'big').replace('class="tacho big"', 'class="tacho big" id="gTacho"');
  $('gFolder').innerHTML = g.id === 'other' ? 'Универсальные советы для любой игры' : dir ? `Папка игры: <span class="path">${esc(dir)}</span>` : 'Игра не найдена на компьютере. Можно указать папку вручную.';
  $('gFolderBtns').innerHTML = g.id === 'other' ? '' : (g.steam && dir ? '<button class="btn small" id="runGame">Запустить игру</button>' : '') + (dir ? '<button class="btn ghost small" id="openDir">Открыть папку</button>' : '') + '<button class="btn ghost small" id="pickDir">Указать папку вручную</button>';
  const rg = $('runGame'); if (rg) rg.onclick = () => { const id = g.steam.find((x) => SCAN && SCAN.steam[x]) || g.steam[0]; API.openUrl('steam://rungameid/' + id); toast('Запускаю через Steam…'); };
  const od = $('openDir'); if (od) od.onclick = () => API.openPath(dir);
  const pd = $('pickDir'); if (pd) pd.onclick = async () => { const p = await API.pickFolder(); if (p) { ST.dirs[g.id] = p; save(); renderGame(); } };

  const w = [];
  const dt = driveType(dir) || (dir ? null : null);
  if (dt === 'hdd' || (!dt && ST.pc.disk === 'hdd')) w.push('Игра стоит на <b>HDD</b>. Это главная причина фризов при подгрузке карт и текстур. Перенеси её на SSD.');
  if (c.ram <= 8) w.push('<b>8 ГБ ОЗУ</b> — для современных игр впритык. Перед игрой закрывай браузер.');
  $('gWarn').innerHTML = w.map((x) => `<div class="warnbox">${x}</div>`).join('');

  // настройки
  const rowsArr = g.settings(c).filter(Boolean);
  $('gMenu').textContent = 'Где искать: ' + g.menu;
  const top = rowsArr.filter((r) => r.imp === 3).slice(0, 4);
  $('gTop').innerHTML = top.length ? `<b>Самое важное для FPS:</b><ol>${top.map((r) => `<li>${esc(r.n)} → <b>${esc(r.v)}</b></li>`).join('')}</ol>` : '';
  $('gRows').innerHTML = rowsArr.map((r) => `<div class="srow"><div class="sn">${esc(r.n)}</div><div class="sv">${esc(r.v)}</div><div class="imp i${r.imp}">${IMP[r.imp]}</div>${r.why ? `<div class="sw">${esc(r.why)}</div>` : ''}</div>`).join('');

  // конфиг
  if (g.cfg) {
    $('cfgNone').style.display = 'none'; $('cfgBox').style.display = '';
    const text = buildCfg(g, c);
    $('cfgOut').innerHTML = hl(text);
    $('cfgPath').textContent = dir ? dir + '\\' + g.cfg.rel : '…\\' + g.name + '\\' + g.cfg.rel;
    $('cfgInstall').disabled = !dir; $('cfgRestore').disabled = !dir;
    $('cfgState').textContent = dir ? 'Проверяю…' : 'Сначала нужна папка игры: она не найдена автоматически. Можно скопировать конфиг вручную.';
    if (dir && API.readCfg) API.readCfg({ dir, rel: g.cfg.rel }).then((r) => {
      $('cfgState').textContent = r.ok ? (r.exists ? (r.content.includes('FPS Optimizer') ? 'Наш конфиг уже установлен. «Установить» обновит его.' : 'В игре уже есть свой autoexec.cfg. При установке он сохранится как копия.') : 'Файла ещё нет: будет создан.') : r.err;
    });
    $('cfgInstall').onclick = async () => {
      const r = await API.writeCfg({ dir, rel: g.cfg.rel, content: text });
      if (r.ok) { toast('Конфиг установлен' + (r.backup ? ', старый сохранён как копия' : '')); renderGame(); } else toast('Ошибка: ' + r.err, true);
    };
    $('cfgCopy').onclick = () => { API.copy ? API.copy(text) : navigator.clipboard.writeText(text); toast('Скопировано'); };
    $('cfgRestore').onclick = async () => { const r = await API.restoreCfg({ dir, rel: g.cfg.rel }); toast(r.ok ? r.msg : r.err, !r.ok); renderGame(); };
  } else {
    $('cfgBox').style.display = 'none'; $('cfgNone').style.display = '';
    $('cfgNone').textContent = g.id === 'other' ? 'Для «любой игры» общего конфига нет. Используй вкладку «Настройки в игре».' : `У ${g.name} нет полезного конфиг-файла (или его нельзя менять из-за античита). Всё настраивается через меню: см. «Настройки в игре».`;
  }

  // запуск
  if (g.launch) {
    $('launchNone').style.display = 'none'; $('launchBox').style.display = '';
    const L = g.launch(c);
    const s = L.map((x) => x.opt).join(' ');
    $('launchOut').textContent = s;
    $('launchWhere').textContent = g.launchWhere || 'Steam → ПКМ по игре → Свойства → Общие → Параметры запуска';
    $('launchList').innerHTML = L.map((x) => `<div><code>${esc(x.opt)}</code>${esc(x.why)}</div>`).join('');
    $('launchCopy').onclick = () => { API.copy ? API.copy(s) : navigator.clipboard.writeText(s); toast('Скопировано, вставь в Steam'); };
    $('launchSteam').style.display = g.steam ? '' : 'none';
    $('launchSteam').onclick = () => API.openUrl('steam://nav/games/details/' + g.steam[0]);
  } else {
    $('launchBox').style.display = 'none'; $('launchNone').style.display = '';
    $('launchNone').textContent = 'Для этой игры параметры запуска не дают заметного прироста.';
  }

  // советы
  const T = [];
  if (g.note) T.push(['warn', esc(g.note)]);
  (g.tips || []).forEach((t) => T.push(['', esc(t)]));
  if (g.check) T.push(['', 'Проверка конфига: ' + esc(g.check)]);
  if (g.cpuHeavy) T.push(['', 'Эта игра больше нагружает <b>процессор</b>. Если видеокарта загружена меньше чем на 90%, понижение графики почти не поможет: закрой фоновые программы.']);
  if (c.cap) T.push(['', `Лимит FPS ${c.cap} подобран под твой монитор ${c.hz} Гц: так кадры идут ровнее. Если включён G-Sync/FreeSync, это лучший вариант.`]);
  T.push(['', 'Остальные советы для всех игр — на вкладке <b>Windows</b> сверху.']);
  $('gTips').innerHTML = T.map(([k, t]) => `<li class="${k}">${t}</li>`).join('');
}

// ---------- Мой ПК ----------
function fillPcInputs() {
  $('gpuList').innerHTML = GPUS.map((g) => `<option value="${esc(g.name)}">${esc(g.group)}</option>`).join('');
  $('cpuList').innerHTML = CPUS.map((c) => `<option value="${esc(c.name)}">${esc(c.group)}</option>`).join('');
  $('vramIn').innerHTML = [1, 2, 3, 4, 6, 8, 10, 11, 12, 16, 20, 24, 32].map((v) => `<option value="${v}">${v} ГБ${v <= 1 ? ' (встроенная)' : ''}</option>`).join('');
  $('ramIn').innerHTML = [4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128].map((v) => `<option value="${v}">${v} ГБ</option>`).join('');
}
function renderPc() {
  const g = gpuObj(), c = cpuObj();
  if (document.activeElement !== $('gpuIn')) $('gpuIn').value = ST.pc.gpu || '';
  if (document.activeElement !== $('cpuIn')) $('cpuIn').value = ST.pc.cpu || '';
  $('vramIn').value = String(ST.pc.vram); $('ramIn').value = String(ST.pc.ram);
  $('gpuInfo').innerHTML = g ? `${esc(g.full)} · <b>${gpuTierLabel(g.score)}</b> · ${g.score} баллов (RTX 3060 = 100) · ${g.type === 'l' ? 'ноутбучная' : g.type === 'i' ? 'встроенная' : 'настольная'}` : 'Модель не найдена в базе. Выбери ближайшую из списка.';
  $('cpuInfo').innerHTML = c ? `${c.cores} ядер / ${c.threads} потоков · <b>${cpuTierLabel(c.score)}</b> · ${c.score} баллов (Ryzen 5 5600 = 100)` : 'Модель не найдена в базе. Выбери ближайшую из списка.';
  const ctx = ctxFor(null);
  $('gpuBar').style.width = Math.min(100, ctx.gt / 4.8 * 100) + '%';
  $('cpuBar').style.width = Math.min(100, ctx.ct / 3 * 100) + '%';
  $('ramBar').style.width = Math.min(100, ctx.ram / 32 * 100) + '%';
  $('pcLevel').textContent = pcLevel();
  $('bottleneck').textContent = bottleneckText();
  if (HW && HW.drives) $('drivesInfo').textContent = 'Диски: ' + [].concat(HW.drives).filter(Boolean).map((d) => `${d.L}: ${/nvme/i.test(d.B) ? 'NVMe SSD' : d.T || '?'}`).join(', ');
}
function pcLevel() {
  const a = ctxFor(null); const base = Math.round(a.gt * 0.7 + a.ct * 0.25 + (a.ram >= 32 ? 4 : a.ram >= 16 ? 3 : 1) * 0.12);
  return ['Офисный', 'Слабый игровой', 'Средний игровой', 'Хороший игровой', 'Топовый'][Math.max(0, Math.min(4, base))];
}
function bottleneckText() {
  const ctx = ctxFor(null); let bn = '';
  if (ctx.gt - ctx.ct * 1.5 > 1.2) bn = 'Процессор заметно слабее видеокарты: в онлайн-играх (CS2, Valorant, Rust) он будет ограничивать FPS.';
  else if (ctx.ct * 1.5 - ctx.gt > 1.5) bn = 'Видеокарта слабее процессора: снижай графику и разрешение рендеринга, это даст максимум прироста.';
  else bn = 'Процессор и видеокарта сбалансированы.';
  if (ctx.ram <= 8) bn += ' 8 ГБ ОЗУ мало для современных игр: апгрейд до 16 ГБ уберёт часть фризов.';
  return bn;
}
$('gpuIn').addEventListener('change', () => {
  const g = GPUS.find((x) => x.name.toLowerCase() === $('gpuIn').value.trim().toLowerCase()) || matchGpu($('gpuIn').value);
  if (g) { ST.pc.gpu = g.name; ST.pc.vram = g.vram; if (g.type === 'l') ST.pc.laptop = '1'; save(); refresh(); } else toast('Не нашёл такую видеокарту, выбери из списка', true);
});
$('cpuIn').addEventListener('change', () => {
  const c = CPUS.find((x) => x.name.toLowerCase() === $('cpuIn').value.trim().toLowerCase()) || matchCpu($('cpuIn').value);
  if (c) { ST.pc.cpu = c.name; delete ST.pc.cpuCores; save(); refresh(); } else toast('Не нашёл такой процессор, выбери из списка', true);
});
$('vramIn').addEventListener('change', () => { ST.pc.vram = +$('vramIn').value; save(); refresh(); });
$('ramIn').addEventListener('change', () => { ST.pc.ram = +$('ramIn').value; save(); refresh(); });

// ---------- автоопределение ----------
const nearest = (v, arr) => arr.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
async function detect(apply = true) {
  if (!API.detectHardware) return;
  $('detectBtn').disabled = true; $('detectStatus').textContent = 'Спрашиваю Windows, это 5–15 секунд…';
  const r = await API.detectHardware();
  $('detectBtn').disabled = false;
  if (!r.ok) { $('detectStatus').textContent = 'Не получилось: ' + r.err; return; }
  HW = r.data; WSTAT.length = 0; const msg = [];
  if (!apply) { $('detectStatus').textContent = ''; if ($('v-win').classList.contains('on')) renderWin(); if ($('v-home').classList.contains('on')) renderHome(); return; }
  const gpus = [].concat(HW.gpus || []).filter(Boolean);
  const matched = gpus.map((x) => ({ raw: x, m: matchGpu(x.Name) })).filter((x) => x.m).sort((a, b) => b.m.score - a.m.score);
  if (matched.length) {
    const best = matched[0]; ST.pc.gpu = best.m.name;
    const vr = [].concat(HW.vram || []).filter(Boolean).find((v) => v.Name === best.raw.Name);
    let vgb = vr ? Math.round(vr.Bytes / 1073741824) : best.m.vram;
    if (best.m.type === 'i') vgb = Math.max(1, best.m.vram);
    ST.pc.vram = nearest(vgb || best.m.vram, [1, 2, 3, 4, 6, 8, 10, 11, 12, 16, 20, 24, 32]);
    msg.push('GPU: ' + best.raw.Name);
  } else if (gpus.length) msg.push('GPU «' + gpus[0].Name + '» нет в базе: выбери вручную');
  const hzs = gpus.map((x) => +x.CurrentRefreshRate || 0).filter((x) => x > 1);
  if (hzs.length) ST.pc.hz = String(nearest(Math.max(...hzs), [60, 75, 100, 144, 165, 180, 240, 360]));
  const vres = gpus.map((x) => +x.CurrentVerticalResolution || 0).filter(Boolean);
  if (vres.length) { const v = Math.max(...vres); ST.pc.res = String(v >= 2000 ? 2160 : v >= 1400 ? 1440 : v >= 1000 ? 1080 : 768); }
  if (HW.cpu) {
    const m = matchCpu(HW.cpu.Name);
    if (m) { ST.pc.cpu = m.name; delete ST.pc.cpuCores; }
    else { ST.pc.cpu = 'Не из базы (оценка по ядрам)'; ST.pc.cpuCores = +HW.cpu.NumberOfCores || 4; ST.pc.cpuThreads = +HW.cpu.NumberOfLogicalProcessors || 4; }
    msg.push('CPU: ' + String(HW.cpu.Name).replace(/\s+/g, ' ').trim());
  }
  if (HW.ram) ST.pc.ram = nearest(Math.round(HW.ram / 1073741824), [4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128]);
  ST.pc.laptop = HW.battery > 0 ? '1' : '0';
  save(); refresh();
  $('detectStatus').textContent = 'Готово. ' + msg.join(', ');
  if ($('v-win').classList.contains('on')) renderWin();
}
$('detectBtn').addEventListener('click', () => detect(true));

async function scan() {
  if (!API.scanGames) return;
  $('scanInfo').textContent = 'Ищу установленные игры…';
  SCAN = await API.scanGames();
  const n = GAMES.filter((g) => gameDir(g)).length;
  $('scanInfo').textContent = SCAN.steamPath ? `Steam: ${SCAN.steamPath}, библиотек: ${SCAN.libraries.length}. Найдено игр из списка: ${n}` : `Steam не найден. Найдено игр из списка: ${n}`;
  renderGames(); if ($('v-home').classList.contains('on')) renderHome();
}
$('rescanBtn').addEventListener('click', scan);

// ---------- Windows ----------
const WSTAT = [];
function renderWin() {
  const items = [];
  const g = gpuObj(); const vendor = g ? g.vendor : null;
  const add = (st, title, desc, btns = '') => { const k = st === '✅' ? 'ok' : st === '⚠️' ? 'bad' : ''; WSTAT.push([k, title]);
    items.push(`<div class="witem"><span class="st-dot ${k}"></span><div><div class="wt">${title}</div><div class="wd">${desc}</div></div><div class="row gap">${btns}</div></div>`); };
  WSTAT.length = 0;
  const plan = HW ? String(HW.plan || '') : '';
  const isHigh = /8c5e7fda|высокая производительность|high performance|ultimate|максимальная/i.test(plan);
  add(HW ? (isHigh ? '✅' : '⚠️') : '•', 'Схема электропитания', HW ? (isHigh ? 'Включена схема высокой производительности.' : 'Сейчас: ' + esc(plan.replace(/.*\(|\).*/g, '') || 'сбалансированная') + '. Высокая производительность не даёт процессору сбрасывать частоту в игре.') : 'Нажми «Определить железо» слева, чтобы проверить.',
    '<button class="btn small" data-act="powerHigh">Высокая производительность</button><button class="btn ghost small" data-act="powerBal">Вернуть обычную</button>');
  const gm = HW ? HW.gamemode : null;
  add(HW ? (gm === 0 ? '⚠️' : '✅') : '•', 'Игровой режим Windows', gm === 0 ? 'Выключен. Он даёт игре приоритет и не даёт Windows Update мешать.' : 'Включён (по умолчанию в Windows 10/11).', '<button class="btn small" data-act="gmOn">Включить</button><button class="btn ghost small" data-url="ms-settings:gaming-gamemode">Открыть</button>');
  const hags = HW ? HW.hags : null;
  add(HW ? (hags === 2 ? '✅' : '⚠️') : '•', 'Аппаратное планирование GPU (HAGS)', hags === 2 ? 'Включено.' : 'Включи: Параметры → Система → Дисплей → Графика → Изменить параметры графики по умолчанию. Нужна перезагрузка. Обязательно для генерации кадров DLSS 3.', '<button class="btn ghost small" data-url="ms-settings:display-advancedgraphics">Открыть настройки</button>');
  const drv = vendor === 'nvidia' ? ['https://www.nvidia.com/ru-ru/drivers/', 'NVIDIA'] : vendor === 'amd' ? ['https://www.amd.com/ru/support/download/drivers.html', 'AMD'] : ['https://www.intel.com/content/www/us/en/download-center/home.html', 'Intel'];
  add('🔄', 'Драйвер видеокарты', 'Обновляй его раз в 1–2 месяца с сайта производителя. После обновления первые 1–2 запуска игры могут подлагивать: собирается кэш шейдеров.', `<button class="btn small" data-url="${drv[0]}">Сайт ${drv[1]}</button>`);
  if (vendor === 'nvidia') add('🟩', 'Панель управления NVIDIA', 'Управление параметрами 3D → <b>Размер кэша шейдеров: Неограниченно</b> (главное средство от фризов), Режим управления электропитанием: Максимальная производительность, Режим низкой задержки: Вкл, Вертикальный синхроимпульс: Выкл.');
  if (vendor === 'amd') add('🟥', 'AMD Adrenalin', 'Графика → <b>Кэширование шейдеров: Вкл</b>, Radeon Anti-Lag: Вкл, Radeon Chill: Выкл, Ожидание вертикального обновления: Выкл, если приложение не указывает.');
  if (vendor === 'intel') add('🟦', 'Intel Graphics', 'Intel Graphics Command Center / Arc Control: режим производительности. Драйвер скачивай с сайта Intel, а не через Windows Update.');
  if (ST.pc.laptop === '1') {
    add('🔌', 'Ноутбук: играй от зарядки', 'От батареи видеокарта и процессор урезаются в 2–3 раза. В фирменной утилите ноутбука (Armoury Crate, Lenovo Vantage, OMEN Hub и т.п.) включи режим «Турбо / Производительность».');
    add('🎯', 'Ноутбук: игра на дискретной видеокарте', 'Параметры → Система → Дисплей → Графика → добавь .exe игры → «Высокая производительность». Иначе игра может запуститься на встроенной графике.', '<button class="btn ghost small" data-url="ms-settings:display-advancedgraphics">Открыть</button>');
    add('🌡', 'Перегрев', 'Если FPS падает через 10–20 минут игры, это перегрев. Помогает подставка с кулерами и чистка от пыли.');
  }
  if (HW && HW.drives) { const h = [].concat(HW.drives).filter((d) => d && /hdd/i.test(d.T)); if (h.length) add('💽', 'HDD-диски: ' + h.map((d) => d.L + ':').join(' '), 'Игры с HDD будут фризить при подгрузке. Держи игры на SSD: в Steam это Свойства → Установленные файлы → Переместить.'); }
  if (+ST.pc.ram <= 8) add('🧠', 'Мало оперативной памяти', '8 ГБ впритык. Перед игрой закрывай браузер и лаунчеры. Апгрейд до 16 ГБ (2×8, двухканал) даст больше всего.');
  else add('🧠', 'Оперативная память', 'Проверь в BIOS, что включён профиль XMP / EXPO. Без него память работает на базовой частоте, и FPS на 10–20% ниже.');
  add('🧹', 'Оверлеи и запись', 'Выключи оверлей Discord, оверлей Steam в играх, где он не нужен, Xbox Game Bar запись в фоне и NVIDIA App/GeForce Experience «Мгновенный повтор». Каждый ест FPS и даёт микрофризы.', '<button class="btn ghost small" data-url="ms-settings:gaming-gamebar">Game Bar</button>');
  add('🖥', 'Частота монитора', `Проверь, что монитор реально работает на ${ST.pc.hz} Гц: Параметры → Дисплей → Расширенные параметры дисплея. Часто после покупки там остаётся 60 Гц.`, '<button class="btn ghost small" data-url="ms-settings:display-advanced">Открыть</button>');
  add('🚀', 'Автозагрузка', 'Отключи лишние программы в Диспетчере задач → Автозагрузка. Меньше фоновых процессов — меньше микрофризов.');
  $('winList').innerHTML = items.join('');
}
$('winList').addEventListener('click', async (e) => {
  const u = e.target.closest('[data-url]'); if (u) { API.openUrl(u.dataset.url); return; }
  const a = e.target.closest('[data-act]'); if (!a) return;
  if (a.dataset.act === 'powerHigh' || a.dataset.act === 'powerBal') {
    const r = await API.setPower(a.dataset.act === 'powerHigh' ? 'high' : 'balanced');
    toast(r.ok ? 'Схема питания изменена' : 'Не получилось изменить схему', !r.ok);
    if (HW && r.out) HW.plan = r.out; renderWin();
  }
  if (a.dataset.act === 'gmOn') { const r = await API.setGameMode(true); toast(r.ok ? 'Игровой режим включён' : 'Не получилось', !r.ok); if (HW && r.ok) HW.gamemode = 1; renderWin(); }
});

// ---------- старт ----------
fillPcInputs(); renderSide(); renderGames();
(async () => {
  const plat = API.platform ? await API.platform() : 'web';
  if (plat === 'win32') {
    scan();
    let first = true; try { first = !localStorage.getItem('fpsopt-detected'); } catch {}
    await detect(first); if (first) { try { localStorage.setItem('fpsopt-detected', '1'); } catch {} }
  } else { $('detectStatus').textContent = 'Автоопределение работает только в Windows.'; }
})();

// =============== v1.1 ===============
const fmtMB = (b) => b >= 1073741824 ? (b / 1073741824).toFixed(1) + ' ГБ' : Math.round(b / 1048576) + ' МБ';

// ---------- отчёт ----------
$('reportBtn') && $('reportBtn').addEventListener('click', () => {
  const g = gpuObj(), c = cpuObj(), x = ctxFor(null);
  const t = [`Мой ПК (FPS Optimizer):`, `Видеокарта: ${g ? g.full : ST.pc.gpu} (${ST.pc.vram} ГБ)`, `Процессор: ${c ? (c.full || c.name) : '?'}${c ? ` (${c.cores}/${c.threads})` : ''}`,
    `ОЗУ: ${ST.pc.ram} ГБ`, `Монитор: ${ST.pc.res === '2160' ? '4K' : ST.pc.res + 'p'} ${ST.pc.hz} Гц`, `Тип: ${ST.pc.laptop === '1' ? 'ноутбук' : 'настольный ПК'}`,
    HW && HW.os ? `Windows: ${HW.os}` : '', `Уровень: ${$('pcLevel').textContent || ''}`].filter(Boolean).join('\n');
  API.copy ? API.copy(t) : navigator.clipboard.writeText(t); toast('Отчёт скопирован, вставь его в Discord или чат');
});

// ---------- монитор ----------
const MON = { on: false, hist: [], stats: null };
const resetStats = () => (MON.stats = { n: 0, gpu: 0, cpu: 0, core: 0, gpuHi: 0, coreHi: 0, ramHi: 0, vramHi: 0, ramMax: 0, vramMax: 0 });
resetStats();
function monFeed(d) {
  const totalRam = HW && HW.ram ? HW.ram / 1048576 : +ST.pc.ram * 1024;
  const ramUsed = Math.max(0, Math.min(100, (1 - d.avail / totalRam) * 100));
  const vramPct = Math.max(0, Math.min(100, (d.vram / 1048576) / (+ST.pc.vram * 1024) * 100));
  const s = { gpu: +d.gpu || 0, cpu: +d.cpu || 0, core: +d.core || 0, ram: ramUsed, vram: vramPct };
  MON.hist.push(s); if (MON.hist.length > 120) MON.hist.shift();
  const st = MON.stats; st.n++; st.gpu += s.gpu; st.cpu += s.cpu; st.core += s.core;
  if (s.gpu >= 90) st.gpuHi++; if (s.core >= 90) st.coreHi++; if (s.ram >= 90) st.ramHi++; if (s.vram >= 92) st.vramHi++;
  st.ramMax = Math.max(st.ramMax, s.ram); st.vramMax = Math.max(st.vramMax, s.vram);
  const set = (id, bar, v, txt) => { $(id).textContent = txt || Math.round(v) + '%'; $(bar).style.width = Math.min(100, v) + '%'; };
  set('mGpu', 'bGpu', s.gpu); set('mCpu', 'bCpu', s.cpu); set('mCore', 'bCore', s.core);
  set('mRam', 'bRam', s.ram, Math.round(s.ram) + '%'); set('mVram', 'bVram', s.vram, (d.vram / 1073741824).toFixed(1) + ' ГБ');
  if (!MON.t0) MON.t0 = Date.now();
  $('monInfo').textContent = `замеров: ${st.n}, ${Math.round((Date.now() - MON.t0) / 1000)} сек`;
  drawChart(); verdict();
}
if (API.onMon) API.onMon(monFeed);
window.__monFeed = monFeed;
function drawChart() {
  const cv = $('monChart'); const w = (cv.width = cv.clientWidth * devicePixelRatio), h = (cv.height = 160 * devicePixelRatio);
  const ctx = cv.getContext('2d'); ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = '#333b4b'; ctx.lineWidth = 1;
  [25, 50, 75].forEach((y) => { ctx.beginPath(); ctx.moveTo(0, h - y / 100 * h); ctx.lineTo(w, h - y / 100 * h); ctx.stroke(); });
  const line = (key, col) => { ctx.strokeStyle = col; ctx.lineWidth = 2 * devicePixelRatio; ctx.beginPath();
    MON.hist.forEach((p, i) => { const x = i / 119 * w, y = h - (p[key] / 100) * (h - 6) - 3; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.stroke(); };
  line('cpu', '#8e97a9'); line('core', '#ffb648'); line('gpu', '#66d1ff');
}
function verdict() {
  const st = MON.stats; if (st.n < 15) { $('monVerdict').innerHTML = '<b>Вердикт</b><div class="hint">Собираю данные… нужно хотя бы 20 секунд в игре.</div>'; return; }
  const gpu = st.gpu / st.n, core = st.core / st.n, cpu = st.cpu / st.n;
  const gpuHi = st.gpuHi / st.n, coreHi = st.coreHi / st.n;
  const out = [];
  if (gpu < 20 && cpu < 25) out.push(['mid', 'Нагрузка маленькая: похоже, игра сейчас не запущена или свёрнута. Замеряй во время игры.']);
  else {
    if (gpuHi > 0.6) out.push(['bad', `<b>Упирается в видеокарту</b> (в среднем ${Math.round(gpu)}%). Это нормально для игр. Больше FPS дадут понижение графики, разрешения рендеринга и апскейлер (DLSS/FSR). Смотри «Настройки в игре».`]);
    else if (coreHi > 0.4 || (gpu < 75 && core > 80)) out.push(['bad', `<b>Упирается в процессор</b>: видеокарта загружена только на ${Math.round(gpu)}%, а самое загруженное ядро на ${Math.round(core)}%. Понижение графики почти не поможет. Закрой фоновые программы (вкладка «Ускорение»), снизь дальность прорисовки, толпы и физику. Можно поставить лимит FPS.`]);
    else if (gpu < 70) out.push(['mid', `Видеокарта загружена на ${Math.round(gpu)}%, процессор тоже не на пределе. Скорее всего, стоит лимит FPS или V-Sync. Если FPS устраивает, всё в порядке.`]);
    else out.push(['ok', `Нагрузка сбалансирована (GPU ${Math.round(gpu)}%, ядро CPU ${Math.round(core)}%).`]);
  }
  if (st.ramMax >= 90) out.push(['bad', `<b>Оперативная память забита до ${Math.round(st.ramMax)}%.</b> Отсюда фризы. Закрой браузер и лишние программы, а лучше добавь ОЗУ.`]);
  if (st.vramMax >= 92) out.push(['bad', `<b>Видеопамять заполнена</b> (${Math.round(st.vramMax)}%). Понизь качество текстур, иначе будут фризы и подгрузки.`]);
  $('monVerdict').innerHTML = '<b>Вердикт</b>' + out.map(([k, t]) => `<div class="verdict-${k}" style="margin-top:6px">${t}</div>`).join('');
}
$('monStart').addEventListener('click', async () => {
  const r = await API.monStart(); if (!r || !r.ok) { toast('Монитор не запустился: ' + (r && r.err || ''), true); return; }
  MON.on = true; MON.t0 = MON.t0 || 0; $('monStart').disabled = true; $('monStop').disabled = false; $('monInfo').textContent = 'Запускаю… первые данные через пару секунд';
});
$('monStop').addEventListener('click', async () => { await API.monStop(); MON.on = false; $('monStart').disabled = false; $('monStop').disabled = true; });
if (API.onMonStopped) API.onMonStopped(() => { MON.on = false; $('monStart').disabled = false; $('monStop').disabled = true; $('monInfo').textContent = 'Монитор остановился. Нажми «Старт», чтобы продолжить.'; });
$('monReset').addEventListener('click', () => { resetStats(); MON.hist = []; MON.t0 = 0; drawChart(); verdict(); });

// ---------- процессы ----------
const CLOSABLE = /^(chrome|msedge|firefox|opera|opera_gx|browser|yandex|brave|vivaldi|telegram|spotify|onedrive|teams|ms-teams|skype|zoom|epicgameslauncher|battle\.net|eadesktop|ubisoftconnect|upc|galaxyclient|origin|qbittorrent|utorrent|bittorrent|steamwebhelper_x|obs64|adobe.*|creative cloud|ccxprocess|acrobat|notion|slack|whatsapp|viber|yourphone|phonelink|widgets|msedgewebview2|figma|code|blender|unity|davinci.*|resolve)$/i;
async function loadProcs() {
  if (!API.procList) return; $('procList').innerHTML = '<div class="hint">Загружаю…</div>';
  const r = await API.procList(); if (!r.ok) { $('procList').innerHTML = '<div class="hint">Не получилось: ' + esc(r.err) + '</div>'; return; }
  const by = {};
  for (const p of r.list) { const k = p.name; (by[k] ||= { name: k, mb: 0, ids: [], desc: p.desc, prot: p.protected, title: '' }); by[k].mb += p.mb; by[k].ids.push(p.id); if (p.title) by[k].title = p.title; }
  const arr = Object.values(by).sort((a, b) => b.mb - a.mb);
  const total = arr.reduce((a, b) => a + b.mb, 0);
  $('procList').innerHTML = `<div class="hint">Всего у этих программ: ${(total / 1024).toFixed(1)} ГБ</div>` + arr.map((p) => {
    const sugg = !p.prot && CLOSABLE.test(p.name);
    const steam = /^steam/i.test(p.name);
    return `<label class="pitem ${p.prot ? 'dis' : ''}"><input type="checkbox" data-ids="${p.ids.join(',')}" data-name="${esc(p.desc || p.name)}" ${p.prot ? 'disabled' : ''}>
      <div><b>${esc(p.desc || p.name)}</b> <small>${esc(p.name)}.exe${p.ids.length > 1 ? ', процессов: ' + p.ids.length : ''}${p.prot ? ', системный, не трогаем' : sugg ? ' — <span class="sugg">можно закрыть перед игрой</span>' : steam ? ', нужен для игр Steam' : ''}</small></div>
      <div class="pm">${p.mb >= 1024 ? (p.mb / 1024).toFixed(1) + ' ГБ' : p.mb + ' МБ'}</div></label>`;
  }).join('');
}
$('procRefresh').addEventListener('click', loadProcs);
$('procKill').addEventListener('click', async () => {
  const boxes = [...document.querySelectorAll('#procList input:checked')];
  const ids = boxes.flatMap((i) => i.dataset.ids.split(',').map(Number));
  if (!ids.length) { toast('Сначала отметь программы, которые закрыть'); return; }
  const ok = await ask('Закрыть программы?', `Несохранённая работа в них пропадёт.<ul>${boxes.map((b) => `<li>${b.dataset.name}</li>`).join('')}</ul>`, 'Закрыть');
  if (!ok) return;
  const r = await API.procKill(ids); toast(`Закрыто: ${r.done}${r.fail ? `, не удалось: ${r.fail}` : ''}`); setTimeout(loadProcs, 800);
});

// ---------- очистка ----------
let cleanLoaded = false;
async function scanClean() {
  if (!API.cleanScan) return; cleanLoaded = true; $('cleanList').innerHTML = '<div class="hint">Считаю размер…</div>';
  const list = await API.cleanScan();
  $('cleanList').innerHTML = list.filter((t) => t.exists).map((t) => `<label class="pitem"><input type="checkbox" data-clean="${t.id}" ${t.safe ? 'checked' : ''}>
    <div><b>${esc(t.name)}</b><small>${esc(t.why)}</small></div><div class="pm">${fmtMB(t.size)}</div></label>`).join('') || '<div class="hint">Нечего чистить.</div>';
}
$('cleanScan').addEventListener('click', scanClean);
$('cleanRun').addEventListener('click', async () => {
  const ids = [...document.querySelectorAll('#cleanList input:checked')].map((i) => i.dataset.clean);
  if (!ids.length) { toast('Ничего не отмечено'); return; }
  $('cleanRun').disabled = true; const r = await API.cleanRun(ids); $('cleanRun').disabled = false;
  toast(`Освобождено ${fmtMB(r.freed)}${r.skipped ? ` (занятых файлов пропущено: ${r.skipped})` : ''}`); scanClean();
});
$('startupBtn').addEventListener('click', async () => {
  const l = await API.twStartup();
  $('startupList').innerHTML = l.length ? l.map((x) => `<div class="pitem" style="grid-template-columns:1fr"><div><b>${esc(x.Name)}</b><small>${esc(x.Location || '')} · ${esc(String(x.Command || '').slice(0, 120))}</small></div></div>`).join('') : '<div class="hint">Список пуст или недоступен.</div>';
});

// ---------- сеть ----------
const PING_HOSTS = [['1.1.1.1', 'Cloudflare'], ['8.8.8.8', 'Google'], ['9.9.9.9', 'Quad9']];
$('pingBtn').addEventListener('click', async () => {
  const hosts = PING_HOSTS.map((h) => h[0]); const cu = $('pingCustom').value.trim(); if (cu) hosts.push(cu);
  $('pingBtn').disabled = true; $('pingRes').innerHTML = '<div class="hint">Пингую… около 20 секунд</div>'; $('pingVerdict').innerHTML = '';
  const res = await API.ping(hosts); $('pingBtn').disabled = false;
  $('pingRes').innerHTML = res.map((r) => {
    const name = (PING_HOSTS.find((h) => h[0] === r.host) || [, 'свой адрес'])[1];
    const ok = r.recv > 0 && r.loss <= 1 && r.jitter <= 10 && r.avg <= 60;
    return `<div class="witem"><span class="st-dot ${r.recv === 0 ? 'bad' : ok ? 'ok' : 'bad'}"></span><div><div class="wt">${esc(name)} <span class="hint">${esc(r.host)}</span></div>
      <div class="wd">${r.recv === 0 ? 'Нет ответа' + (name === 'свой адрес' ? ': некоторые серверы не отвечают на пинг специально' : '') : `Пинг ${r.avg} мс (от ${r.min} до ${r.max}), джиттер ${r.jitter} мс, потери ${r.loss}%`}</div></div><div></div></div>`;
  }).join('');
  const std = res.filter((r) => PING_HOSTS.some((h) => h[0] === r.host));
  const good = std.filter((r) => r.recv > 0);
  const loss = Math.max(...std.map((r) => r.loss)), jit = Math.max(0, ...good.map((r) => r.jitter)), avg = good.length ? Math.min(...good.map((r) => r.avg)) : null;
  let v = [];
  if (!good.length) v.push(['bad', 'Нет ответа ни от одного сервера. Проверь подключение к интернету.']);
  else {
    if (loss > 1) v.push(['bad', `Потери пакетов до ${loss}%. Отсюда «телепорты» и непопадания. Подключись кабелем, перезагрузи роутер. Если не поможет, это проблема провайдера.`]);
    if (jit > 10) v.push(['bad', `Джиттер ${jit} мс: пинг скачет. Обычно виноват Wi-Fi или загрузка в фоне.`]);
    if (avg > 60) v.push(['mid', `Базовый пинг ${avg} мс — высоковато. Проверь, нет ли загрузок, и выбери ближний регион в игре.`]);
    if (!v.length) v.push(['ok', `Сеть в порядке: пинг ${avg} мс, без потерь, джиттер ${jit} мс. Если в игре лагает, дело не в интернете.`]);
  }
  $('pingVerdict').innerHTML = '<div class="card" style="margin-top:10px"><b>Вердикт</b>' + v.map(([k, t]) => `<div class="verdict-${k}" style="margin-top:6px">${t}</div>`).join('') + '</div>';
});
$('dnsBtn').addEventListener('click', async () => { const r = await API.flushDns(); toast(r.ok ? 'DNS-кэш сброшен' : 'Не получилось', !r.ok); });

// ---------- твики ----------
let TW = null;
async function renderTweaks() {
  if (!API.twStatus) return;
  if (!TW) { $('tweakList').innerHTML = '<div class="hint">Проверяю…</div>'; TW = await API.twStatus(); }
  const items = [];
  const add = (st, t, d, b) => items.push(`<div class="witem"><span class="st-dot ${st === '✅' ? 'ok' : st === '⚠️' ? 'bad' : ''}"></span><div><div class="wt">${t}</div><div class="wd">${d}</div></div><div class="row gap">${b}</div></div>`);
  const accelOff = TW && TW.mouseSpeed === '0';
  add(TW && TW.ok ? (accelOff ? '✅' : '⚠️') : '•', 'Акселерация мыши («Повышенная точность указателя»)', accelOff ? 'Выключена: прицел двигается одинаково при любой скорости руки.' : 'Включена: при резком движении курсор уходит дальше. Для шутеров лучше выключить.',
    '<button class="btn small" data-tw="mouseOff">Выключить</button><button class="btn ghost small" data-tw="mouseOn">Вернуть</button>');
  const dvrOff = TW && TW.dvr === 0 && TW.capture === 0;
  add(TW && TW.ok ? (dvrOff ? '✅' : '⚠️') : '•', 'Фоновая запись Xbox (Game DVR)', dvrOff ? 'Выключена.' : 'Может постоянно писать видео в фоне и отнимать FPS.',
    '<button class="btn small" data-tw="dvrOff">Выключить</button><button class="btn ghost small" data-tw="dvrOn">Вернуть</button>');
  const ult = TW && /e9a42b02|ultimate|максимальная производительность|высокая|8c5e7fda/i.test(TW.plan || '');
  add(ult ? '✅' : '•', 'Схема «Максимальная производительность»', (ST.pc.laptop === '1' ? 'На ноутбуке лучше обычная «Высокая производительность» (вкладка выше): максимальная сильнее греет. ' : '') + 'Скрытая схема Windows: процессор не сбрасывает частоту, меньше микрофризов. Текущая: ' + esc(String(TW && TW.plan || '').replace(/.*\(|\).*/g, '') || '?'),
    '<button class="btn small" data-tw="ultimate">Включить</button><button class="btn ghost small" data-act="powerBal">Вернуть обычную</button>');
  add('🎨', 'Визуальные эффекты Windows', 'На слабых ПК: «Обеспечить наилучшее быстродействие», но оставь «Сглаживание шрифтов». Анимации окон отнимают ресурсы.', '<button class="btn ghost small" data-tw="visual">Открыть</button>');
  $('tweakList').innerHTML = items.join('');
}
$('tweakList').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-tw],[data-act]'); if (!b) return;
  const a = b.dataset.tw || b.dataset.act; let r = { ok: true };
  if (a === 'mouseOff') r = await API.twMouse(true); if (a === 'mouseOn') r = await API.twMouse(false);
  if (a === 'dvrOff') r = await API.twDvr(true); if (a === 'dvrOn') r = await API.twDvr(false);
  if (a === 'ultimate') r = await API.twUltimate(); if (a === 'powerBal') r = await API.setPower('balanced');
  if (a === 'visual') { API.twVisual(); return; }
  toast(r.ok ? 'Готово' : 'Не получилось', !r.ok); TW = null; renderTweaks();
  if (/power|ultimate/.test(a) && HW && r.out) { HW.plan = r.out; renderWin(); }
});

// ---------- обновления ----------
async function updCheck(manual) {
  if (!API.updCheck) return;
  if (manual) $('updInfo').textContent = 'Проверяю…';
  const r = await API.updCheck();
  if (!r.ok) { $('updInfo').textContent = `Версия ${r.current || '?'} · ${r.err}`; if (manual) toast(r.err, true); return; }
  if (!r.newer) { $('updInfo').textContent = `Версия ${r.current} — последняя`; if (manual) toast('У тебя последняя версия'); return; }
  $('updInfo').textContent = `Версия ${r.current} · доступна ${r.latest.version}`;
  const notes = String(r.latest.notes || '').split('\n').filter((l) => l.trim()).slice(0, 3).map((l) => esc(l.replace(/^[-*#\s]+/, ''))).join(' · ');
  $('updBar').style.display = 'flex';
  $('updBar').innerHTML = `<span>Вышла версия <b>${esc(r.latest.version)}</b>, у тебя ${esc(r.current)}</span><span class="hint grow">${notes}</span>` +
    (r.canAuto ? '<button class="btn small" id="updGo">Обновить</button>' : '<button class="btn small" id="updOpen">Скачать</button>') + '<button class="btn ghost small" id="updLater">Позже</button>';
  const go = $('updGo'); if (go) go.onclick = async () => {
    go.disabled = true; go.textContent = 'Скачиваю… 0%'; $('updLater').disabled = true;
    const res = await API.updInstall();
    if (res.ok) { go.textContent = 'Перезапуск…'; } else { go.disabled = false; $('updLater').disabled = false; go.textContent = 'Обновить'; toast('Обновление не установлено: ' + res.err, true); }
  };
  const op = $('updOpen'); if (op) op.onclick = () => API.updPage();
  $('updLater').onclick = () => ($('updBar').style.display = 'none');
}
if (API.onUpdProgress) API.onUpdProgress((p) => { const b = $('updGo'); if (b) b.textContent = 'Скачиваю… ' + p + '%'; });
$('updCheckBtn').addEventListener('click', () => updCheck(true));
$('updPageBtn').addEventListener('click', () => API.updPage && API.updPage());
(async () => { if (API.updVersion) { const v = await API.updVersion(); $('verLbl').textContent = 'v' + v; $('updInfo').textContent = 'Версия ' + v; setTimeout(() => updCheck(false), 2500); } })();


// =============== v1.2 ===============
// ---------- окно подтверждения ----------
function ask(title, html, yes = 'Да') {
  return new Promise((res) => {
    $('modalTitle').textContent = title; $('modalBody').innerHTML = html; $('modalYes').textContent = yes;
    $('modal').hidden = false; $('modalNo').focus();
    const done = (v) => { $('modal').hidden = true; $('modalYes').onclick = $('modalNo').onclick = null; document.removeEventListener('keydown', key); res(v); };
    const key = (e) => { if (e.key === 'Escape') done(false); };
    document.addEventListener('keydown', key);
    $('modalYes').onclick = () => done(true); $('modalNo').onclick = () => done(false);
  });
}

// ---------- главная ----------
const POPULAR = ['cs2', 'valorant', 'fortnite', 'dota2', 'deadlock', 'minecraft', 'roblox', 'gtav'];
function renderHome() {
  const g = gpuObj(), c = cpuObj(), x = ctxFor(null);
  $('hLevel').textContent = pcLevel();
  $('hSub').textContent = [g ? g.full : ST.pc.gpu, c ? (c.full || c.name) : '', ST.pc.ram + ' ГБ ОЗУ'].filter(Boolean).join(', ');
  const bar = (name, v, cls) => `<div><span>${name}</span><div class="bar"><i class="${cls != null ? cls : v < 34 ? 'hot' : v < 60 ? 'warm' : ''}" style="width:${Math.round(v)}%"></i></div></div>`;
  $('hBars').innerHTML = bar('Видеокарта', Math.min(100, x.gt / 4.8 * 100)) + bar('Процессор', Math.min(100, x.ct / 3 * 100)) +
    bar('Память', Math.min(100, x.ram / 32 * 100), x.ram <= 8 ? 'hot' : x.ram < 16 ? 'warm' : '');
  $('hNeck').textContent = bottleneckText();
  let list = GAMES.filter((gm) => gm.id !== 'other' && gameDir(gm));
  const found = list.length > 0;
  if (!found) list = POPULAR.map((id) => GAMES.find((gm) => gm.id === id)).filter(Boolean);
  $('homeGames').innerHTML = (found ? '' : `<div class="hint" style="grid-column:1/-1">${SCAN ? 'Игры из списка не найдены на компьютере. Вот популярные:' : 'Ищу установленные игры…'}</div>`) +
    list.slice(0, 8).map((gm) => gameCard(gm, ctxFor(gm), !!gameDir(gm))).join('');
  if (!WSTAT.length) renderWin();
  $('homeWin').innerHTML = WSTAT.filter(([k]) => k).slice(0, 6).map(([k, t]) => `<div><span class="st-dot ${k}"></span>${t}</div>`).join('') || '<div class="hint">Нажми «Определить железо» слева, чтобы проверить Windows.</div>';
}

// ---------- подготовка к игре ----------
const PREV_KEY = 'fpsopt-prevplan';
const prevPlan = () => { try { return localStorage.getItem(PREV_KEY); } catch { return null; } };
function prepLog(items) { $('prepLog').innerHTML = items.map(([k, t]) => `<li class="${k}">${t}</li>`).join(''); }
function syncUndo() { $('prepUndo').style.display = prevPlan() ? '' : 'none'; }
$('prepBtn').addEventListener('click', async () => {
  if (!API.setPower) { toast('Работает только в Windows', true); return; }
  const b = $('prepBtn'); b.disabled = true; const log = [['wait', 'Включаю высокую производительность…']]; prepLog(log);
  try {
    const cur = await API.sysPlan();
    if (cur.ok && !prevPlan()) { try { localStorage.setItem(PREV_KEY, cur.guid); } catch {} }
    const p = await API.setPower('high');
    log[0] = [p.ok ? '' : 'bad', p.ok ? 'Схема питания: высокая производительность' : 'Схему питания поменять не получилось']; if (HW && p.out) HW.plan = p.out;
    log.push(['wait', 'Включаю игровой режим…']); prepLog(log);
    const gm = await API.setGameMode(true);
    log[1] = [gm.ok ? '' : 'bad', gm.ok ? 'Игровой режим Windows включён' : 'Игровой режим включить не получилось']; if (HW && gm.ok) HW.gamemode = 1;
    log.push(['wait', 'Чищу временные файлы…']); prepLog(log);
    const cl = await API.cleanRun(['temp', 'crash']);
    log[2] = ['', `Временные файлы: освобождено ${fmtMB(cl.freed)}`];
    log.push(['', 'Фоновые программы закрой на странице «Ускорение»: там видно, что они делают.']);
    prepLog(log); toast('ПК готов к игре');
  } catch (e) { log.push(['bad', 'Ошибка: ' + esc(e.message || e)]); prepLog(log); }
  b.disabled = false; syncUndo(); WSTAT.length = 0; renderHome();
});
$('prepUndo').addEventListener('click', async () => {
  const g = prevPlan(); if (!g) return;
  const r = await API.sysSetPlan(g);
  if (r.ok) { try { localStorage.removeItem(PREV_KEY); } catch {} if (HW && r.out) HW.plan = r.out; prepLog([['', 'Схема питания возвращена, как была до подготовки']]); toast('Вернул как было'); }
  else toast('Не получилось вернуть схему питания', true);
  syncUndo(); WSTAT.length = 0; renderHome();
});
syncUndo();
renderHome();
(async () => {
  if (API.updBootInfo) { const b = await API.updBootInfo(); if (b && b.failedUpdate) toast('Обновление не запустилось, поэтому открыта встроенная версия. Скачай свежий архив с GitHub.', true); }
})();
