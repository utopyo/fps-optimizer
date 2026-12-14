// FPS Optimizer — главный процесс
const { app, BrowserWindow, ipcMain, shell, clipboard, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile, spawn } = require('child_process');

let win;
function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 1040, minHeight: 680,
    backgroundColor: '#151922', title: 'FPS Optimizer', autoHideMenuBar: true, icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
}
app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());

// ---------- PowerShell ----------
// Скрипты пишутся в обычные .ps1-файлы и запускаются через -File. Без -EncodedCommand:
// закодированные команды PowerShell — частый повод для ложных срабатываний антивирусов.
const PS_PRE = '[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ErrorActionPreference="SilentlyContinue";\r\n';
let psN = 0;
function psFile(script, pre = PS_PRE) {
  const dir = path.join(app.getPath('userData'), 'ps'); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `s${process.pid}-${Date.now()}-${psN++}.ps1`);
  fs.writeFileSync(f, '﻿' + pre + script, 'utf8'); // BOM: иначе Windows PowerShell 5.1 ломает кириллицу
  return f;
}
const PS_ARGS = (f) => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', f];
function ps(script, timeout = 30000) {
  return new Promise((resolve) => {
    let f; try { f = psFile(script); } catch (e) { return resolve({ ok: false, out: '', err: String(e.message || e) }); }
    execFile('powershell.exe', PS_ARGS(f), { windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => { try { fs.unlinkSync(f); } catch {} resolve({ ok: !err, out: (stdout || '').toString().trim(), err: err ? String(err.message || err) : null }); });
  });
}
function psSpawn(script) {
  const f = psFile(script);
  const p = spawn('powershell.exe', PS_ARGS(f), { windowsHide: true });
  p.on('exit', () => { try { fs.unlinkSync(f); } catch {} });
  return p;
}
// старые файлы скриптов, если программа закрылась аварийно
app.whenReady().then(() => { try { const d = path.join(app.getPath('userData'), 'ps'); for (const n of fs.readdirSync(d)) { const f = path.join(d, n); if (Date.now() - fs.statSync(f).mtimeMs > 86400000) fs.unlinkSync(f); } } catch {} });

const HW_SCRIPT = `
$gpus = @(Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM,CurrentRefreshRate,CurrentHorizontalResolution,CurrentVerticalResolution,DriverVersion)
$vram = @()
Get-ItemProperty 'HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' | ForEach-Object {
  $v = $_.'HardwareInformation.qwMemorySize'
  if ($v -is [byte[]]) { $v = [BitConverter]::ToUInt64($v,0) }
  if ($v) { $vram += [pscustomobject]@{ Name = $_.DriverDesc; Bytes = [uint64]$v } }
}
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1 Name,NumberOfCores,NumberOfLogicalProcessors,MaxClockSpeed
$ram = (Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory
$bat = @(Get-CimInstance Win32_Battery).Count
$drives = @()
Get-Partition | Where-Object DriveLetter | ForEach-Object {
  $n = $_.DiskNumber
  $d = Get-PhysicalDisk | Where-Object { $_.DeviceId -eq "$n" }
  $drives += [pscustomobject]@{ L = [string]$_.DriveLetter; T = [string]$d.MediaType; B = [string]$d.BusType; N = [string]$d.FriendlyName }
}
$plan = (powercfg /getactivescheme) -join ' '
$gm = (Get-ItemProperty 'HKCU:\\Software\\Microsoft\\GameBar').AutoGameModeEnabled
$hags = (Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers').HwSchMode
$os = (Get-CimInstance Win32_OperatingSystem).Caption
[pscustomobject]@{ gpus=$gpus; vram=$vram; cpu=$cpu; ram=$ram; battery=$bat; drives=$drives; plan=$plan; gamemode=$gm; hags=$hags; os=$os } | ConvertTo-Json -Depth 4 -Compress
`;

ipcMain.handle('hw:detect', async () => {
  if (process.platform !== 'win32') return { ok: false, err: 'Автоопределение работает только в Windows' };
  const r = await ps(HW_SCRIPT, 45000);
  if (!r.out) return { ok: false, err: r.err || 'нет ответа от PowerShell' };
  try { return { ok: true, data: JSON.parse(r.out) }; } catch (e) { return { ok: false, err: 'Не удалось разобрать ответ: ' + e.message }; }
});

// ---------- Steam / игры ----------
function regQuery(key, val) {
  return new Promise((res) => execFile('reg', ['query', key, '/v', val], { windowsHide: true }, (e, out) => {
    if (e) return res(null);
    const m = String(out).match(new RegExp(val + '\\s+REG_\\w+\\s+(.+)'));
    res(m ? m[1].trim() : null);
  }));
}
function parseVdfPaths(txt) {
  const out = []; const re = /"path"\s+"([^"]+)"/g; let m;
  while ((m = re.exec(txt))) out.push(m[1].replace(/\\\\/g, '\\'));
  return out;
}
function parseAcf(txt) {
  const g = (k) => { const m = txt.match(new RegExp('"' + k + '"\\s+"([^"]*)"')); return m ? m[1] : null; };
  return { appid: g('appid'), name: g('name'), installdir: g('installdir') };
}

ipcMain.handle('games:scan', async () => {
  const result = { steamPath: null, libraries: [], steam: {}, other: {} };
  if (process.platform !== 'win32') return result;
  let steam = (await regQuery('HKCU\\Software\\Valve\\Steam', 'SteamPath')) || (await regQuery('HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath'));
  if (steam) steam = steam.replace(/\//g, '\\');
  for (const c of [steam, 'C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam']) { if (c && fs.existsSync(c)) { steam = c; break; } }
  result.steamPath = steam || null;
  const libs = new Set();
  if (steam) {
    libs.add(steam);
    const vdf = path.join(steam, 'steamapps', 'libraryfolders.vdf');
    try { parseVdfPaths(fs.readFileSync(vdf, 'utf8')).forEach((p) => libs.add(p)); } catch {}
  }
  for (const lib of libs) {
    const sa = path.join(lib, 'steamapps');
    let files = []; try { files = fs.readdirSync(sa).filter((f) => /^appmanifest_\d+\.acf$/.test(f)); } catch { continue; }
    result.libraries.push(lib);
    for (const f of files) {
      try {
        const a = parseAcf(fs.readFileSync(path.join(sa, f), 'utf8'));
        if (a.appid && a.installdir) result.steam[a.appid] = { name: a.name, dir: path.join(sa, 'common', a.installdir) };
      } catch {}
    }
  }
  const env = (s) => s.replace(/%([^%]+)%/g, (_, k) => process.env[k] || '');
  const OTHER = {
    valorant: ['C:\\Riot Games\\VALORANT', 'D:\\Riot Games\\VALORANT'],
    lol: ['C:\\Riot Games\\League of Legends', 'D:\\Riot Games\\League of Legends'],
    fortnite: ['C:\\Program Files\\Epic Games\\Fortnite', 'D:\\Epic Games\\Fortnite', 'D:\\Program Files\\Epic Games\\Fortnite'],
    roblox: ['%LOCALAPPDATA%\\Roblox\\Versions', 'C:\\Program Files (x86)\\Roblox\\Versions'],
    minecraft: ['%APPDATA%\\.minecraft'],
    genshin: ['C:\\Program Files\\HoYoPlay\\games\\Genshin Impact game', 'C:\\Program Files\\Genshin Impact\\Genshin Impact game', 'D:\\Genshin Impact\\Genshin Impact game'],
    tarkov: ['C:\\Battlestate Games\\EFT', 'C:\\Battlestate Games\\Escape from Tarkov'],
    stalcraft: ['%APPDATA%\\EXBO\\runtime\\stalcraft', 'C:\\EXBO\\stalcraft', 'D:\\EXBO\\stalcraft'],
    rocketleague: ['C:\\Program Files\\Epic Games\\rocketleague', 'D:\\Epic Games\\rocketleague'],
    wot: ['C:\\Games\\World_of_Tanks_EU', 'C:\\Games\\World_of_Tanks', 'C:\\Games\\Tanki', 'D:\\Games\\World_of_Tanks_EU', 'D:\\Games\\Tanki'],
  };
  // Epic Games: манифесты установленных игр
  const EPIC = { fortnite: /^fortnite$/i, rocketleague: /^rocket league/i, gtav: /^grand theft auto v/i, satisfactory: /^satisfactory/i, palworld: /^palworld/i };
  try {
    const md = path.join(process.env.ProgramData || 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');
    for (const f of fs.readdirSync(md).filter((x) => /\.item$/i.test(x))) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(md, f), 'utf8'));
        for (const [id, re] of Object.entries(EPIC)) if (re.test(j.DisplayName || '') && j.InstallLocation && fs.existsSync(j.InstallLocation)) result.other[id] = { dir: j.InstallLocation, via: 'Epic' };
      } catch {}
    }
  } catch {}
  // Riot: путь установки из настроек клиента
  for (const [id, prod] of [['valorant', 'valorant.live'], ['lol', 'league_of_legends.live']]) {
    try {
      const y = fs.readFileSync(path.join(process.env.ProgramData || 'C:\\ProgramData', 'Riot Games', 'Metadata', prod, prod + '.product_settings.yaml'), 'utf8');
      const m = y.match(/product_install_full_path:\s*"?([^"\r\n]+)"?/);
      if (m && fs.existsSync(m[1].trim())) result.other[id] = { dir: m[1].trim(), via: 'Riot' };
    } catch {}
  }
  for (const [id, list] of Object.entries(OTHER)) {
    if (result.other[id]) continue;
    for (const p of list) { const pp = env(p); if (fs.existsSync(pp)) { result.other[id] = { dir: pp }; break; } }
  }
  return result;
});

// ---------- конфиги ----------
function safeJoin(base, rel) {
  const full = path.resolve(base, rel);
  if (!full.startsWith(path.resolve(base) + path.sep)) throw new Error('Неверный путь');
  return full;
}
ipcMain.handle('cfg:read', async (_e, { dir, rel }) => {
  try { const f = safeJoin(dir, rel); return { ok: true, exists: fs.existsSync(f), content: fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '', path: f }; }
  catch (e) { return { ok: false, err: e.message }; }
});
ipcMain.handle('cfg:write', async (_e, { dir, rel, content }) => {
  try {
    if (!fs.existsSync(dir)) return { ok: false, err: 'Папка игры не найдена: ' + dir };
    const f = safeJoin(dir, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    let backup = null;
    if (fs.existsSync(f)) {
      const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      backup = f + '.backup-' + ts;
      fs.copyFileSync(f, backup);
    }
    fs.writeFileSync(f, content.replace(/\r?\n/g, '\r\n'), 'utf8');
    return { ok: true, path: f, backup };
  } catch (e) { return { ok: false, err: e.message }; }
});
ipcMain.handle('cfg:restore', async (_e, { dir, rel }) => {
  try {
    const f = safeJoin(dir, rel); const d = path.dirname(f); const b = path.basename(f);
    const baks = fs.existsSync(d) ? fs.readdirSync(d).filter((x) => x.startsWith(b + '.backup-')).sort() : [];
    if (!baks.length) {
      if (fs.existsSync(f)) { fs.renameSync(f, f + '.disabled'); return { ok: true, msg: 'Копии не было, поэтому конфиг отключён (переименован в .disabled)' }; }
      return { ok: false, err: 'Нечего откатывать' };
    }
    fs.copyFileSync(path.join(d, baks[baks.length - 1]), f);
    return { ok: true, msg: 'Восстановлена копия ' + baks[baks.length - 1] };
  } catch (e) { return { ok: false, err: e.message }; }
});
ipcMain.handle('dlg:folder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: 'Укажи папку игры' });
  return r.canceled ? null : r.filePaths[0];
});

// ---------- система ----------
const PLANS = { high: '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c', balanced: '381b4222-f694-41f0-9685-ff5bb260df2e' };
ipcMain.handle('sys:power', async (_e, which) => {
  const id = PLANS[which]; if (!id) return { ok: false };
  let r = await ps(`powercfg /setactive ${id}; if($LASTEXITCODE -ne 0){ powercfg -duplicatescheme ${id} | Out-Null; powercfg /setactive ${id} }; (powercfg /getactivescheme) -join ' '`);
  return { ok: r.ok, out: r.out };
});
ipcMain.handle('sys:plan', async () => {
  const r = await ps(`(powercfg /getactivescheme) -join ' '`);
  const m = r.out.match(/[0-9a-fA-F-]{36}/);
  return { ok: !!m, guid: m ? m[0] : null, text: r.out };
});
ipcMain.handle('sys:setplan', async (_e, guid) => {
  if (!/^[0-9a-fA-F-]{36}$/.test(String(guid))) return { ok: false };
  const r = await ps(`powercfg /setactive ${guid}; (powercfg /getactivescheme) -join ' '`);
  return { ok: r.out.toLowerCase().includes(String(guid).toLowerCase()), out: r.out };
});
ipcMain.handle('sys:gamemode', async (_e, on) => {
  const r = await ps(`if (-not (Test-Path 'HKCU:\\Software\\Microsoft\\GameBar')) { New-Item -Path 'HKCU:\\Software\\Microsoft\\GameBar' -Force | Out-Null }; Set-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\GameBar' -Name AutoGameModeEnabled -Value ${on ? 1 : 0} -Type DWord; 'ok'`);
  return { ok: r.out.includes('ok') };
});

// ---------- утилиты ----------
ipcMain.handle('util:copy', (_e, t) => { clipboard.writeText(String(t)); return true; });
ipcMain.handle('util:open', (_e, p) => shell.openPath(p));
ipcMain.handle('util:show', (_e, p) => { shell.showItemInFolder(p); return true; });
ipcMain.handle('util:url', (_e, u) => {
  if (/^(https?:|steam:|ms-settings:)/.test(u)) return shell.openExternal(u);
  return false;
});
ipcMain.handle('util:platform', () => process.platform);

// =============== v1.1: новые функции ===============
const os = require('os');

// ---------- монитор нагрузки (CIM-классы не зависят от языка Windows) ----------
let mon = null;
const MON_SCRIPT = `
$nv = (Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
$i = 0; $temp = $null; $clk = $null
while ($true) {
  $g = Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine | Where-Object { $_.Name -like '*engtype_3D*' }
  $gpu = ($g | Measure-Object -Property UtilizationPercentage -Sum).Sum
  $p = Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor
  $tot = ($p | Where-Object Name -eq '_Total').PercentProcessorTime
  $core = ($p | Where-Object Name -ne '_Total' | Measure-Object -Property PercentProcessorTime -Maximum).Maximum
  $mem = (Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory).AvailableMBytes
  $vr = (Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory | Measure-Object -Property DedicatedUsage -Maximum).Maximum
  if ($nv -and ($i % 3 -eq 0)) { $q = & $nv --query-gpu=temperature.gpu,clocks.gr --format=csv,noheader,nounits 2>$null | Select-Object -First 1; if ($q) { $a = $q -split ','; $temp = [double]$a[0]; $clk = [double]$a[1] } }
  $i++
  $o = [pscustomobject]@{ gpu = [math]::Min(100, [double]$gpu); cpu = [double]$tot; core = [double]$core; avail = [double]$mem; vram = [double]$vr; temp = $temp; clk = $clk }
  [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress)); [Console]::Out.Flush()
  Start-Sleep -Milliseconds 700
}`;
// монитор нагрузки нужен и странице «Монитор», и оверлею: один процесс на всех
const monSubs = new Set(); let monLast = null;
function monEnsure() {
  if (mon || process.platform !== 'win32') return;
  mon = psSpawn(MON_SCRIPT); let buf = '';
  mon.stdout.on('data', (d) => {
    buf += d.toString(); let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('{')) continue;
      try { monLast = JSON.parse(line); } catch { continue; }
      for (const wc of monSubs) { try { if (!wc.isDestroyed()) wc.send('mon:data', monLast); else monSubs.delete(wc); } catch {} }
    }
  });
  mon.on('exit', () => { mon = null; for (const wc of monSubs) { try { if (!wc.isDestroyed()) wc.send('mon:stopped'); } catch {} } monSubs.clear(); });
}
function monSub(wc, on) { if (on) { monSubs.add(wc); monEnsure(); } else { monSubs.delete(wc); if (!monSubs.size && mon && !ov.on) { try { mon.kill(); } catch {} mon = null; } } }
ipcMain.handle('mon:start', (e) => { if (process.platform !== 'win32') return { ok: false, err: 'Только Windows' }; monSub(e.sender, true); return { ok: true }; });
ipcMain.handle('mon:stop', (e) => { monSub(e.sender, false); return true; });
app.on('before-quit', () => { if (mon) try { mon.kill(); } catch {} });

// ---------- процессы ----------
const PROTECTED = new Set(['system', 'idle', 'registry', 'smss', 'csrss', 'wininit', 'winlogon', 'services', 'lsass', 'svchost', 'dwm', 'explorer', 'fontdrvhost', 'sihost', 'taskhostw', 'ctfmon', 'runtimebroker', 'searchhost', 'startmenuexperiencehost', 'shellexperiencehost', 'textinputhost', 'audiodg', 'memory compression', 'securityhealthservice', 'msmpeng', 'nissrv', 'spoolsv', 'conhost', 'dllhost', 'wudfhost', 'lsaiso', 'smartscreen', 'applicationframehost', 'systemsettings', 'powershell', 'fps optimizer', 'claude', 'nvcontainer', 'nvdisplay.container', 'atiesrxx', 'atieclxx', 'igfxem']);
ipcMain.handle('proc:list', async () => {
  const r = await ps(`Get-Process | Where-Object { $_.WorkingSet64 -gt 40MB } | ForEach-Object { [pscustomobject]@{ id = $_.Id; name = $_.ProcessName; mb = [math]::Round($_.WorkingSet64 / 1MB); desc = $_.Description; title = $_.MainWindowTitle } } | ConvertTo-Json -Compress`);
  try { const a = [].concat(JSON.parse(r.out || '[]')); return { ok: true, list: a.map((p) => ({ ...p, protected: PROTECTED.has(String(p.name).toLowerCase()) })) }; }
  catch (e) { return { ok: false, err: e.message }; }
});
ipcMain.handle('proc:kill', async (_e, ids) => {
  let done = 0, fail = 0;
  const r = await ps(`Get-Process -Id ${[].concat(ids).map(Number).filter(Boolean).join(',')} | Select-Object Id,ProcessName | ConvertTo-Json -Compress`);
  let list = []; try { list = [].concat(JSON.parse(r.out || '[]')); } catch {}
  for (const p of list) {
    if (PROTECTED.has(String(p.ProcessName).toLowerCase())) { fail++; continue; }
    try { process.kill(p.Id); done++; } catch { fail++; }
  }
  return { ok: true, done, fail };
});

// ---------- очистка диска ----------
// Размеры считаются асинхронно, чтобы окно не зависало на больших кэшах браузеров.
const fsp = fs.promises;
async function sizeOf(p, depth = 0) {
  if (depth > 16) return 0;
  let st; try { st = await fsp.lstat(p); } catch { return 0; }
  if (st.isSymbolicLink()) return 0; // не ходим по ссылкам и точкам соединения
  if (!st.isDirectory()) return st.size;
  let names = []; try { names = await fsp.readdir(p); } catch { return 0; }
  let s = 0;
  for (let i = 0; i < names.length; i += 64) {
    const part = await Promise.all(names.slice(i, i + 64).map((n) => sizeOf(path.join(p, n), depth + 1)));
    for (const x of part) s += x;
  }
  return s;
}
const sumSizes = async (dirs) => (await Promise.all(dirs.map((d) => sizeOf(d)))).reduce((a, b) => a + b, 0);
const exists = (d) => { try { fs.accessSync(d); return true; } catch { return false; } };

function runningExes() {
  return new Promise((res) => execFile('tasklist', ['/fo', 'csv', '/nh'], { windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 * 1024 }, (_e, out) => {
    const set = new Set(); for (const m of String(out || '').matchAll(/^"([^"]+)"/gm)) set.add(m[1].toLowerCase()); res(set);
  }));
}
// профили браузеров на движке Chromium: Default, Profile 1, Profile 2…
function chromiumCaches(root) {
  const out = []; let names = []; try { names = fs.readdirSync(root); } catch { return out; }
  for (const n of names) {
    if (n !== 'Default' && !/^Profile \d+$/.test(n) && n !== 'Guest Profile') continue;
    for (const c of ['Cache', 'Code Cache', 'GPUCache']) out.push(path.join(root, n, c));
  }
  out.push(path.join(root, 'ShaderCache'), path.join(root, 'GrShaderCache'));
  return out;
}
function firefoxCaches(L) {
  const root = path.join(L, 'Mozilla', 'Firefox', 'Profiles'); let names = []; try { names = fs.readdirSync(root); } catch { return []; }
  return names.flatMap((n) => [path.join(root, n, 'cache2'), path.join(root, n, 'startupCache')]);
}
let steamCache = null;
async function steamDirs() {
  if (steamCache) return steamCache;
  let steam = (await regQuery('HKCU\\Software\\Valve\\Steam', 'SteamPath')) || (await regQuery('HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath'));
  if (steam) steam = steam.replace(/\//g, '\\');
  if (!steam || !exists(steam)) steam = ['C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam'].find(exists) || null;
  const libs = new Set(steam ? [steam] : []);
  if (steam) { try { parseVdfPaths(fs.readFileSync(path.join(steam, 'steamapps', 'libraryfolders.vdf'), 'utf8')).forEach((p) => libs.add(p)); } catch {} }
  return (steamCache = { steam, libs: [...libs] });
}
let userSid = null;
function getSid() {
  if (userSid) return Promise.resolve(userSid);
  return new Promise((res) => execFile('whoami', ['/user', '/fo', 'csv', '/nh'], { windowsHide: true, timeout: 10000 }, (_e, out) => {
    const m = String(out || '').match(/(S-1-[\d-]+)/); res((userSid = m ? m[1] : null));
  }));
}
async function fixedDrives() {
  const r = await ps(`Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { [pscustomobject]@{ id = $_.DeviceID; label = $_.VolumeName; size = [double]$_.Size; free = [double]$_.FreeSpace } } | ConvertTo-Json -Compress`);
  try { return [].concat(JSON.parse(r.out || '[]')).filter((d) => d && d.size > 0); } catch { return []; }
}

// Цели для обычной очистки (без прав администратора). safe — отмечено по умолчанию.
// procs — программы, которые держат эти файлы: если они открыты, часть файлов пропустится.
async function cleanTargets() {
  const L = process.env.LOCALAPPDATA || '', R = process.env.APPDATA || '', T = os.tmpdir();
  const LL = path.join(L, '..', 'LocalLow');
  const st = await steamDirs();
  const sid = await getSid();
  const drives = 'CDEFGHIJ'.split('').map((c) => c + ':\\').filter(exists);
  const recycle = sid ? drives.map((d) => path.join(d, '$Recycle.Bin', sid)) : [];
  return [
    { id: 'temp', group: 'Windows', name: 'Временные файлы (%TEMP%)', dirs: [T], keepFresh: true, safe: true, why: 'Мусор от установщиков и программ. Файлы младше суток не трогаются.' },
    { id: 'crash', group: 'Windows', name: 'Отчёты об ошибках и дампы', dirs: [path.join(L, 'CrashDumps'), path.join(L, 'Microsoft', 'Windows', 'WER', 'ReportArchive'), path.join(L, 'Microsoft', 'Windows', 'WER', 'ReportQueue')], safe: true, why: 'Старые отчёты о вылетах программ и игр.' },
    { id: 'recycle', group: 'Windows', name: 'Корзина', dirs: recycle, special: 'recycle', safe: false, why: 'Файлы из корзины удалятся насовсем. Проверь, что там нет нужного.' },
    { id: 'browsers', group: 'Программы', name: 'Кэш браузеров', procs: ['chrome.exe', 'msedge.exe', 'browser.exe', 'brave.exe', 'opera.exe', 'vivaldi.exe', 'firefox.exe'], safe: true,
      dirs: [path.join(L, 'Google', 'Chrome', 'User Data'), path.join(L, 'Microsoft', 'Edge', 'User Data'), path.join(L, 'Yandex', 'YandexBrowser', 'User Data'), path.join(L, 'BraveSoftware', 'Brave-Browser', 'User Data'), path.join(L, 'Vivaldi', 'User Data')].flatMap(chromiumCaches)
        .concat([path.join(L, 'Opera Software', 'Opera Stable', 'Cache'), path.join(L, 'Opera Software', 'Opera GX Stable', 'Cache'), path.join(R, 'Opera Software', 'Opera Stable', 'Default', 'Code Cache'), path.join(R, 'Opera Software', 'Opera GX Stable', 'Code Cache')], firefoxCaches(L)),
      why: 'Chrome, Edge, Яндекс, Opera, Brave, Vivaldi, Firefox. Пароли, вкладки и входы на сайты не трогаются, сайты первый раз откроются чуть медленнее.' },
    { id: 'discord', group: 'Программы', name: 'Кэш Discord', procs: ['discord.exe'], safe: true, dirs: ['discord', 'discordptb', 'discordcanary'].flatMap((d) => ['Cache', 'Code Cache', 'GPUCache'].map((c) => path.join(R, d, c))), why: 'Картинки и гифки из чатов. Discord скачает заново то, что понадобится.' },
    { id: 'steamweb', group: 'Программы', name: 'Кэш и логи Steam', procs: ['steam.exe', 'steamwebhelper.exe'], safe: true, dirs: st.steam ? [path.join(st.steam, 'appcache', 'httpcache'), path.join(st.steam, 'logs'), path.join(st.steam, 'dumps'), path.join(L, 'Steam', 'htmlcache')] : [path.join(L, 'Steam', 'htmlcache')], why: 'Кэш магазина Steam, логи и дампы. Игры и сохранения не трогаются.' },
    { id: 'dx', group: 'Кэш шейдеров', name: 'DirectX', dirs: [path.join(L, 'D3DSCache')], safe: false, why: 'Чистить, только если после обновления драйвера стало больше фризов. Первые запуски игр после очистки будут подлагивать, пока кэш собирается заново.' },
    { id: 'nv', group: 'Кэш шейдеров', name: 'NVIDIA', dirs: [path.join(L, 'NVIDIA', 'DXCache'), path.join(L, 'NVIDIA', 'GLCache'), path.join(LL, 'NVIDIA', 'PerDriverVersion', 'DXCache')], safe: false, why: 'То же самое: помогает, если кэш «сломался». Потом игры заново его соберут.' },
    { id: 'amd', group: 'Кэш шейдеров', name: 'AMD', dirs: [path.join(L, 'AMD', 'DxCache'), path.join(L, 'AMD', 'DxcCache'), path.join(L, 'AMD', 'VkCache'), path.join(L, 'AMD', 'GLCache')], safe: false, why: 'То же самое для видеокарт AMD.' },
    { id: 'steamshader', group: 'Кэш шейдеров', name: 'Steam (по играм)', procs: ['steam.exe'], dirs: st.libs.map((l) => path.join(l, 'steamapps', 'shadercache')), safe: false, why: 'Шейдеры, которые Steam скачал для твоих игр. Может быть несколько гигабайт, но после очистки игры будут подлагивать, пока Steam не скачает их снова.' },
  ];
}
// Цели, для которых нужны права администратора: всё чистится одним запросом Windows.
function adminTargets() {
  return [
    { id: 'wu', name: 'Скачанные обновления Windows', safe: true, why: 'Установочные файлы уже установленных обновлений. Windows скачает заново, если понадобится.' },
    { id: 'wintemp', name: 'Системная временная папка (Windows\\Temp)', safe: true, why: 'Временные файлы служб и установщиков. Файлы младше суток не трогаются.' },
    { id: 'do', name: 'Кэш оптимизации доставки', safe: true, why: 'Копии обновлений, которые Windows раздаёт другим ПК. Удалять безопасно.' },
    { id: 'hiber', name: 'Файл гибернации (hiberfil.sys)', safe: false, why: 'Размером почти с твою оперативку. Выключит гибернацию и быстрый запуск Windows: ПК будет включаться на пару секунд дольше. На ноутбуке лучше не трогать. Вернуть: powercfg /h on.' },
  ];
}
let cleanBusy = false;
ipcMain.handle('clean:scan', async () => {
  if (process.platform !== 'win32') return { drives: [], list: [], admin: [] };
  const [targets, run, drives] = await Promise.all([cleanTargets(), runningExes(), fixedDrives()]);
  const list = await Promise.all(targets.map(async (t) => {
    const dirs = t.dirs.filter(exists);
    return { id: t.id, group: t.group, name: t.name, why: t.why, safe: t.safe, exists: dirs.length > 0, size: await sumSizes(dirs), busy: (t.procs || []).some((p) => run.has(p)) };
  }));
  const SR = process.env.SystemRoot || 'C:\\Windows', SD = process.env.SystemDrive || 'C:';
  const known = { wu: await sizeOf(path.join(SR, 'SoftwareDistribution', 'Download')), wintemp: null, do: null, hiber: null };
  const h = await ps(`$f = Get-Item -LiteralPath '${SD}\\hiberfil.sys' -Force; if ($f) { $f.Length } else { 0 }`);
  known.hiber = Number(h.out) || 0;
  const admin = adminTargets().filter((t) => t.id !== 'hiber' || known.hiber > 0).map((t) => ({ ...t, size: known[t.id] }));
  return { drives, list, admin };
});
async function cleanDirs(t) {
  const dirs = t.dirs.filter(exists);
  const before = await sumSizes(dirs);
  let skipped = 0;
  if (t.special === 'recycle') {
    await ps('Clear-RecycleBin -Force -ErrorAction SilentlyContinue', 120000);
  } else {
    const fresh = Date.now() - 24 * 3600 * 1000;
    for (const d of dirs) {
      let names = []; try { names = await fsp.readdir(d); } catch { continue; }
      for (const n of names) {
        const p = path.join(d, n);
        try {
          // свежие файлы во временной папке могут быть заняты установщиком, который работает прямо сейчас
          if (t.keepFresh && (await fsp.lstat(p)).mtimeMs > fresh) { skipped++; continue; }
          await fsp.rm(p, { recursive: true, force: true, maxRetries: 0 });
        } catch { skipped++; }
      }
    }
  }
  // считаем по факту: сколько было минус сколько осталось (занятые файлы остаются)
  return { freed: Math.max(0, before - (await sumSizes(dirs))), skipped };
}
ipcMain.handle('clean:run', async (_e, ids, adminIds) => {
  if (cleanBusy) return { ok: false, err: 'Очистка уже идёт' };
  cleanBusy = true;
  let freed = 0, skipped = 0; const per = {};
  try {
    for (const t of (await cleanTargets()).filter((x) => [].concat(ids || []).includes(x.id))) {
      const r = await cleanDirs(t); freed += r.freed; skipped += r.skipped; per[t.id] = r.freed;
    }
    const aIds = adminTargets().map((t) => t.id).filter((id) => [].concat(adminIds || []).includes(id));
    let admin = null;
    if (aIds.length) {
      const out = path.join(app.getPath('userData'), `clean-${Date.now()}.json`);
      const has = (id) => (aIds.includes(id) ? '$true' : '$false');
      const a = await psAdmin(`$ErrorActionPreference = 'SilentlyContinue'
function Sz($p) { if (Test-Path -LiteralPath $p) { [double]((Get-ChildItem -LiteralPath $p -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum) } else { [double]0 } }
$res = @{}
if (${has('wu')}) {
  $d = Join-Path $env:SystemRoot 'SoftwareDistribution\\Download'; $b = Sz $d
  $was = @(Get-Service wuauserv, bits | Where-Object { $_.Status -eq 'Running' } | ForEach-Object { $_.Name })
  Stop-Service wuauserv, bits -Force
  Get-ChildItem -LiteralPath $d -Force | Remove-Item -Recurse -Force
  foreach ($s in $was) { Start-Service $s }
  $res.wu = [math]::Max(0, $b - (Sz $d))
}
if (${has('wintemp')}) {
  $d = Join-Path $env:SystemRoot 'Temp'; $b = Sz $d; $cut = (Get-Date).AddDays(-1)
  Get-ChildItem -LiteralPath $d -Force | Where-Object { $_.LastWriteTime -lt $cut } | Remove-Item -Recurse -Force
  $res.wintemp = [math]::Max(0, $b - (Sz $d))
}
if (${has('do')}) {
  $d = Join-Path $env:SystemRoot 'ServiceProfiles\\NetworkService\\AppData\\Local\\Microsoft\\Windows\\DeliveryOptimization\\Cache'; $b = Sz $d
  Delete-DeliveryOptimizationCache -Force
  $res.do = [math]::Max(0, $b - (Sz $d))
}
if (${has('hiber')}) {
  $f = Join-Path $env:SystemDrive 'hiberfil.sys'; $b = [double](Get-Item -LiteralPath $f -Force).Length
  powercfg.exe /hibernate off | Out-Null
  $res.hiber = if (Test-Path -LiteralPath $f) { 0 } else { $b }
}
$res | ConvertTo-Json -Compress | Set-Content -LiteralPath ${psq(out)} -Encoding UTF8`, true, 15 * 60000);
      let r = {}; try { r = JSON.parse(fs.readFileSync(out, 'utf8').replace(/^\uFEFF/, '')); fs.unlinkSync(out); } catch {}
      for (const id of aIds) { const v = Number(r[id]) || 0; freed += v; per[id] = v; }
      admin = { ok: a.ok, cancelled: a.cancelled };
    }
    return { ok: true, freed, skipped, per, admin };
  } finally { cleanBusy = false; }
});
ipcMain.handle('clean:cleanmgr', () => { execFile('cleanmgr.exe', [], { windowsHide: false }, () => {}); return true; });

// ---------- сеть ----------
function pingHost(host, n = 20) {
  if (/^gamelift-ping[\w-]*\.[\w-]+\.api\.aws$/.test(host)) return udpPing(host, n);
  return new Promise((res) => execFile('ping', ['-n', String(n), '-w', '1000', host], { windowsHide: true, timeout: n * 1500 + 5000 }, (_e, out) => {
    const t = []; const re = /[=<](\d+)\S*\s+TTL=/gi; let m;
    while ((m = re.exec(String(out || '')))) t.push(+m[1]);
    const avg = t.length ? t.reduce((a, b) => a + b, 0) / t.length : null;
    let jit = 0; for (let i = 1; i < t.length; i++) jit += Math.abs(t[i] - t[i - 1]);
    res({ host, sent: n, recv: t.length, loss: Math.round((1 - t.length / n) * 100), avg: avg == null ? null : Math.round(avg), min: t.length ? Math.min(...t) : null, max: t.length ? Math.max(...t) : null, jitter: t.length > 1 ? Math.round(jit / (t.length - 1)) : 0 });
  }));
}
// Серверы Valorant стоят в дата-центрах AWS. У AWS в каждом из них есть «маяк» для замера пинга (UDP, порт 7770):
// посылаем пакет, он сразу отвечает. Не чаще 3 пакетов в секунду с одного порта, поэтому шаг 350 мс.
// Если маяк молчит (порт закрыт роутером или фаерволом), пробуем обычный ping до того же адреса.
const dgram = require('dgram');
const dns = require('dns');
async function udpPing(host, n = 10) {
  let ip; try { ip = (await dns.promises.lookup(host, { family: 4 })).address; } catch { return { host, sent: n, recv: 0, loss: 100, avg: null, min: null, max: null, jitter: 0 }; }
  const t = await new Promise((res) => {
    const sock = dgram.createSocket('udp4'); const out = []; let i = 0, sentAt = 0, waiting = false, timer = null;
    const finish = () => { clearTimeout(timer); try { sock.close(); } catch {} res(out); };
    const next = () => {
      if (i >= n) return finish();
      i++; waiting = true; sentAt = performance.now();
      sock.send(Buffer.from('fpsopt-ping'), 7770, ip, (err) => { if (err) waiting = false; });
      timer = setTimeout(() => { waiting = false; next(); }, 1000);
    };
    sock.on('message', () => {
      if (!waiting) return; waiting = false; out.push(Math.round(performance.now() - sentAt)); clearTimeout(timer);
      timer = setTimeout(next, 350);
    });
    sock.on('error', finish);
    next();
  });
  if (!t.length) { const r = await pingHost(ip, Math.min(n, 10)); return { ...r, host }; }
  const avg = t.reduce((a, b) => a + b, 0) / t.length;
  let jit = 0; for (let k = 1; k < t.length; k++) jit += Math.abs(t[k] - t[k - 1]);
  return { host, sent: n, recv: t.length, loss: Math.round((1 - t.length / n) * 100), avg: Math.round(avg), min: Math.min(...t), max: Math.max(...t), jitter: t.length > 1 ? Math.round(jit / (t.length - 1)) : 0 };
}
// Города серверов Valorant и дата-центры AWS, в которых они стоят. Варшава и Стамбул — собственные площадки Riot,
// маяков у них нет, поэтому их пинг виден только в самой игре.
const GL = (code, lz) => `gamelift-ping${lz ? '-' + lz : ''}.${code}.api.aws`;
const VALORANT_SERVERS = [
  ['EU', 'Франкфурт', GL('eu-central-1')], ['EU', 'Париж', GL('eu-west-3')], ['EU', 'Стокгольм', GL('eu-north-1')], ['EU', 'Лондон', GL('eu-west-2')],
  ['EU', 'Мадрид', GL('eu-south-2')], ['EU', 'Бахрейн', GL('me-south-1')],
  ['NA', 'Вирджиния', GL('us-east-1')], ['NA', 'Орегон', GL('us-west-2')], ['NA', 'Сев. Калифорния', GL('us-west-1')], ['NA', 'Техас', GL('us-east-1', 'dfw')],
  ['NA', 'Иллинойс', GL('us-east-1', 'chi')], ['NA', 'Джорджия', GL('us-east-1', 'atl')],
  ['LATAM', 'Майами', GL('us-east-1', 'mia')], ['LATAM', 'Мехико', GL('mx-central-1')], ['BR', 'Сан-Паулу', GL('sa-east-1')],
  ['KR', 'Сеул', GL('ap-northeast-2')], ['AP', 'Токио', GL('ap-northeast-1')], ['AP', 'Гонконг', GL('ap-east-1')], ['AP', 'Сингапур', GL('ap-southeast-1')],
  ['AP', 'Сидней', GL('ap-southeast-2')], ['AP', 'Мумбаи', GL('ap-south-1')],
].map(([shard, city, ip]) => ({ id: ip, desc: `${city} (${shard})`, ip }));
ipcMain.handle('net:ping', async (_e, hosts) => Promise.all([].concat(hosts).slice(0, 4).map((h) => pingHost(String(h).replace(/[^\w.\-]/g, '')))));
ipcMain.handle('net:flushdns', () => new Promise((res) => execFile('ipconfig', ['/flushdns'], { windowsHide: true }, (e) => res({ ok: !e }))));

// ---------- твики Windows (всё обратимо) ----------
ipcMain.handle('tw:status', async () => {
  const r = await ps(`$m = Get-ItemProperty 'HKCU:\\Control Panel\\Mouse'; $d = Get-ItemProperty 'HKCU:\\System\\GameConfigStore'; $c = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR';
  [pscustomobject]@{ mouseSpeed = [string]$m.MouseSpeed; dvr = $d.GameDVR_Enabled; capture = $c.AppCaptureEnabled; plan = ((powercfg /getactivescheme) -join ' ') } | ConvertTo-Json -Compress`);
  try { return { ok: true, ...JSON.parse(r.out) }; } catch { return { ok: false }; }
});
const SPI = `Add-Type -Namespace W -Name M -MemberDefinition '[DllImport("user32.dll")] public static extern bool SystemParametersInfo(int a, int b, int[] c, int d);';`;
ipcMain.handle('tw:mouse', async (_e, off) => {
  const v = off ? ['0', '0', '0'] : ['1', '6', '10'];
  const r = await ps(`Set-ItemProperty 'HKCU:\\Control Panel\\Mouse' -Name MouseSpeed -Value '${v[0]}'; Set-ItemProperty 'HKCU:\\Control Panel\\Mouse' -Name MouseThreshold1 -Value '${v[1]}'; Set-ItemProperty 'HKCU:\\Control Panel\\Mouse' -Name MouseThreshold2 -Value '${v[2]}'; ${SPI} [W.M]::SystemParametersInfo(4, 0, [int[]](${v.join(',')}), 3) | Out-Null; 'ok'`);
  return { ok: r.out.includes('ok') };
});
ipcMain.handle('tw:dvr', async (_e, off) => {
  const v = off ? 0 : 1;
  const r = await ps(`if (-not (Test-Path 'HKCU:\\System\\GameConfigStore')) { New-Item -Path 'HKCU:\\System\\GameConfigStore' -Force | Out-Null }; Set-ItemProperty 'HKCU:\\System\\GameConfigStore' -Name GameDVR_Enabled -Value ${v} -Type DWord; if (-not (Test-Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR')) { New-Item -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR' -Force | Out-Null }; Set-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR' -Name AppCaptureEnabled -Value ${v} -Type DWord; 'ok'`);
  return { ok: r.out.includes('ok') };
});
ipcMain.handle('tw:ultimate', async () => {
  const r = await ps(`$o = powercfg -duplicatescheme e9a42b02-d5df-448d-aa00-03f14749eb61; $g = [regex]::Match(($o -join ' '), '[0-9a-fA-F-]{36}').Value; if ($g) { powercfg /setactive $g }; (powercfg /getactivescheme) -join ' '`);
  return { ok: r.ok, out: r.out };
});
ipcMain.handle('tw:visual', () => { execFile('SystemPropertiesPerformance.exe', [], { windowsHide: false }, () => {}); return true; });
ipcMain.handle('tw:startup', async () => {
  const r = await ps(`Get-CimInstance Win32_StartupCommand | Select-Object Name, Command, Location | ConvertTo-Json -Compress`);
  try { return [].concat(JSON.parse(r.out || '[]')); } catch { return []; }
});

// =============== обновления через GitHub Releases ===============
const { net } = require('electron');
const PKG = require('./package.json');
const ofs = require('original-fs'); // обычный fs считает *.asar папкой — для записи файла нужен original-fs
const vcmp = (a, b) => { const x = String(a).replace(/^v/, '').split('.').map(Number), y = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); } return 0; };
let latest = null;
// читает файл из asar-архива, лежащего в памяти (без кэша Electron, чтобы файл потом можно было переименовать)
function asarFile(buf, name) {
  const headerSize = buf.readUInt32LE(4);
  const jsonLen = buf.readUInt32LE(12);
  const header = JSON.parse(buf.toString('utf8', 16, 16 + jsonLen));
  const f = header.files && header.files[name];
  if (!f || f.offset == null) throw new Error('нет ' + name);
  const start = 8 + headerSize + Number(f.offset);
  return buf.toString('utf8', start, start + f.size);
}
async function checkUpdate() {
  try {
    const r = await net.fetch(process.env.FPSOPT_UPDATE_API || `https://api.github.com/repos/${PKG.updateRepo}/releases/latest`, { headers: { 'User-Agent': 'FPS-Optimizer', Accept: 'application/vnd.github+json' } });
    if (!r.ok) return { ok: false, err: r.status === 404 ? 'Релизов пока нет' : 'GitHub ответил ' + r.status, current: PKG.version };
    const j = await r.json();
    const ver = String(j.tag_name || '').replace(/^v/, '');
    const asar = (j.assets || []).find((a) => a.name === 'app.asar');
    const digest = asar && /^sha256:[0-9a-f]{64}$/i.test(asar.digest || '') ? asar.digest.slice(7).toLowerCase() : null;
    const zip = (j.assets || []).find((a) => /\.zip$/i.test(a.name));
    latest = { version: ver, notes: j.body || '', url: asar && asar.browser_download_url, size: asar && asar.size, sha256: digest, page: j.html_url, zip: zip && zip.browser_download_url };
    return { ok: true, current: PKG.version, latest, newer: vcmp(ver, PKG.version) > 0, canAuto: !!asar };
  } catch (e) { return { ok: false, err: 'Нет связи с GitHub', current: PKG.version }; }
}
ipcMain.handle('upd:check', checkUpdate);
ipcMain.handle('upd:version', () => PKG.version);
ipcMain.handle('upd:bootinfo', () => ({ failedUpdate: (global.FPSOPT_BOOT && global.FPSOPT_BOOT.failedUpdate) || null }));
ipcMain.handle('upd:install', async (e) => {
  if (!latest || !latest.url) return { ok: false, err: 'Нет файла обновления' };
  const dir = path.join(app.getPath('userData'), 'update');
  const dst = path.join(dir, `app-${latest.version}.asar`);
  try {
    ofs.mkdirSync(dir, { recursive: true });
    const r = await net.fetch(latest.url, { headers: { 'User-Agent': 'FPS-Optimizer' } });
    if (!r.ok) return { ok: false, err: 'Скачивание: ' + r.status };
    const total = +r.headers.get('content-length') || latest.size || 0;
    const reader = r.body.getReader(); const chunks = []; let got = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(Buffer.from(value)); got += value.length;
      if (!e.sender.isDestroyed()) e.sender.send('upd:progress', total ? Math.round(got / total * 100) : 0); }
    const buf = Buffer.concat(chunks);
    if (buf.length < 10000 || (latest.size && buf.length !== latest.size)) return { ok: false, err: 'Файл обновления скачался не полностью, попробуй ещё раз' };
    if (latest.sha256 && require('crypto').createHash('sha256').update(buf).digest('hex') !== latest.sha256) return { ok: false, err: 'Контрольная сумма не совпала, обновление не установлено' };
    // проверяем, что это настоящий архив приложения нужной версии, и только потом подменяем
    let okPkg = false;
    try { const pj = JSON.parse(asarFile(buf, 'package.json')); okPkg = vcmp(pj.version, latest.version) === 0 && asarFile(buf, 'main.js').length > 1000; } catch {}
    if (!okPkg) return { ok: false, err: 'Скачанный файл не похож на обновление программы' };
    const tmp = path.join(dir, 'download.tmp');
    ofs.writeFileSync(tmp, buf);
    try { ofs.unlinkSync(dst); } catch {}
    ofs.renameSync(tmp, dst);
    setTimeout(() => { app.relaunch(); app.exit(0); }, 600);
    return { ok: true };
  } catch (err) { return { ok: false, err: String(err.message || err) }; }
});
ipcMain.handle('upd:page', () => shell.openExternal(latest && latest.page ? latest.page : `https://github.com/${PKG.updateRepo}/releases`));

// =============== v1.3: замер FPS и детектор фризов ===============
// Кадры считает PresentMon от Intel (MIT). Он скачивается с GitHub при первом замере и проверяется по цифровой подписи Intel.
const PM_VER = '2.6.0';
const PM_URL = `https://github.com/GameTechDev/PresentMon/releases/download/v${PM_VER}/PresentMon-${PM_VER}-x64.exe`;
const benchDir = () => path.join(app.getPath('userData'), 'bench');
const pmPath = () => path.join(app.getPath('userData'), 'bin', `PresentMon-${PM_VER}-x64.exe`);
const psq = (s) => "'" + String(s).replace(/'/g, "''") + "'";
async function pmSignatureOk(p) {
  const r = await ps(`$s = Get-AuthenticodeSignature -FilePath ${psq(p)}; [pscustomobject]@{ st = [string]$s.Status; sub = [string]$s.SignerCertificate.Subject } | ConvertTo-Json -Compress`);
  try { const j = JSON.parse(r.out); return j.st === 'Valid' && /intel/i.test(j.sub); } catch { return false; }
}
ipcMain.handle('bench:prepare', async (e) => {
  if (process.platform !== 'win32') return { ok: false, err: 'Замер работает только в Windows' };
  const p = pmPath();
  if (ofs.existsSync(p) && await pmSignatureOk(p)) return { ok: true };
  try {
    ofs.mkdirSync(path.dirname(p), { recursive: true });
    const r = await net.fetch(PM_URL, { headers: { 'User-Agent': 'FPS-Optimizer' } });
    if (!r.ok) return { ok: false, err: 'Не удалось скачать PresentMon: GitHub ответил ' + r.status };
    const total = +r.headers.get('content-length') || 0; const reader = r.body.getReader(); const chunks = []; let got = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(Buffer.from(value)); got += value.length;
      if (!e.sender.isDestroyed()) e.sender.send('bench:dl', total ? Math.round(got / total * 100) : 0); }
    ofs.writeFileSync(p, Buffer.concat(chunks));
    if (!(await pmSignatureOk(p))) { try { ofs.unlinkSync(p); } catch {} return { ok: false, err: 'У скачанного PresentMon нет действующей подписи Intel. Файл удалён.' }; }
    return { ok: true };
  } catch (err) { return { ok: false, err: 'Не удалось скачать PresentMon: ' + (err.message || err) }; }
});

// фоновая активность программ раз в секунду: процессор и диск
const SAMPLER = `
$cores = [Environment]::ProcessorCount
while ($true) {
  $t = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
  $p = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $_.Name -ne '_Total' -and $_.Name -ne 'Idle' -and ($_.PercentProcessorTime -gt 15 -or $_.IODataBytesPersec -gt 2000000) } | ForEach-Object { [pscustomobject]@{ n = ($_.Name -replace '#\\d+$',''); id = $_.IDProcess; c = [math]::Round($_.PercentProcessorTime / $cores, 1); io = [int64]$_.IODataBytesPersec } }
  [Console]::Out.WriteLine((@{ t = $t; p = @($p) } | ConvertTo-Json -Compress -Depth 4)); [Console]::Out.Flush()
  Start-Sleep -Milliseconds 700
}`;
let bench = null;
function stopBench() { if (bench) { if (bench.sampler) { try { bench.sampler.kill(); } catch {} } if (bench.pm) bench.pm.stop(); } }

// Запуск PresentMon. Сначала без прав администратора: так работает, если пользователь в группе
// «Пользователи журналов производительности» (кнопка «Разрешить без вопросов»). Иначе — один запрос Windows.
// onLine получает строки CSV, onEnd вызывается, когда PresentMon закончил.
function startPM({ session, extra = [], timed = 0, onLine, onEnd, onElevate }) {
  const base = ['--stop_existing_session', '--session_name', session, '--no_console_stats', '--exclude', 'dwm.exe', ...extra];
  if (timed) base.push('--timed', String(timed), '--terminate_after_timed');
  const h = { stopped: false, mode: 'user', stop() {}, ended: false };
  const end = (info) => { if (h.ended) return; h.ended = true; onEnd && onEnd(info || {}); };
  let gotHeader = false; let buf = '';
  const feed = (txt) => { buf += txt; let k; while ((k = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, k).replace(/\r$/, ''); buf = buf.slice(k + 1); if (!l) continue; if (!gotHeader && l.startsWith('Application')) gotHeader = true; if (gotHeader) onLine(l); } };
  const t0 = Date.now();
  const child = spawn(pmPath(), [...base, '--output_stdout'], { windowsHide: true });
  h.stop = () => { h.stopped = true; try { child.kill(); } catch {} };
  child.stdout.on('data', (d) => feed(d.toString()));
  child.on('error', () => {});
  child.on('exit', () => {
    if (gotHeader || h.stopped) return end({ mode: 'user' });
    if (Date.now() - t0 > 20000) return end({ mode: 'user', err: 'PresentMon завершился' });
    // нет прав: запускаем через UAC, PresentMon пишет в файл, мы его читаем
    h.mode = 'admin'; onElevate && onElevate();
    const dir = benchDir(); ofs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${session}-${Date.now()}.csv`), flag = file + '.stop', done = file + '.done';
    const argStr = [...base, '--output_file', file].map((a) => /\s/.test(a) ? `"${a}"` : a).join(' ');
    const wrap = `$p = Start-Process -FilePath ${psq(pmPath())} -ArgumentList ${psq(argStr)} -WindowStyle Hidden -PassThru
while (-not $p.HasExited) { if ((Test-Path ${psq(flag)}) -or -not (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue)) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue; break }; Start-Sleep -Milliseconds 400 }
Set-Content -LiteralPath ${psq(done)} -Value 'done'`;
    psAdmin(wrap, false).then((r) => {
      if (!r.ok) return end({ mode: 'admin', cancelled: true });
      let pos = 0; gotHeader = false; buf = '';
      const tick = setInterval(() => {
        try { const st = ofs.statSync(file); if (st.size > pos) { const fd = ofs.openSync(file, 'r'); const b = Buffer.alloc(st.size - pos); ofs.readSync(fd, b, 0, b.length, pos); ofs.closeSync(fd); pos = st.size; feed(b.toString('utf8')); } } catch {}
        if (ofs.existsSync(done)) { clearInterval(tick); for (const f of [file, flag, done, r.file]) { try { ofs.unlinkSync(f); } catch {} } end({ mode: 'admin' }); }
      }, 400);
      h.stop = () => { h.stopped = true; if (!h.ended) { try { ofs.writeFileSync(flag, 'stop'); } catch {} } };
      if (h.stopped) h.stop();
    });
  });
  return h;
}

ipcMain.handle('bench:start', async (e, { seconds = 90, delay = 0 } = {}) => {
  if (process.platform !== 'win32') return { ok: false, err: 'Замер работает только в Windows' };
  if (bench) return { ok: false, err: 'Замер уже идёт' };
  const sec = Math.max(15, Math.min(600, Math.round(seconds))); const del = Math.max(0, Math.min(60, Math.round(delay)));
  const sender = e.sender;
  const sampler = psSpawn(SAMPLER);
  const lines = [];
  bench = { samples: [], sampler, sec, start: Date.now() + del * 1000 };
  let sbuf = '';
  sampler.stdout.on('data', (d) => { sbuf += d.toString(); let i; while ((i = sbuf.indexOf('\n')) >= 0) { const l = sbuf.slice(0, i).trim(); sbuf = sbuf.slice(i + 1); if (l.startsWith('{')) { try { bench && bench.samples.push(JSON.parse(l)); } catch {} } } });
  const tick = setInterval(() => { if (!sender.isDestroyed() && bench) sender.send('bench:progress', { elapsed: Math.max(0, Math.round((Date.now() - bench.start) / 1000)), total: sec }); }, 1000);
  bench.pm = startPM({ session: 'FPSOptimizer', timed: sec, extra: ['--date_time', ...(del ? ['--delay', String(del)] : [])],
    onLine: (l) => lines.push(l),
    onElevate: () => { if (!sender.isDestroyed()) sender.send('bench:elevate'); },
    onEnd: (info) => {
      clearInterval(tick); const b = bench; stopBench(); bench = null;
      if (info.cancelled) { if (!sender.isDestroyed()) sender.send('bench:done', { ok: false, err: 'Замер отменён: без разрешения PresentMon не видит кадры игры. Чтобы Windows больше не спрашивала, нажми «Разрешить без вопросов».' }); return; }
      let res;
      try { res = analyzeBench(lines.join('\n'), b.samples, b.start); } catch (err) { res = { ok: false, err: 'Кадров игры не записалось. Игра была открыта во время замера? ' + (err.message || '') }; }
      if (!sender.isDestroyed()) sender.send('bench:done', res);
    } });
  return { ok: true, seconds: sec };
});
// разрешить PresentMon работать без запроса администратора: добавить пользователя в группу «Пользователи журналов производительности»
ipcMain.handle('pm:allow', async () => {
  const r = await psAdmin(`Add-LocalGroupMember -SID 'S-1-5-32-559' -Member ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -ErrorAction SilentlyContinue; 'ok'`);
  return r.ok ? { ok: true } : { ok: false, err: r.cancelled ? 'Нужно разрешение администратора' : 'Не получилось' };
});
ipcMain.handle('pm:status', async () => {
  const r = await ps(`[bool](([Security.Principal.WindowsIdentity]::GetCurrent()).Groups | Where-Object { $_.Value -eq 'S-1-5-32-559' })`);
  return { inGroup: /True/i.test(r.out) };
});
ipcMain.handle('bench:cancel', () => { stopBench(); return true; });
app.on('before-quit', stopBench);

const NOT_GAME = new Set(['dwm.exe', 'fps optimizer.exe', 'electron.exe', 'chrome.exe', 'msedge.exe', 'firefox.exe', 'brave.exe', 'opera.exe', 'browser.exe', 'discord.exe', 'steamwebhelper.exe', 'explorer.exe', 'telegram.exe', 'msedgewebview2.exe', 'obs64.exe', 'searchhost.exe', 'shellexperiencehost.exe', 'startmenuexperiencehost.exe', 'textinputhost.exe', 'nvidia overlay.exe', 'gamebar.exe', 'claude.exe',
  'steam.exe', 'epicgameslauncher.exe', 'riotclientux.exe', 'riotclientservices.exe', 'battle.net.exe', 'eadesktop.exe', 'upc.exe', 'galaxyclient.exe', 'wallpaper32.exe', 'wallpaper64.exe', 'lively.exe', 'spotify.exe', 'teams.exe', 'ms-teams.exe', 'msteams.exe', 'code.exe', 'slack.exe', 'whatsapp.exe', 'applicationframehost.exe', 'systemsettings.exe', 'lockapp.exe', 'vivaldi.exe', 'opera_gx.exe', 'zoom.exe', 'obs32.exe', 'streamlabs obs.exe', 'medal.exe', 'overwolf.exe', 'xboxpcapp.exe', 'gamebarftserver.exe', 'radeonsoftware.exe', 'nvidia app.exe', 'nvidia share.exe', 'nvcontainer.exe', 'textinputhost.exe', 'widgets.exe', 'phoneexperiencehost.exe', 'fps optimizer.exe']);
const NOT_CULPRIT = /^(idle|system idle process|presentmon.*|powershell|fps optimizer|dwm|audiodg|csrss)$/i;
function parseCsvLine(l) { const out = []; let cur = '', q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === ',' && !q) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; }
function parseDT(s) { const m = String(s).match(/(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)(?:\.(\d+))?/); if (!m) return NaN; const ms = m[7] ? +(m[7] + '000').slice(0, 3) : 0; return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], ms).getTime(); }
function analyzeBench(csvText, samples, startMs) {
  const lines = csvText.split(/\r?\n/).filter(Boolean); if (lines.length < 2) throw new Error('файл пустой');
  const h = parseCsvLine(lines[0]); const ix = (n) => h.indexOf(n);
  const cx = csvIndex(h); const iApp = cx.app, iPid = cx.pid, iMs = cx.ms, iSw = cx.swap, iDt = ix('CPUStartDateTime'), iT = ix('CPUStartTime');
  if (iApp < 0 || iMs < 0) throw new Error('неизвестный формат');
  const groups = new Map();
  for (let k = 1; k < lines.length; k++) {
    const c = parseCsvLine(lines[k]); const appName = c[iApp]; if (!appName || NOT_GAME.has(appName.toLowerCase())) continue;
    const ms = parseFloat(c[iMs]); if (!(ms > 0) || ms > 5000) continue;
    const key = appName + '|' + c[iPid] + '|' + (iSw >= 0 ? c[iSw] : ''); let g = groups.get(key); if (!g) groups.set(key, (g = { app: appName, pid: +c[iPid], ms: [], t: [] }));
    g.ms.push(ms); g.t.push(iDt >= 0 ? parseDT(c[iDt]) : iT >= 0 ? startMs + parseFloat(c[iT]) * 1000 : NaN);
  }
  const g = [...groups.values()].sort((a, b) => b.ms.length - a.ms.length)[0];
  if (!g || g.ms.length < 100) throw new Error('кадров игры почти нет');
  // если время не распознано, считаем его от начала замера
  if (g.t.some((x) => !Number.isFinite(x))) { let acc = startMs; g.t = g.ms.map((m) => (acc += m)); }
  const n = g.ms.length, sum = g.ms.reduce((a, b) => a + b, 0), dur = sum / 1000;
  const sorted = [...g.ms].sort((a, b) => b - a);
  const worst = (f) => { const k = Math.max(1, Math.round(n * f)); return 1000 / (sorted.slice(0, k).reduce((a, b) => a + b, 0) / k); };
  const med = [...g.ms].sort((a, b) => a - b)[Math.floor(n / 2)];
  const thr = Math.max(50, med * 3);
  const events = [];
  for (let k = 0; k < n; k++) {
    if (g.ms[k] < thr) continue;
    const last = events[events.length - 1];
    if (last && g.t[k] - last.t < 1000) { last.ms = Math.max(last.ms, g.ms[k]); last.count++; continue; }
    events.push({ t: g.t[k], ms: Math.round(g.ms[k]), count: 1, at: Math.round((g.t[k] - g.t[0]) / 1000) });
  }
  const gameBase = g.app.replace(/\.exe$/i, '').toLowerCase();
  const blame = {};
  for (const ev of events) {
    const near = samples.filter((s) => Math.abs(s.t - ev.t) <= 1600);
    const agg = {};
    for (const s of near) for (const p of [].concat(s.p || [])) {
      if (!p || !p.n || NOT_CULPRIT.test(p.n) || p.n.toLowerCase() === gameBase || p.id === g.pid) continue;
      const a = (agg[p.n] ||= { n: p.n, c: 0, io: 0 }); a.c = Math.max(a.c, +p.c || 0); a.io = Math.max(a.io, +p.io || 0);
    }
    ev.who = Object.values(agg).filter((a) => a.c >= 8 || a.io >= 5e6).sort((a, b) => (b.io / 5e6 + b.c / 10) - (a.io / 5e6 + a.c / 10)).slice(0, 2)
      .map((a) => ({ n: a.n, c: Math.round(a.c), mb: Math.round(a.io / 1048576) }));
    for (const w of ev.who) blame[w.n] = (blame[w.n] || 0) + 1;
  }
  // график: не больше 700 точек, в каждой самый долгий кадр, чтобы фризы не пропадали
  const step = Math.max(1, Math.ceil(n / 700)); const series = [];
  for (let k = 0; k < n; k += step) series.push(Math.round(Math.max(...g.ms.slice(k, k + step)) * 10) / 10);
  return { ok: true, app: g.app, frames: n, dur: Math.round(dur), avg: Math.round(n / dur), low1: Math.round(worst(0.01)), low01: Math.round(worst(0.001)), med: Math.round(med * 10) / 10, thr: Math.round(thr),
    freezes: events.length, perMin: Math.round(events.length / (dur / 60) * 10) / 10, events: events.slice(0, 40).map(({ t, ...x }) => x),
    blame: Object.entries(blame).sort((a, b) => b[1] - a[1]).slice(0, 5), series, samples: samples.length };
}
module.exports.analyzeBench = analyzeBench;

// =============== v1.3: лучший сервер Valve ===============
ipcMain.handle('net:sdr', async (e, appid) => {
  if (appid === 'valorant') {
    const out = []; let done = 0;
    for (let i = 0; i < VALORANT_SERVERS.length; i += 7) {
      const part = await Promise.all(VALORANT_SERVERS.slice(i, i + 7).map((p) => pingHost(p.ip, 6).then((r) => ({ ...p, ping: r.avg, loss: r.loss }))));
      out.push(...part); done += part.length;
      if (!e.sender.isDestroyed()) e.sender.send('net:sdrprogress', Math.round(done / VALORANT_SERVERS.length * 100));
    }
    return { ok: true, list: out.sort((a, b) => (a.ping == null) - (b.ping == null) || a.ping - b.ping) };
  }
  if (!/^\d+$/.test(String(appid))) return { ok: false, err: 'Неверная игра' };
  let cfg;
  try { const r = await net.fetch(`https://api.steampowered.com/ISteamApps/GetSDRConfig/v1/?appid=${appid}`, { headers: { 'User-Agent': 'FPS-Optimizer' } }); cfg = await r.json(); }
  catch (err) { return { ok: false, err: 'Нет связи со Steam' }; }
  const pops = Object.entries((cfg && cfg.pops) || {}).filter(([, p]) => p && Array.isArray(p.relays) && p.relays.length && p.relays[0].ipv4)
    .map(([id, p]) => ({ id, desc: String(p.desc || id), ip: String(p.relays[0].ipv4) })).filter((p) => /^\d+\.\d+\.\d+\.\d+$/.test(p.ip));
  if (!pops.length) return { ok: false, err: 'Steam не прислал список серверов' };
  const out = []; let done = 0;
  for (let i = 0; i < pops.length; i += 10) {
    const part = await Promise.all(pops.slice(i, i + 10).map((p) => pingHost(p.ip, 4).then((r) => ({ ...p, ping: r.avg, loss: r.loss }))));
    out.push(...part); done += part.length;
    if (!e.sender.isDestroyed()) e.sender.send('net:sdrprogress', Math.round(done / pops.length * 100));
  }
  return { ok: true, list: out.sort((a, b) => (a.ping == null) - (b.ping == null) || a.ping - b.ping) };
});

// =============== v1.6: скачки пинга под нагрузкой ===============
// Пинг в покое, потом во время загрузки и отдачи (тестовые файлы speed.cloudflare.com).
// Если пинг под нагрузкой сильно растёт, лаги в игре будут каждый раз, когда кто-то в сети что-то качает.
const NET_HOGS = { 'qbittorrent.exe': 'qBittorrent', 'utorrent.exe': 'uTorrent', 'bittorrent.exe': 'BitTorrent', 'transmission-qt.exe': 'Transmission', 'tixati.exe': 'Tixati', 'biglybt.exe': 'BiglyBT',
  'epicgameslauncher.exe': 'Epic Games', 'battle.net.exe': 'Battle.net', 'eadesktop.exe': 'EA App', 'upc.exe': 'Ubisoft Connect', 'galaxyclient.exe': 'GOG Galaxy',
  'onedrive.exe': 'OneDrive', 'googledrivefs.exe': 'Google Диск', 'dropbox.exe': 'Dropbox', 'yandexdisk2.exe': 'Яндекс Диск', 'obs64.exe': 'OBS (стрим или запись)', 'mediaget.exe': 'MediaGet' };
async function steamDownloading() {
  const { libs } = await steamDirs(); const since = Date.now() - 3 * 60000;
  for (const l of libs) {
    const d = path.join(l, 'steamapps', 'downloading'); let names = []; try { names = await fsp.readdir(d); } catch { continue; }
    for (const n of names) { try { if ((await fsp.stat(path.join(d, n))).mtimeMs > since) return true; } catch {} }
  }
  return false;
}
ipcMain.handle('net:env', async () => {
  if (process.platform !== 'win32') return { ok: false };
  const [r, run, steamDl] = await Promise.all([ps(`$a = @(Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' })
$s1 = @($a | Get-NetAdapterStatistics); Start-Sleep -Seconds 3; $s2 = @($a | Get-NetAdapterStatistics)
$rx = 0; $tx = 0; foreach ($x in $s2) { $o = $s1 | Where-Object { $_.Name -eq $x.Name }; if ($o) { $rx += $x.ReceivedBytes - $o.ReceivedBytes; $tx += $x.SentBytes - $o.SentBytes } }
$wifi = @($a | Where-Object { $_.PhysicalMediaType -match '802\\.11' -or $_.NdisPhysicalMedium -eq 9 }).Count -gt 0
$eth = @($a | Where-Object { $_.PhysicalMediaType -match '802\\.3' }).Count -gt 0
[pscustomobject]@{ rx = [double]$rx / 3; tx = [double]$tx / 3; wifi = $wifi; eth = $eth } | ConvertTo-Json -Compress`, 20000), runningExes(), steamDownloading()]);
  let env = {}; try { env = JSON.parse(r.out); } catch {}
  const hogs = Object.entries(NET_HOGS).filter(([exe]) => run.has(exe)).map(([, n]) => n);
  if (steamDl) hogs.unshift('Steam (идёт загрузка игры или обновления)');
  return { ok: true, rxMbit: Math.round((env.rx || 0) * 8 / 1e5) / 10, txMbit: Math.round((env.tx || 0) * 8 / 1e5) / 10, wifi: !!env.wifi, eth: !!env.eth, hogs };
});
// нагружаем канал несколькими потоками на sec секунд, возвращаем Мбит/с
async function loadLink(kind, sec) {
  const ac = new AbortController(); const end = Date.now() + sec * 1000; let bytes = 0;
  const timer = setTimeout(() => ac.abort(), sec * 1000 + 500);
  const chunk = Buffer.alloc(4 * 1024 * 1024, 7);
  const worker = async () => {
    while (Date.now() < end) {
      try {
        if (kind === 'down') {
          const r = await net.fetch('https://speed.cloudflare.com/__down?bytes=100000000', { signal: ac.signal, headers: { 'User-Agent': 'FPS-Optimizer' } });
          const rd = r.body.getReader(); for (;;) { const { done, value } = await rd.read(); if (done) break; bytes += value.length; if (Date.now() > end) { ac.abort(); break; } }
        } else {
          await net.fetch('https://speed.cloudflare.com/__up', { method: 'POST', body: chunk, signal: ac.signal, headers: { 'User-Agent': 'FPS-Optimizer', 'Content-Type': 'application/octet-stream' } });
          bytes += chunk.length;
        }
      } catch { if (Date.now() < end && !ac.signal.aborted) await new Promise((r) => setTimeout(r, 300)); else break; }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]); clearTimeout(timer);
  return Math.round(bytes * 8 / sec / 1e5) / 10;
}
let bloatBusy = false;
ipcMain.handle('net:bloat', async (e) => {
  if (bloatBusy) return { ok: false, err: 'Проверка уже идёт' }; bloatBusy = true;
  const step = (n) => { if (!e.sender.isDestroyed()) e.sender.send('net:bloatstep', n); };
  try {
    step(1); const idle = await pingHost('1.1.1.1', 10);
    if (!idle.recv) return { ok: false, err: 'Нет ответа от 1.1.1.1. Проверь подключение к интернету.' };
    step(2); const [down, dSpeed] = await Promise.all([pingHost('1.1.1.1', 12), loadLink('down', 12)]);
    step(3); const [up, uSpeed] = await Promise.all([pingHost('1.1.1.1', 12), loadLink('up', 12)]);
    return { ok: true, idle, down, up, dSpeed, uSpeed };
  } finally { bloatBusy = false; }
});

// ближайшие серверы игры Valve (или свой адрес): по ним и сравниваем маршруты
async function nearestHosts(appid, custom, step = () => {}) {
  const ip = String(custom || '').trim();
  if (ip) { if (!/^[\w.\-]+$/.test(ip)) return { ok: false, err: 'Неверный адрес' }; return { ok: true, hosts: [{ desc: 'Твой адрес', ip }] }; }
  if (appid === 'valorant') {
    step('Ищу ближайшие серверы Valorant…');
    const quick = await Promise.all(VALORANT_SERVERS.map((p) => pingHost(p.ip, 3).then((r) => ({ ...p, ping: r.avg }))));
    const hosts = quick.filter((p) => p.ping != null).sort((a, b) => a.ping - b.ping).slice(0, 3).map(({ desc, ip }) => ({ desc, ip }));
    return hosts.length ? { ok: true, hosts } : { ok: false, err: 'Серверы Valorant не отвечают. Возможно, роутер или антивирус режет пинг.' };
  }
  if (!/^\d+$/.test(String(appid))) return { ok: false, err: 'Неверная игра' };
  step('Получаю список серверов у Steam…');
  let cfg; try { const r = await net.fetch(`https://api.steampowered.com/ISteamApps/GetSDRConfig/v1/?appid=${appid}`, { headers: { 'User-Agent': 'FPS-Optimizer' } }); cfg = await r.json(); } catch { return { ok: false, err: 'Нет связи со Steam' }; }
  const pops = Object.entries((cfg && cfg.pops) || {}).filter(([, p]) => p && Array.isArray(p.relays) && p.relays.length && p.relays[0].ipv4)
    .map(([id, p]) => ({ desc: String(p.desc || id), ip: String(p.relays[0].ipv4) })).filter((p) => /^\d+\.\d+\.\d+\.\d+$/.test(p.ip));
  step('Ищу ближайшие серверы…');
  const quick = []; for (let i = 0; i < pops.length; i += 12) quick.push(...(await Promise.all(pops.slice(i, i + 12).map((p) => pingHost(p.ip, 3).then((r) => ({ ...p, ping: r.avg }))))));
  const hosts = quick.filter((p) => p.ping != null).sort((a, b) => a.ping - b.ping).slice(0, 3).map(({ desc, ip }) => ({ desc, ip }));
  return hosts.length ? { ok: true, hosts } : { ok: false, err: 'Серверы игры не отвечают на пинг' };
}

// =============== v1.6: сравнение VPN (Proton и любой другой) ===============
// У Proton VPN для Windows нет командной строки, поэтому серверы переключаешь сам в Proton,
// а программа видит, что VPN подключён, узнаёт страну выхода и меряет пинг до одних и тех же серверов игры.
const VPN_RE = /proton|wireguard|wintun|tap-windows|openvpn|cloudflare warp|windscribe|nordlynx|nordvpn|expressvpn|surfshark|mullvad|hotspot shield|outline|amnezia|v2ray|hiddify|\btun\b/i;
ipcMain.handle('vpn:state', async () => {
  if (process.platform !== 'win32') return { ok: false };
  const [r, run] = await Promise.all([ps(`Get-NetAdapter | Where-Object { $_.Status -eq 'Up' } | ForEach-Object { [pscustomobject]@{ name = $_.Name; desc = $_.InterfaceDescription; hw = [bool]$_.HardwareInterface } } | ConvertTo-Json -Compress`), runningExes()]);
  let ad = []; try { ad = [].concat(JSON.parse(r.out || '[]')).filter(Boolean); } catch {}
  const vpn = ad.filter((a) => !a.hw && VPN_RE.test(`${a.name} ${a.desc}`));
  const proton = [...run].some((n) => n.startsWith('protonvpn'));
  let loc = null, colo = null;
  try {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 5000);
    const txt = await (await net.fetch('https://www.cloudflare.com/cdn-cgi/trace', { signal: ac.signal, cache: 'no-store' })).text(); clearTimeout(t);
    loc = (txt.match(/^loc=(\w+)/m) || [])[1] || null; colo = (txt.match(/^colo=(\w+)/m) || [])[1] || null;
  } catch {}
  const isProton = vpn.some((a) => /proton/i.test(`${a.name} ${a.desc}`)) || (proton && vpn.length > 0);
  return { ok: true, on: vpn.length > 0, name: vpn.length ? (isProton ? 'Proton VPN' : vpn[0].desc || vpn[0].name) : null, protonRunning: proton, loc, colo };
});
ipcMain.handle('vpn:hosts', async (e, { appid, custom }) => nearestHosts(appid, custom, (t) => { if (!e.sender.isDestroyed()) e.sender.send('vpn:step', t); }));
let vpnBusy = false;
ipcMain.handle('vpn:measure', async (_e, hosts) => {
  if (vpnBusy) return { ok: false, err: 'Замер уже идёт' }; vpnBusy = true;
  try {
    const list = [].concat(hosts || []).slice(0, 3).filter((h) => h && /^[\w.\-]+$/.test(String(h.ip)));
    if (!list.length) return { ok: false, err: 'Нет серверов для замера' };
    const res = await Promise.all(list.map((h) => pingHost(String(h.ip), 15)));
    return { ok: true, res };
  } finally { vpnBusy = false; }
});

// =============== v1.6: Cloudflare WARP ===============
// Бесплатный VPN от Cloudflare. Иногда его маршрут до игрового сервера короче, чем у провайдера, иногда длиннее.
// Поэтому программа ничего не включает вслепую: сначала замер с WARP и без.
const WARP_CLI = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Cloudflare', 'Cloudflare WARP', 'warp-cli.exe');
function warpCmd(...args) {
  return new Promise((res) => execFile(WARP_CLI, args, { windowsHide: true, timeout: 20000 }, (err, out, errOut) => res(String(out || '') + String(errOut || ''))));
}
async function warpStatus() {
  if (process.platform !== 'win32' || !exists(WARP_CLI)) return { installed: false };
  const t = await warpCmd('status');
  if (/registration missing|register|terms of service|accept/i.test(t) && !/\bconnected\b/i.test(t)) return { installed: true, setup: true };
  const on = /\bConnected\b/.test(t) && !/Disconnected/.test(t);
  return { installed: true, on, connecting: /Connecting/i.test(t), raw: t.trim().slice(0, 200) };
}
async function warpSet(on) {
  await warpCmd(on ? 'connect' : 'disconnect');
  for (let i = 0; i < 20; i++) { const s = await warpStatus(); if (!s.connecting && s.on === on) return true; await new Promise((r) => setTimeout(r, 750)); }
  return false;
}
ipcMain.handle('warp:status', () => warpStatus());
ipcMain.handle('warp:set', async (_e, on) => { const s = await warpStatus(); if (!s.installed || s.setup) return { ok: false, ...s }; return { ok: await warpSet(!!on) }; });
let warpBusy = false;
ipcMain.handle('warp:test', async (e, { appid, custom }) => {
  const st = await warpStatus();
  if (!st.installed || st.setup) return { ok: false, ...st };
  if (warpBusy) return { ok: false, err: 'Проверка уже идёт' }; warpBusy = true;
  const step = (t) => { if (!e.sender.isDestroyed()) e.sender.send('warp:step', t); };
  const was = !!st.on;
  try {
    if (was) { step('Выключаю WARP для замера…'); await warpSet(false); }
    const nh = await nearestHosts(appid, custom, step);
    if (!nh.ok) return nh;
    const hosts = nh.hosts;
    const measure = () => Promise.all(hosts.map((h) => pingHost(h.ip, 15)));
    if (await warpStatus().then((s) => s.on)) await warpSet(false);
    step('Замер без WARP… 15 секунд'); const off = await measure();
    step('Включаю WARP…'); if (!(await warpSet(true))) return { ok: false, err: 'WARP не подключился. Открой Cloudflare WARP и проверь, что он работает.' };
    await new Promise((r) => setTimeout(r, 1500));
    step('Замер с WARP… 15 секунд'); const on = await measure();
    return { ok: true, list: hosts.map((h, i) => ({ desc: h.desc, ip: h.ip, off: off[i], on: on[i] })) };
  } finally {
    // возвращаем WARP в то состояние, в котором он был до проверки
    try { const s = await warpStatus(); if (s.installed && !s.setup && !!s.on !== was) await warpSet(was); } catch {}
    warpBusy = false;
  }
});

// =============== v1.3: карточка ПК ===============
const { nativeImage } = require('electron');
ipcMain.handle('card:save', async (_e, dataUrl) => {
  try {
    const img = nativeImage.createFromDataURL(String(dataUrl)); if (img.isEmpty()) return { ok: false, err: 'Пустая картинка' };
    clipboard.writeImage(img);
    const dir = path.join(app.getPath('pictures'), 'FPS Optimizer'); fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, `Мой ПК ${new Date().toISOString().slice(0, 10)}.png`); fs.writeFileSync(f, img.toPNG());
    return { ok: true, path: f };
  } catch (err) { return { ok: false, err: String(err.message || err) }; }
});

// =============== v1.3: скрытая автозагрузка ===============
const AUTORUN_SCRIPT = `
$out = New-Object System.Collections.ArrayList
function Add-E($src, $name, $cmd, $loc, $key, $extra) { [void]$out.Add([pscustomobject]@{ src = $src; name = [string]$name; cmd = [string]$cmd; loc = [string]$loc; key = [string]$key; extra = [string]$extra }) }
$keys = @(
  @('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', 'run', 'Реестр: HKCU Run', 'HKCU|Run'),
  @('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce', 'runonce', 'Реестр: HKCU RunOnce', ''),
  @('HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', 'run', 'Реестр: HKLM Run', 'HKLM|Run'),
  @('HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce', 'runonce', 'Реестр: HKLM RunOnce', ''),
  @('HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run', 'run', 'Реестр: HKLM Run (32-бит)', 'HKLM|Run32'),
  @('HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\RunOnce', 'runonce', 'Реестр: HKLM RunOnce (32-бит)', ''),
  @('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer\\Run', 'policy', 'Реестр: политика HKCU', ''),
  @('HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer\\Run', 'policy', 'Реестр: политика HKLM', '')
)
foreach ($k in $keys) { if (Test-Path $k[0]) { $it = Get-Item $k[0]; foreach ($n in $it.GetValueNames()) { if ($n -ne '') { Add-E $k[1] $n $it.GetValue($n) $k[2] $k[3] '' } } } }
$sh = New-Object -ComObject WScript.Shell
foreach ($f in @(@([Environment]::GetFolderPath('Startup'), 'HKCU'), @([Environment]::GetFolderPath('CommonStartup'), 'HKLM'))) {
  if ($f[0] -and (Test-Path $f[0])) { Get-ChildItem -LiteralPath $f[0] -File -Force | Where-Object { $_.Name -ne 'desktop.ini' } | ForEach-Object {
    $cmd = $_.FullName; if ($_.Extension -eq '.lnk') { $l = $sh.CreateShortcut($_.FullName); $cmd = ('"' + $l.TargetPath + '" ' + $l.Arguments).Trim() }
    Add-E 'folder' $_.Name $cmd ('Папка автозагрузки: ' + $f[0]) ($f[1] + '|StartupFolder') $_.FullName } }
}
Get-ScheduledTask | Where-Object { $_.TaskPath -notlike '\\Microsoft\\*' } | ForEach-Object {
  $t = $_; $a = @($t.Actions | Where-Object { $_.Execute }) | Select-Object -First 1
  if ($a) { $tr = (@($t.Triggers) | ForEach-Object { $_.CimClass.CimClassName -replace 'MSFT_Task','' -replace 'Trigger','' }) -join ', '
    Add-E 'task' $t.TaskName (('"' + $a.Execute + '" ' + $a.Arguments).Trim()) ('Планировщик: ' + $t.TaskPath + ' (' + $tr + ')') ($t.TaskPath + '|' + $t.TaskName) ([string]$t.State + '|' + [string]$t.Settings.Hidden) }
}
Get-CimInstance Win32_Service | Where-Object { $_.StartMode -eq 'Auto' -and $_.PathName -and $_.PathName -notmatch '(?i)\\\\windows\\\\' } | ForEach-Object { Add-E 'service' $_.DisplayName $_.PathName ('Служба: ' + $_.Name) $_.Name ([string]$_.State) }
$wl = Get-ItemProperty 'HKLM:\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon'
if ($wl.Shell -and $wl.Shell.Trim() -ne 'explorer.exe') { Add-E 'winlogon' 'Shell' $wl.Shell 'Winlogon: оболочка Windows' '' 'Обычно здесь только explorer.exe' }
if ($wl.Userinit -and ($wl.Userinit.Trim().TrimEnd(',') -notmatch '(?i)^c:\\\\windows\\\\system32\\\\userinit\\.exe$')) { Add-E 'winlogon' 'Userinit' $wl.Userinit 'Winlogon: вход в систему' '' 'Обычно здесь только userinit.exe' }
Get-ChildItem 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options' | ForEach-Object { $d = (Get-ItemProperty $_.PSPath).Debugger; if ($d) { Add-E 'ifeo' $_.PSChildName $d 'Подмена запуска программы (IFEO)' '' 'При запуске этой программы вместо неё стартует другая' } }
$ai = (Get-ItemProperty 'HKLM:\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Windows').AppInit_DLLs
if ($ai) { Add-E 'appinit' 'AppInit_DLLs' $ai 'Библиотеки, которые грузятся в каждую программу' '' '' }
foreach ($c in @('CommandLineEventConsumer', 'ActiveScriptEventConsumer')) { Get-CimInstance -Namespace root\\subscription -ClassName $c | ForEach-Object { Add-E 'wmi' $_.Name ([string]$_.CommandLineTemplate + [string]$_.ScriptText) 'WMI-подписка' '' '' } }
# отключено ли в Диспетчере задач
$appr = @{}
foreach ($h in 'HKCU','HKLM') { foreach ($s in 'Run','Run32','StartupFolder') { $p = $h + ':\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\' + $s
  if (Test-Path $p) { $it = Get-Item $p; foreach ($n in $it.GetValueNames()) { $v = $it.GetValue($n); if ($v -is [byte[]] -and $v.Length -gt 0) { $appr[$h + '|' + $s + '|' + $n] = $v[0] } } } } }
# файл, подпись, атрибуты
$sig = @{}
foreach ($e in $out) {
  $c = [Environment]::ExpandEnvironmentVariables($e.cmd).Trim(); $exe = ''
  if ($c -match '^"([^"]+)"') { $exe = $Matches[1] } elseif ($c -match '(?i)^(.+?\\.(exe|bat|cmd|vbs|js|ps1|dll|com|scr|lnk))(\\s|,|$)') { $exe = $Matches[1] } else { $exe = ($c -split ' ')[0] }
  if ($exe -and -not [IO.Path]::IsPathRooted($exe)) { $w = Get-Command $exe -ErrorAction SilentlyContinue | Select-Object -First 1; if ($w) { $exe = $w.Source } }
  $e | Add-Member exe $exe; $ex = $false; $st = ''; $who = ''; $hid = $false; $mt = ''
  if ($exe -and (Test-Path -LiteralPath $exe -PathType Leaf)) { $ex = $true; $fi = Get-Item -LiteralPath $exe -Force; $hid = [bool]($fi.Attributes -band [IO.FileAttributes]::Hidden); $mt = $fi.LastWriteTime.ToString('yyyy-MM-dd')
    if (-not $sig.ContainsKey($exe)) { $s = Get-AuthenticodeSignature -LiteralPath $exe; $cn = ''; if ($s.SignerCertificate) { $cn = ($s.SignerCertificate.Subject -split ',')[0] -replace '^CN=','' -replace '"','' }; $sig[$exe] = @([string]$s.Status, $cn) }
    $st = $sig[$exe][0]; $who = $sig[$exe][1] }
  $off = $null; if ($e.key -match '^(HKCU|HKLM)\\|(Run|Run32|StartupFolder)$') { $kk = $e.key + '|' + $e.name; if ($appr.ContainsKey($kk)) { $off = ($appr[$kk] % 2) -eq 1 } }
  $e | Add-Member exists $ex; $e | Add-Member sig $st; $e | Add-Member signer $who; $e | Add-Member hiddenFile $hid; $e | Add-Member mtime $mt; $e | Add-Member off $off
}
@($out) | ConvertTo-Json -Compress -Depth 3
`;
ipcMain.handle('as:scan', async () => {
  if (process.platform !== 'win32') return { ok: false, err: 'Только Windows' };
  const r = await ps(AUTORUN_SCRIPT, 120000);
  try { return { ok: true, list: [].concat(JSON.parse(r.out || '[]')).filter(Boolean) }; } catch (e) { return { ok: false, err: 'Не удалось прочитать автозагрузку' }; }
});
// запуск PowerShell с правами администратора (Windows спросит разрешение)
async function psAdmin(script, wait = true, timeout = 120000) {
  const f = psFile(script, '$ErrorActionPreference="Stop";\r\n');
  const r = await ps(`try { $p = Start-Process powershell.exe -ArgumentList ${psq(`-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${f}"`)} -Verb RunAs -WindowStyle Hidden -PassThru${wait ? ' -Wait' : ''} -ErrorAction Stop; 'EXIT ' + $p.ExitCode } catch { 'CANCEL' }`, wait ? timeout : 30000);
  if (wait) { try { fs.unlinkSync(f); } catch {} }
  return { ok: wait ? /^EXIT 0/.test(r.out) : /^EXIT/.test(r.out), cancelled: r.out.startsWith('CANCEL'), file: f };
}
// отключение так же, как в Диспетчере задач: запись в StartupApproved, всё обратимо
ipcMain.handle('as:toggle', async (_e, { src, key, name, enable }) => {
  if (src === 'run' || src === 'folder') {
    const m = String(key).match(/^(HKCU|HKLM)\|(Run|Run32|StartupFolder)$/); if (!m) return { ok: false, err: 'Эту запись так не отключить' };
    const bytes = enable ? '2,0,0,0,0,0,0,0,0,0,0,0' : '3,0,0,0,0,0,0,0,0,0,0,0';
    const sc = `$p = '${m[1]}:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\${m[2]}'; if (-not (Test-Path $p)) { New-Item -Path $p -Force | Out-Null }; Set-ItemProperty -Path $p -Name ${psq(name)} -Value ([byte[]](${bytes})) -Type Binary`;
    if (m[1] === 'HKCU') { const r = await ps(sc + "; 'ok'"); return { ok: r.out.includes('ok') }; }
    const r = await psAdmin(sc); return r.ok ? { ok: true } : { ok: false, err: r.cancelled ? 'Нужно разрешение администратора' : 'Не получилось' };
  }
  if (src === 'task') {
    const i = String(key).lastIndexOf('|'); const tp = key.slice(0, i), tn = key.slice(i + 1);
    const sc = `${enable ? 'Enable' : 'Disable'}-ScheduledTask -TaskPath ${psq(tp)} -TaskName ${psq(tn)} | Out-Null`;
    const r = await ps(`try { ${sc} -ErrorAction Stop; 'ok' } catch { 'no' }`);
    if (r.out.includes('ok')) return { ok: true };
    const a = await psAdmin(sc); return a.ok ? { ok: true } : { ok: false, err: a.cancelled ? 'Нужно разрешение администратора' : 'Не получилось' };
  }
  return { ok: false, err: 'Это можно только посмотреть' };
});
ipcMain.handle('as:hash', async (_e, file) => {
  const r = await ps(`(Get-FileHash -Algorithm SHA256 -LiteralPath ${psq(file)}).Hash`);
  return /^[0-9A-F]{64}$/i.test(r.out) ? { ok: true, sha: r.out.toLowerCase() } : { ok: false };
});


// =============== v1.4–1.5: оверлей FPS поверх игры ===============
// Отдельное прозрачное окно поверх всех окон. Ничего не встраивается в игру, поэтому античиты его не трогают.
// v1.5: окно следит за активной игрой: встаёт на её монитор, раз в секунду заново поднимается наверх,
// FPS считается для окна, которое сейчас на переднем плане, а не для того, у кого больше кадров в истории.
const { globalShortcut, screen, Tray, Menu } = require('electron');
const OV_W = 250, OV_H = 210;
const ov = { on: false, win: null, pm: null, cfg: { pos: 'tl', scale: 1, hotkey: 'Control+Shift+O', show: { fps: true, low: true, ft: true, graph: true, gpu: true, cpu: true, ram: true, vram: true, temp: true, why: true } },
  apps: new Map(), timer: null, hidden: false, mode: '', cur: null, size: null, display: null, warned: new Set(), raiseN: 0 };
let tray = null, quitting = false;
app.on('before-quit', () => { quitting = true; });
function ovBroadcast() { if (win && !win.isDestroyed()) win.webContents.send('ov:state', { on: ov.on, hidden: ov.hidden, mode: ov.mode, hotkey: ov.cfg.hotkey }); }

// ---------- активное окно (общее для оверлея и игрового режима) ----------
// Только чтение: какое окно сейчас на переднем плане и какого оно размера. В чужие процессы ничего не пишется.
const GW_SCRIPT = `
Add-Type -Namespace FpsOpt -Name Fg -MemberDefinition @'
[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint pid);
[DllImport("user32.dll")] public static extern bool GetWindowRect(System.IntPtr h, out RECT r);
[DllImport("user32.dll")] public static extern bool IsIconic(System.IntPtr h);
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
public struct RECT { public int L; public int T; public int R; public int B; }
'@
[void][FpsOpt.Fg]::SetProcessDPIAware()
$last = -1; $name = ''; $path = ''
while ($true) {
  $h = [FpsOpt.Fg]::GetForegroundWindow(); $id = [uint32]0
  [void][FpsOpt.Fg]::GetWindowThreadProcessId($h, [ref]$id)
  $r = New-Object FpsOpt.Fg+RECT; [void][FpsOpt.Fg]::GetWindowRect($h, [ref]$r)
  if ($id -ne $last) { $last = $id; $name = ''; $path = ''; $p = Get-Process -Id $id -ErrorAction SilentlyContinue; if ($p) { $name = [string]$p.ProcessName; try { $path = [string]$p.Path } catch {} } }
  $o = [pscustomobject]@{ pid = [int]$id; name = $name; path = $path; x = $r.L; y = $r.T; w = $r.R - $r.L; h = $r.B - $r.T; min = [FpsOpt.Fg]::IsIconic($h) }
  [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress)); [Console]::Out.Flush()
  Start-Sleep -Milliseconds 700
}`;
const gw = { proc: null, last: null };
function gwNeeded() { return ov.on || boost.on; }
function gwEnsure() {
  if (process.platform !== 'win32') return;
  if (!gwNeeded()) { if (gw.proc) { try { gw.proc.kill(); } catch {} gw.proc = null; } gw.last = null; return; }
  if (gw.proc) return;
  const p = psSpawn(GW_SCRIPT); gw.proc = p; let buf = '';
  p.stdout.on('data', (d) => {
    buf += d.toString(); let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!l.startsWith('{')) continue;
      let j; try { j = JSON.parse(l); } catch { continue; }
      j.full = gwIsFull(j); gw.last = j;
      try { ovOnForeground(j); } catch {}
      try { boostOnForeground(j); } catch {}
    }
  });
  p.on('exit', () => { if (gw.proc === p) { gw.proc = null; if (gwNeeded() && !quitting) setTimeout(gwEnsure, 3000); } });
}
// окно закрывает весь монитор (полный экран или «без рамки»)
function gwRect(j) {
  const r = { x: j.x, y: j.y, width: Math.max(1, j.w), height: Math.max(1, j.h) };
  try { return screen.screenToDipRect(null, r); } catch { return r; }
}
function gwIsFull(j) {
  if (!j || !j.pid || j.min || j.w < 200 || j.h < 200) return false;
  const r = gwRect(j); const d = screen.getDisplayMatching(r).bounds;
  return r.x <= d.x + 2 && r.y <= d.y + 2 && r.x + r.width >= d.x + d.width - 2 && r.y + r.height >= d.y + d.height - 2;
}
const exeOf = (n) => (String(n || '').toLowerCase().replace(/\.exe$/, '') + '.exe');

// ---------- окно оверлея ----------
function ovDisplay() {
  const j = gw.last;
  if (j && j.pid && !j.min && j.w > 0 && !NOT_GAME.has(exeOf(j.name)) && (j.full || (ov.cur && ov.cur.pid === j.pid))) {
    try { return screen.getDisplayMatching(gwRect(j)); } catch {}
  }
  return ov.display || screen.getPrimaryDisplay();
}
function ovPlace() {
  if (!ov.win || ov.win.isDestroyed()) return; const disp = ovDisplay(); ov.display = disp; const d = disp.bounds; const sc = ov.cfg.scale || 1;
  const w = Math.ceil((ov.size ? ov.size.w : OV_W) * sc) + 2, h = Math.ceil((ov.size ? ov.size.h : OV_H) * sc) + 2, m = 12;
  const x = /l$/.test(ov.cfg.pos) ? d.x + m : d.x + d.width - w - m, y = /^t/.test(ov.cfg.pos) ? d.y + m : d.y + d.height - h - m;
  const b = ov.win.getBounds(); if (b.x !== x || b.y !== y || b.width !== w || b.height !== h) ov.win.setBounds({ x, y, width: w, height: h });
}
// снова встать поверх всех окон: игры, которые сами делают себя «поверх всех», иначе перекрывают оверлей
function ovRaise() {
  if (!ov.win || ov.win.isDestroyed() || ov.hidden) return;
  try { ov.win.setAlwaysOnTop(false); ov.win.setAlwaysOnTop(true, 'screen-saver'); if (!ov.win.isVisible()) ov.win.showInactive(); } catch {}
}
function ovCreate() {
  ov.win = new BrowserWindow({ width: OV_W, height: OV_H, transparent: true, frame: false, resizable: false, movable: false, focusable: false, skipTaskbar: true, hasShadow: false, show: false, alwaysOnTop: true, backgroundColor: '#00000000',
    type: 'toolbar', thickFrame: false, webPreferences: { preload: path.join(__dirname, 'overlay-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false } });
  ov.win.setAlwaysOnTop(true, 'screen-saver'); ov.win.setIgnoreMouseEvents(true); ov.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  ov.win.loadFile(path.join(__dirname, 'overlay.html'));
  ov.win.webContents.once('did-finish-load', () => { if (!ov.win || ov.win.isDestroyed()) return; ov.win.webContents.send('ov:cfg', ov.cfg); if (!ov.hidden) { ov.win.showInactive(); ovRaise(); } });
  ovPlace(); monSub(ov.win.webContents, true);
}
ipcMain.on('ov:size', (e, s) => {
  if (!ov.win || ov.win.isDestroyed() || e.sender !== ov.win.webContents || !s) return;
  const w = Math.max(120, Math.min(600, Math.round(+s.w || 0))), h = Math.max(40, Math.min(600, Math.round(+s.h || 0)));
  if (!ov.size || ov.size.w !== w || ov.size.h !== h) { ov.size = { w, h }; ovPlace(); }
});
function ovOnForeground(j) {
  if (!ov.on || !ov.win || ov.win.isDestroyed()) return;
  const prev = ov.fgPid; ov.fgPid = j.pid;
  ovPlace();
  // при смене окна поднимаемся сразу, иначе раз в ~2 секунды
  if (prev !== j.pid || ++ov.raiseN % 3 === 0) ovRaise();
}

// ---------- кадры из PresentMon ----------
// Столбцы ищем по заголовку: у PresentMon 1.x и 2.x они разные (MsBetweenPresents / FrameTime).
function csvIndex(h) {
  const f = (...n) => { for (const x of n) { const i = h.indexOf(x); if (i >= 0) return i; } return -1; };
  return { app: f('Application'), pid: f('ProcessID'), swap: f('SwapChainAddress'), ms: f('MsBetweenPresents', 'FrameTime', 'msBetweenPresents'), sync: f('SyncInterval'), mode: f('PresentMode') };
}
function ovFrame(line) {
  if (line.startsWith('Application')) { ov.ix = csvIndex(parseCsvLine(line)); return; }
  const ix = ov.ix; if (!ix || ix.app < 0 || ix.ms < 0) return;
  const c = parseCsvLine(line); const name = c[ix.app]; if (!name || NOT_GAME.has(name.toLowerCase())) return;
  const ms = parseFloat(c[ix.ms]); if (!(ms > 0) || ms > 5000) return;
  const pid = ix.pid >= 0 ? +c[ix.pid] || 0 : 0; const now = Date.now();
  let a = ov.apps.get(pid); if (!a) ov.apps.set(pid, (a = { name, pid, sw: new Map(), seen: 0 }));
  const key = ix.swap >= 0 ? c[ix.swap] : '0';
  let s = a.sw.get(key); if (!s) a.sw.set(key, (s = { ms: [], at: [], seen: 0, sync: 0, mode: '' }));
  s.ms.push(ms); s.at.push(now); s.seen = now; a.seen = now;
  if (ix.sync >= 0) s.sync = +c[ix.sync] || 0; if (ix.mode >= 0) s.mode = c[ix.mode] || '';
  if (s.ms.length > 4000) { s.ms.splice(0, s.ms.length - 4000); s.at.splice(0, s.at.length - 4000); }
}
// сколько кадров цепочка показала за последнюю секунду (по времени прихода, а не по длине истории)
const recentN = (s, now) => { let n = 0; for (let k = s.at.length - 1; k >= 0 && now - s.at[k] <= 1500; k--) n++; return n; };
function ovMainSwap(a, now) { let best = null, bn = -1; for (const s of a.sw.values()) { if (now - s.seen > 2500) continue; const n = recentN(s, now); if (n > bn) { bn = n; best = s; } } return best; }
function ovPick(now) {
  for (const [pid, a] of ov.apps) { if (now - a.seen > 30000) ov.apps.delete(pid); }
  const live = (pid) => { const a = ov.apps.get(pid); return a && now - a.seen <= 2500 ? a : null; };
  // 1) окно на переднем плане рисует кадры — это и есть игра
  const fg = gw.last && gw.last.pid ? live(gw.last.pid) : null; if (fg) return fg;
  // 2) игра свёрнута или поверх открыт Discord — продолжаем показывать прежнюю игру
  if (ov.cur && live(ov.cur.pid)) return live(ov.cur.pid);
  // 3) иначе — тот, кто чаще всех рисует прямо сейчас
  let best = null, bn = 0;
  for (const a of ov.apps.values()) { if (now - a.seen > 2500) continue; const s = ovMainSwap(a, now); const n = s ? recentN(s, now) : 0; if (n > bn) { bn = n; best = a; } }
  return best;
}
function ovVerdict(o, s, m, hz) {
  if (s && /legacy/i.test(s.mode)) return 'Эксклюзивный полный экран';
  if (o.fps == null) return '';
  if (s && s.sync > 0 && hz && o.fps >= hz * 0.93 && o.fps <= hz * 1.04) return 'V-Sync держит FPS на ' + hz;
  if (m.gpu >= 94) return 'Упор в видеокарту';
  if (m.core >= 92 || m.cpu >= 88) return 'Упор в процессор';
  if (o.graphMs && o.graphMs.length > 60 && m.gpu != null && m.gpu < 80 && (m.core == null || m.core < 85)) {
    const arr = o.graphMs; const avg = arr.reduce((x, y) => x + y, 0) / arr.length; const dev = Math.sqrt(arr.reduce((x, y) => x + (y - avg) ** 2, 0) / arr.length);
    if (dev / avg < 0.06) return 'Стоит лимит FPS';
  }
  return '';
}
function ovStats() {
  const now = Date.now(); const a = ovPick(now);
  const m = monLast || {}; const totalMb = os.totalmem() / 1048576;
  const out = { mode: ov.mode, gpu: m.gpu, cpu: m.cpu, ram: m.avail != null ? Math.round((1 - m.avail / totalMb) * 100) : null, vram: m.vram != null ? Math.round(m.vram / 1073741824 * 10) / 10 : null, temp: m.temp, clk: m.clk };
  ov.cur = a ? { pid: a.pid, name: a.name } : null;
  const s = a ? ovMainSwap(a, now) : null;
  if (a && s && s.ms.length) {
    const ms = s.ms; let sum = 0, k = ms.length - 1, n1 = 0; while (k >= 0 && sum < 1000) { sum += ms[k--]; n1++; }
    let sum10 = 0, j = ms.length - 1; const last10 = []; while (j >= 0 && sum10 < 10000) { sum10 += ms[j]; last10.push(ms[j--]); }
    last10.sort((x, y) => y - x); const w = last10.slice(0, Math.max(1, Math.round(last10.length * 0.01)));
    Object.assign(out, { game: a.name.replace(/\.exe$/i, ''), fps: Math.round(n1 / sum * 1000), ft: Math.round(sum / n1 * 10) / 10, low: Math.round(1000 / (w.reduce((x, y) => x + y, 0) / w.length)), graph: ms.slice(-150).map((x) => Math.round(x * 10) / 10) });
    const hz = ov.display && ov.display.displayFrequency ? Math.round(ov.display.displayFrequency) : 0;
    out.why = ovVerdict({ fps: out.fps, graphMs: ms.slice(-120) }, s, m, hz);
    // эксклюзивный полный экран: Windows не даёт рисовать поверх, говорим об этом один раз на игру
    if (/legacy/i.test(s.mode) && !ov.warned.has(a.name) && win && !win.isDestroyed()) {
      ov.warned.add(a.name);
      win.webContents.send('ov:exclusive', { game: out.game });
    }
  }
  return out;
}
async function ovStart(cfg) {
  if (process.platform !== 'win32') return { ok: false, err: 'Оверлей работает только в Windows' };
  if (cfg) ov.cfg = { ...ov.cfg, ...cfg, show: { ...ov.cfg.show, ...(cfg.show || {}) } };
  if (ov.on) { ovApplyCfg(); return { ok: true }; }
  const sender = win && win.webContents;
  if (!(ofs.existsSync(pmPath()) && await pmSignatureOk(pmPath()))) return { ok: false, err: 'need-pm' };
  ov.on = true; ov.hidden = false; ov.apps.clear(); ov.ix = null; ov.mode = 'user'; ov.cur = null; ov.warned.clear();
  ovCreate(); ovHotkey(); ensureTray(); gwEnsure();
  ov.pm = startPM({ session: 'FPSOptimizerLive', onLine: ovFrame, onElevate: () => { ov.mode = 'admin'; ovBroadcast(); },
    onEnd: (info) => { if (info.cancelled && sender && !sender.isDestroyed()) sender.send('ov:error', 'Без разрешения Windows оверлей показывает только нагрузку, без FPS. Нажми «Разрешить без вопросов», чтобы FPS работал всегда.'); if (ov.on) ov.mode = 'nofps'; ovBroadcast(); } });
  ov.timer = setInterval(() => { if (ov.win && !ov.win.isDestroyed()) ov.win.webContents.send('ov:data', ovStats()); }, 500);
  ovBroadcast(); return { ok: true };
}
function ovStop() {
  if (!ov.on) return; ov.on = false; clearInterval(ov.timer); if (ov.pm) ov.pm.stop(); ov.pm = null;
  if (ov.win && !ov.win.isDestroyed()) { monSub(ov.win.webContents, false); ov.win.destroy(); } ov.win = null; ov.size = null;
  try { globalShortcut.unregisterAll(); } catch {} gwEnsure(); ovBroadcast(); updateTray();
}
function ovToggleVisible() { if (!ov.on || !ov.win) return; ov.hidden = !ov.hidden; if (ov.hidden) ov.win.hide(); else { ov.win.showInactive(); ovRaise(); } ovBroadcast(); updateTray(); }
function ovHotkey() { try { globalShortcut.unregisterAll(); globalShortcut.register(ov.cfg.hotkey, ovToggleVisible); } catch {} }
function ovApplyCfg() { ovPlace(); if (ov.win) ov.win.webContents.send('ov:cfg', ov.cfg); ovHotkey(); }
app.whenReady().then(() => { for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, () => { ov.display = null; ovPlace(); }); });
function ensureTray() {
  if (tray) return updateTray();
  try { tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'icon.png')).resize({ width: 16, height: 16 })); tray.setToolTip('FPS Optimizer'); tray.on('click', () => { if (win) { win.show(); win.focus(); } }); updateTray(); } catch {}
}
function updateTray() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Открыть FPS Optimizer', click: () => { if (win) { win.show(); win.focus(); } } },
    { label: ov.on ? (ov.hidden ? 'Показать оверлей' : 'Спрятать оверлей') : 'Включить оверлей', click: () => (ov.on ? ovToggleVisible() : ovStart()) },
    ...(ov.on ? [{ label: 'Выключить оверлей', click: ovStop }] : []),
    { label: boost.on ? 'Игровой режим: включён' : 'Игровой режим: выключен', click: () => boostSet(!boost.on) },
    { type: 'separator' }, { label: 'Выход', click: () => { quitting = true; app.quit(); } },
  ]));
}
// пока работает оверлей или игровой режим, крестик прячет окно в трей, а не закрывает программу
app.on('browser-window-created', (_e, w) => { w.on('close', (ev) => { if (w === win && (ov.on || boost.on) && !quitting) { ev.preventDefault(); w.hide(); if (tray) tray.displayBalloon && tray.displayBalloon({ title: 'FPS Optimizer', content: 'Программа свернулась в трей и продолжает работать.' }); } }); });
app.on('will-quit', () => { try { globalShortcut.unregisterAll(); } catch {} });
ipcMain.handle('ov:start', (_e, cfg) => ovStart(cfg));
ipcMain.handle('ov:stop', () => { ovStop(); return true; });
ipcMain.handle('ov:config', (_e, cfg) => { ov.cfg = { ...ov.cfg, ...cfg, show: { ...ov.cfg.show, ...(cfg.show || {}) } }; if (ov.on) ovApplyCfg(); return true; });
ipcMain.handle('ov:state', () => ({ on: ov.on, hidden: ov.hidden, mode: ov.mode, hotkey: ov.cfg.hotkey }));
module.exports.ovStats = ovStats; module.exports.ovFrame = ovFrame; module.exports.ov = ov; module.exports.gw = gw; module.exports.csvIndex = csvIndex;

// =============== v1.5: игровой режим ===============
// Работает, пока игра запущена, и всё возвращает, когда она закрылась:
//  • процесс игры получает высокий приоритет — Windows отдаёт ей процессор первой;
//  • браузеры, лаунчеры, Discord и прочий фон — приоритет ниже обычного (они не закрываются);
//  • схема питания «Высокая производительность» (если сейчас сбалансированная);
//  • на ПК с двумя видеокартами .exe игры навсегда закрепляется за мощной видеокартой (со следующего запуска).
const BG_NAMES = ['chrome', 'msedge', 'firefox', 'opera', 'opera_gx', 'brave', 'browser', 'vivaldi', 'yandex', 'discord', 'steamwebhelper', 'epicgameslauncher', 'epicwebhelper', 'onedrive', 'teams', 'ms-teams', 'msteams', 'spotify', 'telegram', 'whatsapp', 'slack', 'battle.net', 'eadesktop', 'eabackgroundservice', 'origin', 'upc', 'ubisoftconnect', 'galaxyclient', 'riotclientux', 'riotclientservices', 'wallpaper32', 'wallpaper64', 'lively', 'overwolf', 'medal', 'code', 'skype', 'zoom', 'viber', 'dropbox', 'googledrivefs', 'yandexdisk2', 'icloudservices', 'adobe desktop service', 'creative cloud', 'phonexperiencehost', 'widgets', 'searchapp', 'qbittorrent', 'utorrent', 'bittorrent'];
const LAUNCHERS = new Set(['steam', 'steamwebhelper', 'epicgameslauncher', 'riotclientservices', 'riotclientux', 'battle.net', 'eadesktop', 'upc', 'ubisoftconnect', 'galaxyclient', 'robloxplayerinstaller', 'minecraftlauncher', 'xboxpcapp', 'gamebar']);
const boost = { on: false, active: null, last: null, busy: false, dirs: [], cand: null, opts: { prio: true, bg: true, power: true, gpu: true } };
const boostFile = () => path.join(app.getPath('userData'), 'boost.json');
function boostSave() { try { fs.writeFileSync(boostFile(), JSON.stringify({ on: boost.on, opts: boost.opts, pending: boost.active ? { low: boost.active.low, prevPlan: boost.active.prevPlan } : null })); } catch {} }
function boostSend() { if (win && !win.isDestroyed()) win.webContents.send('boost:state', boostState()); updateTray(); }
function boostState() { const a = boost.active; return { on: boost.on, opts: boost.opts, active: a ? { name: a.name, prio: a.prio, low: a.low.length, plan: a.planName, gpu: a.gpu, since: a.t0 } : null, last: boost.last }; }
function inGameDir(p) { if (!p) return false; const lp = p.toLowerCase(); return boost.dirs.some((d) => d && lp.startsWith(d.toLowerCase().replace(/[\\/]+$/, '') + '\\')) || /\\steamapps\\common\\/i.test(p); }
// игра = не системная программа, и либо из папки игр, либо на весь экран и рисует кадры
function isGame(j) {
  if (!j || !j.pid || !j.name) return false; const n = j.name.toLowerCase();
  if (NOT_GAME.has(exeOf(n)) || LAUNCHERS.has(n) || BG_NAMES.includes(n) || /^(fps optimizer|electron|presentmon.*|powershell|pwsh|cmd|windowsterminal|conhost|taskmgr|mmc|notepad|explorer)$/i.test(n)) return false;
  if (/launcher|crash|unins|setup|install|updater|patcher|reporter|webhelper/i.test(n)) return false;
  if (j.path && /^[a-z]:\\windows\\/i.test(j.path)) return false;
  if (inGameDir(j.path)) return true;
  if (!j.full) return false;
  // полный экран без папки игр: если оверлей включён, требуем, чтобы окно рисовало кадры
  if (ov.on && ov.apps.size) { const a = ov.apps.get(j.pid); return !!(a && Date.now() - a.seen < 3000); }
  return true;
}
const PLAN_HIGH = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c';
function boostOnForeground(j) {
  if (!boost.on || boost.busy) return;
  if (boost.active && boost.active.pids.includes(j.pid)) return; // окончание игры отслеживает boostWatch
  if (!isGame(j)) { boost.cand = null; return; }
  // игра должна продержаться на переднем плане ~2 секунды: не реагируем на мелькнувшие окна
  if (!boost.cand || boost.cand.pid !== j.pid) { boost.cand = { pid: j.pid, t: Date.now() }; return; }
  if (Date.now() - boost.cand.t < 1800) return;
  if (boost.active) boostAddGame(j); else boostActivate(j);
}
async function boostActivate(j) {
  boost.busy = true; const o = boost.opts;
  const names = BG_NAMES.map((n) => psq(n)).join(',');
  const sc = `$out = [ordered]@{ prio = ''; low = @(); prevPlan = ''; plan = ''; planName = ''; gpu = $false }
${o.prio ? `try { $g = Get-Process -Id ${+j.pid} -ErrorAction Stop; if ($g.PriorityClass -eq 'Normal' -or $g.PriorityClass -eq 'AboveNormal') { $g.PriorityClass = 'High' }; $out.prio = [string]$g.PriorityClass } catch { $out.prio = 'нет доступа' }` : ''}
${o.bg ? `$low = @(); Get-Process -Name @(${names}) -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne ${+j.pid} } | ForEach-Object { try { if ($_.PriorityClass -eq 'Normal') { $_.PriorityClass = 'BelowNormal'; $low += $_.Id } } catch {} }; $out.low = @($low)` : ''}
${o.power ? `$cur = [regex]::Match(((powercfg /getactivescheme) -join ' '), '[0-9a-fA-F-]{36}').Value; $out.prevPlan = $cur
if ($cur -and $cur -notin @('${PLAN_HIGH}', 'e9a42b02-d5df-448d-aa00-03f14749eb61')) {
  $list = (powercfg /list) -join ' '; $ult = [regex]::Matches($list, '([0-9a-fA-F-]{36})\\s+\\(([^)]*(Ultimate|Максимальная)[^)]*)\\)') | Select-Object -First 1
  if ($ult) { $to = $ult.Groups[1].Value } else { $to = '${PLAN_HIGH}' }
  powercfg /setactive $to 2>$null; if ($LASTEXITCODE -ne 0 -and $to -eq '${PLAN_HIGH}') { powercfg -duplicatescheme ${PLAN_HIGH} | Out-Null; powercfg /setactive ${PLAN_HIGH} }
  $out.plan = [regex]::Match(((powercfg /getactivescheme) -join ' '), '[0-9a-fA-F-]{36}').Value; $out.planName = ((powercfg /getactivescheme) -join ' ') -replace '^.*\\(|\\).*$',''
} else { $out.prevPlan = '' }` : ''}
${o.gpu && j.path ? `if (@(Get-CimInstance Win32_VideoController | Where-Object { $_.Name -notmatch 'Remote|Basic|Virtual|Parsec|Meta' }).Count -gt 1) {
  $k = 'HKCU:\\Software\\Microsoft\\DirectX\\UserGpuPreferences'; if (-not (Test-Path $k)) { New-Item -Path $k -Force | Out-Null }
  if (-not (Get-ItemProperty -Path $k -Name ${psq(j.path)} -ErrorAction SilentlyContinue)) { Set-ItemProperty -Path $k -Name ${psq(j.path)} -Value 'GpuPreference=2;' -Type String; $out.gpu = $true } }` : ''}
[pscustomobject]$out | ConvertTo-Json -Compress`;
  const r = await ps(sc, 40000); let res = {}; try { res = JSON.parse(r.out); } catch {}
  boost.active = { pid: j.pid, pids: [j.pid], name: j.name, t0: Date.now(), prio: res.prio || '', low: [].concat(res.low || []).map(Number).filter(Boolean), prevPlan: /^[0-9a-f-]{36}$/i.test(res.prevPlan || '') && res.plan ? res.prevPlan : '', planName: res.plan ? res.planName : '', gpu: !!res.gpu };
  boost.busy = false; boost.cand = null; boostSave(); boostSend();
  clearInterval(boost.watch); boost.watch = setInterval(boostWatch, 2000);
}
// игра запустилась из лаунчера, который остался открытым: даём приоритет и ей
async function boostAddGame(j) {
  const a = boost.active; boost.busy = true; boost.cand = null;
  if (boost.opts.prio) await ps(`try { $g = Get-Process -Id ${+j.pid} -ErrorAction Stop; if ($g.PriorityClass -eq 'Normal' -or $g.PriorityClass -eq 'AboveNormal') { $g.PriorityClass = 'High' } } catch {}`);
  if (boost.active === a) { a.pids.push(j.pid); a.name = j.name; }
  boost.busy = false; boostSend();
}
function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }
function boostWatch() { if (boost.active && !boost.busy && !boost.active.pids.some(alive)) boostRestore(); }
function restoreScript(a) {
  return `${a.low && a.low.length ? `Get-Process -Id @(${a.low.join(',')}) -ErrorAction SilentlyContinue | ForEach-Object { try { if ($_.PriorityClass -eq 'BelowNormal') { $_.PriorityClass = 'Normal' } } catch {} }` : ''}
${a.prevPlan && /^[0-9a-f-]{36}$/i.test(a.prevPlan) ? `powercfg /setactive ${a.prevPlan}` : ''}
'ok'`;
}
async function boostRestore() {
  const a = boost.active; if (!a) return; clearInterval(boost.watch); boost.active = null; boost.busy = true;
  await ps(restoreScript(a), 30000);
  boost.busy = false; boost.last = { name: a.name, min: Math.round((Date.now() - a.t0) / 60000), prio: a.prio, low: a.low.length, plan: a.planName, gpu: a.gpu };
  boostSave(); boostSend();
}
function boostSet(on, opts) {
  if (opts) boost.opts = { ...boost.opts, ...opts };
  boost.on = !!on && process.platform === 'win32';
  if (!boost.on && boost.active) boostRestore();
  if (boost.on) ensureTray();
  gwEnsure(); boostSave(); boostSend();
}
// при выходе из программы — вернуть всё синхронно
app.on('will-quit', () => {
  const a = boost.active; if (!a || process.platform !== 'win32') return; boost.active = null;
  try { const f = psFile(restoreScript(a)); require('child_process').execFileSync('powershell.exe', PS_ARGS(f), { windowsHide: true, timeout: 8000 }); try { fs.unlinkSync(f); } catch {} } catch {}
  boostSave();
});
// программа упала во время игры: при следующем запуске вернуть то, что осталось
app.whenReady().then(async () => {
  let s = null; try { s = JSON.parse(fs.readFileSync(boostFile(), 'utf8')); } catch {}
  if (!s) return; if (s.opts) boost.opts = { ...boost.opts, ...s.opts };
  if (s.pending && process.platform === 'win32') { await ps(restoreScript({ low: [].concat(s.pending.low || []).map(Number).filter(Boolean), prevPlan: s.pending.prevPlan })); }
  if (s.on) boostSet(true); else boostSave();
});
ipcMain.handle('boost:set', (_e, { on, opts } = {}) => { boostSet(on, opts); return boostState(); });
ipcMain.handle('boost:state', () => boostState());
ipcMain.handle('boost:dirs', (_e, dirs) => { boost.dirs = [].concat(dirs || []).filter((d) => typeof d === 'string' && d.length > 3).slice(0, 500); return true; });
module.exports.isGame = isGame; module.exports.boost = boost; module.exports.boostOnForeground = boostOnForeground;

// =============== v1.5: Windows для игр — реальные переключатели ===============
// Всё в HKCU (без прав администратора) и всё обратимо.
//  • видеокарта для игр: на ноутбуках игры часто запускаются на встроенной видеокарте — это минус 50–80% FPS;
//  • оптимизация оконных игр (Windows 11): DX10/11-игры в окне без рамки получают тот же быстрый вывод кадров, что и полноэкранные;
//  • оптимизация полноэкранного режима: если её выключил другой «оптимизатор», оверлеи и Alt+Tab работают хуже.
const DXK = 'HKCU:\\Software\\Microsoft\\DirectX\\UserGpuPreferences';
ipcMain.handle('tw2:status', async () => {
  const r = await ps(`$k = Get-ItemProperty '${DXK}' -ErrorAction SilentlyContinue; $glob = [string]$k.DirectXUserGlobalSettings
$prefs = @(); if ($k) { $k.PSObject.Properties | Where-Object { $_.Name -match '^[A-Za-z]:\\\\' } | ForEach-Object { $prefs += [pscustomobject]@{ p = $_.Name; v = [string]$_.Value } } }
$gc = Get-ItemProperty 'HKCU:\\System\\GameConfigStore' -ErrorAction SilentlyContinue
$gpus = @(Get-CimInstance Win32_VideoController | Where-Object { $_.Name -notmatch 'Remote|Basic|Virtual|Parsec|Meta' } | ForEach-Object { [string]$_.Name })
$build = [int](Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion').CurrentBuildNumber
[pscustomobject]@{ glob = $glob; prefs = @($prefs); fse = $gc.GameDVR_FSEBehaviorMode; honor = $gc.GameDVR_HonorUserFSEBehaviorMode; dvr = $gc.GameDVR_Enabled; gpus = @($gpus); build = $build } | ConvertTo-Json -Compress -Depth 4`);
  try { const j = JSON.parse(r.out); j.prefs = [].concat(j.prefs || []); j.gpus = [].concat(j.gpus || []); j.windowed = /SwapEffectUpgradeEnable=1/.test(j.glob || ''); return { ok: true, ...j }; } catch { return { ok: false }; }
});
ipcMain.handle('tw2:windowed', async (_e, on) => {
  const r = await ps(`if (-not (Test-Path '${DXK}')) { New-Item -Path '${DXK}' -Force | Out-Null }
$v = [string](Get-ItemProperty '${DXK}' -ErrorAction SilentlyContinue).DirectXUserGlobalSettings
$parts = @($v -split ';' | Where-Object { $_ -and $_ -notmatch '^SwapEffectUpgradeEnable=' }); $parts += 'SwapEffectUpgradeEnable=${on ? 1 : 0}'
Set-ItemProperty -Path '${DXK}' -Name DirectXUserGlobalSettings -Value (($parts -join ';') + ';') -Type String; 'ok'`);
  return { ok: r.out.includes('ok') };
});
ipcMain.handle('tw2:fso', async () => {
  const r = await ps(`$k = 'HKCU:\\System\\GameConfigStore'; Remove-ItemProperty -Path $k -Name GameDVR_FSEBehaviorMode -ErrorAction SilentlyContinue; Remove-ItemProperty -Path $k -Name GameDVR_HonorUserFSEBehaviorMode -ErrorAction SilentlyContinue; Remove-ItemProperty -Path $k -Name GameDVR_FSEBehavior -ErrorAction SilentlyContinue; 'ok'`);
  return { ok: r.out.includes('ok') };
});
// .exe игр в папках: крупные исполняемые файлы, без установщиков и отчётов об ошибках
const SKIP_EXE = /unins|setup|install|redist|vc_?redist|dxsetup|crash|report|helper|easyanticheat|battleye|beservice|ue4prereq|dotnet|vcredist|uploader|updater|launcherpatcher|cefprocess|webhelper|unitycrashhandler|zfgamebrowser/i;
function findExes(dir, depth = 0, out = []) {
  if (depth > 4 || out.length > 40) return out; let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!/^(_commonredist|redist|directx|support|__installer|prereq|crashreport|engine\\extras|logs|saves?)$/i.test(e.name)) findExes(p, depth + 1, out); }
    else if (/\.exe$/i.test(e.name) && !SKIP_EXE.test(e.name)) { try { if (fs.statSync(p).size > 4 * 1048576) out.push(p); } catch {} }
  }
  return out;
}
ipcMain.handle('tw2:gpuGames', async (_e, dirs) => {
  const exes = [...new Set([].concat(dirs || []).filter((d) => typeof d === 'string' && fs.existsSync(d)).flatMap((d) => findExes(d).slice(0, 6)))].slice(0, 300);
  if (!exes.length) return { ok: true, n: 0 };
  const lines = exes.map((p) => `if (-not (Get-ItemProperty -Path $k -Name ${psq(p)} -ErrorAction SilentlyContinue)) { Set-ItemProperty -Path $k -Name ${psq(p)} -Value 'GpuPreference=2;' -Type String; $n++ }`).join('\n');
  const r = await ps(`$k = '${DXK}'; if (-not (Test-Path $k)) { New-Item -Path $k -Force | Out-Null }; $n = 0\n${lines}\n'ok ' + $n`, 60000);
  const m = r.out.match(/ok (\d+)/); return m ? { ok: true, n: +m[1], total: exes.length } : { ok: false };
});
ipcMain.handle('tw2:gpuReset', async () => {
  // убираем только наши записи («мощная видеокарта»), выбор, сделанный в Параметрах вручную на другое, не трогаем
  const r = await ps(`$k = '${DXK}'; $n = 0; $it = Get-ItemProperty $k -ErrorAction SilentlyContinue; if ($it) { $it.PSObject.Properties | Where-Object { $_.Name -match '^[A-Za-z]:\\\\' -and [string]$_.Value -eq 'GpuPreference=2;' } | ForEach-Object { Remove-ItemProperty -Path $k -Name $_.Name; $n++ } }; 'ok ' + $n`);
  const m = r.out.match(/ok (\d+)/); return m ? { ok: true, n: +m[1] } : { ok: false };
});
