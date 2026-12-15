// app.js - interfaccia del lievitatore
import { openDb } from './db.js?v=m8';
import { MP, TLIM, SHAPE, kT, doseAcc, doseStats, doughMass, rhoAdditive, densityK, volumeSuggerito, calibrate, consiglia, giudicaScelta, statoLievito, serieCalda, FONTI_RINFRESCO, predictHours, predictCurve, usableRuns, fitCurve, curveV, advise, health, coverage, nextTests, T_BANDS, REF_1_1 } from './model.js?v=m25';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
let cfg = null, OWNER = '';
try { const m = await import('./firebase-config.js'); cfg = m.firebaseConfig; OWNER = m.OWNER_EMAIL || ''; } catch (e) { cfg = null; }
const DEMO = params.has('demo') || !cfg || String(cfg.apiKey || '').startsWith('INCOLLA');

const S = { live: null, runs: [], runSeries: [], idleSeries: [], growRunId: null, stopRun: null, cmpCache: new Map(), cmpSel: new Set() };
let db = null;

// ------------------------------------------------------------------ utilita'
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (x) => typeof x === 'number' && Number.isFinite(x);
const fmt = (x, d = 1) => (num(x) ? x.toFixed(d).replace('.', ',') : '—');
const pad = (n) => String(n).padStart(2, '0');
const fmtDur = (h) => { if (!num(h)) return '—'; const m = Math.round(h * 60); return m >= 60 ? `${Math.floor(m / 60)} h ${pad(m % 60)} min` : `${m} min`; };
const fmtClock = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fmtDay = (ms) => new Date(ms).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' });
const fmtDT = (ms) => `${fmtDay(ms)} ${fmtClock(ms)}`;
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const rgba = (hex, a) => { const h = hex.replace('#', ''); const n = parseInt(h.length === 3 ? h.replace(/./g, '$&$&') : h, 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };
function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => { t.hidden = true; }, 4200); }
function confirmDlg(title, bodyHtml, ok = 'Conferma') {
  return new Promise((res) => {
    $('cfTitle').textContent = title; $('cfBody').innerHTML = bodyHtml; $('cfOk').textContent = ok;
    const d = $('dlgConf'); d.returnValue = 'no'; d.showModal();
    d.addEventListener('close', () => res(d.returnValue === 'si'), { once: true });
  });
}
async function cmd(action, p, okMsg) {
  const r = await db.sendCmd(action, p);
  toast(r.ok ? (okMsg || 'Fatto') : `Non eseguito: ${r.msg}`);
  return r;
}
const FASE_TXT = { FERMO: 'nessun ciclo attivo', LATENZA: 'il lievito si sta svegliando', ESPONENZIALE: 'crescita in accelerazione',
  DECELERAZIONE: 'la crescita rallenta', PRONTO: 'pronto per l\'uso', 'OLTRE APICE': 'oltre il picco: usalo o rinfresca', DECADIMENTO: 'in calo: rinfresca' };
const OUT_TXT = { ok: 'pronto al punto giusto', troppo_avanti: 'troppo avanti', poco_sviluppato: 'poco sviluppato', acidita: 'troppo acido', problema_tecnico: 'problema tecnico', annullata: 'annullata' };
const PH_COL = [null, '#8a8a8a', '#2c8a57', '#e0a31a', '#c98a2b', '#d9731a', '#d03b3b'];

// ------------------------------------------------------------------ grafici
let chTemp, chSt, chGrow, chCmp, chCmpT, chAdv;
const themeSync = () => { Chart.defaults.color = css('--muted'); Chart.defaults.borderColor = css('--line'); Chart.defaults.font.family = 'system-ui, sans-serif'; };
const baseOpts = (xTitle) => ({ parsing: false, animation: false, responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
  elements: { point: { radius: 0 }, line: { borderWidth: 2, tension: 0.15 } }, plugins: { legend: { labels: { boxWidth: 12 } } },
  scales: { x: { type: 'linear', title: { display: !!xTitle, text: xTitle || '' } } } });
const phaseBands = { id: 'phaseBands', beforeDatasetsDraw(c) {
  const rows = c.$phases; if (!rows || rows.length < 2) return; const { ctx, chartArea: a, scales: { x } } = c;
  ctx.save();
  for (let i = 0; i < rows.length - 1; i++) {
    const f = rows[i].f; if (!PH_COL[f]) continue;
    const x0 = Math.max(a.left, x.getPixelForValue(rows[i].t)), x1 = Math.min(a.right, x.getPixelForValue(rows[i + 1].t));
    if (x1 > x0) { ctx.fillStyle = rgba(PH_COL[f], 0.16); ctx.fillRect(x0, a.top, x1 - x0, a.bottom - a.top); }
  }
  ctx.restore();
} };

function makeCharts() {
  themeSync();
  const o = baseOpts(); o.scales.x.ticks = { callback: (v) => fmtClock(v), maxTicksLimit: 6 };
  o.scales.y = { title: { display: true, text: '°C' }, afterFit: (a) => { a.width = 52; } }; o.layout = { padding: { right: 56 } };
  o.plugins.tooltip = { callbacks: { title: (it) => fmtDT(it[0].parsed.x) } }; o.plugins.legend = { display: false };
  chTemp = new Chart($('chTemp'), { type: 'line', options: o, data: { datasets: [
    { label: 'DHT11', data: [], spanGaps: 2700000 }, { label: 'Esterna', data: [], borderDash: [4, 4], spanGaps: 2700000 },
    { label: 'Setpoint', data: [], borderDash: [8, 3], stepped: 'before', spanGaps: 2700000 },
    { label: '', data: [], hidden: true }, { label: 'Govee', data: [], spanGaps: 2700000 },
    { label: 'Impasto', data: [], spanGaps: 2700000 }, { label: 'Aria richiesta', data: [], borderDash: [2, 3], stepped: 'before', spanGaps: 2700000 }] } });
  const st = baseOpts(); st.scales.x.ticks = { callback: (v) => fmtClock(v), maxTicksLimit: 6 };
  st.layout = { padding: { right: 56 } }; st.scales.y = { afterFit: (a) => { a.width = 52; }, min: -1.4, max: 1.4, ticks: { stepSize: 1, callback: (v) => (v === 1 ? 'Caldo' : v === 0 ? 'off' : v === -1 ? 'Freddo' : '') } };
  st.plugins.legend = { display: false }; st.plugins.tooltip = { enabled: false };
  chSt = new Chart($('chSt'), { type: 'line', options: st, data: { datasets: [
    { label: 'Stato', data: [], stepped: 'before', spanGaps: 2700000, borderWidth: 2, fill: false,
      segment: { borderColor: (c) => (c.p0.parsed.y > 0 ? css('--heat') : c.p0.parsed.y < 0 ? css('--cool') : css('--muted')) } }] } });

  const g = baseOpts(); g.scales.x.ticks = { callback: (v) => fmtClock(v), maxTicksLimit: 6 };
  g.scales.y = { title: { display: true, text: 'ml' }, afterFit: (a) => { a.width = 52; } };
  g.scales.y2 = { position: 'right', afterFit: (a) => { a.width = 56; }, grid: { drawOnChartArea: false }, title: { display: true, text: 'dV/dt (1/h)' } };
  g.plugins.tooltip = { callbacks: { title: (it) => fmtDT(it[0].parsed.x) } };
  chGrow = new Chart($('chGrow'), { type: 'line', plugins: [phaseBands], options: g, data: { datasets: [
    { label: 'Volume (media)', data: [], yAxisID: 'y', borderWidth: 2.5 }, { label: 'dV/dt', data: [], yAxisID: 'y2', borderWidth: 1.5 },
    { label: 'misure', data: [], yAxisID: 'y', showLine: false, pointRadius: 1.5 },
    { label: 'rinfresco (ritardo non misurato)', data: [], yAxisID: 'y', showLine: true, borderDash: [5, 4], pointRadius: 0, borderWidth: 1.8, backgroundColor: 'transparent' }] } });

  const c1 = baseOpts('ore dall\'avvio'); c1.scales.y = { title: { display: true, text: 'V / V₀' } };
  chCmp = new Chart($('chCmp'), { type: 'line', options: c1, data: { datasets: [] } });
  const c2 = baseOpts('ore dall\'avvio'); c2.scales.y = { title: { display: true, text: '°C' } };
  chCmpT = new Chart($('chCmpT'), { type: 'line', options: c2, data: { datasets: [] } });
  const c3 = baseOpts('ore dal rinfresco'); c3.scales.y = { title: { display: true, text: 'V / V₀' } };
  chAdv = new Chart($('chAdv'), { type: 'line', options: c3, data: { datasets: [
    { label: 'Previsto', data: [], borderColor: css('--accent'), backgroundColor: css('--accent') },
    { label: 'Pronto', data: [], showLine: false, pointRadius: 6, borderColor: css('--ok'), backgroundColor: css('--ok') }] } });
}
function paintCharts() {
  themeSync();
  const heat = css('--heat'), cool = css('--cool'), acc = css('--accent'), mut = css('--muted');
  Object.assign(chTemp.data.datasets[0], { borderColor: css('--c-dht'), backgroundColor: css('--c-dht') });
  Object.assign(chTemp.data.datasets[1], { borderColor: css('--c-ext'), backgroundColor: css('--c-ext') });
  Object.assign(chTemp.data.datasets[2], { borderColor: css('--c-sp'), backgroundColor: css('--c-sp'), borderWidth: 1.8 });
  Object.assign(chTemp.data.datasets[4], { borderColor: css('--c-gov'), backgroundColor: css('--c-gov') });
  Object.assign(chTemp.data.datasets[5], { borderColor: css('--c-imp'), backgroundColor: css('--c-imp'), borderWidth: 2.6 });
  Object.assign(chTemp.data.datasets[6], { borderColor: css('--c-cs'), backgroundColor: css('--c-cs'), borderWidth: 1.2 });
  Object.assign(chGrow.data.datasets[0], { borderColor: acc, backgroundColor: acc });
  Object.assign(chGrow.data.datasets[1], { borderColor: cool, backgroundColor: cool });
  Object.assign(chGrow.data.datasets[2], { borderColor: rgba(acc.startsWith('#') ? acc : '#a4601a', 0.35), backgroundColor: rgba(acc.startsWith('#') ? acc : '#a4601a', 0.35) });
  chSt.update('none');
  chTemp.update('none'); chGrow.update('none'); chCmp.update('none'); chCmpT.update('none');
}

const serSel = () => { try {
  let v = JSON.parse(localStorage.getItem('serSel')) || ['0', '5', '2', 's'];
  if (!localStorage.getItem('serSel213')) { if (!v.includes('5')) v.push('5'); localStorage.setItem('serSel213', '1'); localStorage.setItem('serSel', JSON.stringify(v)); }   // 2.13: la curva dell'impasto compare da sola la prima volta
  return v; } catch (e) { return ['0', '5', '2', 's']; } };
function tempRangeLo() {
  const H = +$('tempRange').value, now = Date.now();
  const run = S.runs.find((r) => r.id === S.live?.run);
  return { lo: H ? now - H * 3600e3 : (run ? run.start - (run.delayH || 0) * 3600e3 : now - 24 * 3600e3), hi: now };
}
function updateTempChart() {
  const now = Date.now(), sel = serSel();
  const lo = tempRangeLo().lo;
  const rows = [...S.idleSeries, ...S.runSeries].filter((r) => r.t >= lo).sort((a, b) => a.t - b.t);
  const pt = (k) => rows.filter((r) => num(r[k])).map((r) => ({ x: r.t, y: r[k] }));
  chTemp.data.datasets[0].data = pt('ti'); chTemp.data.datasets[1].data = pt('te');
  chTemp.data.datasets[2].data = pt('sp'); chTemp.data.datasets[4].data = pt('tg');
  chTemp.data.datasets[5].data = pt('tp'); chTemp.data.datasets[6].data = pt('sc');
  [0, 1, 2, 4, 5, 6].forEach((i) => { chTemp.data.datasets[i].hidden = !sel.includes(String(i)); });
  chTemp.options.scales.x.min = lo; chTemp.options.scales.x.max = now;
  chTemp.update('none');
  $('stWrap').hidden = !sel.includes('s');
  chSt.data.datasets[0].data = pt('st'); chSt.options.scales.x.min = lo; chSt.options.scales.x.max = now; chSt.update('none');
}
// media mobile robusta (mediana + media) sui volumi: le misure del laser sono a scalini
function smoothVol(rows, halfMin = 15) {
  const w = halfMin * 60e3, out = []; let a = 0, b = 0;
  for (let i = 0; i < rows.length; i++) {
    while (rows[a].t < rows[i].t - w) a++;
    while (b < rows.length && rows[b].t <= rows[i].t + w) b++;
    const v = rows.slice(a, b).map((r) => r.vol).sort((x, y) => x - y);
    const m = v.length > 4 ? v.slice(Math.floor(v.length * 0.2), Math.ceil(v.length * 0.8)) : v;
    out.push({ t: rows[i].t, v: m.reduce((p, q) => p + q, 0) / m.length });
  }
  return out;
}
function velSeries(sm, v0) {                          // velocita' = variazione della curva media su 40 min, in volumi/ora
  const d = [], K = 20 * 60e3;
  for (let i = 0, a = 0, b = 0; i < sm.length; i++) {
    while (sm[a].t < sm[i].t - K) a++;
    while (b < sm.length - 1 && sm[b + 1].t <= sm[i].t + K) b++;
    if (sm[b].t - sm[a].t > 10 * 60e3) d.push({ x: sm[i].t, y: ((sm[b].v - sm[a].v) / v0) / ((sm[b].t - sm[a].t) / 3600e3) });
  }
  return d;
}
// punto di rinfresco sulla curva: velocita' attuale / velocita' massima, dopo che il massimo e' passato
function rateRel(d) {
  if (!d || d.length < 8) return null;
  let im = 0; d.forEach((p, i) => { if (p.y > d[im].y) im = i; });
  const vmax = d[im].y, now = d[d.length - 1].y;
  if (!(vmax > 0.04)) return null;
  return { rel: now / vmax, vmax, now, passed: im < d.length - 3 };
}
function updateGrowChart() {
  const rows = S.runSeries.filter((r) => num(r.vol));
  const run = S.runs.find((r) => r.id === S.growRunId), v0 = run?.vol0 || (rows[0] && rows[0].vol) || 100;
  const sm = rows.length > 2 ? smoothVol(rows) : [];
  chGrow.data.datasets[0].data = sm.map((r) => ({ x: r.t, y: r.v }));
  chGrow.data.datasets[2].data = rows.filter((_, i) => i % 3 === 0).map((r) => ({ x: r.t, y: r.vol }));
  const d = velSeries(sm, v0);
  chGrow.data.datasets[3].data = run?.delayH > 0 ? [{ x: run.start - run.delayH * 3600e3, y: v0 }, ...(sm.length ? [{ x: sm[0].t, y: sm[0].v }] : [])] : [];
  Object.assign(chGrow.data.datasets[3], { borderColor: css('--accent') });
  S.growD = d; chGrow.data.datasets[1].data = d; S.sGrow = d.length ? d[d.length - 1].y : null;
  chGrow.$phases = rows.map((r) => ({ t: r.t, f: r.f }));
  const rg = tempRangeLo(); chGrow.options.scales.x.min = rg.lo; chGrow.options.scales.x.max = rg.hi;
  chGrow.update('none');
}

// ------------------------------------------------------------------ dati live
function subscribeSeries() {
  const live = S.live, last = [...S.runs].sort((a, b) => b.start - a.start)[0];
  const want = live?.run || last?.id || null;
  if (want === S.growRunId) return;
  S.growRunId = want; S.runSeries = [];
  if (S.stopRun) S.stopRun();
  S.stopRun = want ? db.watchSeries(want, 3000, (rows) => { S.runSeries = rows; updateGrowChart(); updateTempChart(); }) : null;
  updateGrowChart();
}

function alerts(L) {
  const a = [], age = L ? Date.now() / 1000 - L.ts : Infinity;
  if (!L) a.push(['info', 'In attesa dei dati', 'La scheda non ha ancora pubblicato nulla.']);
  else if (age > 180) a.push(['bad', 'La scheda non risponde', `Ultimo dato ${fmtDur(age / 3600)} fa. Controlla alimentazione e WiFi. La regolazione sulla scheda continua se è accesa; se perde i dati interni spegne tutto.`]);
  if (L?.fault && !/sensore/.test(L.faultMsg || '')) a.push(['bad', 'Guasto: regolazione ferma', `${esc(L.faultMsg)}. Caldo e freddo sono spenti.`]);
  if (L && L.mode === 'osserva') a.push(['info', 'Prova a secco', 'La scheda calcola cosa farebbe (LED e indicatori) ma non commuta nessuna presa.']);
  if (L?.mode === 'controllo' && L.tuya && L.tuya !== 'ok') a.push(['warn', 'Ciabatta non raggiungibile', L.tuya === 'non configurata' ? 'La ciabatta non è ancora configurata nella scheda (config.h): nessuna presa viene comandata.' : 'L\'ultimo comando alla ciabatta non è andato a buon fine. Si spegne comunque con il timer interno e l\'Inkbird a 30 °C.']);
  if (L?.run && num(L.treq) && (L.treq < MP.tsetMin || L.treq > MP.tsetMax)) {
    a.push(['warn', 'Obiettivo di orario fuori portata', L.treq < MP.tsetMin
      ? `Per essere pronto all'ora voluta servirebbero ${fmt(L.treq)} °C (sotto ${MP.tsetMin}). Sarà pronto in anticipo: al prossimo rinfresco usa un rapporto più diluito.`
      : `Per essere pronto all'ora voluta servirebbero ${fmt(L.treq)} °C (sopra ${MP.tsetMax}). Sarà pronto in ritardo: al prossimo rinfresco usa più lievito.`]);
  }
  if (L && !L.textFixed && num(L.extAgeMin) && L.extAgeMin > 60) a.push(['warn', 'Temperatura esterna non aggiornata', `Il Govee non invia dati da ${L.extAgeMin} min: la regola ambiente può non essere applicata.`]);
  if (L && L.fonte === 'govee' && !(L.gAgeS >= 0 && L.gAgeS < 120)) a.push(['warn', 'Govee non ricevuto', 'La regolazione è impostata sul Govee ma il dato non è recente (il cloud Govee si aggiorna ogni ~10 min): la scheda sta usando il DHT11.']);
  if (L?.run && S.runSeries.length > 120) {      // laser che non vede variazioni per ore: bersaglio fermo o fascio altrove
    const rs = S.runSeries.filter((r) => num(r.d)), h = rs.length ? (rs[rs.length - 1].t - rs[0].t) / 3600e3 : 0;
    if (h >= 4) { const ds = rs.map((r) => r.d), spread = Math.max(...ds) - Math.min(...ds);
      if (spread <= 2) a.push(['warn', 'Il laser non vede variazioni', `Da ${fmtDur(h)} la distanza resta a ${fmt(ds[ds.length - 1], 0)} mm (±${fmt(spread / 2, 0)}): se l'impasto sta salendo, il bersaglio non lo segue o il fascio non arriva alla superficie.`]); }
  }
  if (L && L.laserOk === false) a.push(['bad', 'Laser non trovato', 'La scheda non vede il VL53L0X: controlla i collegamenti SDA/SCL/VIN/GND.']);
  if (L && num(L.dsN) && L.dsN >= 1 && !num(L.timp) && L.dsN < 2) a.push(['warn', 'Una sola sonda DS18B20', 'La scheda vede una sola sonda: la cella è regolata, ma il lievito non è misurato. Controlla il collegamento della seconda sonda.']);
  if (L && num(L.dsN) && L.dsN >= 2 && num(L.timpAge) && L.timpAge > 300) a.push(['bad', 'Sonda impasto muta', `Nessuna lettura dalla sonda nell'impasto da ${fmtDur(L.timpAge / 3600)}: la cella viene regolata solo sull'aria.`]);
  if (L?.coda > 5) a.push(['info', 'Dati in arrivo', `La scheda ha ${L.coda} misure in attesa di invio (rete lenta o assente da poco).`]);
  if (L?.riserva) a.push(['warn', 'Regolazione sul Govee', 'Il DHT11 non risponde: la scheda regola sulla temperatura del Govee (aggiornata ogni ~5 min).']);
  if (L?.fault && /sensore/.test(L.faultMsg || '')) a.push(['bad', 'DHT11 muto', `Il sensore interno non risponde: il valore ${fmt(L.tin, 1)} °C è l'ultimo letto, non quello attuale. Prova a scollegare e ricollegare l'alimentazione della scheda; il Govee segna ${fmt(L.tg, 1)} °C.`]);
  if (L?.run && L.up < 1800 && Date.now() / 1000 - L.ts < 300) a.push(['warn', 'Scheda riavviata da poco', `Si è riavviata alle ${hhmm((L.ts - L.up) * 1000)}. ${L.rst ? ' Motivo: ' + esc(L.rst) + '.' : ' Se succede quando parte il frigo, è un calo di tensione sull\'alimentazione USB.'}`]);
  if (L?.run) {
    if (L.fase === 'OLTRE APICE' || L.fase === 'DECADIMENTO') a.push(['bad', 'Rinfresca subito', 'Ha superato il picco e sta calando: ogni ora in più allunga la latenza del ciclo successivo.']);
    else if (L.fase === 'PRONTO') a.push(['warn', 'Rinfresca ora: ultimo momento', 'Il lievito è al picco.']);
    else if (L.fase === 'DECELERAZIONE' || (S.etaMs && Date.now() >= S.etaMs && L.V > 1.3)) a.push(['warn', 'Rinfresca ora', `La fase esponenziale è finita${S.etaEnd ? `: rinfresca entro il picco, verso le ${hhmm(S.etaEnd)}` : ''}.`]);
    else if (S.etaMs && S.etaMs - Date.now() < 3600e3) a.push(['info', 'Rinfresco tra poco', `Fine esponenziale prevista alle ${hhmm(S.etaMs)}.`]);
  }
  return a;
}

// ---- previsioni
function getCal() {
  const key = S.runs.length + ':' + S.runs.map((r) => (r.fit ? 1 : 0) + (r.dose ? 1 : 0) + (r.status || '')).join('');
  if (S.calKey !== key) { S.cal = calibrate(S.runs); S.calKey = key; }
  return S.cal;
}
// avanzamento "credibile": se dopo molto tempo il volume non e' ancora salito, il lievito e' ancora in latenza
// avanzamento = dose termica accumulata (ore equivalenti a 28 C, dalle temperature misurate) / dose al pronto del modello calibrato sui cicli reali
function progress(L) {
  const run = S.runs.find((r) => r.id === L?.run), d = getCal().dose;
  if (run && d && S.growRunId === run.id && S.runSeries?.length > 2) return (doseAcc(S.runSeries, run.start, Date.now()) + (run.delayDose || 0)) / d.readyD;
  return num(L?.P) ? L.P : 0;
}
const lagging = (L) => num(L.V) && L.V < 1.1 && progress(L) > 0.65;
const effP = (L) => (lagging(L) ? 0.6 : progress(L));
function remainH(run, T, P) { const pc = predictCurve(getCal(), run.ratio, run.idr, T); return Number.isFinite(pc.readyH) ? Math.max(0, 1 - P) * pc.readyH : NaN; }
function tempForRemaining(run, P, hours) {          // temperatura che porta al pronto in 'hours' ore partendo dall'avanzamento P
  if (!(hours > 0)) return NaN;
  let lo = 4, hi = 29;
  if (remainH(run, hi, P) > hours) return hi;
  if (remainH(run, lo, P) < hours) return lo;
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (remainH(run, m, P) > hours) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
const hhmm = (ms) => { const d = new Date(ms); return (d.toDateString() === new Date().toDateString() ? '' : d.toLocaleDateString('it-IT', { weekday: 'short' }) + ' ') + d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }); };

// previsione dell'ora in cui sara' pronto: curva misurata (se c'e' abbastanza crescita), altrimenti modello dallo stato attuale e dal setpoint attuale
// Finestra di rinfresco sulla curva logistica V = 1 + A/(1+e^{-k(t-tm)}):
//  - fine della fase esponenziale = dove la tangente nel flesso raggiunge il plateau (metodo di Zwietering): t = tm + 2/k (~88% della crescita)
//  - picco pratico = 97% della crescita: t = tm + ln(97/3)/k; oltre, il lievito entra in fase stazionaria e poi cala
const T_FINE_EXP = 2, T_PICCO = Math.log(97 / 3);
function refreshWindow(L, run) {
  const pts = (S.runSeries || []).filter((x) => num(x.vf)).map((x) => ({ h: (x.t - run.start) / 3600e3, v: x.vf }));
  const fit = pts.length > 60 ? fitCurve(pts) : null;
  if (fit && fit.rmse < 0.12 && fit.peakV > 1.3 && fit.A < 3 && fit.k > 0 && pts[pts.length - 1].h - pts[0].h > fit.tm * 1.05)
    return { a: run.start + (fit.tm + T_FINE_EXP / fit.k) * 3600e3, b: run.start + (fit.tm + T_PICCO / fit.k) * 3600e3, src: 'dalla curva misurata' };
  const T = num(L.tset) ? L.tset : (num(L.tin) ? L.tin : 22);
  const pc = predictCurve(getCal(), run.ratio, run.idr, T);
  if (!Number.isFinite(pc.readyH) || !(pc.k > 0)) return null;
  const te = effP(L) * pc.readyH;                       // ore "equivalenti" gia' fatte alla temperatura attuale
  const now = Date.now();
  return { a: now + Math.max(0, pc.tm + T_FINE_EXP / pc.k - te) * 3600e3, b: now + Math.max(0, pc.tm + T_PICCO / pc.k - te) * 3600e3,
           src: `dal modello a ${fmt(T, 0)} °C${lagging(L) ? ' · ancora in latenza' : ''}` };
}
function renderEta(L) {
  const run = S.runs.find((r) => r.id === L.run);
  S.etaMs = null; S.etaEnd = null; $('mEtaStart').textContent = '';
  if (!L.run || !run) { $('mEta').textContent = '—'; $('mEtaSub').textContent = ''; return; }
  $('mEtaStart').textContent = 'inizio ' + hhmm(run.start);
  if (L.fase === 'OLTRE APICE' || L.fase === 'DECADIMENTO') { $('mEta').innerHTML = '<span class="txt-bad">subito</span>'; $('mEtaSub').textContent = 'ha superato il picco: ogni ora in più allunga la latenza del prossimo ciclo'; S.etaMs = Date.now(); return; }
  const w = refreshWindow(L, run);
  if (L.fase === 'DECELERAZIONE' || L.fase === 'PRONTO') {
    $('mEta').textContent = 'ora';
    $('mEtaSub').textContent = (L.fase === 'PRONTO' ? 'è al picco: ultimo momento buono' : 'fase esponenziale finita') + (w ? ` · picco verso le ${hhmm(w.b)}` : '');
    S.etaMs = Date.now(); S.etaEnd = w ? w.b : null; return;
  }
  if (!w) { $('mEta').textContent = '—'; $('mEtaSub').textContent = 'dati insufficienti'; return; }
  S.etaMs = w.a; S.etaEnd = w.b;
  $('mEta').textContent = `${hhmm(w.a)}–${new Date(w.b).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}`;
  const tg = L.oreTarget > 0 ? run.start + L.oreTarget * 3600e3 : null;
  const dd = tg ? (w.a - tg) / 60000 : null;
  $('mEtaSub').textContent = 'fine esponenziale → picco · ' + w.src + (dd != null ? (Math.abs(dd) < 20 ? ' · in orario' : dd < 0 ? ` · ${fmtDur(-dd / 60)} prima dell'obiettivo` : ` · ${fmtDur(dd / 60)} dopo l'obiettivo`) : '');
}

// ---- suggerimento del prossimo rinfresco
function renderNext(L) {
  const box = $('nextBox'), cal = getCal(), h = health(cal);
  const done = S.runs.filter((r) => r.status === 'done' && r.outcome !== 'problema_tecnico' && num(r.peakV)).sort((a, b) => b.start - a.start);
  const best = [...done].sort((a, b) => b.peakV - a.peakV)[0], last = done[0];
  const run = S.runs.find((r) => r.id === L?.run);
  const Rb = best ? best.ratio : 2, idr = run?.idr || last?.idr || 45;
  const weak = !h || h.speed < 0.9 || (last && last.peakV < 2.3);
  const out = [];
  if (run && L) {
    if (lagging(L)) out.push(`<div class="alert warn"><b>Ancora in latenza</b>Dopo ${fmtDur(L.ore)} il volume è a ×${fmt(L.V, 2)}: a ${fmt(L.tset, 0)} °C il lievito non sta partendo. Alza il setpoint a 26 °C (Modifica setpoint) per svegliarlo, oppure rinfresca di nuovo.</div>`);
    out.push(S.etaMs ? `<p><b>Quando:</b> rinfresca quando finisce la fase esponenziale, previsto alle <b>${hhmm(S.etaMs)}</b>${S.etaEnd ? `, e comunque entro il picco verso le <b>${hhmm(S.etaEnd)}</b>` : ''}. Oltre il picco il lievito si acidifica e il ciclo successivo parte con una latenza più lunga. Per anticipare o ritardare usa «Modifica setpoint».</p>`
      : '<p><b>Quando:</b> appena la fase passa a «pronto» (vedi sopra).</p>');
  } else out.push('<p><b>Quando:</b> appena puoi: nessun ciclo è in corso.</p>');
  const adv = consiglia(S.runs, cal); S.adv = adv;
  out.push(advisorHtml(adv));
  proponiDosi(adv, false); inviaDosiLcd(adv, L);
  const rows = [6, 10, 16].map((o) => advise(cal, o, idr, [Rb])[0]);
  out.push(`<p class="small muted">Temperatura per il rinfresco 1 : ${Rb} (acqua ${idr}%) se lo vuoi pronto tra: ` + rows.map((r, i) => `${[6, 10, 16][i]} h → ${r.feasible ? fmt(r.Treq, 1) + ' °C' : (r.early ? 'troppo lento' : 'troppo rapido')}`).join(' · ') + '</p>');
  box.className = ''; box.innerHTML = out.join('');
  const bu = $('btnUsaCons'); if (bu) bu.onclick = () => applyAdvice(S.adv);
}
function advisorHtml(a) {
  const st = a.stato, rr = Number.isInteger(a.R) ? a.R : a.R.toFixed(1).replace('.', ',');
  return `<div class="advice"><h4>${esc(a.titolo)}</h4>
    <p class="small muted">Stato del lievito: <b>${esc(st.label)}</b> — ${esc(st.detail)}</p>
    <p><b>Rinfresco consigliato:</b> 1 : ${rr}, acqua ${fmt(a.idr, 0)}%, a <b>${fmt(a.T, 0)} °C</b>${a.ore ? ` → pronto dopo circa ${fmtDur(a.ore)}` : ''}.<br><b>Quando prenderlo:</b> ${esc(a.quando)}</p>
    <ul>${a.motivi.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>
    <p><button type="button" class="btn small" id="btnUsaCons">Usa nel nuovo rinfresco</button> <span class="muted small">Puoi cambiare tutto: se la scelta è poco adatta ti avviso, poi decidi tu.</span></p>
    <details class="src"><summary>Fonti e limiti</summary><ul>${FONTI_RINFRESCO.map(([t, u]) => `<li><a href="${u}" target="_blank" rel="noopener">${esc(t)}</a></li>`).join('')}</ul>
    <p class="muted">La letteratura non indica ore o temperature precise per rinfrescare: queste soglie sono prudenti e il programma le confronta con i tuoi cicli. Acetico o lattico non si misura dalla curva: lo deduce dall'odore che indichi a fine ciclo e dall'esito.</p></details></div>`;
}
// ---- dosi del rinfresco: grammi di default, obiettivo 100/120/150 g di lievito
const target = () => +$('fTarget').value || 120;
function doseSet(tot, R, idr) {                 // grammi interi di lievito, farina, acqua per ottenere circa "tot" g
  const S = Math.max(1, Math.round(tot / (1 + R + (R * idr) / 100))), F = Math.round(S * R), W = Math.round((F * idr) / 100);
  return { S, F, W, M: S + F + W };
}
function mettiDosi(d) { $('fGs').value = d.S; $('fGf').value = d.F; $('fGw').value = d.W; }
function proponiDosi(a, forza) {                // pre-compila dosi e temperatura (se non le hai gia' toccate)
  if (!forza && $('formNuovo').dataset.touched === '1') return;
  document.querySelector('input[name=modo][value=dosi]').checked = true;
  mettiDosi(doseSet(target(), a.R, a.idr));
  document.querySelector('input[name=plan][value=fissa]').checked = true;
  $('fTset').value = Math.min(29, Math.max(4, a.T));
  ['fGs', 'fTset'].forEach((i) => $(i).dispatchEvent(new Event('input')));
}
let lcdBusy = false;
async function inviaDosiLcd(a, L) {             // manda al display della scheda le dosi per 100/120/150 g
  const online = L && Date.now() / 1000 - L.ts < 300;
  if (!online || lcdBusy) return;
  const d = [100, 120, 150].map((t) => { const x = doseSet(t, a.R, a.idr); return [t, x.S, x.F, x.W]; });
  const pay = { T: +a.T, R: +a.R, idr: +a.idr, d }, key = JSON.stringify(pay);
  let old = ''; try { old = localStorage.getItem('lcdDosi') || ''; } catch (e) { /* ignore */ }
  if (old === key) return;
  lcdBusy = true;
  try { const r = await db.sendCmd('dosi', pay); if (r.ok) { try { localStorage.setItem('lcdDosi', key); } catch (e) { /* ignore */ } } } finally { lcdBusy = false; }
}
function applyAdvice(a) { proponiDosi(a, true); $('formNuovo').dataset.touched = ''; showTab('nuovo'); toast(`Precompilato: ${target()} g di lievito, 1 : ${a.R}, acqua ${a.idr}%, ${fmt(a.T, 0)} °C`); }
function cambiaModo() {                         // passando da dosi a percentuali (e viceversa) i valori si convertono
  const setSel = (id, idc, v) => { const sel = $(id); const o = [...sel.options].find((x) => x.value !== 'custom' && +x.value === +v); if (o) sel.value = o.value; else { sel.value = 'custom'; $(idc).value = v; } };
  if (dosi()) { const S0 = +$('fStarter').value, R = getRsel(), idr = getIdrSel(); if (S0 > 0 && R > 0 && idr > 0) mettiDosi(doseSet(S0 * (1 + R + (R * idr) / 100), R, idr)); }
  else { const s0 = +$('fGs').value, f = +$('fGf').value, w = +$('fGw').value; if (s0 > 0 && f > 0) { $('fStarter').value = s0; setSel('fR', 'fRc', +(f / s0).toFixed(2)); if (w > 0) setSel('fIdr', 'fIdrc', Math.round((100 * w) / f)); } }
}
const getRsel = () => ($('fR').value === 'custom' ? +$('fRc').value : +$('fR').value);
const getIdrSel = () => ($('fIdr').value === 'custom' ? +$('fIdrc').value : +$('fIdr').value);

// ---- nuovo rinfresco: masse dell'impasto e volume iniziale consigliato
const dosi = () => document.querySelector('input[name=modo]:checked').value === 'dosi';
const getStarter = () => (dosi() ? +$('fGs').value : +$('fStarter').value);
const getR = () => (dosi() ? +$('fGf').value / +$('fGs').value : $('fR').value === 'custom' ? +$('fRc').value : +$('fR').value);
const getIdr = () => (dosi() ? (100 * +$('fGw').value) / +$('fGf').value : $('fIdr').value === 'custom' ? +$('fIdrc').value : +$('fIdr').value);
function syncCustom() {
  const d = dosi();
  ['lR', 'lIdr', 'lSt'].forEach((i) => { $(i).hidden = d; }); ['lG1', 'lG2', 'lG3'].forEach((i) => { $(i).hidden = !d; });
  if (d) { $('fRc').hidden = true; $('fIdrc').hidden = true; return; }
  $('fRc').hidden = $('fR').value !== 'custom'; $('fIdrc').hidden = $('fIdr').value !== 'custom'; }
function renderMix() {
  syncCustom();
  const R = getR(), idr = getIdr(), S = getStarter(), box = $('fMix');
  if (!(S > 0) || !(R > 0) || !(idr > 0)) { box.innerHTML = ''; return; }
  const d = doughMass(S, R, idr), dk = densityK(S_runs()), rho = rhoAdditive(S, R, idr) * dk.k, vol = volumeSuggerito(S, R, idr, dk.k);
  const manual = $('fVol0').dataset.manual === '1';
  box.innerHTML = `<div class="grid g3">
    <div class="card metric"><div class="label">Farina</div><div class="val">${fmt(d.F, 0)} g</div><div class="muted">acqua ${fmt(d.W, 0)} g</div></div>
    <div class="card metric"><div class="label">Massa totale</div><div class="val">${fmt(d.M, 0)} g</div><div class="muted">${fmt(d.x * 100, 1)}% di lievito sul totale · ${fmt(d.xFarina * 100, 0)}% sulla farina</div></div>
    <div class="card metric"><div class="label">Volume consigliato</div><div class="val">${fmt(vol, 0)} ml</div><div class="muted">densità ${fmt(rho, 2)} g/ml${dk.n ? ` · calibrata su ${dk.n} ciclo${dk.n > 1 ? 'i' : ''}` : ' · stima da farina, acqua e lievito'}</div></div></div>
    ${manual && Math.abs(+$('fVol0').value - vol) > 1 ? '<p class="small muted">Hai scritto un volume diverso da quello calcolato: <button type="button" id="btnVolAuto" class="btn small">usa il calcolato</button></p>' : ''}`;
  if (!manual) $('fVol0').value = Math.round(vol);
  const b = $('btnVolAuto'); if (b) b.onclick = () => { $('fVol0').dataset.manual = ''; renderMix(); };
}
const S_runs = () => S.runs;

// ---- nuovo rinfresco: previsione bidirezionale (tempo <-> temperatura)
function delayInfo(cal) {                       // ritardo: ore gia' trascorse dal rinfresco prima di avviare il ciclo, con la dose termica che hanno gia' dato
  const h = Math.max(0, +$('fDelay').value || 0), T = +$('fTinit').value || (num(S.live?.tin) ? S.live.tin : 22);
  return { h, T, dose: h > 0 ? h * kT(T) : 0, p: h > 0 && cal.dose ? Math.min(0.9, h * kT(T) / cal.dose.readyD) : 0 };
}
function renderNuovoForecast() {
  syncCustom();
  const R = getR(), idr = getIdr(), cal = getCal();
  if (!(R > 0) || !(idr > 0)) { $('fPrev').textContent = 'Inserisci rapporto e acqua.'; return { T: NaN, ore: NaN, preOn: false }; }
  const plan = document.querySelector('input[name=plan]:checked').value;
  $('fOre').disabled = plan !== 'durata'; $('fTset').disabled = plan !== 'fissa';
  const preOn = !$('preBox').hidden && $('fPre').checked, preT = +$('fPreT').value, preH = +$('fPreH').value;
  const dl = delayInfo(cal);
  const p0 = Math.min(0.95, dl.p + (preOn && preT > 0 ? preH / predictCurve(cal, R, idr, preT).readyH : 0));
  const pr = (T) => predictCurve(cal, R, idr, T).readyH;
  let T, ore, txt = '';
  const fake = { ratio: R, idr };
  if (plan === 'durata') {
    ore = +$('fOre').value;
    T = tempForRemaining(fake, preOn ? p0 : dl.p, preOn ? ore - preH : ore);
    $('fTcalc').value = Number.isFinite(T) ? T.toFixed(1) : '';
    $('fOcalc').value = ore ? ore.toFixed(1) : '';
  } else {
    T = +$('fTset').value;
    ore = (preOn ? preH : 0) + (1 - p0) * pr(T);
    $('fOcalc').value = Number.isFinite(ore) ? ore.toFixed(1) : '';
    $('fTcalc').value = T || '';
  }
  const cold = Number.isFinite(T) && T < 18;
  $('preBox').hidden = !cold;
  if (Number.isFinite(T) && Number.isFinite(ore)) {
    txt = `Previsione: fine fase esponenziale (da rinfrescare) ${fmtDur(ore)} dopo l'avvio${dl.h > 0 ? ` (il lievito ha già ${fmtDur(dl.h)} di vita)` : ''}, cioè alle ${hhmm(Date.now() + ore * 3600e3)}, a ${fmt(T, 1)} °C` + (preOn && cold ? ` (dopo ${fmtDur(preH)} a ${fmt(preT, 0)} °C)` : '') + `. Incertezza ±${fmt(cal.spread * 100, 0)}%.`;
    if (T < 20) txt += ' Sotto 20 °C la previsione è meno affidabile: nei cicli freddi il ritardo è stato più lungo del previsto (fino a +30–80%).';
    if (T < TLIM.min) txt += ` Attenzione: sotto ${TLIM.min} °C la cella non arriva.`;
    if (T > TLIM.max) txt += ` Attenzione: oltre ${TLIM.max} °C la cella non arriva: serve più tempo.`;
  }
  $('fPrev').textContent = txt;
  const jw = giudicaScelta(S.runs, R, idr, T);
  $('fAdvWarn').innerHTML = jw.map(([k, m]) => `<div class="alert ${k}"><b>Attenzione</b>${esc(m)}</div>`).join('');
  return { T, ore, preOn: preOn && cold, preT, preH };
}

// ---- passaggio programmato dopo il preriscaldo (lo comanda la pagina)
const pre = { busy: false };
async function preheatTick(L, run) {
  const ph = run?.preheat;
  if (!ph || ph.done || pre.busy || L.run !== run.id || Date.now() < ph.until) return;
  pre.busy = true;
  try {
    let T = ph.plan === 'fissa' ? ph.tfinal : tempForRemaining(run, effP(L), Math.max(0.5, (ph.endAt - Date.now()) / 3600e3));
    if (!Number.isFinite(T)) T = ph.tfinal || 20;
    T = Math.min(29, Math.max(4, Math.round(T * 2) / 2));
    const r = await db.sendCmd('setpoint', { tset: T });
    if (r.ok) { await db.updateRun(run.id, { 'preheat/done': true, 'preheat/switchedAt': Date.now(), 'preheat/tset': T }); toast(`Fine preriscaldo: setpoint ${fmt(T, 1)} °C`); }
  } finally { pre.busy = false; }
}

// ---- al pronto: raffreddamento automatico (lo comanda la pagina)
const cold = { busy: false };
const FASI_PICCO = ['PRONTO', 'OLTRE APICE', 'DECADIMENTO'];
async function coldTick(L, run) {
  const ac = run?.autoCold;
  if (!ac || !ac.on || ac.done || cold.busy || L.run !== run.id) return;
  if (run.preheat && !run.preheat.done) return;
  const P = progress(L), rr = rateRel(S.growD);
  let fire = FASI_PICCO.includes(L.fase), why = '';
  if (ac.mode === 'vel') {                          // nuovo criterio: velocita' di crescita scesa al x% del massimo (dopo il massimo), volume >= x1,3, per almeno 10 min
    const ok = rr && rr.passed && rr.rel <= (ac.at || 50) / 100 && num(L.V) && L.V >= 1.3;
    if (ok) { cold.since = cold.since || Date.now(); if (Date.now() - cold.since >= 600e3) fire = true; } else cold.since = 0;
    // 08/12: dai cicli reali la velocita' non cala piano: resta alta fino al picco e poi crolla, quindi il solo 50% arriva tardi.
    // Rete di sicurezza: fine della fase esponenziale prevista dal modello (avanzamento 100%) oppure volume gia' sceso sotto il massimo.
    if (num(L.V) && L.V >= 1.3 && P >= 1) { fire = true; why = 'fine fase esponenziale prevista'; }
    const vmx = Math.max(...(S.runSeries || []).filter((x) => num(x.vf)).map((x) => x.vf), 0);
    if (num(L.V) && L.V >= 1.3 && L.V < vmx - 0.04) { fire = true; why = 'il volume ha superato il picco'; }
  } else fire = fire || (P >= (ac.at || 100) / 100 && num(L.V) && L.V >= 1.5);
  if (!fire) return;
  cold.busy = true;
  try {
    const T = Math.min(18, Math.max(4, ac.t || 7));
    const r = await db.sendCmd('setpoint', { tset: T });
    if (r.ok) {
      await db.updateRun(run.id, { 'autoCold/done': true, 'autoCold/doneAt': Date.now(), 'autoCold/from': num(L.tset) ? L.tset : null, 'autoCold/rel': rr ? +rr.rel.toFixed(3) : null, 'autoCold/V': num(L.V) ? +L.V.toFixed(3) : null, 'autoCold/P': +P.toFixed(3) });
      toast(`Pronto: cella portata a ${fmt(T, 1)} °C`);
      logEv('autocold', 'act', 'Cella portata al freddo', `${why ? why[0].toUpperCase() + why.slice(1) : 'Velocità di crescita al ' + (rr ? fmt(rr.rel * 100, 0) : '—') + '% del massimo'} (×${fmt(L.V, 2)}): setpoint a ${fmt(T, 1)} °C. Rinfresca quando puoi.`, 'rinfresco', { run: run.id });
    }
  } finally { cold.busy = false; }
}
const rateInfoNow = () => rateRel(S.growD);
function renderCold(L, run) {
  const b = $('btnCold'), info = $('coldInfo'), ac = run?.autoCold;
  b.hidden = !run; if (!run) { info.textContent = ''; return; }
  info.textContent = ac?.on ? (ac.done ? `Raffreddamento automatico: cella portata a ${fmt(ac.t, 1)} °C alle ${hhmm(ac.doneAt)}.` : (ac.mode === 'vel' ? `Quando la velocità di crescita scende al ${fmt(ac.at, 0)}% del massimo la cella passa a ${fmt(ac.t, 1)} °C (o a fine fase esponenziale prevista, o se il volume ha superato il picco).${(() => { const r = rateInfoNow(); return r ? ` Ora è al ${fmt(Math.max(0, r.rel) * 100, 0)}%${r.passed ? '' : ' (sta ancora accelerando)'}.` : ''; })()}` : `Al pronto (avanzamento ${fmt(ac.at, 0)}%) la cella passa a ${fmt(ac.t, 1)} °C.`)) : 'Raffreddamento automatico non attivo.';
}
function openCold() {
  const run = S.runs.find((r) => r.id === S.live?.run); if (!run) return;
  const ac = run.autoCold || {};
  $('cdOn').checked = !!ac.on && !ac.done; $('cdT').value = ac.t || 7; $('cdP').value = ac.mode === 'vel' ? ac.at : 50;
  $('cdMsg').textContent = ac.done ? 'Il raffreddamento è già scattato: se lo riattivi, scatterà di nuovo al prossimo controllo.' : '';
  $('dlgCold').showModal();
}
async function saveCold(ev) {
  if (ev.submitter?.value !== 'si') return;
  const run = S.runs.find((r) => r.id === S.live?.run); if (!run) return;
  const t = +$('cdT').value, at = +$('cdP').value;
  if (!(t >= 4 && t <= 18) || !(at >= 20 && at <= 90)) { toast('Temperatura 4–18 °C, velocità 20–90% del massimo'); return; }
  await db.updateRun(run.id, { 'autoCold/on': $('cdOn').checked, 'autoCold/t': t, 'autoCold/at': at, 'autoCold/mode': 'vel', 'autoCold/done': false });
  toast($('cdOn').checked ? `Raffreddamento a ${fmt(t, 1)} °C quando la velocità scende al ${fmt(at, 0)}% del massimo` : 'Raffreddamento automatico disattivato');
}

// ---- piano a durata: la pagina riadatta il setpoint ogni 10 minuti per arrivare al pronto all'ora scelta
const plan = { busy: false, last: 0 };
async function planTick(L, run) {
  if (!run || run.plan !== 'durata' || !(run.oreTarget > 0) || plan.busy || L.run !== run.id) return;
  if (run.preheat && !run.preheat.done) return;
  if (run.autoCold?.done) return;
  if (Date.now() - plan.last < 600e3 || !num(L.tset) || L.fase === 'DECELERAZIONE' || L.fase === 'PRONTO') return;
  const rem = (run.start + run.oreTarget * 3600e3 - Date.now()) / 3600e3;
  if (rem < 0.4) return;
  const T = tempForRemaining(run, effP(L), rem);
  if (!Number.isFinite(T)) return;
  const Tn = Math.min(29, Math.max(TLIM.min, Math.round(T * 2) / 2));
  plan.last = Date.now();
  if (Math.abs(Tn - L.tset) < 0.5) return;
  plan.busy = true;
  try { const r = await db.sendCmd('setpoint', { tset: Tn }); if (r.ok) toast(`Piano: setpoint ${fmt(Tn, 1)} °C per arrivare all'ora scelta`); } finally { plan.busy = false; }
}
// una tantum: calcola la dose dei cicli conclusi che ne sono privi (serve alla calibrazione)
let doseBusy = false;
async function backfillDose() {
  if (doseBusy) return; doseBusy = true;
  try {
    for (const r of S.runs.filter((x) => x.status === 'done' && !x.dose && x.vol0 > 0 && x.end - x.start > 4 * 3600e3)) {
      const rows = await db.series(r.id, 6000);
      const d = doseStats(rows, r.vol0, r.start, r.delayDose || 0);
      await db.updateRun(r.id, { dose: d || { none: true } });
    }
  } catch (e) { /* riprova al prossimo caricamento */ } finally { doseBusy = false; }
}

// ---- modifica setpoint dalla prima pagina
function updSetp() {
  const L = S.live, run = S.runs.find((r) => r.id === L?.run); if (!run) return null;
  const mode = document.querySelector('input[name=spm]:checked').value, P = effP(L);
  $('spT').disabled = mode !== 't'; $('spH').disabled = mode !== 'h';
  let T, when;
  if (mode === 't') { T = +$('spT').value; const rem = remainH(run, T, P); when = Date.now() + rem * 3600e3; $('spEta1').textContent = Number.isFinite(when) ? hhmm(when) : '—'; }
  else { const tg = new Date($('spH').value).getTime(); T = tempForRemaining(run, P, (tg - Date.now()) / 3600e3); when = tg; $('spT2').textContent = Number.isFinite(T) ? fmt(Math.round(T * 2) / 2, 1) + ' °C' : '—'; }
  let m = '';
  if (Number.isFinite(T)) { if (T < TLIM.min) m = `Sotto ${TLIM.min} °C la cella non arriva.`; else if (T > TLIM.max) m = `Oltre ${TLIM.max} °C la cella non arriva: il pronto sarà più tardi.`; }
  if (lagging(L)) m += ' Il lievito è ancora in latenza: la previsione è prudente.';
  $('spMsg').textContent = m;
  return Number.isFinite(T) ? Math.min(29, Math.max(4, Math.round(T * 2) / 2)) : null;
}
function openSetp() {
  const L = S.live; if (!L?.run) return;
  $('spT').value = num(L.tset) ? L.tset : 22;
  const d = new Date(S.etaMs || Date.now() + 3 * 3600e3); d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  $('spH').value = d.toISOString().slice(0, 16);
  document.querySelector('input[name=spm][value=t]').checked = true;
  updSetp(); $('dlgSet').showModal();
}

// ================================================================== eventi, registro e notifiche
// Ogni condizione (guasto, sensore muto, scheda offline...) ha uno stato in logState/<codice>. Quando cambia, il primo client
// che registra il cambio (transazione) scrive una riga in log/ e, se attivo, manda la notifica ntfy: niente doppioni con piu' pagine aperte.
const EV = { busy: false, last: 0, ntfy: null };
const LV = { bad: 'guasto', warn: 'attenzione', ok: 'ok', info: 'info', act: 'azione' };
function conditions(L) {
  const age = Date.now() / 1000 - L.ts, c = {};
  c.offline = [age > 300, 'bad', 'Scheda offline', `nessun dato da ${fmtDur(age / 3600)}: alimentazione o WiFi`, 'Scheda di nuovo online'];
  if (age > 300) return c;                                            // con la scheda offline le altre condizioni non sono affidabili
  c.fault = [!!L.fault && !/sensore/.test(L.faultMsg || ''), 'bad', 'Regolazione ferma', L.faultMsg || 'guasto', 'Regolazione ripartita'];
  c.laser = [L.laserOk === false || !num(L.d), 'bad', 'Laser senza misura', L.laserOk === false ? 'VL53L0X non trovato' : 'lettura non valida', 'Laser di nuovo attivo'];
  c.dht = [!num(L.tin) || (L.fault && /sensore/.test(L.faultMsg || '')), 'bad', 'DHT11 muto', 'il sensore interno non risponde: la cella non è regolata', 'DHT11 di nuovo attivo'];
  c.govee = [!(L.gAgeS >= 0 && L.gAgeS < 1800), 'warn', 'Govee non aggiornato', `ultimo dato ${num(L.gAgeS) && L.gAgeS > 0 ? fmtDur(L.gAgeS / 3600) : 'assente'}`, 'Govee di nuovo aggiornato'];
  c.tuya = [L.mode === 'controllo' && !!L.tuya && L.tuya !== 'ok', 'bad', 'Ciabatta non raggiungibile', `stato: ${L.tuya}`, 'Ciabatta di nuovo raggiungibile'];
  return c;
}
async function logEv(code, lvl, title, msg, notify, extra = {}) {
  const e = { t: Date.now(), code, lvl, title, msg, src: 'pagina', ...extra };
  try { await db.addLog(e); } catch (err) { console.warn('log', err); }
  if (notify) sendNtfy(e, notify);
}
async function checkEvents(L) {
  if (!L || EV.busy || DEMO || Date.now() - EV.last < 30000) return;
  EV.busy = true; EV.last = Date.now();
  try {
    const fwNuovo = parseFloat(L.fw) >= 2.11;                       // dal 2.11 guasti, riavvii e rinfreschi li registra e notifica la scheda
    const cond = conditions(L);
    for (const [code, [on, lvl, title, msg, offTitle]] of Object.entries(cond)) {
      if (fwNuovo && code !== 'offline') continue;
      if (await db.claim(code, on)) await logEv(code, on ? lvl : 'ok', on ? title : offTitle, on ? msg : '', 'guasti');
    }
    // riavvio della scheda: il contatore 'up' riparte da zero
    if (!fwNuovo && num(L.up) && Date.now() / 1000 - L.ts < 300) {
      const boot = Math.round((L.ts - L.up) / 60) * 60;                   // istante del riavvio, al minuto
      const prev = await db.getState('boot');
      if (prev && Math.abs(boot - prev) > 120 && await db.once('boot_' + boot))
        await logEv('reboot', 'warn', 'Scheda riavviata', `alle ${hhmm(boot * 1000)}${L.rst ? ' · motivo: ' + L.rst : ''}`, 'guasti');
      if (!prev || Math.abs(boot - prev) > 120) await db.setState('boot', boot);
    }
    // azioni sul ciclo: rinfresco a fine esponenziale e ultimo momento al picco
    const run = S.runs.find((r) => r.id === L.run);
    if (run && !fwNuovo) {
      const fineExp = L.fase === 'DECELERAZIONE' || L.fase === 'PRONTO' || (S.etaMs && Date.now() >= S.etaMs && L.V > 1.3);
      const picco = L.fase === 'PRONTO' || L.fase === 'OLTRE APICE' || (S.etaEnd && Date.now() >= S.etaEnd && L.V > 1.3);
      const oltre = L.fase === 'OLTRE APICE' || L.fase === 'DECADIMENTO';
      if (fineExp && await db.once('rinf_' + run.id)) await logEv('rinfresca', 'act', 'Rinfresca il lievito', `fase esponenziale finita (×${fmt(L.V, 2)}). Rinfresca entro il picco${S.etaEnd ? ', verso le ' + hhmm(S.etaEnd) : ''}.`, 'rinfresco', { run: run.id });
      if (picco && await db.once('picco_' + run.id)) await logEv('picco', 'act', 'Ultimo momento per rinfrescare', `il lievito è al picco (×${fmt(L.V, 2)}): da qui inizia a calare.`, 'rinfresco', { run: run.id });
      if (oltre && await db.once('oltre_' + run.id)) await logEv('oltre', 'bad', 'Oltre il picco', `il volume sta calando: rinfresca appena puoi.`, 'rinfresco', { run: run.id });
      if (S.etaMs && !fineExp && S.etaMs - Date.now() < 3600e3 && S.etaMs > Date.now() && await db.once('pre_' + run.id))
        await logEv('preavviso', 'info', 'Rinfresco tra meno di un\'ora', `fine esponenziale prevista alle ${hhmm(S.etaMs)}.`, 'rinfresco', { run: run.id });
    }
  } catch (e) { console.warn('eventi', e); }
  finally { EV.busy = false; }
}
async function loadNtfy() { if (!EV.ntfy) { try { EV.ntfy = (await db.getCfg('ntfy')) || {}; } catch (e) { EV.ntfy = {}; } } return EV.ntfy; }
async function sendNtfy(e, kind) {
  const c = await loadNtfy();
  if (!c.topic || (kind === 'guasti' && c.guasti === false) || (kind === 'rinfresco' && c.rinfresco === false)) return false;
  const pr = (c.sveglia && (kind === 'rinfresco' || kind === 'sveglia') && (e.lvl === 'bad' || e.lvl === 'act')) ? 5 : e.lvl === 'bad' ? 4 : e.lvl === 'act' ? 4 : 3;
  const tags = e.lvl === 'bad' ? ['warning'] : e.lvl === 'act' ? ['bread'] : e.lvl === 'ok' ? ['white_check_mark'] : ['information_source'];
  try {
    const r = await fetch('https://ntfy.sh/', { method: 'POST', body: JSON.stringify({ topic: c.topic, title: 'Lievitatore: ' + e.title, message: e.msg || e.title, priority: pr, tags, click: location.origin + location.pathname }) });
    return r.ok;
  } catch (err) { console.warn('ntfy', err); return false; }
}
function evLine(e) {
  const d = new Date(e.t);
  return `<span class="lv-${e.lvl === 'act' ? 'warn' : e.lvl}">●</span> ${d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit' })} ${d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })} · <b>${esc(e.title)}</b>${e.msg ? ' — ' + esc(e.msg) : ''}${e.src && e.src !== 'pagina' ? ` <span class="small">(${esc(e.src)})</span>` : ''}`;
}
function renderLog(list) {
  S.log = list;
  $('evRecent').innerHTML = list.slice(0, 4).map((e) => `<div>${evLine(e)}</div>`).join('');
  $('logTable').innerHTML = '<tr><th>Quando</th><th>Evento</th><th>Dettaglio</th><th>Fonte</th></tr>' + list.map((e) =>
    `<tr><td>${fmtDT(e.t)}</td><td class="lv-${e.lvl === 'act' ? 'warn' : e.lvl}"><b>${esc(e.title)}</b></td><td>${esc(e.msg || '')}</td><td>${esc(e.src || '')}</td></tr>`).join('');
}
function logCsv() {
  const q = (x) => '"' + String(x ?? '').replace(/"/g, '""') + '"';
  const rows = [['data_ora', 'codice', 'livello', 'evento', 'dettaglio', 'fonte', 'ciclo'].join(';')].concat((S.log || []).map((e) =>
    [new Date(e.t).toLocaleString('it-IT'), e.code, LV[e.lvl] || e.lvl, e.title, e.msg, e.src, e.run].map(q).join(';')));
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + rows.join('\n')], { type: 'text/csv' }));
  a.download = 'registro-lievitatore.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function initNtfyUi() {
  const c = await loadNtfy();
  $('ntfyTopic').value = c.topic || ('lievitatore-' + Math.random().toString(36).slice(2, 10));
  $('ntfyGuasti').checked = c.guasti !== false; $('ntfyRinf').checked = c.rinfresco !== false; $('ntfySveglia').checked = !!c.sveglia;
  $('ntfyMsg').textContent = c.topic ? `Attive sul canale «${c.topic}».` : 'Non ancora attive: scegli il canale e salva.';
}

function renderHero(L) {
  const run = S.runs.find((r) => r.id === L.run), P = L.run ? progress(L) : 0;
  const tgt = !run ? null : L.oreTarget > 0 ? L.oreTarget : (S.etaMs ? (S.etaMs - run.start) / 3600e3 : null);
  const over = tgt && L.ore > tgt ? L.ore - tgt : 0;
  $('tempoCiclo').innerHTML = L.run ? `${fmtDur(L.ore)}${tgt ? ' su ' + fmtDur(tgt) : ''}${over > 0.05 ? ` <span class="txt-bad">+${fmtDur(over)}</span>` : ''}` : '—';
  const tot = Math.max(1, P);
  $('barTempo').style.width = L.run ? Math.min(100, (Math.min(P, 1) / tot) * 100) + '%' : '0';
  $('barOver').style.width = L.run && P > 1 ? ((P - 1) / tot) * 100 + '%' : '0';
}
function renderLive() {
  const L = S.live, age = L ? Date.now() / 1000 - L.ts : Infinity;
  const c = $('conn'); c.className = 'chip ' + (age < 180 ? 'ok' : L ? 'bad' : '');
  c.textContent = !L ? 'in attesa' : age < 180 ? `aggiornato ${Math.max(0, Math.round(age))} s fa` : `offline da ${fmtDur(age / 3600)}`;
  $('alerts').innerHTML = alerts(L).map(([k, t, x]) => `<div class="alert ${k}"><b>${t}</b>${x}</div>`).join('');
  if (!L) return;
  setTimeout(() => checkEvents(L), 0);
  $('faseNome').textContent = L.fase || '—'; $('faseSub').textContent = FASE_TXT[L.fase] || '';
  $('mVol').textContent = num(L.vol) ? `${fmt(L.vol, 0)} ml` : '—'; $('mV').textContent = [num(L.V) ? `V/V₀ ${fmt(L.V, 2)}` : '', num(L.d) ? `laser ${fmt(L.d, 0)} mm` : ''].filter(Boolean).join(' · ');
  $('mS').textContent = num(S.sGrow) ? fmt(S.sGrow, 2) : (num(L.S) ? fmt(L.S, 2) : '—');
  $('mAum').textContent = num(L.V) && L.run ? `×${fmt(L.V, 2)}` : '—';
  $('mAumSub').textContent = num(L.V) && L.run ? `${L.V >= 1 ? '+' : ''}${fmt((L.V - 1) * 100, 0)}% sul volume iniziale` : '';
  const r0 = S.runs.find((r) => r.id === L.run); $('mV0').textContent = r0?.vol0 ? fmt(r0.vol0, 0) : '—';
  $('mTin').textContent = num(L.tin) ? `${fmt(L.tin)} °C` : '—';
  $('mHin').textContent = num(L.hext) ? `stanza ${fmt(L.text, 1)} °C · UR ${fmt(L.hext, 0)}%` : (num(L.hin) ? `UR ${fmt(L.hin, 0)}%` : '');
  $('mTimp').textContent = num(L.timp) ? `${fmt(L.timp)} °C` : '—';
  $('mTimpSub').textContent = !num(L.timp) ? (L.dsN === 1 ? 'trovata una sola sonda DS18B20' : 'sonda non collegata') : (L.casc ? `${L.pre ? 'preriscaldo' : 'a regime'} · aria cella ${fmt(L.tcelset, 1)} °C · τ ${fmtDur(L.tau / 3600)}${L.tauOk ? '' : ' (stima)'}${num(L.qW) && L.pre ? ` · ${fmt(Math.max(0, L.qW), 2)} W all'impasto` : ''}` : (num(L.tin) ? `Δ ${fmt(L.timp - L.tin)} °C rispetto alla cella` : ''));
  $('mTg').textContent = num(L.tg) ? `${fmt(L.tg)} °C` : '—';
  $('mTgSub').textContent = num(L.tg) ? `UR ${fmt(L.hg, 0)}% · ${L.gAgeS >= 0 ? Math.round(L.gAgeS / 60) + ' min fa' : ''}${L.gbat >= 0 ? ' · batt. ' + L.gbat + '%' : ''}${num(L.tin) ? ' · Δ ' + fmt(L.tg - L.tin) + ' °C' : ''}` : 'non ricevuto (cloud Govee)';
  $('mPow').textContent = num(L.powerW) ? `${fmt(L.powerW, 1)} W` : '—';
  $('mVolt').textContent = num(L.volt) ? `${fmt(L.volt, 0)} V · ciabatta ${L.tuya || ''}` : (L.tuya ? `ciabatta ${L.tuya}` : '');
  $('srcDht').classList.toggle('on', L.fonte !== 'govee'); $('srcGov').classList.toggle('on', L.fonte === 'govee');
  $('mText').textContent = num(L.text) ? `${fmt(L.text)} °C` : '—';
  $('mTextAge').textContent = L.textFixed ? 'valore impostato' : (L.extAgeMin >= 0 ? `aggiornata ${L.extAgeMin} min fa` : 'non ancora letta');
  if (document.activeElement !== $('sText') && num(L.text) && !$('sText').value) $('sText').value = L.text;
  $('provaTxt').textContent = L.prova
    ? (L.provaFase === 1 ? `Prova ${L.prova}: uscita accesa da ${Math.round(L.provaS / 60)} min, target ${fmt(L.provaT)} °C.`
      : `Prova ${L.prova}: uscita spenta, registro il rilassamento da ${Math.round(L.provaS / 60)} min (picco ${fmt(L.provaPk)} °C).`)
    : 'Nessuna prova in corso.';
  $('mTset').textContent = num(L.tset) ? `${fmt(L.tset)} °C` : 'nessuno';
  $('mTreq').textContent = num(L.treq) && Math.abs(L.treq - L.tset) > 0.3 ? `richiesti ${fmt(L.treq)} °C` : '';
  renderEta(L);
  renderHero(L);
  renderNext(L);
  $('mP').textContent = L.run ? `${fmt(progress(L) * 100, 0)} %` : '—';
  { const d = getCal().dose, r1 = S.runs.find((r) => r.id === L.run);
    $('mForza').textContent = L.run && d ? `${fmt(progress(L) * d.readyD, 1)} di ${fmt(d.readyD, 1)} ore equivalenti a 28 °C` : ''; void r1; }
  $('modeOsserva').classList.toggle('on', L.mode !== 'controllo'); $('modeControllo').classList.toggle('on', L.mode === 'controllo');
  $('pillHeat').className = 'pill heat' + (L.heat ? ' on' : ''); $('pillCool').className = 'pill cool' + (L.cool ? ' on' : '');
  $('pillOk').className = 'pill okp' + (L.inRange && !L.fault ? ' on' : '');
  const w = L.mode === 'controllo' ? '' : ' (richiesta, non comandata)';
  $('pillHeat').textContent = 'Caldo' + (L.heat ? w : ''); $('pillCool').textContent = 'Freddo' + (L.cool ? w : '');
  $('regolaTxt').textContent = L.extRule
    ? `Regola ambiente: caldo ${L.allowHeat ? 'consentito' : 'bloccato'}, freddo ${L.allowCool ? 'consentito' : 'bloccato'} (setpoint ${fmt(L.tset)} °C, esterna ${fmt(L.text)} °C).`
    : (L.tset == null ? `Nessun setpoint: la scheda non regola (temperatura esterna ${fmt(L.text)} °C).`
      : 'Temperatura esterna non disponibile: la regola ambiente non è applicata.');
  $('btnFine').hidden = !L.run; $('btnSetp').hidden = !L.run;
  const run = S.runs.find((r) => r.id === L.run);
  $('endInfo').textContent = run ? `Avviato ${fmtDT(run.start)} · rapporto 1:${run.ratio} · acqua ${run.idr}%${run.delayH ? ` · avviato con ${fmtDur(run.delayH)} di ritardo` : ''}${run.preheat && !run.preheat.done ? ` · preriscaldo a ${run.preheat.t} °C fino alle ${fmtClock(run.preheat.until)}` : ''}` : 'Nessun ciclo attivo.';
  preheatTick(L, run); planTick(L, run); coldTick(L, run); renderCold(L, run);
  $('taraVal').textContent = num(L.dTara) ? `${fmt(L.dTara, 0)} mm` : 'non eseguita';
  if (document.activeElement !== $('sArea') && num(L.area) && !$('sArea').value) $('sArea').value = L.area;
  $('devInfo').textContent = `Firmware ${L.fw || '—'} · IP ${L.ip || '—'} · segnale ${L.rssi ?? '—'} dBm · modo ${L.mode}`;
  subscribeSeries();
}

// ------------------------------------------------------------------ camera
function camTick() {
  const url = localStorage.getItem('camUrl') || '';
  const on = !$('tab-ora').hidden && url;
  $('camImg').hidden = !on; $('camMsg').hidden = !!url;
  if (on) $('camImg').src = url + (url.includes('?') ? '&' : '?') + 't=' + Date.now();
}

// ------------------------------------------------------------------ nuovo rinfresco
async function startRun(ev) {
  ev.preventDefault(); $('formNuovo').dataset.touched = '';
  const msg = $('nuovoMsg'); msg.textContent = '';
  const R = +getR().toFixed(2), idr = +getIdr().toFixed(1), vol0 = +$('fVol0').value, starter = getStarter();
  const plan = document.querySelector('input[name=plan]:checked').value, ore = +$('fOre').value;
  const fc = renderNuovoForecast(); let tset = +$('fTset').value;
  if (!(R >= 0.5 && R <= 6) || !(idr >= 30 && idr <= 90)) return (msg.textContent = 'Rapporto (0,5–6) o acqua (30–90%) non validi.');
  if (!(+$('fDelay').value >= 0 && +$('fDelay').value <= 24)) return (msg.textContent = 'Il ritardo deve essere tra 0 e 24 ore.');
  if (S.live?.run) return (msg.textContent = 'C\'è già un ciclo in corso: terminalo prima.');
  if (!num(S.live?.dTara)) return (msg.textContent = 'Esegui prima la tara a contenitore vuoto.');
  if (!(vol0 >= 20 && vol0 <= 2000)) return (msg.textContent = 'Inserisci il volume iniziale in ml (20–2000).');
  if (plan === 'durata' && !(ore >= 2 && ore <= 48)) return (msg.textContent = 'La durata deve essere tra 2 e 48 ore.');
  if (plan === 'fissa' && !(tset >= 4 && tset <= MP.tsetMax)) return (msg.textContent = `La temperatura deve essere tra 4 e ${MP.tsetMax} °C.`);
  if ($('fCold').checked && !(+$('fColdT').value >= 4 && +$('fColdT').value <= 18 && +$('fColdP').value >= 60 && +$('fColdP').value <= 130)) return (msg.textContent = 'Raffreddamento automatico: temperatura 4–18 °C e velocità 20–90% del massimo.');
  const usePre = fc.preOn && fc.preT >= 18 && fc.preH > 0;
  const btn = $('btnAvvia'); btn.disabled = true; btn.textContent = 'Invio alla scheda…';
  const id = 'r' + new Date().toISOString().replace(/\D/g, '').slice(0, 12);
  const meta = { id, status: 'running', created: Date.now(), start: Date.now(), ratio: R, idr, starterG: starter || null, ...(starter > 0 ? (() => { const dm = doughMass(starter, R, idr); return { flourG: +dm.F.toFixed(1), waterG: +dm.W.toFixed(1), massTot: +dm.M.toFixed(1) }; })() : {}), flour: $('fFlour').value.trim(),
    vol0, tInit: $('fTinit').value ? +$('fTinit').value : null, plan, oreTarget: plan === 'durata' ? ore : null, tset: plan === 'fissa' ? tset : null, notes: $('fNotes').value.trim(), delayH: delayInfo(getCal()).h || null, delayT: delayInfo(getCal()).h > 0 ? +delayInfo(getCal()).T.toFixed(1) : null, delayDose: +delayInfo(getCal()).dose.toFixed(2) || null,
    autoCold: $('fCold').checked ? { on: true, mode: 'vel', at: +$('fColdP').value || 50, t: +$('fColdT').value || 7, done: false } : { on: false } };
  if (usePre) meta.preheat = { t: fc.preT, h: fc.preH, until: Date.now() + fc.preH * 3600e3, plan, tfinal: plan === 'fissa' ? tset : Math.round(fc.T * 2) / 2, endAt: Date.now() + ore * 3600e3, done: false };
  try {
    await db.saveRun(id, meta);
    const r = usePre ? await db.sendCmd('start', { runId: id, R, idr, vol0, plan: 'fissa', ore: 0, tset: fc.preT })
      : await db.sendCmd('start', { runId: id, R, idr, vol0, plan: 'fissa', ore: 0, tset: plan === 'durata' ? Math.min(29, Math.max(4, Math.round(fc.T * 2) / 2)) : tset });   // dal 04/12 il piano a durata lo segue la pagina (modello a dose termica)
    if (!r.ok) { await db.deleteRun(id); msg.textContent = `La scheda ha rifiutato l'avvio: ${r.msg}`; }
    else { toast('Lievitazione avviata'); showTab('ora'); }
  } catch (e) { msg.textContent = 'Errore di comunicazione con il database.'; }
  btn.disabled = false; btn.textContent = 'Avvia lievitazione';
}

async function finishRun() {
  const L = S.live, run = S.runs.find((r) => r.id === L?.run);
  if (!run) return;
  const vf = +$('eVol').value, out = $('eOut').value, msg = $('eMsg'); msg.textContent = '';
  if (!(vf >= 20 && vf <= 3000)) return (msg.textContent = 'Inserisci il volume finale in ml.');
  $('eOk').disabled = true;
  try {
    const rows = await db.series(run.id, 5000);
    const ti = rows.map((r) => (num(r.tp) ? r.tp : r.ti)).filter(num), fr = rows.find((r) => r.f >= 4);
    const tgr = rows.filter((r) => num(r.f) && r.f >= 1 && r.f <= 3).map((r) => (num(r.tp) ? r.tp : r.ti)).filter(num);
    const dh = num(L.h) && num(L.h0) ? L.h - L.h0 : NaN;
    const fit = fitCurve(rows.filter((x) => num(x.vf)).map((x) => ({ h: (x.t - run.start) / 3600e3, v: x.vf })));
    const r = await db.sendCmd('stop', {});
    if (!r.ok) { msg.textContent = `Non riesco a fermare la scheda: ${r.msg}`; $('eOk').disabled = false; return; }
    await db.updateRun(run.id, { status: out === 'annullata' ? 'cancelled' : 'done', end: Date.now(), volFinal: vf, outcome: out,
      rating: $('eRate').value ? +$('eRate').value : null, smell: $('eSmell').value || null, tGrow: tgr.length > 5 ? +(tgr.reduce((a, b) => a + b, 0) / tgr.length).toFixed(2) : null, endNotes: $('eNotes').value.trim(),
      fit: fit && fit.rmse < 0.12 ? { A: +fit.A.toFixed(3), k: +fit.k.toFixed(3), tm: +fit.tm.toFixed(3), readyH: +fit.readyH.toFixed(3), rmse: +fit.rmse.toFixed(4), peakH: +fit.peakH.toFixed(2), peakV: +fit.peakV.toFixed(3) } : null,
      dose: doseStats(rows, run.vol0, run.start, run.delayDose || 0),
      refr: (() => { const ac = run.autoCold; if (ac?.done && ac.rel != null) return { rel: ac.rel, V: ac.V, src: 'auto', at: ac.doneAt };
        const sm = rows.filter((x) => num(x.vol)).length > 2 ? smoothVol(rows.filter((x) => num(x.vol))) : [], rr = rateRel(velSeries(sm, run.vol0 || 100));
        return { rel: rr ? +rr.rel.toFixed(3) : null, V: num(L.V) ? +L.V.toFixed(3) : null, src: 'fine', at: Date.now() }; })(),
      readyH: fr ? (fr.t - run.start) / 3600e3 : null, peakV: Math.max(...rows.map((x) => x.vf || 0), 0) || null,
      tMean: ti.length ? ti.reduce((a, b) => a + b, 0) / ti.length : null, areaUsed: L.area });
    if ($('eCal').checked && num(dh) && dh > 8) {
      const a = (vf - run.vol0) / (dh / 10);
      if (a > 5 && a < 300 && Math.abs(a / L.area - 1) < 0.5) { await db.sendCmd('area', { area: +a.toFixed(1) }); toast(`Sezione ricalibrata a ${fmt(a)} cm²`); }
    }
    $('dlgFine').close(); toast('Lievitazione terminata e salvata');
  } catch (e) { msg.textContent = 'Errore durante il salvataggio.'; }
  $('eOk').disabled = false;
}

// ------------------------------------------------------------------ storico
const runTitle = (r) => `${fmtDT(r.start)} · 1 : ${r.ratio} · acqua ${r.idr}%`;
function renderRuns() {
  const list = [...S.runs].filter((r) => r.status !== 'cancelled').sort((a, b) => b.start - a.start);
  $('stNone').hidden = list.length > 0;
  $('runList').innerHTML = list.map((r) => `<div class="run" data-id="${esc(r.id)}">
    <div class="row"><b>${esc(runTitle(r))}</b>${r.status === 'running' ? '<span class="chip warn">in corso</span>' : ''}</div>
    <div class="muted small">${r.tMean ? `T media ${fmt(r.tMean)} °C · ` : ''}${r.readyH ? `pronto dopo ${fmtDur(r.readyH)}` : 'pronto: —'}${r.volFinal ? ` · volume ${fmt(r.vol0, 0)}→${fmt(r.volFinal, 0)} ml` : ''}${r.outcome ? ` · ${esc(OUT_TXT[r.outcome] || r.outcome)}` : ''}${r.rating ? ` · ${'★'.repeat(r.rating)}` : ''}${r.flour ? ` · ${esc(r.flour)}` : ''}</div>
    <div class="row"><label class="inline small"><input type="checkbox" data-cmp="${esc(r.id)}" ${S.cmpSel.has(r.id) ? 'checked' : ''}> confronta</label>
      <span class="acts"><button class="btn" data-csv="${esc(r.id)}">CSV</button><button class="btn" data-del="${esc(r.id)}" ${r.status === 'running' ? 'disabled' : ''}>Elimina</button></span></div>
  </div>`).join('');
  const done = [...S.runs].filter((r) => r.status === 'done').sort((x, y) => x.start - y.start);
  const rows = done.map((r, i) => ({ r, n: done[i + 1] })).filter((x) => x.r.refr && x.r.refr.rel != null);
  $('refrCard').hidden = rows.length === 0;
  $('refrTab').innerHTML = rows.length ? `<table class="tbl"><tr><th>Ciclo</th><th>Velocità al rinfresco</th><th>Volume</th><th>Ripartenza (ciclo dopo)</th></tr>${rows.map(({ r, n }) => `<tr><td>${esc(runTitle(r))}</td><td>${fmt(Math.max(0, r.refr.rel) * 100, 0)}% del massimo${r.refr.src === 'auto' ? ' (freddo auto)' : ''}</td><td>${num(r.refr.V) ? '×' + fmt(r.refr.V, 2) : '—'}</td><td>${n?.dose?.d13 != null ? fmt(n.dose.d13, 1) + ' h-eq a ×1,3' : '—'}</td></tr>`).join('')}</table>` : '';
}
async function seriesOf(id) {
  if (!S.cmpCache.has(id)) S.cmpCache.set(id, await db.series(id, 5000));
  return S.cmpCache.get(id);
}
async function renderCompare() {
  $('cmpCard').hidden = S.cmpSel.size === 0;
  const pal = ['#a4601a', '#2b66d6', '#2c8a57', '#8e44ad', '#d03b3b', '#0d8a9a'];
  const g = [], t = []; let i = 0;
  for (const id of S.cmpSel) {
    const run = S.runs.find((r) => r.id === id); if (!run) continue;
    const rows = await seriesOf(id), col = pal[i++ % pal.length], name = `${fmtDay(run.start)} 1:${run.ratio}`;
    g.push({ label: name, data: rows.filter((r) => num(r.vf)).map((r) => ({ x: (r.t - run.start) / 3600e3, y: r.vf })), borderColor: col, backgroundColor: col });
    t.push({ label: name, data: rows.filter((r) => num(r.ti)).map((r) => ({ x: (r.t - run.start) / 3600e3, y: r.ti })), borderColor: col, backgroundColor: col, borderWidth: 1.5 });
  }
  chCmp.data.datasets = g; chCmpT.data.datasets = t; chCmp.update('none'); chCmpT.update('none');
}
async function exportCsv(id) {
  const run = S.runs.find((r) => r.id === id), rows = await seriesOf(id);
  const head = 'istante;ore;distanza_mm;volume_ml;V_V0;V_filtrato;dVdt;T_interna;T_esterna;setpoint;stato;fase\n';
  const f = (x) => (num(x) ? String(x).replace('.', ',') : '');
  const body = rows.map((r) => [new Date(r.t).toISOString(), f((r.t - run.start) / 3600e3), f(r.d), f(r.vol), f(r.v), f(r.vf), f(r.s), f(r.ti), f(r.te), f(r.sp), r.st ?? '', r.f ?? ''].join(';')).join('\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + head + body], { type: 'text/csv' })); a.download = `lievitazione-${id}.csv`; a.click();
}

// ------------------------------------------------------------------ consigli
const dtLocal = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
let advState = null;
function renderAdvice() {
  const cal = calibrate(S.runs), n = cal.n;
  $('calInfo').textContent = n ? `Calibrato su ${n} ciclo${n > 1 ? 'i' : ''} concluso${n > 1 ? 'i' : ''}${cal.nFit ? ` (${cal.nFit} con curva adattata)` : ''} · fattore ${fmt(cal.c, 2)}, incertezza ±${fmt(cal.spread * 100, 0)}%.` : 'Nessun ciclo concluso: uso il modello di partenza, incertezza ±25%.';
  renderHealth(cal); renderCoverage(); renderStrategy(cal);
  const target = new Date($('cTarget').value).getTime(), from = new Date($('cFrom').value).getTime(), idr = +$('cIdr').value || 45, noNight = $('cNight').checked;
  const R = +$('cRatio').value, frac = +$('cFrac').value;
  if (!Number.isFinite(target) || !Number.isFinite(from)) return;
  const ore = (target - from) / 3600e3;
  if (ore < 1.5) { $('advBest').innerHTML = '<div class="alert warn"><b>Tempo troppo breve</b>Servono almeno un paio d\'ore tra il rinfresco e l\'orario voluto.</div>'; return; }
  const opts = advise(cal, ore, idr, [1, 1.5, 2, 3], frac), me = opts.find((o) => o.R === R);
  const hr = new Date(from).getHours(), night = hr >= 23 || hr < 6;
  let msg;
  if (me.feasible) {
    msg = `<div class="alert ok"><b>1 : ${R} a ${fmt(me.Treq, 1)} °C</b>Rinfresca alle ${fmtDT(from)} e tieni la cella a ${fmt(me.Treq, 1)} °C: sarà pronto ${fmtDT(target)} (tra ${fmtDur(me.lo)} e ${fmtDur(me.hi)}).${night && noNight ? ' <br>Attenzione: è un orario di notte.' : ''}${me.Treq < MP.tsetMin ? '<br>Sotto ' + MP.tsetMin + ' °C usa la <b>temperatura fissa</b> nel nuovo rinfresco.' : ''}</div>`;
  } else if (me.early) {
    msg = `<div class="alert warn"><b>Troppo tempo per 1 : ${R}</b>Servirebbe ${fmt(me.Treq, 1)} °C, sotto il minimo di ${TLIM.min} °C. A ${TLIM.min} °C sarà pronto dopo circa ${fmtDur(me.hours)}: usa un rapporto più diluito o rinfresca più tardi.</div>`;
  } else {
    msg = `<div class="alert warn"><b>Poco tempo per 1 : ${R}</b>Servirebbe ${fmt(me.Treq, 1)} °C, sopra il massimo di ${TLIM.max} °C. A ${TLIM.max} °C sarà pronto dopo circa ${fmtDur(me.hours)}: usa più lievito (rapporto 1 : 1) o rinfresca prima.</div>`;
  }
  $('advBest').innerHTML = msg;
  advState = { R, idr, T: +me.T.toFixed(1) };
  const cur = me.cur, tEnd = Math.max(me.hours * 1.35, 4), pts = [];
  for (let h = 0; h <= tEnd; h += tEnd / 120) pts.push({ x: h, y: curveV(cur, h) });
  chAdv.data.datasets[0].data = pts; chAdv.data.datasets[1].data = [{ x: me.hours, y: curveV(cur, me.hours) }];
  chAdv.options.scales.x.min = 0; chAdv.options.scales.x.max = tEnd; chAdv.update('none');
  $('advTable').innerHTML = '<tr><th>Rapporto</th><th>Temp. necessaria</th><th>Pronto dopo</th><th>Note</th></tr>' +
    opts.map((o) => `<tr class="${o.R === R ? 'best' : o.feasible ? '' : 'dim'}"><td>1 : ${o.R}</td><td>${fmt(o.Treq, 1)} °C${o.feasible ? '' : ' ✗'}</td><td>${fmtDur(o.hours)} ±${fmt(cal.spread * 100, 0)}%</td>
      <td>${[o.early ? 'troppo lento anche a ' + TLIM.min + ' °C' : '', o.late ? 'troppo rapido da raggiungere' : '', o.n ? `già provato ${o.n}×` : 'mai provato'].filter(Boolean).join(' · ')}</td></tr>`).join('');
}
function renderHealth(cal) {
  const h = health(cal);
  if (!h) { $('healthBox').innerHTML = `<p class="muted">Ancora nessun ciclo concluso: non posso dire come sta. Il primo test utile è un <b>1 : 1 a 27 °C</b>: in un lievito in forma è pronto in circa ${fmtDur(REF_1_1)}.</p>`; return; }
  const sp = Math.round(h.speed * 100), cls = sp >= 90 ? 'ok' : sp >= 70 ? 'info' : 'warn';
  const lab = sp >= 90 ? 'in forma' : sp >= 70 ? 'un po\' lento' : 'debole';
  $('healthBox').innerHTML = `<div class="alert ${cls}"><b>Vigore: ${sp}% — ${lab}</b>Velocità rispetto a un 1 : 1 in forma (pronto in ${fmtDur(REF_1_1)} a 27 °C).${h.hasRatio1 ? '' : ' Valore indicativo: non hai ancora un ciclo 1 : 1.'}${h.amp ? `<br>Crescita: ${Math.round(h.amp * 100)}% di quella attesa (×${fmt(1 + (cal.A['1'] || 0), 1)} contro ×2,4).` : ''}</div>`;
}
function renderCoverage() {
  const cov = coverage(S.runs), nt = nextTests(S.runs);
  $('covTable').innerHTML = '<tr><th>Rapporto</th>' + T_BANDS.map(([a, b]) => `<th>${a}–${Math.round(b)} °C</th>`).join('') + '</tr>' +
    cov.map((r) => `<tr><td>1 : ${r.R}</td>${r.cells.map((c, i) => `<td class="${c ? '' : nt.some((t) => t.R === r.R && t.band === i) ? 'best' : 'dim'}">${c || '·'}</td>`).join('')}</tr>`).join('');
  const t = nt[0];
  $('covNote').textContent = t ? `Prossima prova utile: 1 : ${t.R} tra ${T_BANDS[t.band][0]} e ${Math.round(T_BANDS[t.band][1])} °C (le celle evidenziate sono quelle prioritarie).` : 'Le prove principali sono coperte: ripeti quelle che ti servono di più per stringere l\'incertezza.';
}
function renderStrategy(cal) {
  const h = health(cal), weak = !h || h.speed < 0.9;
  $('strategy').innerHTML = weak ? `<ol>
    <li><b>Rimettilo in moto (3–5 giorni):</b> solo rinfreschi di <b>produzione 1 : 1 a 26–28 °C</b>, a ogni picco (circa ${fmtDur(REF_1_1)}–4 h se è sano), tenendo l'idratazione fissa (${$('cIdr').value || 45}%). Niente freddo finché non raddoppia con regolarità.</li>
    <li><b>Nutrimento:</b> in questa fase sostituisci il 10–20% della farina con integrale o con un po' di segale; farina forte e acqua non troppo fredda, ma senza cloro (lasciala riposare qualche ora).</li>
    <li><b>Pulizia:</b> a ogni rinfresco butta quasi tutto e lascia l'inoculo minimo (circa un quarto del peso totale), in un contenitore pulito: così l'acidità accumulata viene diluita.</li>
    <li><b>Controllo:</b> a ogni ciclo concluso la pagina adatta la curva e aggiorna il vigore qui sopra. Si considera ripreso con vigore ≥ 90% e crescita ≥ ×2,3 per due cicli di fila.</li>
    <li><b>Poi alterna:</b> 1 : 2 al freddo (15–18 °C, 20–24 h) per tenerlo, e almeno 2 rinfreschi di produzione a settimana, anche senza panificare.</li></ol>
    <p class="muted small">Sono indicazioni generali di buona pratica, non una diagnosi: se vedi muffa (peluria colorata), odore sgradevole o liquido rosato, butta il lievito e riparti da una porzione sana.</p>` :
  `<ol><li>Il lievito è in forma: alterna <b>1 : 2 al freddo</b> (15–18 °C, 20–24 h) per il mantenimento e <b>1 : 1 a 26–28 °C</b> per produrre, con almeno 2 rinfreschi di produzione a settimana.</li>
    <li>Per i lievitati scegli l'orario in cui ti serve e il rapporto: la pagina ti dice a che temperatura tenerlo.</li>
    <li>Se il vigore scende sotto il 90%, torna alla fase di recupero: 1 : 1 caldo a ogni picco per qualche giorno.</li></ol>`;
}

// ------------------------------------------------------------------ schede e avvio
function showTab(name) {
  document.querySelectorAll('.tab').forEach((s) => { s.hidden = s.id !== 'tab-' + name; });
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  window.scrollTo(0, 0);
  if (name === 'ora') { requestAnimationFrame(() => { chTemp.resize(); chSt.resize(); chGrow.resize(); }); camTick(); }
  if (name === 'nuovo') { renderMix(); renderNuovoForecast(); }
  if (name === 'storico') { renderRuns(); renderCompare(); requestAnimationFrame(() => { chCmp.resize(); chCmpT.resize(); }); }
  if (name === 'consigli') { if (!$('cTarget').value) { $('cTarget').value = dtLocal(Date.now() + 10 * 3600e3); $('cFrom').value = dtLocal(Date.now()); } renderAdvice(); requestAnimationFrame(() => chAdv.resize()); }
}

function wire() {
  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  $('tempRange').addEventListener('change', () => { updateTempChart(); updateGrowChart(); });
  const sel0 = serSel();
  document.querySelectorAll('#serSel input').forEach((c) => {
    c.checked = sel0.includes(c.dataset.ser);
    c.addEventListener('change', () => { const v = [...document.querySelectorAll('#serSel input')].filter((x) => x.checked).map((x) => x.dataset.ser); try { localStorage.setItem('serSel', JSON.stringify(v)); } catch (e) { /* ok */ } updateTempChart(); });
  });
  $('modeOsserva').addEventListener('click', () => cmd('mode', { mode: 'osserva' }, 'Prova a secco attiva: nessuna presa verrà comandata'));
  $('modeControllo').addEventListener('click', async () => {
    if (S.live?.mode === 'controllo') return;
    const ok = await confirmDlg('Attivare il controllo?', `<p>La scheda comanderà davvero resistenza e cantinetta tramite la ciabatta.</p>
      <ul><li>Presa caldo e presa freddo verificate con un carico di prova</li><li>Inkbird a 30 °C in serie alla resistenza</li><li>Cantinetta sul punto più caldo del suo termostato</li><li>Resistenza lontana da plastica e impasto</li></ul>`, 'Attiva il controllo');
    if (ok) cmd('mode', { mode: 'controllo' }, 'Controllo attivo');
  });
  $('btnTara').addEventListener('click', async () => {
    if (!await confirmDlg('Tara del contenitore', '<p>Il contenitore è <b>vuoto</b>, il disco è in fondo e il laser è montato?</p>')) return;
    cmd('tara', {}, 'Tara eseguita');
  });
  $('fCold').checked = true;   // default acceso (il browser potrebbe ripristinare lo stato precedente)
  $('formNuovo').addEventListener('submit', startRun);
  ['fGs', 'fGf', 'fGw', 'fR', 'fRc', 'fIdr', 'fIdrc', 'fDelay', 'fTinit', 'fOre', 'fTset', 'fPre', 'fPreT', 'fPreH'].forEach((i) => $(i).addEventListener('input', renderNuovoForecast));
  ['fGs', 'fGf', 'fGw', 'fR', 'fRc', 'fIdr', 'fIdrc', 'fStarter', 'fTset', 'fOre'].forEach((i) => $(i).addEventListener('input', (e) => { if (e.isTrusted) $('formNuovo').dataset.touched = '1'; }));
  document.querySelectorAll('input[name=modo],input[name=plan]').forEach((r) => r.addEventListener('change', (e) => { if (e.isTrusted) $('formNuovo').dataset.touched = '1'; }));
  $('fTarget').addEventListener('change', () => { try { localStorage.setItem('fTarget', $('fTarget').value); } catch (e) { /* ignore */ } if (S.adv) proponiDosi(S.adv, true); renderMix(); renderNuovoForecast(); });
  try { const t = localStorage.getItem('fTarget'); if (t && [...$('fTarget').options].some((o) => o.value === t)) $('fTarget').value = t; } catch (e) { /* ignore */ }
  document.querySelectorAll('input[name=modo]').forEach((r) => r.addEventListener('change', () => { cambiaModo(); renderMix(); renderNuovoForecast(); }));
  ['fGs', 'fGf', 'fGw', 'fR', 'fRc', 'fIdr', 'fIdrc', 'fStarter'].forEach((i) => $(i).addEventListener('input', renderMix));
  $('fVol0').addEventListener('input', () => { $('fVol0').dataset.manual = $('fVol0').value ? '1' : ''; renderMix(); });
  renderMix();
  document.querySelectorAll('input[name=plan]').forEach((e) => e.addEventListener('change', renderNuovoForecast));
  $('btnPiu').addEventListener('click', () => { showTab('nuovo'); if (S.live?.run) toast('C\'è un ciclo in corso: terminalo prima di avviarne un altro'); });
  $('btnSetp').addEventListener('click', openSetp);
  $('btnCold').addEventListener('click', openCold); $('formCold').addEventListener('submit', saveCold);
  ['spT', 'spH'].forEach((i) => $(i).addEventListener('input', updSetp));
  document.querySelectorAll('input[name=spm]').forEach((e) => e.addEventListener('change', updSetp));
  $('spOk').addEventListener('click', async (e) => {
    e.preventDefault(); const T = updSetp(); if (T == null) return ($('spMsg').textContent = 'Valore non valido.');
    if (S.live?.oreTarget > 0 && !await confirmDlg('Sostituire il piano automatico?', `<p>Il setpoint diventa fisso a <b>${fmt(T, 1)} °C</b>: la scheda non ricalcola più la temperatura per l'orario obiettivo. La previsione resta aggiornata dalla pagina.</p>`)) return;
    $('dlgSet').close(); cmd('setpoint', { tset: T }, `Setpoint ${fmt(T, 1)} °C`);
  });
  $('btnFine').addEventListener('click', () => {
    $('eMsg').textContent = '';
    const L = S.live, t1 = Date.now() - 30 * 60e3;
    const v = (S.runSeries || []).filter((x) => x.t >= t1 && num(x.vol) && x.vol > 0).map((x) => x.vol).sort((a, b) => a - b);
    const est = v.length >= 3 ? v[v.length >> 1] : (num(L?.vol) ? L.vol : null);
    if (est) { $('eVol').value = Math.round(est); $('eVolHint').textContent = `Proposto dalla misura del laser (${v.length >= 3 ? 'mediana degli ultimi 30 minuti' : 'ultima lettura'}): ${fmt(est, 0)} ml. Correggilo se hai misurato diversamente.`; }
    else { $('eVolHint').textContent = 'Laser senza misura: inserisci il volume a mano.'; }
    $('dlgFine').showModal();
  });
  $('eOk').addEventListener('click', (e) => { e.preventDefault(); finishRun(); });
  $('runList').addEventListener('click', async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.csv) exportCsv(t.dataset.csv);
    if (t.dataset.del) {
      const r = S.runs.find((x) => x.id === t.dataset.del);
      if (await confirmDlg('Eliminare il ciclo?', `<p>${esc(runTitle(r))}</p><p><b>L'eliminazione è definitiva</b>: si perdono anche le misure del ciclo.</p>`, 'Elimina')) { S.cmpSel.delete(r.id); await db.deleteRun(r.id); }
    }
  });
  $('runList').addEventListener('change', (e) => { const id = e.target.dataset.cmp; if (!id) return; e.target.checked ? S.cmpSel.add(id) : S.cmpSel.delete(id); renderCompare(); });
  ['cTarget', 'cFrom', 'cIdr', 'cNight', 'cRatio', 'cFrac'].forEach((i) => $(i).addEventListener('input', renderAdvice));
  $('btnUseAdv').addEventListener('click', () => {
    if (!advState) return;
    $('fR').value = String(advState.R); if ([...$('fIdr').options].some((o) => +o.value === advState.idr)) $('fIdr').value = String(advState.idr);
    document.querySelector('input[name=plan][value=fissa]').checked = true; $('fTset').value = advState.T; renderNuovoForecast();
    showTab('nuovo'); toast(`Precompilato: 1 : ${advState.R}, ${fmt(advState.T, 1)} °C fissi`);
  });
  $('btnArea').addEventListener('click', () => cmd('area', { area: +$('sArea').value }, 'Sezione aggiornata'));
  $('btnHold').addEventListener('click', () => cmd('hold', { tset: +$('sHold').value }, 'Temperatura a riposo impostata'));
  $('btnHoldOff').addEventListener('click', () => cmd('hold', { tset: null }, 'Nessuna regolazione a riposo'));
  $('sCam').value = localStorage.getItem('camUrl') || '';
  $('srcDht').addEventListener('click', () => cmd('fonte', { src: 'dht' }, 'Regolazione sul DHT11'));
  $('srcGov').addEventListener('click', () => cmd('fonte', { src: 'govee' }, 'Regolazione sul Govee'));
  $('btnProva').addEventListener('click', async () => {
    const tipo = $('pTipo').value, t = +$('sPt').value;
    if (!await confirmDlg('Avviare la prova?', `<p>La scheda comanderà davvero la ciabatta: <b>${tipo === 'caldo' ? 'resistenza accesa' : 'cantinetta accesa'}</b> in continuo fino a ${fmt(t)} °C, poi spenta.</p><p>Controlla che il termostato della cantinetta sia sul punto giusto e che la cella sia sorvegliata.</p>`, 'Avvia')) return;
    await cmd('prova', { tipo, t }, 'Prova avviata');
  });
  $('btnProvaOff').addEventListener('click', () => cmd('prova', { tipo: 'off' }, 'Prova fermata'));
  $('btnText').addEventListener('click', () => cmd('text', { t: +$('sText').value }, 'Temperatura esterna aggiornata'));
  $('btnCam').addEventListener('click', () => { localStorage.setItem('camUrl', $('sCam').value.trim()); camTick(); toast('Indirizzo salvato'); });
  $('lnkLog').addEventListener('click', (e) => { e.preventDefault(); showTab('imp'); setTimeout(() => $('logCard').scrollIntoView({ behavior: 'smooth' }), 50); });
  $('btnLogCsv').addEventListener('click', logCsv);
  $('btnNtfySave').addEventListener('click', async () => {
    const topic = $('ntfyTopic').value.trim();
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(topic)) { $('ntfyMsg').textContent = 'Canale non valido: 8–64 caratteri tra lettere, numeri, - e _.'; return; }
    EV.ntfy = { topic, guasti: $('ntfyGuasti').checked, rinfresco: $('ntfyRinf').checked, sveglia: $('ntfySveglia').checked };
    await db.setCfg('ntfy', EV.ntfy); $('ntfyMsg').textContent = `Salvato. Iscriviti a «${topic}» nell'app ntfy.`;
  });
  $('btnNtfyTest').addEventListener('click', async () => {
    if (!EV.ntfy?.topic) { $('ntfyMsg').textContent = 'Prima salva il canale.'; return; }
    const ok = await sendNtfy({ title: 'Notifica di prova', msg: 'Se la leggi sul telefono, le notifiche funzionano.', lvl: 'info' }, 'test');
    $('ntfyMsg').textContent = ok ? 'Inviata: controlla il telefono.' : 'Invio non riuscito (rete o canale).';
  });
  $('btnNtfyAlarm').addEventListener('click', async () => {
    if (!EV.ntfy?.topic) { $('ntfyMsg').textContent = 'Prima salva il canale.'; return; }
    const prev = EV.ntfy.sveglia; EV.ntfy.sveglia = true;
    const ok = await sendNtfy({ title: 'Prova sveglia: rinfresca il lievito', msg: 'Priorità massima. Se il telefono ha suonato o vibrato a lungo, la sveglia funziona.', lvl: 'act' }, 'sveglia');
    EV.ntfy.sveglia = prev; $('ntfyMsg').textContent = ok ? 'Sveglia di prova inviata.' : 'Invio non riuscito (rete o canale).';
  });
  $('btnClean').addEventListener('click', async () => { const n = await db.cleanIdle(7); $('cleanMsg').textContent = `Eliminati ${n} campioni.`; });
  $('btnLogout').addEventListener('click', () => db.signOut());
  $('btnGoogle').addEventListener('click', async () => {
    $('liErr').textContent = '';
    try { await db.signInGoogle(); } catch (er) { $('liErr').textContent = er.code === 'auth/popup-closed-by-user' ? 'Accesso annullato.' : `Accesso non riuscito (${er.code || er.message}).`; }
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paintCharts);
}

async function main() {
  db = await openDb(cfg, DEMO);
  $('demoBadge').hidden = !DEMO;
  makeCharts(); wire(); paintCharts();
  let started = false;
  db.onAuth((u) => {
    if (u && !DEMO && OWNER && (u.email || '').toLowerCase() !== OWNER) {      // account Google diverso: fuori
      $('liErr').textContent = `L'account ${u.email} non è autorizzato. Usa ${OWNER}.`;
      db.signOut(); return;
    }
    $('login').hidden = !!u; $('app').hidden = !u;
    if (!u || started) return;
    started = true;
    const denied = (e) => { $('alerts').innerHTML = `<div class="alert bad"><b>Accesso ai dati negato</b>${esc(e?.message || '')}</div>`; };
    db.onLive((l) => { S.live = l; renderLive(); }, denied);
    db.onRuns((r) => { S.runs = r; renderLive(); renderRuns(); setTimeout(backfillDose, 2000); }, denied);
    db.onLog(300, renderLog); initNtfyUi();
    db.watchSeries('_idle', 3000, (rows) => { const st = Math.ceil(rows.length / 1200); S.idleSeries = st > 1 ? rows.filter((_, i) => i % st === 0 || i === rows.length - 1) : rows; updateTempChart(); });
    setInterval(renderLive, 10000); setInterval(camTick, 3000);
  });
}
main();
