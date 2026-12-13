const { contextBridge, ipcRenderer } = require('electron');
const call = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);
contextBridge.exposeInMainWorld('api', {
  detectHardware: call('hw:detect'), scanGames: call('games:scan'),
  readCfg: call('cfg:read'), writeCfg: call('cfg:write'), restoreCfg: call('cfg:restore'), pickFolder: call('dlg:folder'),
  setPower: call('sys:power'), setGameMode: call('sys:gamemode'), sysPlan: call('sys:plan'), sysSetPlan: call('sys:setplan'),
  copy: call('util:copy'), openPath: call('util:open'), showInFolder: call('util:show'), openUrl: call('util:url'), platform: call('util:platform'),
  monStart: call('mon:start'), monStop: call('mon:stop'), onMon: (cb) => ipcRenderer.on('mon:data', (_e, d) => cb(d)), onMonStopped: (cb) => ipcRenderer.on('mon:stopped', () => cb()),
  procList: call('proc:list'), procKill: call('proc:kill'),
  cleanScan: call('clean:scan'), cleanRun: call('clean:run'),
  ping: call('net:ping'), flushDns: call('net:flushdns'),
  updCheck: call('upd:check'), updInstall: call('upd:install'), updVersion: call('upd:version'), updPage: call('upd:page'), updBootInfo: call('upd:bootinfo'), onUpdProgress: (cb) => ipcRenderer.on('upd:progress', (_e, p) => cb(p)),
  benchPrepare: call('bench:prepare'), benchStart: call('bench:start'), benchCancel: call('bench:cancel'),
  onBench: (ev, cb) => ipcRenderer.on('bench:' + ev, (_e, d) => cb(d)),
  sdr: call('net:sdr'), onSdr: (cb) => ipcRenderer.on('net:sdrprogress', (_e, p) => cb(p)),
  cardSave: call('card:save'),
  asScan: call('as:scan'), asToggle: call('as:toggle'), asHash: call('as:hash'),
  ovStart: call('ov:start'), ovStop: call('ov:stop'), ovConfig: call('ov:config'), ovState: call('ov:state'),
  onOv: (ev, cb) => ipcRenderer.on('ov:' + ev, (_e, d) => cb(d)),
  pmAllow: call('pm:allow'), pmStatus: call('pm:status'),
  boostSet: call('boost:set'), boostState: call('boost:state'), boostDirs: call('boost:dirs'), onBoost: (cb) => ipcRenderer.on('boost:state', (_e, d) => cb(d)),
  tw2Status: call('tw2:status'), tw2Windowed: call('tw2:windowed'), tw2Fso: call('tw2:fso'), tw2GpuGames: call('tw2:gpuGames'), tw2GpuReset: call('tw2:gpuReset'),
  twStatus: call('tw:status'), twMouse: call('tw:mouse'), twDvr: call('tw:dvr'), twUltimate: call('tw:ultimate'), twVisual: call('tw:visual'), twStartup: call('tw:startup'),
});
