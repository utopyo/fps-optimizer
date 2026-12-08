// FPS Optimizer — главный процесс
const { app, BrowserWindow, ipcMain, shell, clipboard, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

let win;
function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 1040, minHeight: 680,
    backgroundColor: '#0e0f0c', title: 'FPS Optimizer', autoHideMenuBar: true,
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
