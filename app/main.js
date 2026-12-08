// FPS Optimizer — главный процесс
const { app, BrowserWindow, ipcMain, shell, clipboard, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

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
function ps(script, timeout = 30000) {
  return new Promise((resolve) => {
    const full = '[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ErrorActionPreference="SilentlyContinue";' + script;
    const enc = Buffer.from(full, 'utf16le').toString('base64');
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc],
      { windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => resolve({ ok: !err, out: (stdout || '').toString().trim(), err: err ? String(err.message || err) : null }));
  });
}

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
  const r = await ps(`New-Item -Path 'HKCU:\\Software\\Microsoft\\GameBar' -Force | Out-Null; Set-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\GameBar' -Name AutoGameModeEnabled -Value ${on ? 1 : 0} -Type DWord; 'ok'`);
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
const { spawn } = require('child_process');
const os = require('os');

// ---------- монитор нагрузки (CIM-классы не зависят от языка Windows) ----------
let mon = null;
const MON_SCRIPT = `
while ($true) {
  $g = Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine | Where-Object { $_.Name -like '*engtype_3D*' }
  $gpu = ($g | Measure-Object -Property UtilizationPercentage -Sum).Sum
  $p = Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor
  $tot = ($p | Where-Object Name -eq '_Total').PercentProcessorTime
  $core = ($p | Where-Object Name -ne '_Total' | Measure-Object -Property PercentProcessorTime -Maximum).Maximum
  $mem = (Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory).AvailableMBytes
  $vr = (Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory | Measure-Object -Property DedicatedUsage -Maximum).Maximum
  $o = [pscustomobject]@{ gpu = [math]::Min(100, [double]$gpu); cpu = [double]$tot; core = [double]$core; avail = [double]$mem; vram = [double]$vr }
  [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress)); [Console]::Out.Flush()
  Start-Sleep -Milliseconds 600
}`;
ipcMain.handle('mon:start', (e) => {
  if (process.platform !== 'win32') return { ok: false, err: 'Только Windows' };
  if (mon) return { ok: true };
  const enc = Buffer.from('[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ErrorActionPreference="SilentlyContinue";' + MON_SCRIPT, 'utf16le').toString('base64');
  mon = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], { windowsHide: true });
  let buf = '';
  const sender = e.sender;
  mon.stdout.on('data', (d) => {
    buf += d.toString(); let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('{')) continue;
      try { if (!sender.isDestroyed()) sender.send('mon:data', JSON.parse(line)); } catch {}
    }
  });
  mon.on('exit', () => { mon = null; try { if (!sender.isDestroyed()) sender.send('mon:stopped'); } catch {} });
  return { ok: true };
});
ipcMain.handle('mon:stop', () => { if (mon) { try { mon.kill(); } catch {} mon = null; } return true; });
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

// ---------- очистка ----------
function dirSize(d, depth = 0) {
  let s = 0; if (depth > 12) return 0;
  let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return 0; }
  for (const e of ents) {
    const p = path.join(d, e.name);
    try { if (e.isDirectory()) s += dirSize(p, depth + 1); else s += fs.statSync(p).size; } catch {}
  }
  return s;
}
function cleanTargets() {
  const L = process.env.LOCALAPPDATA || '', T = os.tmpdir();
  return [
    { id: 'temp', name: 'Временные файлы Windows (%TEMP%)', dirs: [T], safe: true, why: 'Мусор от установщиков и программ. Удалять безопасно.' },
    { id: 'dx', name: 'Кэш шейдеров DirectX', dirs: [path.join(L, 'D3DSCache')], safe: false, why: 'Удаляй только если после обновления драйвера стало больше фризов. Первые запуски игр после очистки будут подлагивать.' },
    { id: 'nv', name: 'Кэш шейдеров NVIDIA', dirs: [path.join(L, 'NVIDIA', 'DXCache'), path.join(L, 'NVIDIA', 'GLCache'), path.join(L, '..', 'LocalLow', 'NVIDIA', 'PerDriverVersion', 'DXCache')], safe: false, why: 'То же самое: помогает, если кэш «сломался». Потом игры заново его соберут.' },
    { id: 'amd', name: 'Кэш шейдеров AMD', dirs: [path.join(L, 'AMD', 'DxCache'), path.join(L, 'AMD', 'DxcCache'), path.join(L, 'AMD', 'VkCache'), path.join(L, 'AMD', 'GLCache')], safe: false, why: 'То же самое для видеокарт AMD.' },
    { id: 'crash', name: 'Отчёты об ошибках и дампы', dirs: [path.join(L, 'CrashDumps'), path.join(L, 'Microsoft', 'Windows', 'WER', 'ReportArchive')], safe: true, why: 'Старые отчёты о вылетах. Удалять безопасно.' },
  ];
}
ipcMain.handle('clean:scan', async () => cleanTargets().map((t) => ({ ...t, size: t.dirs.filter((d) => fs.existsSync(d)).reduce((a, d) => a + dirSize(d), 0), exists: t.dirs.some((d) => fs.existsSync(d)) })));
ipcMain.handle('clean:run', async (_e, ids) => {
  let freed = 0, skipped = 0;
  for (const t of cleanTargets().filter((x) => ids.includes(x.id))) {
    for (const d of t.dirs) {
      let ents = []; try { ents = fs.readdirSync(d); } catch { continue; }
      const fresh = Date.now() - 24 * 3600 * 1000;
      for (const n of ents) {
        const p = path.join(d, n);
        let sz = 0;
        try {
          const st = fs.statSync(p);
          // свежие файлы во временной папке могут быть заняты установщиком, который работает прямо сейчас
          if (t.id === 'temp' && st.mtimeMs > fresh) { skipped++; continue; }
          sz = st.isDirectory() ? dirSize(p) : st.size;
        } catch {}
        try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 0 }); freed += sz; } catch { skipped++; }
      }
    }
  }
  return { ok: true, freed, skipped };
});

// ---------- сеть ----------
function pingHost(host, n = 20) {
  return new Promise((res) => execFile('ping', ['-n', String(n), '-w', '1000', host], { windowsHide: true, timeout: n * 1500 + 5000 }, (_e, out) => {
    const t = []; const re = /[=<](\d+)\S*\s+TTL=/gi; let m;
    while ((m = re.exec(String(out || '')))) t.push(+m[1]);
    const avg = t.length ? t.reduce((a, b) => a + b, 0) / t.length : null;
    let jit = 0; for (let i = 1; i < t.length; i++) jit += Math.abs(t[i] - t[i - 1]);
    res({ host, sent: n, recv: t.length, loss: Math.round((1 - t.length / n) * 100), avg: avg == null ? null : Math.round(avg), min: t.length ? Math.min(...t) : null, max: t.length ? Math.max(...t) : null, jitter: t.length > 1 ? Math.round(jit / (t.length - 1)) : 0 });
  }));
}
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
  const r = await ps(`New-Item 'HKCU:\\System\\GameConfigStore' -Force -ErrorAction SilentlyContinue | Out-Null; Set-ItemProperty 'HKCU:\\System\\GameConfigStore' -Name GameDVR_Enabled -Value ${v} -Type DWord; New-Item 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR' -Force -ErrorAction SilentlyContinue | Out-Null; Set-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR' -Name AppCaptureEnabled -Value ${v} -Type DWord; 'ok'`);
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
function stopBench() { if (bench && bench.sampler) { try { bench.sampler.kill(); } catch {} } }
ipcMain.handle('bench:start', async (e, { seconds = 90, delay = 0 } = {}) => {
  if (process.platform !== 'win32') return { ok: false, err: 'Замер работает только в Windows' };
  if (bench && bench.running) return { ok: false, err: 'Замер уже идёт' };
  const sec = Math.max(15, Math.min(600, Math.round(seconds))); const del = Math.max(0, Math.min(60, Math.round(delay)));
  ofs.mkdirSync(benchDir(), { recursive: true });
  const csv = path.join(benchDir(), `rec-${Date.now()}.csv`);
  const sender = e.sender;
  const enc = Buffer.from('[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ErrorActionPreference="SilentlyContinue";' + SAMPLER, 'utf16le').toString('base64');
  const sampler = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], { windowsHide: true });
  bench = { running: true, csv, samples: [], sampler, sec, start: Date.now() + del * 1000 };
  let buf = '';
  sampler.stdout.on('data', (d) => { buf += d.toString(); let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l.startsWith('{')) { try { bench && bench.samples.push(JSON.parse(l)); } catch {} } } });
  const args = `--output_file "${csv}" --timed ${sec} --terminate_after_timed --no_console_stats --stop_existing_session --session_name FPSOptimizer --date_time --exclude dwm.exe` + (del ? ` --delay ${del}` : '');
  // PresentMon читает события Windows и требует прав администратора: Windows один раз спросит разрешение
  const run = ps(`try { $p = Start-Process -FilePath ${psq(pmPath())} -ArgumentList ${psq(args)} -Verb RunAs -WindowStyle Hidden -PassThru -ErrorAction Stop; $p.WaitForExit(); 'EXIT ' + $p.ExitCode } catch { 'CANCEL ' + $_.Exception.Message }`, (sec + del + 120) * 1000);
  const tick = setInterval(() => { if (!sender.isDestroyed() && bench) sender.send('bench:progress', { elapsed: Math.max(0, Math.round((Date.now() - bench.start) / 1000)), total: sec }); }, 1000);
  run.then((r) => {
    clearInterval(tick); const b = bench; stopBench(); bench = null;
    if (/^CANCEL/.test(r.out)) { if (!sender.isDestroyed()) sender.send('bench:done', { ok: false, err: 'Замер отменён: без прав администратора PresentMon не видит кадры игры.' }); return; }
    let res;
    try { res = analyzeBench(ofs.readFileSync(b.csv, 'utf8'), b.samples, b.start); } catch (err) { res = { ok: false, err: 'PresentMon не записал кадры. Игра была открыта на переднем плане? ' + (err.message || '') }; }
    try { ofs.unlinkSync(b.csv); } catch {}
    if (!sender.isDestroyed()) sender.send('bench:done', res);
  });
  return { ok: true, seconds: sec };
});
ipcMain.handle('bench:cancel', () => { stopBench(); return true; });
app.on('before-quit', stopBench);

const NOT_GAME = new Set(['dwm.exe', 'fps optimizer.exe', 'electron.exe', 'chrome.exe', 'msedge.exe', 'firefox.exe', 'brave.exe', 'opera.exe', 'browser.exe', 'discord.exe', 'steamwebhelper.exe', 'explorer.exe', 'telegram.exe', 'msedgewebview2.exe', 'obs64.exe', 'searchhost.exe', 'shellexperiencehost.exe', 'startmenuexperiencehost.exe', 'textinputhost.exe', 'nvidia overlay.exe', 'gamebar.exe', 'claude.exe']);
const NOT_CULPRIT = /^(idle|system idle process|presentmon.*|powershell|fps optimizer|dwm|audiodg|csrss)$/i;
function parseCsvLine(l) { const out = []; let cur = '', q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === ',' && !q) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; }
function parseDT(s) { const m = String(s).match(/(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)(?:\.(\d+))?/); if (!m) return NaN; const ms = m[7] ? +(m[7] + '000').slice(0, 3) : 0; return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], ms).getTime(); }
function analyzeBench(csvText, samples, startMs) {
  const lines = csvText.split(/\r?\n/).filter(Boolean); if (lines.length < 2) throw new Error('файл пустой');
  const h = parseCsvLine(lines[0]); const ix = (n) => h.indexOf(n);
  const iApp = ix('Application'), iPid = ix('ProcessID'), iMs = ix('MsBetweenPresents'), iDt = ix('CPUStartDateTime'), iT = ix('CPUStartTime');
  if (iApp < 0 || iMs < 0) throw new Error('неизвестный формат');
  const groups = new Map();
  for (let k = 1; k < lines.length; k++) {
    const c = parseCsvLine(lines[k]); const appName = c[iApp]; if (!appName || NOT_GAME.has(appName.toLowerCase())) continue;
    const ms = parseFloat(c[iMs]); if (!(ms > 0) || ms > 5000) continue;
    const key = appName + '|' + c[iPid]; let g = groups.get(key); if (!g) groups.set(key, (g = { app: appName, pid: +c[iPid], ms: [], t: [] }));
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
async function psAdmin(script) {
  const enc = Buffer.from('$ErrorActionPreference="Stop";' + script, 'utf16le').toString('base64');
  const r = await ps(`try { $p = Start-Process powershell.exe -ArgumentList '-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${enc}' -Verb RunAs -WindowStyle Hidden -PassThru -Wait -ErrorAction Stop; 'EXIT ' + $p.ExitCode } catch { 'CANCEL' }`, 120000);
  return { ok: /^EXIT 0/.test(r.out), cancelled: r.out.startsWith('CANCEL') };
}
// отключение так же, как в Диспетчере задач: запись в StartupApproved, всё обратимо
ipcMain.handle('as:toggle', async (_e, { src, key, name, enable }) => {
  if (src === 'run' || src === 'folder') {
    const m = String(key).match(/^(HKCU|HKLM)\|(Run|Run32|StartupFolder)$/); if (!m) return { ok: false, err: 'Эту запись так не отключить' };
    const bytes = enable ? '2,0,0,0,0,0,0,0,0,0,0,0' : '3,0,0,0,0,0,0,0,0,0,0,0';
    const sc = `$p = '${m[1]}:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\${m[2]}'; New-Item $p -Force -ErrorAction SilentlyContinue | Out-Null; Set-ItemProperty -Path $p -Name ${psq(name)} -Value ([byte[]](${bytes})) -Type Binary`;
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
