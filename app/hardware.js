// База железа. score — относительная игровая производительность.
// GPU: RTX 3060 = 100 (1080p, растеризация). CPU: Ryzen 5 5600 = 100 (игры).
// Формат: "Название|score|VRAM ГБ|тип"  тип: d — десктоп, l — ноутбук, i — встроенная
const GPU_RAW = `
# NVIDIA GeForce — десктоп
GTX 750 Ti|22|2|d
GTX 950|28|2|d
GTX 960|33|2|d
GTX 970|45|4|d
GTX 980|52|4|d
GTX 980 Ti|65|6|d
GTX 1050|32|2|d
GTX 1050 Ti|38|4|d
GTX 1060 3GB|55|3|d
GTX 1060|58|6|d
GTX 1070|72|8|d
GTX 1070 Ti|80|8|d
GTX 1080|87|8|d
GTX 1080 Ti|110|11|d
GTX 1630|30|4|d
GTX 1650|45|4|d
GTX 1650 Super|58|4|d
GTX 1660|65|6|d
GTX 1660 Super|72|6|d
GTX 1660 Ti|73|6|d
RTX 2060|85|6|d
RTX 2060 Super|97|8|d
RTX 2070|100|8|d
RTX 2070 Super|110|8|d
RTX 2080|118|8|d
RTX 2080 Super|124|8|d
RTX 2080 Ti|140|11|d
RTX 3050 6GB|62|6|d
RTX 3050|75|8|d
RTX 3060 8GB|92|8|d
RTX 3060|100|12|d
RTX 3060 Ti|125|8|d
RTX 3070|140|8|d
RTX 3070 Ti|148|8|d
RTX 3080|170|10|d
RTX 3080 Ti|185|12|d
RTX 3090|190|24|d
RTX 3090 Ti|205|24|d
RTX 4060|118|8|d
RTX 4060 Ti|135|8|d
RTX 4060 Ti 16GB|137|16|d
RTX 4070|165|12|d
RTX 4070 Super|190|12|d
RTX 4070 Ti|205|12|d
RTX 4070 Ti Super|220|16|d
RTX 4080|250|16|d
RTX 4080 Super|255|16|d
RTX 4090|310|24|d
RTX 5050|115|8|d
RTX 5060|140|8|d
RTX 5060 Ti|160|8|d
RTX 5060 Ti 16GB|162|16|d
RTX 5070|200|12|d
RTX 5070 Ti|245|16|d
RTX 5080|275|16|d
RTX 5090|380|32|d
# NVIDIA — ноутбуки
MX150|15|2|l
MX250|17|2|l
MX330|17|2|l
MX350|18|2|l
MX450|25|2|l
MX550|28|2|l
MX570|33|2|l
GTX 1050 Laptop|28|2|l
GTX 1050 Ti Laptop|34|4|l
GTX 1060 Laptop|52|6|l
GTX 1070 Laptop|66|8|l
GTX 1650 Laptop|40|4|l
GTX 1650 Ti Laptop|44|4|l
GTX 1660 Ti Laptop|62|6|l
RTX 2050 Laptop|40|4|l
RTX 2060 Laptop|72|6|l
RTX 2070 Laptop|85|8|l
RTX 2080 Laptop|100|8|l
RTX 3050 Laptop|55|4|l
RTX 3050 Ti Laptop|60|4|l
RTX 3060 Laptop|90|6|l
RTX 3070 Laptop|115|8|l
RTX 3070 Ti Laptop|122|8|l
RTX 3080 Laptop|130|8|l
RTX 3080 Ti Laptop|150|16|l
RTX 4050 Laptop|95|6|l
RTX 4060 Laptop|112|8|l
RTX 4070 Laptop|125|8|l
RTX 4080 Laptop|190|12|l
RTX 4090 Laptop|225|16|l
RTX 5050 Laptop|105|8|l
RTX 5060 Laptop|125|8|l
RTX 5070 Laptop|140|8|l
RTX 5070 Ti Laptop|175|12|l
RTX 5080 Laptop|210|16|l
RTX 5090 Laptop|250|24|l
# AMD Radeon — десктоп
RX 460|25|4|d
RX 470|48|4|d
RX 480|55|8|d
RX 550|18|4|d
RX 560|30|4|d
RX 570|52|8|d
RX 580|58|8|d
RX 590|63|8|d
RX Vega 56|75|8|d
RX Vega 64|82|8|d
Radeon VII|100|16|d
RX 5500 XT|60|8|d
RX 5600 XT|82|6|d
RX 5700|92|8|d
RX 5700 XT|102|8|d
RX 6400|38|4|d
RX 6500 XT|45|4|d
RX 6600|95|8|d
RX 6600 XT|110|8|d
RX 6650 XT|115|8|d
RX 6700|120|10|d
RX 6700 XT|135|12|d
RX 6750 XT|142|12|d
RX 6800|170|16|d
RX 6800 XT|190|16|d
RX 6900 XT|200|16|d
RX 6950 XT|210|16|d
RX 7600|115|8|d
RX 7600 XT|120|16|d
RX 7700 XT|160|12|d
RX 7800 XT|195|16|d
RX 7900 GRE|210|16|d
RX 7900 XT|240|20|d
RX 7900 XTX|275|24|d
RX 9060 XT|150|16|d
RX 9070|230|16|d
RX 9070 XT|255|16|d
RX 9060 XT 8GB|145|8|d
# AMD — ноутбуки
RX 5500M|50|4|l
RX 6500M|42|4|l
RX 6550M|50|4|l
RX 6600M|90|8|l
RX 6650M|95|8|l
RX 6700M|105|10|l
RX 6800M|130|12|l
RX 7600S|95|8|l
RX 7600M XT|110|8|l
RX 7700S|115|8|l
# Intel Arc
Arc A310|30|4|d
Arc A380|42|6|d
Arc A580|85|8|d
Arc A750|100|8|d
Arc A770|110|16|d
Arc B570|115|10|d
Arc B580|125|12|d
Arc A370M|40|4|l
Arc A550M|60|8|l
Arc A770M|95|16|l
# Встроенная графика
Intel HD Graphics 520|5|1|i
Intel HD Graphics 620|6|1|i
Intel UHD Graphics 600|3|1|i
Intel UHD Graphics 620|7|1|i
Intel UHD Graphics 630|8|1|i
Intel UHD Graphics 730|9|1|i
Intel UHD Graphics 750|10|1|i
Intel UHD Graphics 770|11|1|i
Intel UHD Graphics (ноутбук)|8|1|i
Intel Iris Plus Graphics|11|1|i
Intel Iris Xe Graphics|17|2|i
Intel Arc Graphics (Core Ultra)|28|2|i
Intel Arc 130V|28|2|i
Intel Arc 140V|33|2|i
Intel Arc 140T|30|2|i
AMD Radeon Vega 3|6|1|i
AMD Radeon Vega 6|10|1|i
AMD Radeon Vega 8|13|1|i
AMD Radeon Vega 11|15|1|i
AMD Radeon Graphics (Ryzen, встроенная)|15|2|i
AMD Radeon 610M|9|1|i
AMD Radeon 660M|22|2|i
AMD Radeon 680M|32|2|i
AMD Radeon 740M|20|2|i
AMD Radeon 760M|30|2|i
AMD Radeon 780M|38|2|i
AMD Radeon 880M|40|2|i
AMD Radeon 890M|45|2|i
AMD Radeon 8060S|95|8|i
`;

// "Название|score|ядра/потоки|тип"
const CPU_RAW = `
# Intel — десктоп
Core i3-6100|40|2/4|d
Core i5-6400|50|4/4|d
Core i5-6600K|55|4/4|d
Core i7-6700K|62|4/8|d
Core i3-7100|42|2/4|d
Core i5-7400|52|4/4|d
Core i5-7600K|58|4/4|d
Core i7-7700|62|4/8|d
Core i7-7700K|66|4/8|d
Core i3-8100|50|4/4|d
Core i5-8400|65|6/6|d
Core i5-8500|67|6/6|d
Core i5-8600K|72|6/6|d
Core i7-8700|76|6/12|d
Core i7-8700K|80|6/12|d
Core i3-9100F|52|4/4|d
Core i5-9400F|66|6/6|d
Core i5-9600K|75|6/6|d
Core i7-9700K|85|8/8|d
Core i9-9900K|90|8/16|d
Core i3-10100F|60|4/8|d
Core i5-10400F|75|6/12|d
Core i5-10600K|82|6/12|d
Core i7-10700K|90|8/16|d
Core i9-10900K|95|10/20|d
Core i5-11400F|84|6/12|d
Core i5-11600K|90|6/12|d
Core i7-11700K|96|8/16|d
Core i9-11900K|100|8/16|d
Core i3-12100F|88|4/8|d
Core i5-12400F|105|6/12|d
Core i5-12600K|118|10/16|d
Core i7-12700K|128|12/20|d
Core i9-12900K|135|16/24|d
Core i3-13100F|92|4/8|d
Core i5-13400F|112|10/16|d
Core i5-13600K|138|14/20|d
Core i7-13700K|150|16/24|d
Core i9-13900K|160|24/32|d
Core i5-14400F|115|10/16|d
Core i5-14600K|142|14/20|d
Core i7-14700K|155|20/28|d
Core i9-14900K|165|24/32|d
Core i5-12500|108|6/12|d
Core i5-12600|112|6/12|d
Core i7-12700|122|12/20|d
Core i9-12900|128|16/24|d
Core i5-13500|118|14/20|d
Core i7-13700|140|16/24|d
Core i3-14100F|94|4/8|d
Core i5-14500|122|14/20|d
Core i7-14700|145|20/28|d
Core i9-14900|155|24/32|d
# Intel — старые и Xeon
Core i5-3470|35|4/4|d
Core i7-3770|42|4/8|d
Core i5-4460|40|4/4|d
Core i5-4590|42|4/4|d
Core i7-4770|48|4/8|d
Core i7-4790K|55|4/8|d
Xeon E5-2650 v2|38|8/16|d
Xeon E5-2666 v3|50|10/20|d
Xeon E5-2670 v3|52|12/24|d
Xeon E5-2680 v4|58|14/28|d
Xeon E5-2690 v4|60|14/28|d
Core Ultra 5 225|118|10/10|d
Core Ultra 5 245K|135|14/14|d
Core Ultra 7 265K|150|20/20|d
Core Ultra 9 285K|160|24/24|d
# Intel — ноутбуки
Core i3-1115G4|40|2/4|l
Core i5-7200U|28|2/4|l
Core i5-8250U|35|4/8|l
Core i5-10210U|40|4/8|l
Core i5-1135G7|50|4/8|l
Core i7-1165G7|55|4/8|l
Core i5-1235U|55|10/12|l
Core i7-1255U|60|10/12|l
Core i5-1335U|58|10/12|l
Core i7-1355U|62|10/12|l
Core i5-8300H|50|4/8|l
Core i7-8750H|60|6/12|l
Core i5-9300H|55|4/8|l
Core i7-9750H|64|6/12|l
Core i5-10300H|60|4/8|l
Core i7-10750H|68|6/12|l
Core i7-10870H|72|8/16|l
Core i5-11400H|75|6/12|l
Core i7-11800H|85|8/16|l
Core i5-12450H|85|8/12|l
Core i5-12500H|95|12/16|l
Core i7-12650H|100|10/16|l
Core i7-12700H|105|14/20|l
Core i9-12900H|112|14/20|l
Core i5-13420H|92|8/12|l
Core i5-13450HX|105|10/16|l
Core i5-13500H|100|12/16|l
Core i7-13620H|108|10/16|l
Core i7-13650HX|125|14/20|l
Core i7-13700H|112|14/20|l
Core i9-13900H|118|14/20|l
Core i9-13980HX|145|24/32|l
Core i5-14450HX|110|10/16|l
Core i7-14650HX|135|16/24|l
Core i7-14700HX|140|20/28|l
Core i9-14900HX|150|24/32|l
Core Ultra 5 125H|90|14/18|l
Core Ultra 7 155H|100|16/22|l
Core Ultra 9 185H|108|16/22|l
Core Ultra 5 226V|82|8/8|l
Core Ultra 7 258V|90|8/8|l
Core Ultra 7 255H|112|16/16|l
Core Ultra 9 275HX|155|24/24|l
# AMD Ryzen — десктоп
Ryzen 3 1200|40|4/4|d
Ryzen 5 1400|45|4/8|d
Ryzen 5 1600|55|6/12|d
Ryzen 7 1700|58|8/16|d
Ryzen 3 2200G|45|4/4|d
Ryzen 5 2400G|50|4/8|d
Ryzen 5 2600|62|6/12|d
Ryzen 7 2700X|70|8/16|d
Ryzen 3 3100|65|4/8|d
Ryzen 3 3200G|50|4/4|d
Ryzen 5 3400G|55|4/8|d
Ryzen 5 3600|78|6/12|d
Ryzen 7 3700X|82|8/16|d
Ryzen 9 3900X|85|12/24|d
Ryzen 5 4500|80|6/12|d
Ryzen 5 4600G|80|6/12|d
Ryzen 5 5500|90|6/12|d
Ryzen 5 5600G|92|6/12|d
Ryzen 5 5600|100|6/12|d
Ryzen 5 5600X|103|6/12|d
Ryzen 5 5500X3D|120|6/12|d
Ryzen 5 5600X3D|128|6/12|d
Ryzen 7 5700G|98|8/16|d
Ryzen 7 5700X|106|8/16|d
Ryzen 7 5800X|108|8/16|d
Ryzen 7 5700X3D|128|8/16|d
Ryzen 7 5800X3D|135|8/16|d
Ryzen 9 5900X|110|12/24|d
Ryzen 9 5950X|112|16/32|d
Ryzen 3 4100|62|4/8|d
Ryzen 5 3500X|70|6/6|d
Ryzen 5 3600X|80|6/12|d
Ryzen 5 2600X|65|6/12|d
Ryzen 7 2700|66|8/16|d
Ryzen 7 3800X|84|8/16|d
Ryzen 9 3950X|87|16/32|d
Ryzen 5 5500GT|92|6/12|d
Ryzen 5 5600GT|95|6/12|d
Ryzen 5 5600T|97|6/12|d
Ryzen 5 5600XT|106|6/12|d
Ryzen 7 5700|96|8/16|d
Ryzen 7 5800XT|112|8/16|d
Ryzen 9 5900XT|113|16/32|d
Ryzen 5 7500F|130|6/12|d
Ryzen 5 7600|132|6/12|d
Ryzen 5 7600X|135|6/12|d
Ryzen 7 7700|140|8/16|d
Ryzen 7 7700X|142|8/16|d
Ryzen 7 7800X3D|175|8/16|d
Ryzen 9 7900X|145|12/24|d
Ryzen 9 7950X|150|16/32|d
Ryzen 9 7950X3D|175|16/32|d
Ryzen 5 8400F|115|6/12|d
Ryzen 5 8500G|112|6/12|d
Ryzen 5 8600G|120|6/12|d
Ryzen 7 8700G|125|8/16|d
Ryzen 5 9600X|148|6/12|d
Ryzen 7 9700X|155|8/16|d
Ryzen 7 9800X3D|195|8/16|d
Ryzen 9 9900X|158|12/24|d
Ryzen 9 9950X|162|16/32|d
Ryzen 9 9950X3D|195|16/32|d
Ryzen 5 7600X3D|172|6/12|d
Ryzen 7 8700F|118|8/16|d
Ryzen 5 9600|144|6/12|d
Ryzen 9 9900X3D|185|12/24|d
# AMD Ryzen — ноутбуки
Ryzen 3 3200U|22|2/4|l
Ryzen 5 3500U|35|4/8|l
Ryzen 7 3750H|42|4/8|l
Ryzen 5 4500U|50|6/6|l
Ryzen 5 4600H|70|6/12|l
Ryzen 7 4700U|55|8/8|l
Ryzen 7 4800H|75|8/16|l
Ryzen 5 5500U|60|6/12|l
Ryzen 7 5700U|65|8/16|l
Ryzen 5 5600H|82|6/12|l
Ryzen 7 5800H|88|8/16|l
Ryzen 9 5900HX|92|8/16|l
Ryzen 5 6600H|92|6/12|l
Ryzen 7 6800H|100|8/16|l
Ryzen 5 7520U|45|4/8|l
Ryzen 5 7530U|62|6/12|l
Ryzen 7 7730U|70|8/16|l
Ryzen 5 7535HS|92|6/12|l
Ryzen 7 7735HS|100|8/16|l
Ryzen 5 7640HS|108|6/12|l
Ryzen 7 7840HS|118|8/16|l
Ryzen 9 7940HS|122|8/16|l
Ryzen 9 7945HX|150|16/32|l
Ryzen 5 8645HS|110|6/12|l
Ryzen 7 8845HS|120|8/16|l
Ryzen AI 7 350|115|8/16|l
Ryzen AI 9 365|120|10/20|l
Ryzen AI 9 HX 370|125|12/24|l
Ryzen AI Max+ 395|150|16/32|l
`;

function parseHw(raw, kind) {
  const out = []; let group = '';
  for (const line of raw.split('\n')) {
    const l = line.trim(); if (!l) continue;
    if (l.startsWith('#')) { group = l.slice(1).trim(); continue; }
    const [name, score, third, type] = l.split('|');
    const item = { name, score: +score, type, group };
    if (kind === 'gpu') {
      item.vram = +third;
      item.vendor = /^(GTX|RTX|MX)/.test(name) ? 'nvidia' : /^(RX|Radeon|AMD)/.test(name) ? 'amd' : 'intel';
      if (/^(GTX|RTX|MX)/.test(name)) item.full = 'NVIDIA GeForce ' + name;
      else if (/^(RX|Radeon VII)/.test(name)) item.full = 'AMD Radeon ' + name.replace(/^Radeon /, '');
      else if (/^Arc/.test(name)) item.full = 'Intel ' + name;
      else item.full = name;
    } else {
      const [c, t] = third.split('/'); item.cores = +c; item.threads = +t;
      item.vendor = /^Ryzen/.test(name) ? 'amd' : 'intel';
      item.full = (item.vendor === 'amd' ? 'AMD ' : 'Intel ') + name;
    }
    out.push(item);
  }
  return out;
}
const GPUS = parseHw(GPU_RAW, 'gpu');
const CPUS = parseHw(CPU_RAW, 'cpu');

// ---------- сопоставление с названием из Windows ----------
function normGpu(s) {
  return ' ' + String(s).toLowerCase()
    .replace(/\((r|tm)\)/g, ' ').replace(/nvidia|geforce|amd|radeon\(tm\)|intel|corporation/g, ' ')
    .replace(/\s+/g, ' ').trim() + ' ';
}
function matchGpu(winName) {
  if (!winName) return null;
  const n = normGpu(winName);
  const laptop = /laptop|mobile|max-q/.test(n);
  const vramHint = (n.match(/(\d+)\s?gb/) || [])[1];
  let best = null, bestLen = 0;
  for (const g of GPUS) {
    let key = normGpu(g.name).replace(/ laptop /, ' ').replace(/ \d+gb /, ' ').trim();
    if (g.type === 'i') key = normGpu(g.name.replace(/\(.*\)/, '')).trim();
    if (!key) continue;
    const re = new RegExp('(^|\\s)' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\s|$)');
    if (!re.test(n)) continue;
    let len = key.length * 10;
    if ((g.type === 'l') === laptop) len += 5;
    if (g.type === 'l' && !laptop) len -= 8;
    if (/\d+GB/.test(g.name)) len += (vramHint && g.name.includes(vramHint + 'GB')) ? 3 : -3;
    if (len > bestLen) { best = g; bestLen = len; }
  }
  if (!best) {
    if (/radeon.*graphics|^ ?graphics ?$/.test(String(winName).toLowerCase()) || /amd/.test(String(winName).toLowerCase()) && /graphics/.test(n))
      best = GPUS.find((g) => g.name.startsWith('AMD Radeon Graphics'));
    else if (/uhd/.test(n)) best = GPUS.find((g) => g.name === 'Intel UHD Graphics (ноутбук)');
    else if (/iris/.test(n)) best = GPUS.find((g) => g.name === 'Intel Iris Xe Graphics');
    else if (/arc/.test(n)) best = GPUS.find((g) => g.name === 'Intel Arc Graphics (Core Ultra)');
  }
  return best || null;
}
function normCpu(s) {
  return ' ' + String(s).toLowerCase().replace(/\((r|tm)\)/g, ' ')
    .replace(/\d+(th|nd|rd|st) gen/g, ' ').replace(/(\d+)-core processor|processor|with radeon.*$|cpu @.*$|@.*$/g, ' ').replace(/\bcpu\b/g, ' ')
    .replace(/(\d{4,5})kf\b/g, '$1k').replace(/(\d{4,5})f\b/g, '$1')
    .replace(/\s+/g, ' ').trim() + ' ';
}
function matchCpu(winName) {
  if (!winName) return null;
  const n = normCpu(winName);
  let best = null, bestLen = 0;
  for (const c of CPUS) {
    const key = normCpu(c.name).trim();
    const re = new RegExp('(^|[\\s-])' + key.split(' ').pop().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\s|$)');
    const fam = key.split(' ').slice(0, -1).join(' ');
    if (!re.test(n)) continue;
    if (fam && !n.includes(fam.replace('core ', '').replace(/ i\d$/, '')) && !n.includes(fam)) continue;
    if (key.length > bestLen) { best = c; bestLen = key.length; }
  }
  return best;
}
function cpuFromCores(cores, threads) {
  const score = cores <= 2 ? 30 : cores <= 4 ? (threads > 4 ? 60 : 50) : cores <= 6 ? 88 : cores <= 8 ? 110 : 125;
  return { name: 'Не из базы (оценка по ядрам)', score, cores, threads, type: 'd', vendor: 'other', full: '' };
}

// ---------- уровни ----------
function interp(x, xs, ys) {
  if (x <= xs[0]) return ys[0];
  for (let i = 1; i < xs.length; i++) if (x <= xs[i]) return ys[i - 1] + (ys[i] - ys[i - 1]) * (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
  return ys[ys.length - 1];
}
const gpuTier = (s) => interp(s, [0, 25, 55, 100, 170, 280, 380], [0, 1, 2, 3, 4, 4.5, 4.8]);
const cpuTier = (s) => interp(s, [20, 55, 100, 150, 200], [0, 1, 2, 2.6, 3]);
const gpuTierLabel = (s) => ['Встроенная / офисная', 'Слабая', 'Средняя', 'Хорошая', 'Мощная'][Math.min(4, Math.round(gpuTier(s)))];
const cpuTierLabel = (s) => ['Слабый', 'Средний', 'Хороший', 'Мощный'][Math.min(3, Math.round(cpuTier(s)))];
