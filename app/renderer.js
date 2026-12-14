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
  document.querySelectorAll('.seg[data-key]').forEach((seg) => {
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
  if (v === 'pc') renderPc(); if (v === 'win') { renderWin(); renderTweaks(); loadTw2(); } if (v === 'games') renderGames(); if (v === 'boost') loadProcs(); if (v === 'clean' && !cleanLoaded) scanClean(); if (v === 'route') { warpRefresh(); vpnRefresh(); }
  if (v === 'home') renderHome();
  if (v === 'bench') renderBenchHist();
  if (v === 'ov') ovRefresh();
  if (v === 'auto' && !AS.list && !AS.busy) asScan();
  document.querySelector('.main').scrollTop = 0;
}
document.addEventListener('click', (e) => { const n = e.target.closest('[data-nav]'); if (n) nav(n.dataset.nav); });

document.querySelectorAll('.seg[data-key]').forEach((seg) => seg.addEventListener('click', (e) => {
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
  if (API.boostDirs) API.boostDirs(allGameDirs());
}
$('rescanBtn').addEventListener('click', scan);
function allGameDirs() { if (!SCAN) return []; return [...Object.values(SCAN.steam || {}), ...Object.values(SCAN.other || {})].map((x) => x && x.dir).filter(Boolean); }

// ---------- Windows ----------
const WSTAT = [];
let TW2 = null;
async function loadTw2() { if (!API.tw2Status) return; const r = await API.tw2Status(); if (r && r.ok) { TW2 = r; if ($('v-win').classList.contains('on')) renderWin(); } }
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
  if (TW2) {
    const multi = TW2.gpus.length > 1; const ours = TW2.prefs.filter((x) => x.v === 'GpuPreference=2;').length;
    add(multi ? (ours ? '✅' : '⚠️') : '✅', 'Видеокарта для игр', multi ? (ours ? `Мощная видеокарта закреплена за ${ours} .exe игр. Новые игры закрепляются автоматически в игровом режиме.` : 'В компьютере две видеокарты (' + esc(TW2.gpus.join(' + ')) + '). Игры могут запускаться на встроенной и терять 50–80% FPS. Закрепи за ними мощную.') : 'Видеокарта одна (' + esc(TW2.gpus[0] || '?') + '), игры и так работают на ней.',
      multi ? '<button class="btn small" data-act="gpuGames">Закрепить за играми</button>' + (ours ? '<button class="btn ghost small" data-act="gpuReset">Убрать</button>' : '') : '');
    if (TW2.build >= 22000) add(TW2.windowed ? '✅' : '⚠️', 'Оптимизация оконных игр', TW2.windowed ? 'Включена: игры на DirectX 10/11 в режиме «Окно без рамки» выводят кадры так же быстро, как в полноэкранном, с меньшей задержкой.' : 'Выключена. Включи: игры в окне без рамки получат быстрый вывод кадров (меньше задержка, иногда выше FPS), а оверлей будет виден.',
      TW2.windowed ? '<button class="btn ghost small" data-act="winOff">Выключить</button>' : '<button class="btn small" data-act="winOn">Включить</button>');
    const fsoOff = TW2.fse === 2 || TW2.honor === 1;
    add(fsoOff ? '⚠️' : '✅', 'Оптимизация полноэкранного режима', fsoOff ? 'Выключена (обычно это делают другие «оптимизаторы»). Из-за этого игры уходят в эксклюзивный полный экран: оверлеи не видны, Alt+Tab долгий, а FPS не выше. Лучше вернуть как в Windows по умолчанию.' : 'Как в Windows по умолчанию: игры на весь экран работают быстро и поверх них виден оверлей.',
      fsoOff ? '<button class="btn small" data-act="fsoFix">Вернуть</button>' : '');
  }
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
  if (['gpuGames', 'gpuReset', 'winOn', 'winOff', 'fsoFix'].includes(a.dataset.act)) {
    a.disabled = true; const act = a.dataset.act; let r;
    if (act === 'gpuGames') { r = await API.tw2GpuGames(allGameDirs()); toast(r.ok ? (r.n ? `Мощная видеокарта закреплена за ${r.n} .exe. Сработает со следующего запуска игры.` : 'Новых игр для закрепления не нашлось') : 'Не получилось', !r.ok); }
    if (act === 'gpuReset') { r = await API.tw2GpuReset(); toast(r.ok ? 'Закрепление убрано' : 'Не получилось', !r.ok); }
    if (act === 'winOn' || act === 'winOff') { r = await API.tw2Windowed(act === 'winOn'); toast(r.ok ? 'Готово. Сработает со следующего запуска игры.' : 'Не получилось', !r.ok); }
    if (act === 'fsoFix') { r = await API.tw2Fso(); toast(r.ok ? 'Вернул как в Windows по умолчанию. Перезапусти игры.' : 'Не получилось', !r.ok); }
    await loadTw2(); return;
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

// ---------- очистка диска ----------
let cleanLoaded = false, CLEAN = null;
const fmtGB = (b) => b >= 1099511627776 ? (b / 1099511627776).toFixed(2) + ' ТБ' : (b / 1073741824).toFixed(b >= 107374182400 ? 0 : 1) + ' ГБ';
const fmtSz = (b) => b == null ? '—' : b < 1048576 ? (b > 0 ? '< 1 МБ' : '0 МБ') : fmtMB(b);
function cleanItem(t, admin) {
  const off = !admin && !t.exists;
  return `<label class="pitem${off ? ' dis' : ''}"><input type="checkbox" data-${admin ? 'adm' : 'clean'}="${t.id}" data-size="${t.size || 0}" ${t.safe && !off && (t.size == null || t.size > 0) ? 'checked' : ''} ${off ? 'disabled' : ''}>
    <div><b>${esc(t.name)}</b><small>${esc(t.why)}</small>${t.busy ? '<small class="busy">Программа сейчас открыта: закрой её, чтобы почистить всё.</small>' : ''}</div>
    <div class="pm">${admin && t.size == null ? '<span class="hint">узнаем после</span>' : fmtSz(t.size)}</div></label>`;
}
function cleanSum() {
  const boxes = [...document.querySelectorAll('#cleanList input:checked')];
  const sum = boxes.reduce((a, i) => a + Number(i.dataset.size || 0), 0);
  $('cleanSum').textContent = boxes.length ? `Отмечено примерно на ${fmtSz(sum)}` : 'Ничего не отмечено';
}
async function scanClean() {
  if (!API.cleanScan) return; cleanLoaded = true;
  $('cleanList').innerHTML = '<div class="hint" style="margin-top:12px">Считаю, сколько места можно освободить… Большие кэши считаются до минуты.</div>';
  $('cleanSum').textContent = ''; $('cleanScan').disabled = true;
  try { CLEAN = await API.cleanScan(); } catch { CLEAN = null; }
  $('cleanScan').disabled = false;
  if (!CLEAN) { $('cleanList').innerHTML = '<div class="hint" style="margin-top:12px">Не получилось посчитать.</div>'; return; }
  $('driveList').innerHTML = CLEAN.drives.map((d) => {
    const used = d.size - d.free, pct = Math.round(used / d.size * 100), low = d.free / d.size < 0.1 || d.free < 20 * 1073741824;
    return `<div class="drive${low ? ' low' : ''}"><div class="row between"><b>${esc(d.id)} ${esc(d.label || 'Локальный диск')}</b><span class="hint">${pct}%</span></div>
      <div class="bar"><i class="${pct >= 90 ? 'hot' : pct >= 80 ? 'warm' : ''}" style="width:${pct}%"></i></div>
      <div class="hint">Свободно <b>${fmtGB(d.free)}</b> из ${fmtGB(d.size)}</div>
      ${low ? '<div class="hint" style="color:var(--amber);margin-top:4px">Мало места: игры и обновления могут не установиться, а SSD на почти полном диске работает медленнее.</div>' : ''}</div>`;
  }).join('') || '<div class="hint">Диски не найдены.</div>';
  const groups = {}; for (const t of CLEAN.list) (groups[t.group] = groups[t.group] || []).push(t);
  let html = Object.entries(groups).map(([g, l]) => `<div class="cgroup">${esc(g)}</div><div class="plist">${l.map((t) => cleanItem(t, false)).join('')}</div>`).join('');
  if (CLEAN.admin.length) html += `<div class="cgroup">Системное · Windows спросит разрешение администратора</div><div class="plist">${CLEAN.admin.map((t) => cleanItem(t, true)).join('')}</div>`;
  $('cleanList').innerHTML = html;
  cleanSum();
}
$('cleanList').addEventListener('change', cleanSum);
$('cleanScan').addEventListener('click', scanClean);
$('cleanRun').addEventListener('click', async () => {
  const ids = [...document.querySelectorAll('#cleanList input[data-clean]:checked')].map((i) => i.dataset.clean);
  const adm = [...document.querySelectorAll('#cleanList input[data-adm]:checked')].map((i) => i.dataset.adm);
  if (!ids.length && !adm.length) { toast('Ничего не отмечено'); return; }
  const warn = [];
  if (ids.includes('recycle')) warn.push('<li><b>Корзина</b> очистится насовсем, восстановить файлы будет нельзя.</li>');
  if (ids.some((i) => ['dx', 'nv', 'amd', 'steamshader'].includes(i))) warn.push('<li><b>Кэш шейдеров:</b> первые запуски игр будут подлагивать, пока он собирается заново.</li>');
  if (adm.includes('hiber')) warn.push('<li><b>Гибернация</b> и быстрый запуск Windows выключатся.</li>');
  if (warn.length && !(await ask('Точно удалить?', `<ul>${warn.join('')}</ul>`, 'Удалить'))) return;
  const b = $('cleanRun'); b.disabled = true; b.textContent = adm.length ? 'Жду разрешения Windows…' : 'Чищу…';
  let r; try { r = await API.cleanRun(ids, adm); } catch (e) { r = { ok: false, err: e.message }; }
  b.disabled = false; b.textContent = 'Очистить отмеченное';
  if (!r.ok) { toast(r.err || 'Не получилось', true); return; }
  let msg = `Освобождено ${fmtSz(r.freed)}`;
  if (r.skipped) msg += ` · занятых файлов пропущено: ${r.skipped}`;
  if (r.admin && r.admin.cancelled) msg += ' · системное не очищено: нет разрешения администратора';
  toast(msg, !!(r.admin && r.admin.cancelled)); scanClean();
});
$('cleanMgr').addEventListener('click', () => API.cleanMgr && API.cleanMgr());
$('storageSense').addEventListener('click', () => API.openUrl && API.openUrl('ms-settings:storagesense'));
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
    log[2] = ['', `Временные файлы: освобождено ${fmtMB(cl.freed || 0)}`];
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


// =============== v1.3 ===============
const segVal = (id) => { const b = document.querySelector('#' + id + ' button.on'); return b ? b.dataset.v : null; };
document.querySelectorAll('#benchLen, #benchDelay, #sdrGame, #routeGame, #asFilter, #ovPos, #ovScale').forEach((seg) => seg.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
  if (seg.id === 'asFilter') renderAs();
  if (seg.id === 'ovPos' || seg.id === 'ovScale') ovSave();
}));

// ---------- замер FPS ----------
const BENCH_KEY = 'fpsopt-bench';
const benchHist = () => { try { return JSON.parse(localStorage.getItem(BENCH_KEY) || '[]'); } catch { return []; } };
const benchSave = (h) => { try { localStorage.setItem(BENCH_KEY, JSON.stringify(h.slice(0, 30))); } catch {} };
let benchBusy = false;
function benchState(t, pct) { $('benchState').innerHTML = t; const b = $('benchBar'); b.style.display = pct == null ? 'none' : ''; if (pct != null) b.firstElementChild.style.width = pct + '%'; }
$('benchGo').addEventListener('click', async () => {
  if (benchBusy) { await API.benchCancel(); benchBusy = false; $('benchGo').textContent = 'Начать замер'; benchState('Замер отменён.'); return; }
  if (!API.benchPrepare) { toast('Замер работает только в Windows', true); return; }
  benchBusy = true; $('benchGo').textContent = 'Отменить';
  benchState('Готовлю PresentMon…', 0);
  const p = await API.benchPrepare();
  if (!p.ok) { benchBusy = false; $('benchGo').textContent = 'Начать замер'; benchState(esc(p.err)); return; }
  const sec = +segVal('benchLen'), delay = +segVal('benchDelay');
  const r = await API.benchStart({ seconds: sec, delay });
  if (!r.ok) { benchBusy = false; $('benchGo').textContent = 'Начать замер'; benchState(esc(r.err)); return; }
  benchState(`Переключись в игру. Запись начнётся через ${delay} с и продлится ${Math.round(sec / 60)} мин. Если Windows спросит разрешение, нажми «Да».`, 0);
});
if (API.onBench) {
  API.onBench('dl', (p) => benchState(`Скачиваю PresentMon с GitHub… ${p}%`, p));
  API.onBench('progress', ({ elapsed, total }) => { if (benchBusy) benchState(elapsed <= 0 ? 'Сейчас начнётся запись. Играй как обычно.' : `Идёт запись: ${elapsed} из ${total} с. Играй как обычно.`, Math.min(100, elapsed / total * 100)); });
  API.onBench('done', (r) => {
    benchBusy = false; $('benchGo').textContent = 'Начать замер';
    if (!r.ok) { benchState(esc(r.err)); return; }
    r.id = Date.now(); r.date = new Date().toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    r.label = $('benchLabel').value.trim() || (benchHist().some((x) => x.app === r.app) ? 'после' : 'до');
    benchSave([r, ...benchHist()]); benchState('Готово. Результат ниже.');
    $('benchResult').innerHTML = benchCard(r, true); drawFrames(r); renderBenchHist(); toast('Замер готов');
  });
}
const EXE_GAME = { cs2: 'Counter-Strike 2', dota2: 'Dota 2', project8: 'Deadlock', 'valorant-win64-shipping': 'Valorant', r5apex: 'Apex Legends', r5apex_dx12: 'Apex Legends', 'fortniteclient-win64-shipping': 'Fortnite',
  javaw: 'Minecraft Java', robloxplayerbeta: 'Roblox', gta5: 'GTA V', gta5_enhanced: 'GTA V', rustclient: 'Rust', tslgame: 'PUBG: Battlegrounds', overwatch: 'Overwatch 2', rainbowsix: 'Rainbow Six Siege', 'marvel-win64-shipping': 'Marvel Rivals',
  discovery: 'The Finals', escapefromtarkov: 'Escape from Tarkov', hl2: 'Team Fortress 2', 'league of legends': 'League of Legends', cyberpunk2077: 'Cyberpunk 2077', eldenring: 'Elden Ring', genshinimpact: 'Genshin Impact', warframe: 'Warframe',
  'pioneergame': 'ARC Raiders', bf6: 'Battlefield 6', aces: 'War Thunder', worldoftanks: 'Мир танков / World of Tanks', 'repo': 'R.E.P.O.', peak: 'PEAK', 'schedule i': 'Schedule I' };
const gameName = (exe) => EXE_GAME[String(exe).replace(/\.exe$/i, '').toLowerCase()] || String(exe).replace(/\.exe$/i, '');
function benchCard(r, full) {
  const fz = r.freezes ? `<b>${r.freezes}</b> фризов (${r.perMin} в минуту)` : '<span class="verdict-ok">фризов нет</span>';
  const blame = r.blame && r.blame.length ? `<div style="margin-top:8px">Чаще всего во время фризов работали: ${r.blame.map(([n, c]) => `<b>${esc(n)}</b> (${c})`).join(', ')}. Закрой их перед игрой или отключи в «Автозагрузке».</div>` : (r.freezes ? '<div class="hint" style="margin-top:8px">Во время фризов фоновые программы не нагружали ПК: причина в самой игре, драйвере или подгрузке карты.</div>' : '');
  const ev = full && r.events.length ? `<details style="margin-top:10px"><summary class="link">Все фризы</summary><ul class="checks">${r.events.map((e) => `<li class="bad">${Math.floor(e.at / 60)}:${String(e.at % 60).padStart(2, '0')} — кадр ${e.ms} мс${e.who.length ? ': ' + e.who.map((w) => `${esc(w.n)} (${w.mb ? w.mb + ' МБ/с диска' : ''}${w.mb && w.c ? ', ' : ''}${w.c ? w.c + '% процессора' : ''})`).join(', ') : ''}</li>`).join('')}</ul></details>` : '';
  return `<div class="card bres"><div class="row between"><div><b>${esc(gameName(r.app))}</b> <span class="hint">${esc(r.app)}, ${esc(r.date || '')}, ${r.dur} с</span></div><span class="pill">${esc(r.label || '')}</span></div>
    <div class="bnums"><div><b>${r.avg}</b><span>средний FPS</span></div><div><b>${r.low1}</b><span>1% low</span></div><div><b>${r.low01}</b><span>0.1% low</span></div><div><b>${Math.round(r.med * 10) / 10}</b><span>мс на кадр, медиана</span></div></div>
    ${full ? `<canvas id="frameChart" height="150"></canvas><div class="hint">Время каждого кадра. Пики выше красной линии (${r.thr} мс) — фризы.</div>` : ''}
    <div style="margin-top:10px">${fz}</div>${blame}${ev}</div>`;
}
function drawFrames(r) {
  const cv = $('frameChart'); if (!cv) return; const dpr = devicePixelRatio; const w = (cv.width = cv.clientWidth * dpr), h = (cv.height = 150 * dpr);
  const ctx = cv.getContext('2d'); const top = Math.max(r.thr * 1.6, ...r.series.map((x) => Math.min(x, r.thr * 4)));
  const y = (v) => h - Math.min(v, top) / top * (h - 8) - 4;
  ctx.strokeStyle = '#ff5534'; ctx.setLineDash([6 * dpr, 4 * dpr]); ctx.beginPath(); ctx.moveTo(0, y(r.thr)); ctx.lineTo(w, y(r.thr)); ctx.stroke(); ctx.setLineDash([]);
  ctx.strokeStyle = '#66d1ff'; ctx.lineWidth = 1.5 * dpr; ctx.beginPath();
  r.series.forEach((v, i) => { const xx = i / Math.max(1, r.series.length - 1) * w; i ? ctx.lineTo(xx, y(v)) : ctx.moveTo(xx, y(v)); }); ctx.stroke();
}
function renderBenchHist() {
  const h = benchHist();
  $('benchHist').innerHTML = h.length ? h.map((r) => `<label class="witem"><input type="checkbox" data-bid="${r.id}" style="accent-color:var(--ice)"><div><div class="wt">${esc(gameName(r.app))} <span class="pill">${esc(r.label)}</span></div>
    <div class="wd">${esc(r.date)}: ${r.avg} FPS в среднем, 1% low ${r.low1}, фризов ${r.freezes}</div></div><button class="btn ghost small" data-bdel="${r.id}">Удалить</button></label>`).join('') : '<div class="empty">Замеров пока нет.</div>';
}
$('benchHist').addEventListener('click', (e) => { const d = e.target.closest('[data-bdel]'); if (!d) return; e.preventDefault(); benchSave(benchHist().filter((x) => String(x.id) !== d.dataset.bdel)); renderBenchHist(); });
$('benchCompare').addEventListener('click', () => {
  const ids = [...document.querySelectorAll('#benchHist input:checked')].map((i) => i.dataset.bid);
  if (ids.length !== 2) { toast('Отметь ровно два замера', true); return; }
  const [b, a] = benchHist().filter((x) => ids.includes(String(x.id))).sort((x, y) => x.id - y.id).reverse();
  const before = a, after = b;
  const d = (k, label) => { const x = before[k], y = after[k]; const pc = x ? Math.round((y - x) / x * 100) : 0; return `<div><b class="${pc === 0 ? '' : pc > 0 ? 'verdict-ok' : 'verdict-bad'}">${pc > 0 ? '+' : ''}${pc}%</b><span>${label}: ${x} → ${y}</span></div>`; };
  const fz = `<div><b class="${after.perMin < before.perMin ? 'verdict-ok' : after.perMin > before.perMin ? 'verdict-bad' : ''}">${before.perMin} → ${after.perMin}</b><span>фризов в минуту</span></div>`;
  $('benchCmp').innerHTML = `<div class="card bres"><b>«${esc(before.label)}» → «${esc(after.label)}»</b>${before.app !== after.app ? '<div class="warnbox">Это замеры разных игр, сравнение неточное.</div>' : ''}
    <div class="bnums">${d('avg', 'средний FPS')}${d('low1', '1% low')}${d('low01', '0.1% low')}${fz}</div>
    <div class="hint">1% low важнее среднего FPS: именно он отвечает за плавность. Для честного сравнения замеряй одну и ту же карту и сцену.</div></div>`;
});

// ---------- лучший сервер ----------
if (API.onSdr) API.onSdr((p) => { $('sdrInfo').textContent = `Пингую серверы… ${p}%`; });
$('sdrBtn').addEventListener('click', async () => {
  if (!API.sdr) { toast('Работает только в программе', true); return; }
  const appid = segVal('sdrGame');
  $('sdrBtn').disabled = true; $('sdrInfo').textContent = 'Получаю список серверов у Steam…'; $('sdrRes').innerHTML = '';
  const r = await API.sdr(appid); $('sdrBtn').disabled = false;
  renderSdr(r, appid);
});
function renderSdr(r, appid) {
  if (!r.ok) { $('sdrInfo').textContent = r.err; return; }
  const ok = r.list.filter((x) => x.ping != null); $('sdrInfo').textContent = `Проверено дата-центров: ${r.list.length}`;
  const best = ok[0];
  const tip = !best ? 'Ни один сервер не ответил на пинг. Возможно, его блокирует роутер или антивирус.' :
    appid === '730' ? `Лучший для тебя — <b>${esc(best.desc)}</b>, ${best.ping} мс. В CS2 открой Настройки → Игра → «Макс. допустимый пинг матчмейкинга» и поставь около ${Math.max(30, Math.ceil((best.ping + 25) / 5) * 5)}: тогда далёкие серверы не попадутся.` :
    appid === 'valorant' ? `Лучший для тебя — <b>${esc(best.desc)}</b>, ${best.ping} мс. Регион (EU, NA и т.д.) в Valorant привязан к аккаунту, а сервер внутри региона игра подбирает сама по пингу. В пользовательской игре сервер можно выбрать вручную. Если обычно попадаешь на сервер с пингом заметно выше этого, попробуй «Ускоритель пинга».` :
    appid === '570' ? `Лучший для тебя — <b>${esc(best.desc)}</b>, ${best.ping} мс. В Dota 2 выбери этот регион в поиске игры: шестерёнка рядом с кнопкой «Играть» → регионы.` :
    `Лучший для тебя — <b>${esc(best.desc)}</b>, ${best.ping} мс. Если игра даёт выбрать регион, выбирай этот.`;
  const max = Math.max(60, ...ok.slice(0, 12).map((x) => x.ping));
  $('sdrRes').innerHTML = `<div class="card"><div>${tip}</div><div class="srvlist">${r.list.slice(0, 14).map((x) => `<div class="srv"><span>${esc(x.desc)}</span><div class="bar"><i class="${x.ping == null ? 'hot' : x.ping > 90 ? 'hot' : x.ping > 50 ? 'warm' : ''}" style="width:${x.ping == null ? 0 : Math.max(3, x.ping / max * 100)}%"></i></div><b>${x.ping == null ? 'нет ответа' : x.ping + ' мс' + (x.loss ? `, потери ${x.loss}%` : '')}</b></div>`).join('')}</div></div>`;
}

// ---------- скачки пинга ----------
const BLOAT_STEPS = { 1: 'Пинг в покое… 10 с', 2: 'Пинг во время загрузки… 12 с', 3: 'Пинг во время отдачи… 12 с' };
if (API.onBloatStep) API.onBloatStep((n) => { $('bloatInfo').textContent = BLOAT_STEPS[n] || ''; });
$('bloatBtn').addEventListener('click', async () => {
  if (!API.netBloat) { toast('Работает только в программе', true); return; }
  const b = $('bloatBtn'); b.disabled = true; $('bloatRes').innerHTML = ''; $('bloatInfo').textContent = 'Смотрю, кто занимает интернет…';
  const env = await API.netEnv().catch(() => ({ ok: false }));
  const r = await API.netBloat().catch((e) => ({ ok: false, err: e.message }));
  b.disabled = false; $('bloatInfo').textContent = '';
  const v = [];
  if (env.ok) {
    if (env.wifi && !env.eth) v.push(['mid', 'Ты подключён по <b>Wi-Fi</b>. Он даёт скачки пинга и потери даже при хорошем сигнале. Кабель от роутера — самое надёжное бесплатное лечение лагов.']);
    const busy = env.rxMbit >= 3 || env.txMbit >= 1;
    if (env.hogs.length) v.push([busy ? 'bad' : 'mid', `Сейчас открыто то, что может качать в фоне: <b>${env.hogs.map(esc).join(', ')}</b>. Перед игрой поставь загрузки на паузу или закрой.`]);
    if (busy) v.push(['bad', `Прямо сейчас этот ПК качает ${env.rxMbit} Мбит/с и отдаёт ${env.txMbit} Мбит/с. Если ты ничего не качаешь сам, загляни в Диспетчер задач → Производительность → Ethernet/Wi-Fi или в «Монитор ресурсов» → Сеть.`]);
  }
  if (!r.ok) { v.push(['bad', esc(r.err || 'Проверка не удалась')]); }
  else {
    const base = r.idle.avg, dd = r.down.recv ? r.down.avg - base : null, du = r.up.recv ? r.up.avg - base : null;
    const worst = Math.max(dd ?? 0, du ?? 0);
    const row = (name, x, sp) => `<div class="srv wide"><span>${name}</span><div class="bar"><i class="${x.avg - base > 100 ? 'hot' : x.avg - base > 30 ? 'warm' : ''}" style="width:${Math.min(100, Math.max(3, (x.avg || 0) / Math.max(100, r.down.max || 0, r.up.max || 0) * 100))}%"></i></div><b>${x.recv ? `${x.avg} мс, до ${x.max}${sp != null ? ` · ${sp} Мбит/с` : ''}` : 'нет ответа'}</b></div>`;
    $('bloatRes').innerHTML = `<div class="card"><div class="srvlist">${row('В покое', r.idle)}${row('Загрузка', r.down, r.dSpeed)}${row('Отдача', r.up, r.uSpeed)}</div></div>`;
    if (worst <= 30) v.unshift(['ok', `Под нагрузкой пинг вырастает всего на ${Math.round(worst)} мс. Роутер справляется: даже если кто-то качает, играть можно.`]);
    else if (worst <= 100) v.unshift(['mid', `Под нагрузкой пинг вырастает на ${Math.round(worst)} мс. Когда в сети кто-то качает, в игре будут подлагивания.`]);
    else v.unshift(['bad', `Под нагрузкой пинг вырастает на ${Math.round(worst)} мс. Любая загрузка в сети (у тебя или у семьи) превращает игру в слайд-шоу.`]);
    if (worst > 30) v.push(['mid', 'Как лечить бесплатно: в настройках роутера найди <b>SQM</b>, <b>Smart Queue</b>, <b>QoS</b>, «Приоритет игр» или «Адаптивный QoS» и включи. Если такой функции нет, ограничь скорость загрузки в Steam и торрент-клиенте примерно до 80% от тарифа: пинг перестанет скакать.']);
  }
  $('bloatRes').innerHTML += '<div class="card" style="margin-top:10px"><b>Вердикт</b>' + v.map(([k, t]) => `<div class="verdict-${k}" style="margin-top:6px">${t}</div>`).join('') + '</div>';
});

// ---------- Cloudflare WARP ----------
let WARP = null;
async function warpRefresh() {
  if (!API.warpStatus) { $('warpTag').textContent = 'только в Windows'; return; }
  WARP = await API.warpStatus().catch(() => ({ installed: false }));
  const tag = $('warpTag'); $('warpGet').hidden = !!WARP.installed; $('warpToggle').hidden = !WARP.installed || !!WARP.setup; $('warpTest').hidden = !WARP.installed || !!WARP.setup;
  if (!WARP.installed) { tag.textContent = 'не установлен'; tag.className = 'tag'; $('warpHint').textContent = 'Скачай бесплатное приложение «1.1.1.1 + WARP» с официального сайта Cloudflare, установи, и здесь появится сравнение.'; return; }
  if (WARP.setup) { tag.textContent = 'нужна настройка'; tag.className = 'tag cfg'; $('warpHint').textContent = 'Открой приложение Cloudflare WARP один раз и прими условия. Потом нажми сюда снова.'; return; }
  tag.textContent = WARP.on ? 'включён' : 'выключен'; tag.className = 'tag' + (WARP.on ? ' ok' : '');
  $('warpToggle').textContent = WARP.on ? 'Выключить' : 'Включить';
  $('warpHint').textContent = WARP.on ? 'Весь интернет сейчас идёт через Cloudflare.' : 'Установлен. Сравни пинг, чтобы понять, есть ли смысл его включать.';
}
$('warpTag').addEventListener('click', warpRefresh);
$('warpGet').addEventListener('click', () => API.openUrl && API.openUrl('https://one.one.one.one/'));
$('warpToggle').addEventListener('click', async () => {
  const b = $('warpToggle'); b.disabled = true; const want = !(WARP && WARP.on);
  const r = await API.warpSet(want); b.disabled = false;
  toast(r.ok ? (want ? 'WARP включён' : 'WARP выключен') : 'Не получилось. Проверь приложение Cloudflare WARP.', !r.ok); warpRefresh();
});
if (API.onWarpStep) API.onWarpStep((t) => { $('warpInfo').textContent = t; });
$('warpTest').addEventListener('click', async () => {
  const b = $('warpTest'); b.disabled = true; $('warpRes').innerHTML = '';
  const r = await API.warpTest({ appid: segVal('routeGame'), custom: $('warpCustom').value.trim() }).catch((e) => ({ ok: false, err: e.message }));
  b.disabled = false; $('warpInfo').textContent = ''; warpRefresh();
  if (!r.ok) { toast(r.err || (r.setup ? 'Сначала открой Cloudflare WARP и прими условия' : 'Не получилось'), true); return; }
  const ok = r.list.filter((x) => x.off.recv && x.on.recv);
  const cell = (x) => x.recv ? `${x.avg} мс${x.jitter > 5 ? `, скачки ${x.jitter}` : ''}${x.loss ? `, потери ${x.loss}%` : ''}` : 'нет ответа';
  let verdict;
  if (!ok.length) verdict = ['mid', 'Через WARP серверы не ответили на пинг, сравнить не вышло. Попробуй зайти в игру с WARP и посмотреть пинг в самой игре.'];
  else {
    const gain = ok.reduce((a, x) => a + (x.off.avg - x.on.avg), 0) / ok.length;
    const lossBetter = ok.some((x) => x.off.loss > 1 && x.on.loss < x.off.loss);
    if (gain >= 5 || lossBetter) verdict = ['ok', `С WARP пинг в среднем <b>на ${Math.round(Math.max(0, gain))} мс меньше</b>${lossBetter ? ' и меньше потерь' : ''}. Есть смысл включать его перед игрой.`];
    else if (gain > -5) verdict = ['mid', 'Разница меньше 5 мс: маршрут провайдера и так нормальный. WARP включать незачем.'];
    else verdict = ['bad', `С WARP пинг <b>на ${Math.round(-gain)} мс больше</b>. Не включай его для этой игры.`];
  }
  $('warpRes').innerHTML = `<div class="srvlist" style="margin-top:12px">${r.list.map((x) => `<div class="srv wide"><span>${esc(x.desc)}</span><span class="hint">без WARP: ${cell(x.off)}</span><b>с WARP: ${cell(x.on)}</b></div>`).join('')}</div>
    <div class="verdict-${verdict[0]}" style="margin-top:10px">${verdict[1]}</div>
    <div class="hint" style="margin-top:6px">Пинг меняется в течение дня, вечером провайдеры загружены сильнее, так что можно перепроверить в то время, когда обычно играешь. Если игра ругается на VPN, выключи WARP.</div>`;
});

// ---------- Proton VPN и другие VPN ----------
let VPN = null; const VPNC = { hosts: null, rows: [] };
const countryRu = (cc) => { try { return cc ? new Intl.DisplayNames(['ru'], { type: 'region' }).of(cc) : null; } catch { return cc; } };
async function vpnRefresh() {
  if (!API.vpnState) { $('vpnTag').textContent = 'только в Windows'; return VPN; }
  VPN = await API.vpnState().catch(() => ({ ok: false }));
  const tag = $('vpnTag'); const where = countryRu(VPN.loc);
  if (!VPN.ok) { tag.textContent = 'не удалось проверить'; tag.className = 'tag'; return VPN; }
  if (VPN.on) { tag.textContent = `${VPN.name} включён`; tag.className = 'tag ok'; $('vpnHint').textContent = where ? `Выход в интернет через: ${where}` : 'VPN подключён'; }
  else { tag.textContent = 'VPN выключен'; tag.className = 'tag'; $('vpnHint').textContent = VPN.protonRunning ? 'Proton VPN открыт, но не подключён.' : 'Сейчас интернет идёт напрямую.'; }
  return VPN;
}
const vpnStat = (res) => {
  const ok = res.filter((r) => r.recv > 0);
  return { avg: ok.length ? Math.round(ok.reduce((a, r) => a + r.avg, 0) / ok.length) : null, jit: ok.length ? Math.max(...ok.map((r) => r.jitter)) : null, loss: Math.max(0, ...res.map((r) => r.loss)) };
};
function vpnRender() {
  if (!VPNC.rows.length) { $('vpnRes').innerHTML = ''; return; }
  const base = vpnStat(VPNC.rows[0].res);
  const rows = VPNC.rows.map((r) => ({ ...r, st: vpnStat(r.res) }));
  const max = Math.max(60, ...rows.map((r) => r.st.avg || 0));
  const line = (r, i) => {
    const d = i && base.avg != null && r.st.avg != null ? r.st.avg - base.avg : null;
    const dTxt = d == null ? '' : d <= -3 ? ` <span class="verdict-ok">${d} мс</span>` : d >= 3 ? ` <span class="verdict-bad">+${d} мс</span>` : ' <span class="hint">±0</span>';
    return `<div class="srv wide"><span>${esc(r.label)}</span><div class="bar"><i class="${r.st.avg == null ? 'hot' : r.st.avg > 90 ? 'hot' : r.st.avg > 50 ? 'warm' : ''}" style="width:${r.st.avg == null ? 0 : Math.max(3, r.st.avg / max * 100)}%"></i></div>
      <b>${r.st.avg == null ? 'нет ответа' : `${r.st.avg} мс${dTxt}${r.st.jit > 5 ? `, скачки ${r.st.jit}` : ''}${r.st.loss ? `, потери ${r.st.loss}%` : ''}`}</b></div>`;
  };
  let verdict = '';
  const vp = rows.slice(1).filter((r) => r.st.avg != null);
  if (vp.length && base.avg != null) {
    const best = vp.reduce((a, b) => (b.st.avg + b.st.loss * 5 < a.st.avg + a.st.loss * 5 ? b : a));
    const gain = base.avg - best.st.avg;
    verdict = gain >= 5 || (base.loss > 1 && best.st.loss < base.loss)
      ? `<div class="verdict-ok" style="margin-top:10px">Лучший вариант — <b>${esc(best.label)}</b>: пинг на ${Math.max(0, gain)} мс меньше, чем без VPN. Подключайся к этой стране перед игрой.</div>`
      : `<div class="verdict-mid" style="margin-top:10px">Ни один сервер VPN не дал заметного выигрыша (больше 5 мс). Для этой игры лучше играть без VPN. Можно попробовать другие страны в Proton.</div>`;
  } else if (rows.length > 1) verdict = '<div class="verdict-mid" style="margin-top:10px">Через VPN серверы игры не ответили на пинг. Попробуй другой сервер или проверь пинг прямо в игре.</div>';
  $('vpnRes').innerHTML = `<div class="hint" style="margin-top:12px">Средний пинг до серверов: ${VPNC.hosts.map((h) => esc(h.desc)).join(', ')}</div><div class="srvlist">${rows.map(line).join('')}</div>${verdict}`;
}
$('vpnRefresh').addEventListener('click', vpnRefresh);
if (API.onVpnStep) API.onVpnStep((t) => { $('vpnInfo').textContent = t; });
$('vpnStart').addEventListener('click', async () => {
  const st = await vpnRefresh(); if (!st || !st.ok) { toast('Не получилось проверить подключение', true); return; }
  if (st.on) { toast('Сначала отключи VPN: первый замер — без него', true); return; }
  const b = $('vpnStart'); b.disabled = true; $('vpnRound').disabled = true;
  const h = await API.vpnHosts({ appid: segVal('routeGame'), custom: $('vpnCustom').value.trim() }).catch((e) => ({ ok: false, err: e.message }));
  if (!h.ok) { b.disabled = false; $('vpnInfo').textContent = ''; toast(h.err || 'Не получилось', true); return; }
  $('vpnInfo').textContent = 'Замер без VPN… 15 секунд';
  const m = await API.vpnMeasure(h.hosts).catch((e) => ({ ok: false, err: e.message }));
  b.disabled = false;
  if (!m.ok) { $('vpnInfo').textContent = ''; toast(m.err || 'Не получилось', true); return; }
  VPNC.hosts = h.hosts; VPNC.rows = [{ label: 'Без VPN', res: m.res }];
  $('vpnRound').disabled = false; b.textContent = 'Начать заново';
  $('vpnInfo').textContent = 'Теперь подключи в Proton сервер (например, Германию) и нажми «Замерить с VPN». Повтори для нескольких стран.';
  vpnRender();
});
$('vpnRound').addEventListener('click', async () => {
  if (!VPNC.hosts) return;
  const st = await vpnRefresh();
  if (!st || !st.on) { toast('VPN не подключён. Подключи сервер в Proton и нажми ещё раз.', true); return; }
  const b = $('vpnRound'); b.disabled = true; $('vpnInfo').textContent = 'Замер с VPN… 15 секунд';
  const m = await API.vpnMeasure(VPNC.hosts).catch((e) => ({ ok: false, err: e.message }));
  b.disabled = false;
  if (!m.ok) { $('vpnInfo').textContent = ''; toast(m.err || 'Не получилось', true); return; }
  const where = countryRu(st.loc);
  const n = VPNC.rows.filter((r) => r.label.startsWith(`${st.name}${where ? ' · ' + where : ''}`)).length;
  VPNC.rows.push({ label: `${st.name}${where ? ' · ' + where : ''}${n ? ` (${n + 1})` : ''}`, res: m.res });
  $('vpnInfo').textContent = 'Готово. Можно подключить другую страну и замерить ещё раз.';
  vpnRender();
});

// ---------- карточка ПК ----------
$('cardBtn').addEventListener('click', async () => {
  await document.fonts.ready;
  const W = 1200, H = 630, cv = document.createElement('canvas'); cv.width = W; cv.height = H; const c = cv.getContext('2d');
  c.fillStyle = '#151922'; c.fillRect(0, 0, W, H);
  c.strokeStyle = '#333b4b'; c.lineWidth = 2; c.strokeRect(1, 1, W - 2, H - 2);
  c.fillStyle = '#8e97a9'; c.font = '500 22px Onest'; c.fillText('Мой ПК в FPS Optimizer', 60, 78);
  c.fillStyle = '#e9ecf2'; let fs = 54; do { c.font = `700 ${fs}px Unbounded`; fs -= 2; } while (c.measureText(pcLevel()).width > 520 && fs > 24); c.fillText(pcLevel(), 60, 148);
  const g = gpuObj(), cp = cpuObj();
  c.font = '500 24px Onest'; c.fillStyle = '#e9ecf2';
  [['Видеокарта', g ? g.full : ST.pc.gpu], ['Процессор', cp ? (cp.full || cp.name) : '—'], ['Память', ST.pc.ram + ' ГБ'], ['Монитор', (ST.pc.res === '2160' ? '4K' : ST.pc.res + 'p') + ', ' + ST.pc.hz + ' Гц']]
    .forEach(([k, v], i) => { c.fillStyle = '#8e97a9'; c.fillText(k, 60, 210 + i * 40); c.fillStyle = '#e9ecf2'; c.fillText(String(v).slice(0, 34), 220, 210 + i * 40); });
  let list = GAMES.filter((gm) => gm.id !== 'other' && gameDir(gm)); if (!list.length) list = POPULAR.map((id) => GAMES.find((gm) => gm.id === id)).filter(Boolean);
  list = list.slice(0, 6);
  list.forEach((gm, i) => {
    const x = 640, y = 70 + i * 88, cx = ctxFor(gm), { lo, hi } = fpsNums(gm, cx), hz = cx.hz, top = Math.max(hz * 1.6, hi * 1.15, 90);
    c.fillStyle = '#e9ecf2'; c.font = '600 22px Onest'; c.fillText(gm.name.slice(0, 26), x, y);
    c.font = '700 26px Unbounded'; c.fillStyle = '#66d1ff'; const t = fpsFor(gm, cx); c.textAlign = 'right'; c.fillText(t, x + 500, y); c.textAlign = 'left';
    const bx = x, by = y + 18, bw = 500; c.fillStyle = '#252b38'; c.fillRect(bx, by, bw, 8);
    c.fillStyle = 'rgba(255,85,52,.45)'; c.fillRect(bx + hz / top * bw, by, bw - hz / top * bw, 8);
    c.fillStyle = '#66d1ff'; c.fillRect(bx + lo / top * bw, by - 3, Math.max(6, (hi - lo) / top * bw), 14);
    c.fillStyle = '#ff5534'; c.fillRect(bx + hz / top * bw - 1, by - 8, 3, 24);
  });
  c.fillStyle = '#8e97a9'; c.font = '400 18px Onest'; c.fillText('FPS — оценка по железу. Красная отметка — частота монитора.  github.com/utopyo/fps-optimizer', 60, H - 40);
  const url = cv.toDataURL('image/png');
  if (!API.cardSave) { toast('Сохранение работает в программе', true); return; }
  const r = await API.cardSave(url);
  if (r.ok) { toast('Картинка скопирована: вставь её в Discord (Ctrl+V)'); $('cardBtn').insertAdjacentHTML('afterend', ` <button class="link" data-show="${esc(r.path)}">Показать файл</button>`); }
  else toast('Не получилось: ' + r.err, true);
});
document.addEventListener('click', (e) => { const s = e.target.closest('[data-show]'); if (s && API.showInFolder) API.showInFolder(s.dataset.show); });

// ---------- скрытая автозагрузка ----------
const AS = { list: null, busy: false };
const SRC_NAME = { run: 'Реестр', runonce: 'Один запуск', policy: 'Политика', folder: 'Папка', task: 'Планировщик', service: 'Служба', winlogon: 'Winlogon', ifeo: 'IFEO', appinit: 'AppInit', wmi: 'WMI' };
const HIDDEN_SRC = new Set(['runonce', 'policy', 'task', 'service', 'winlogon', 'ifeo', 'appinit', 'wmi']);
function asRisk(x) {
  const why = []; let lvl = 0; const cmd = String(x.cmd || ''), exe = String(x.exe || '');
  const bad = (t) => { why.push(t); lvl = 2; }, warn = (t) => { why.push(t); lvl = Math.max(lvl, 1); };
  if (['winlogon', 'ifeo', 'appinit', 'wmi'].includes(x.src)) bad({ winlogon: 'Изменён вход в Windows — так часто прячутся вирусы', ifeo: 'Подменяет запуск другой программы', appinit: 'Встраивается в каждую запущенную программу', wmi: 'Скрытая WMI-подписка: обычные программы так почти не делают' }[x.src]);
  if (/powershell|pwsh/i.test(cmd) && /(-e(nc|ncodedcommand)?\s|-w(indowstyle)?\s+hidden|frombase64|iex|invoke-expression|downloadstring)/i.test(cmd)) bad('Скрытая или зашифрованная команда PowerShell');
  if (/\bmshta(\.exe)?\b|\b(wscript|cscript)(\.exe)?\b/i.test(cmd)) warn('Запускает скрипт (VBS/JS/HTA)');
  if (/\\(temp|tmp)\\/i.test(exe)) bad('Файл лежит во временной папке');
  if (x.exe && !x.exists && !/^(rundll32|cmd|powershell|wscript|cscript)/i.test(exe.split('\\').pop())) warn('Файла нет — запись осталась от удалённой программы');
  if (x.exists) {
    if (/HashMismatch|NotTrusted|Incompatible/i.test(x.sig)) bad('Подпись файла повреждена или ненадёжна');
    else if (x.sig !== 'Valid') { if (/\\appdata\\|\\programdata\\|\\users\\public\\/i.test(exe)) warn('Нет цифровой подписи, лежит в AppData или ProgramData'); else warn('Нет цифровой подписи'); }
    if (x.hiddenFile) warn('Файл скрыт');
  }
  if (x.src === 'task' && /\|True$/.test(x.extra || '')) warn('Задача помечена как скрытая');
  return { lvl, why };
}
async function asScan() {
  if (!API.asScan) { $('asInfo').textContent = 'Работает только в Windows'; return; }
  AS.busy = true; $('asScan').disabled = true; $('asInfo').textContent = 'Проверяю реестр, папки, планировщик, службы… до минуты';
  const r = await API.asScan(); AS.busy = false; $('asScan').disabled = false;
  if (!r.ok) { $('asInfo').textContent = r.err; return; }
  AS.list = r.list.map((x) => ({ ...x, risk: asRisk(x) })); renderAs();
}
function renderAs() {
  if (!AS.list) return;
  const f = segVal('asFilter');
  const list = AS.list.filter((x) => f === 'all' || (f === 'risk' ? x.risk.lvl > 0 : HIDDEN_SRC.has(x.src))).sort((a, b) => b.risk.lvl - a.risk.lvl || a.src.localeCompare(b.src));
  const nRisk = AS.list.filter((x) => x.risk.lvl === 2).length, nWarn = AS.list.filter((x) => x.risk.lvl === 1).length, nHid = AS.list.filter((x) => HIDDEN_SRC.has(x.src)).length;
  $('asInfo').textContent = `Всего записей: ${AS.list.length}. Опасных: ${nRisk}, стоит проверить: ${nWarn}, скрытых от Диспетчера задач: ${nHid}.`;
  $('asList').innerHTML = list.length ? list.map((x) => {
    const i = AS.list.indexOf(x); const can = x.src === 'run' || x.src === 'folder' || (x.src === 'task');
    const off = x.src === 'task' ? /^Disabled/.test(x.extra || '') : x.off === true;
    const signer = x.exists ? (x.sig === 'Valid' ? `подпись: ${esc(x.signer)}` : 'без подписи') : '';
    return `<div class="witem asitem ${off ? 'off' : ''}"><span class="st-dot ${x.risk.lvl === 2 ? 'danger' : x.risk.lvl === 1 ? 'bad' : 'ok'}"></span>
      <div><div class="wt">${esc(x.name)} <span class="tag">${SRC_NAME[x.src] || x.src}</span>${HIDDEN_SRC.has(x.src) ? ' <span class="tag cfg">скрыто от Диспетчера задач</span>' : ''}${off ? ' <span class="tag">отключено</span>' : ''}</div>
      <div class="wd">${esc(x.loc)}${signer ? ', ' + signer : ''}${x.mtime ? ', изменён ' + esc(x.mtime) : ''}</div>
      <code class="ascmd">${esc(String(x.cmd).slice(0, 300))}</code>
      ${x.risk.why.length ? `<div class="${x.risk.lvl === 2 ? 'verdict-bad' : 'verdict-mid'}" style="font-size:13px;margin-top:4px">${x.risk.why.map(esc).join('. ')}.</div>` : ''}</div>
      <div class="row gap asbtns">${x.exists ? `<button class="btn ghost small" data-as="show" data-i="${i}">Показать файл</button><button class="btn ghost small" data-as="vt" data-i="${i}">VirusTotal</button>` : ''}${can ? `<button class="btn ${off ? '' : 'ghost'} small" data-as="${off ? 'on' : 'off'}" data-i="${i}">${off ? 'Включить' : 'Отключить'}</button>` : ''}</div></div>`;
  }).join('') : `<div class="empty">${f === 'risk' ? 'Подозрительного не найдено. Посмотри вкладку «Всё», если хочешь увидеть весь список.' : 'Пусто.'}</div>`;
}
$('asScan').addEventListener('click', asScan);
$('asList').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-as]'); if (!b) return; const x = AS.list[+b.dataset.i]; const a = b.dataset.as;
  if (a === 'show') { API.showInFolder(x.exe); return; }
  if (a === 'vt') { b.disabled = true; const h = await API.asHash(x.exe); b.disabled = false; if (h.ok) API.openUrl('https://www.virustotal.com/gui/file/' + h.sha); else toast('Не удалось посчитать отпечаток файла', true); return; }
  if (a === 'off' && !(await ask('Отключить автозапуск?', `<b>${esc(x.name)}</b> перестанет запускаться вместе с Windows. Вернуть можно кнопкой «Включить».${/^HKLM/.test(x.key) || x.src === 'task' ? ' Windows может спросить разрешение администратора.' : ''}`, 'Отключить'))) return;
  b.disabled = true; const r = await API.asToggle({ src: x.src, key: x.key, name: x.name, enable: a === 'on' }); b.disabled = false;
  if (!r.ok) { toast(r.err || 'Не получилось', true); return; }
  if (x.src === 'task') x.extra = (a === 'on' ? 'Ready' : 'Disabled') + '|' + String(x.extra || '').split('|')[1]; else x.off = a !== 'on';
  toast(a === 'on' ? 'Включено' : 'Отключено'); renderAs();
});


// =============== v1.4: оверлей ===============
const OV_KEY = 'fpsopt-overlay';
function ovCfg() { const show = {}; document.querySelectorAll('#ovShow [data-s]').forEach((i) => (show[i.dataset.s] = i.checked)); return { pos: segVal('ovPos'), scale: +segVal('ovScale'), show }; }
function ovSave() { const c = ovCfg(); try { localStorage.setItem(OV_KEY, JSON.stringify(c)); } catch {} if (API.ovConfig) API.ovConfig(c); }
(function ovLoad() {
  let c = null; try { c = JSON.parse(localStorage.getItem(OV_KEY) || 'null'); } catch {}
  if (!c) return;
  document.querySelectorAll('#ovPos button').forEach((b) => b.classList.toggle('on', b.dataset.v === c.pos));
  document.querySelectorAll('#ovScale button').forEach((b) => b.classList.toggle('on', b.dataset.v === String(c.scale)));
  document.querySelectorAll('#ovShow [data-s]').forEach((i) => { if (c.show && c.show[i.dataset.s] === false) i.checked = false; });
})();
document.querySelectorAll('#ovShow input').forEach((i) => i.addEventListener('change', ovSave));
function ovRender(st) {
  $('ovBtn').textContent = st.on ? 'Выключить оверлей' : 'Включить оверлей'; $('ovBtn').className = st.on ? 'btn ghost big' : 'btn big';
  $('ovStatus').textContent = !st.on ? 'Выключен' : st.mode === 'nofps' ? 'Включён, но без FPS' : st.hidden ? 'Включён, сейчас спрятан' : 'Включён';
  $('ovKey').textContent = String(st.hotkey || 'Control+Shift+O').replace('Control', 'Ctrl');
}
async function ovRefresh() {
  if (API.ovState) ovRender(await API.ovState());
  if (API.pmStatus) { const p = await API.pmStatus(); if (p.inGroup) { $('pmAllow').disabled = true; $('pmAllow').textContent = 'Уже разрешено'; } }
}
if (API.onOv) { API.onOv('state', ovRender); API.onOv('error', (t) => toast(t, true)); }
$('ovBtn').addEventListener('click', async () => {
  if (!API.ovStart) { toast('Оверлей работает только в Windows', true); return; }
  const st = await API.ovState();
  if (st.on) { await API.ovStop(); return; }
  $('ovBtn').disabled = true; $('ovStatus').textContent = 'Запускаю…';
  let r = await API.ovStart(ovCfg());
  if (!r.ok && r.err === 'need-pm') { $('ovStatus').textContent = 'Скачиваю PresentMon с GitHub…'; const p = await API.benchPrepare(); if (p.ok) r = await API.ovStart(ovCfg()); else r = p; }
  $('ovBtn').disabled = false;
  if (!r.ok) { toast(r.err, true); ovRefresh(); return; }
  toast('Оверлей включён. Запусти игру в режиме «Окно без рамки».');
});
$('pmAllow').addEventListener('click', async () => {
  if (!API.pmAllow) return;
  const r = await API.pmAllow();
  if (r.ok) { toast('Готово. Выйди из Windows и зайди снова, и вопросы прекратятся.'); $('pmAllow').textContent = 'Разрешено, нужен перезаход в Windows'; $('pmAllow').disabled = true; }
  else toast(r.err, true);
});
if (API.onBench) API.onBench('elevate', () => benchState('Windows спрашивает разрешение: нажми «Да». Чтобы больше не спрашивала, на странице «Оверлей» нажми «Разрешить без вопросов».', 0));


// =============== v1.5: игровой режим и «Настроить всё» ===============
const BS_KEY = 'fpsopt-boost';
function bsOpts() { const o = {}; document.querySelectorAll('#bsOpts [data-b]').forEach((i) => (o[i.dataset.b] = i.checked)); return o; }
function bsRender(st) {
  if (!st) return;
  $('bsBtn').textContent = st.on ? 'Выключить' : 'Включить'; $('bsBtn').className = st.on ? 'btn ghost big' : 'btn big';
  $('bsTag').textContent = !st.on ? 'выключен' : st.active ? 'работает: ' + st.active.name : 'ждёт игру';
  $('bsTag').style.color = st.on ? 'var(--ice)' : '';
  if (st.opts) document.querySelectorAll('#bsOpts [data-b]').forEach((i) => { if (st.opts[i.dataset.b] != null) i.checked = !!st.opts[i.dataset.b]; });
  const parts = (x) => [x.prio ? 'приоритет игры: ' + ({ High: 'высокий', AboveNormal: 'выше обычного', Normal: 'обычный' }[x.prio] || x.prio) : '', x.low ? 'фоновых программ понижено: ' + x.low : '', x.plan ? 'питание: ' + x.plan : '', x.gpu ? 'игра закреплена за мощной видеокартой (со следующего запуска)' : ''].filter(Boolean).join(' · ');
  $('bsInfo').innerHTML = st.active ? '<b>Сейчас: ' + esc(st.active.name) + '</b> — ' + esc(parts(st.active) || 'ничего менять не пришлось') :
    st.last ? 'Последняя игра: ' + esc(st.last.name) + ' (' + st.last.min + ' мин) — ' + esc(parts(st.last) || 'без изменений') + '. Всё возвращено.' :
    st.on ? 'Запусти игру: через пару секунд режим включится сам. Проверить разницу можно на странице «Замер FPS».' : '';
}
if (API.boostState) {
  API.boostState().then(bsRender); API.onBoost(bsRender);
  $('bsBtn').addEventListener('click', async () => { const st = await API.boostState(); bsRender(await API.boostSet({ on: !st.on, opts: bsOpts() })); if (!st.on) toast('Игровой режим включён. Запускай игру.'); });
  document.querySelectorAll('#bsOpts input').forEach((i) => i.addEventListener('change', async () => bsRender(await API.boostSet({ on: (await API.boostState()).on, opts: bsOpts() }))));
} else { $('bsBtn').addEventListener('click', () => toast('Игровой режим работает только в Windows', true)); }

// оверлей заметил эксклюзивный полный экран
if (API.onOv) API.onOv('exclusive', async (d) => {
  const t = TW2 || (API.tw2Status ? await API.tw2Status() : null); const fsoOff = t && (t.fse === 2 || t.honor === 1);
  const ok = await ask('Оверлей не виден в ' + esc(d.game), `Игра работает в <b>эксклюзивном полноэкранном режиме</b>: в нём Windows не даёт ничему рисовать поверх игры. Поставь в настройках игры режим экрана <b>«Окно без рамки»</b> или <b>«Полноэкранный в окне»</b> — на Windows 10/11 это не снижает FPS.${fsoOff ? '<br><br>Ещё у тебя выключена оптимизация полноэкранного режима Windows (так делают другие «оптимизаторы»). Из-за неё игры и уходят в эксклюзивный режим. Вернуть как по умолчанию?' : ''}`, fsoOff ? 'Вернуть' : 'Понятно');
  if (ok && fsoOff) { const r = await API.tw2Fso(); toast(r.ok ? 'Готово. Перезапусти игру.' : 'Не получилось', !r.ok); loadTw2(); }
});

$('winAll').addEventListener('click', async () => {
  if (!API.tw2Status) { toast('Работает только в Windows', true); return; }
  const b = $('winAll'); b.disabled = true; b.textContent = 'Применяю…'; const done = [];
  try {
    const t = await API.tw2Status();
    const p = await API.setPower('high'); if (p.ok) { done.push('питание'); if (HW && p.out) HW.plan = p.out; }
    const g = await API.setGameMode(true); if (g.ok) { done.push('игровой режим Windows'); if (HW) HW.gamemode = 1; }
    if (API.twDvr) { const d = await API.twDvr(true); if (d.ok) done.push('фоновая запись Xbox выключена'); }
    if (t.ok && t.build >= 22000 && !t.windowed) { const w = await API.tw2Windowed(true); if (w.ok) done.push('оптимизация оконных игр'); }
    if (t.ok && (t.fse === 2 || t.honor === 1)) { const f = await API.tw2Fso(); if (f.ok) done.push('полноэкранный режим как по умолчанию'); }
    if (t.ok && t.gpus.length > 1) { const v = await API.tw2GpuGames(allGameDirs()); if (v.ok && v.n) done.push(`мощная видеокарта для ${v.n} .exe`); }
  } catch {}
  b.disabled = false; b.textContent = 'Применить';
  toast(done.length ? 'Сделано: ' + done.join(', ') : 'Не получилось применить', !done.length);
  await loadTw2(); renderWin(); if (typeof renderTweaks === 'function') renderTweaks();
});
