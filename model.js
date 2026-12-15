// model.js - stesso modello del firmware (logic.h) e motore dei consigli.
export const MP = { tminR: 3, tmaxR: 38, cR: 0.3, tRef: 28, mu: 0.3529, lam: 0.0868, tsetMin: 13, tsetMax: 29 };

export function kT(T) {
  const sq = (t) => (t <= MP.tminR || t >= MP.tmaxR ? 0 : (t - MP.tminR) * (1 - Math.exp(MP.cR * (t - MP.tmaxR))));
  const r = sq(T) / sq(MP.tRef);
  return r * r;
}
export function TdiK(k) {
  let a = MP.tminR + 0.1, b = 33;
  if (kT(b) <= k) return b;
  for (let i = 0; i < 40; i++) { const m = (a + b) / 2; if (kT(m) < k) a = m; else b = m; }
  return (a + b) / 2;
}
// ore al pronto a 28 C costanti per rapporto 1:R (lievito:farina) e acqua % sulla farina
export function t28di(R, idr) {
  const x = 1 / (1 + R * (1 + idr / 100));
  return MP.lam + Math.log2(1 / x) / MP.mu;
}
export const VdiP = (P) => Math.exp(1.16315 * Math.exp(-Math.exp((1.487 * 2.71828 / 1.16315) * (0.30 - P) + 1)));

// ---------------------------------------------------------------- consigli
const median = (a) => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN; };

// Un ciclo utile ha: ore al pronto misurate, temperatura media, rapporto e acqua.
// tempo al pronto (90% della crescita) di un ciclo: dalla curva adattata se c'e', altrimenti la fase misurata dalla scheda
export const readyOf = (r) => (r.fit && r.fit.readyH > 0.5 ? r.fit.readyH : r.readyH);
export function usableRuns(runs) {
  return runs.filter((r) => r.status === 'done' && readyOf(r) > 0.5 && r.tMean > 5 && r.ratio > 0 &&
    !['problema_tecnico', 'annullata'].includes(r.outcome));
}

// Fattore di calibrazione c: ore_misurate = c * t28(R, idr) / kT(Tmedia). c = 1 e' il modello a priori.
function calibrateOld(runs) {
  const u = usableRuns(runs);
  const cs = u.map((r) => readyOf(r) * kT(r.tMean) / t28di(r.ratio, r.idr));
  if (cs.length === 0) return { c: 1, spread: 0.25, n: 0, perRatio: {}, kRel: SHAPE.kRel, A: {} };
  const c = median(cs);
  const dev = cs.map((x) => Math.abs(x - c) / c);
  const spread = Math.max(0.08, cs.length > 1 ? median(dev) * 1.4826 + 0.04 : 0.2);
  const perRatio = {};
  for (const r of u) {
    const key = String(r.ratio); const x = readyOf(r) * kT(r.tMean) / t28di(r.ratio, r.idr);
    (perRatio[key] ||= []).push(x);
  }
  for (const k of Object.keys(perRatio)) {
    const v = perRatio[k], m = median(v);
    perRatio[k] = { n: v.length, c: (m * v.length + c * 2) / (v.length + 2) };   // verso c con peso 2 (poche prove)
  }
  // forma della curva dai cicli adattati: k*pronto (larghezza relativa della salita) e ampiezza per rapporto
  const fits = u.filter((r) => r.fit && r.fit.k > 0 && r.fit.readyH > 0.5);
  const kRel = fits.length ? median(fits.map((r) => r.fit.k * r.fit.readyH)) : SHAPE.kRel;
  const A = {};
  for (const r of fits) if (r.fit.A > 0.1) (A[String(r.ratio)] ||= []).push(r.fit.A);
  for (const k of Object.keys(A)) A[k] = median(A[k]);
  return { c, spread, n: u.length, perRatio, kRel, A, nFit: fits.length };
}

// Ore previste al pronto a temperatura T
export function predictHours(cal, R, idr, T) {
  const c = cal.perRatio[String(R)]?.c ?? cal.c;
  const k = kT(T);
  return k > 0 ? c * t28di(R, idr) / k : Infinity;
}

// ---------------------------------------------------------------- curva di crescita
// Volume relativo V/V0 = 1 + A*(sigma(k(t-tm)) - sigma(-k tm)) / (1 - sigma(-k tm)); tm = istante di massima velocita'
// (poi la derivata cala), "pronto" = quota f della crescita complessiva (f=0,5: la derivata inizia a calare).
export const SHAPE = { kRel: 9.3, frac: 0.9 };             // k * (ore al 90%): larghezza della salita
export const TLIM = { min: 12, max: 29 };                  // temperature che la cella sa tenere (freddo fino a ~12 C)
const sig = (z) => 1 / (1 + Math.exp(-z));
const logit = (f) => Math.log(f / (1 - f));
export function curveV(p, t) {
  const s0 = sig(-p.k * p.tm);
  return 1 + p.A * (sig(p.k * (t - p.tm)) - s0) / (1 - s0);
}
export const readyAt = (p, f = SHAPE.frac) => p.tm + logit(f) / p.k;
// ampiezza a priori (volume finale / iniziale - 1): x2,4 con 1:1, x3 con 1:2 e oltre
export const Aprior = (R) => (R <= 1 ? 1.4 : R >= 2 ? 2.0 : 1.4 + 0.6 * (R - 1));

// Nelder-Mead minimale
function nelder(f, x0, step, iters = 400) {
  const n = x0.length; let P = [x0.slice()];
  for (let i = 0; i < n; i++) { const x = x0.slice(); x[i] += step[i]; P.push(x); }
  let F = P.map(f);
  for (let it = 0; it < iters; it++) {
    const o = F.map((v, i) => i).sort((a, b) => F[a] - F[b]); P = o.map((i) => P[i]); F = o.map((i) => F[i]);
    const c = P[0].map((_, j) => P.slice(0, n).reduce((a, p) => a + p[j], 0) / n);
    const at = (t) => c.map((v, j) => v + t * (P[n][j] - v));
    const xr = at(-1), fr = f(xr);
    if (fr < F[0]) { const xe = at(-2), fe = f(xe); if (fe < fr) { P[n] = xe; F[n] = fe; } else { P[n] = xr; F[n] = fr; } }
    else if (fr < F[n - 1]) { P[n] = xr; F[n] = fr; }
    else { const xc = at(fr < F[n] ? -0.5 : 0.5), fc = f(xc);
      if (fc < Math.min(fr, F[n])) { P[n] = xc; F[n] = fc; }
      else for (let i = 1; i <= n; i++) { P[i] = P[i].map((v, j) => P[0][j] + 0.5 * (v - P[0][j])); F[i] = f(P[i]); } }
  }
  const b = F.indexOf(Math.min(...F)); return { x: P[b], f: F[b] };
}

// pts: [{h (ore dall'avvio), v (V/V0)}]. Restituisce {A,k,tm,readyH,rmse,peakH,peakV,n} oppure null se non c'e' una crescita leggibile.
export function fitCurve(pts, frac = SHAPE.frac) {
  const d = pts.filter((p) => Number.isFinite(p.h) && Number.isFinite(p.v) && p.v > 0).sort((a, b) => a.h - b.h);
  if (d.length < 20) return null;
  // mediana mobile su 5 punti contro il rumore del laser
  const sm = d.map((p, i) => { const w = d.slice(Math.max(0, i - 2), i + 3).map((q) => q.v).sort((a, b) => a - b); return { h: p.h, v: w[(w.length - 1) >> 1] }; });
  let ip = 0; sm.forEach((p, i) => { if (p.v > sm[ip].v) ip = i; });
  const peakV = sm[ip].v, peakH = sm[ip].h;
  if (peakV < 1.15) return null;                              // niente crescita: non si adatta nulla
  const cut = sm.filter((p) => p.h <= peakH + 0.15 * Math.max(1, peakH));   // fino al picco (piu' un po')
  const v0 = cut.slice(0, 3).reduce((a, p) => a + p.v, 0) / Math.min(3, cut.length);
  const dat = cut.map((p) => ({ h: p.h - cut[0].h, v: p.v / v0 }));
  const H = dat[dat.length - 1].h;
  const err = (x) => { const [A, k, tm] = x; if (A < 0.05 || A > 8 || k < 0.1 || k > 60 || tm < 0 || tm > 3 * H) return 1e9;
    let e = 0; for (const p of dat) e += (curveV({ A, k, tm }, p.h) - p.v) ** 2; return e / dat.length; };
  // partenza: tm = dove la salita e' piu' ripida
  let best = null;
  for (const t0 of [0.4, 0.6, 0.8].map((q) => q * peakH)) for (const k0 of [0.5, 1.2, 3]) {
    const r = nelder(err, [peakV / v0 - 1, k0, t0], [0.2, k0 * 0.4, Math.max(0.3, t0 * 0.2)]);
    if (!best || r.f < best.f) best = r;
  }
  const [A, k, tm] = best.x, rmse = Math.sqrt(best.f);
  const p = { A, k, tm };
  return { A, k, tm, readyH: readyAt(p, frac), rmse, peakH: peakH - cut[0].h, peakV: peakV / v0, n: dat.length, frac };
}

// ---------------------------------------------------------------- modello a dose termica
// dose = integrale di kT(T) dt = "ore equivalenti a 28 C". Dai cicli reali (28/11-02/12) il volume raggiunge x1,1 / x1,3 / x1,5 / x1,8
// dopo circa 5,7 / 7,4 / 8,3 / 9,2 ore equivalenti, quasi indipendentemente da rapporto e temperatura: la latenza fa parte della dose.
// Un'ora a 16 C vale ~0,3 ore equivalenti, a 24 C ~0,76, a 28 C 1.
export const DOSE_PRIOR = { d11: 5.7, d13: 7.4, d15: 8.3, d18: 9.2, A: 0.95 };
export const FINE_EXP = 2, PICCO = Math.log(97 / 3);       // fine fase esponenziale (tangente nel flesso) e picco pratico (97%), in unita' 1/k dopo il flesso
export const REF_D18 = 2.8;                                // dose per x1,8 in un lievito in forma (1:1 a 28 C raddoppia in ~3 h, senza latenza)
const finite = Number.isFinite;

// dose accumulata (ore equivalenti a 28 C) lungo una serie [{t (ms), ti, tg}]; fino a 'until' (ms) con l'ultima temperatura nota
export function doseAcc(rows, start, until = null) {
  let D = 0, T = null, last = null;
  for (const r of rows) {
    if (!finite(r.t) || r.t < start) continue;
    const tt = finite(r.tp) ? r.tp : finite(r.ti) ? r.ti : finite(r.tg) ? r.tg : T;   // 2.13: la sonda nell'impasto, se c'e'
    if (tt == null) continue;
    if (last != null && T != null) D += kT((T + tt) / 2) * Math.min(1, (r.t - last) / 3600e3);
    T = tt; last = r.t;
  }
  if (until != null && last != null && T != null && until > last) D += kT(T) * Math.min(3, (until - last) / 3600e3);
  return D;
}
// dose a cui il volume (media mobile mediana su +-20 min) raggiunge x1,1 ... x2,0 e resta li' per almeno 3 punti
export function doseStats(rows, vol0, start, offset = 0) {
  const pts = rows.filter((r) => finite(r.t) && r.t >= start).sort((a, b) => a.t - b.t);
  if (pts.length < 20 || !(vol0 > 0)) return null;
  let T = null, last = null, D = offset; const seq = [];
  for (const r of pts) {
    const tt = finite(r.tp) ? r.tp : finite(r.ti) ? r.ti : finite(r.tg) ? r.tg : T;   // 2.13: la sonda nell'impasto, se c'e'
    if (tt != null) { if (last != null && T != null) D += kT((T + tt) / 2) * Math.min(1, (r.t - last) / 3600e3); T = tt; last = r.t; }
    if (finite(r.vol) && r.vol > 0) { const v = r.vol / vol0; if (v > 0.6 && v < 3.3) seq.push({ t: r.t, v, D }); }
  }
  if (seq.length < 20) return null;
  const W = 20 * 60e3, sm = seq.map((p, i) => {
    const w = []; for (let j = i; j >= 0 && seq[j].t >= p.t - W; j--) w.push(seq[j].v);
    for (let j = i + 1; j < seq.length && seq[j].t <= p.t + W; j++) w.push(seq[j].v);
    return { t: p.t, v: median(w), D: p.D };
  });
  const out = { total: +D.toFixed(2), peakV: +Math.max(...sm.map((p) => p.v)).toFixed(3) };
  for (const [key, th] of [['d11', 1.1], ['d13', 1.3], ['d15', 1.5], ['d18', 1.8], ['d20', 2.0]]) {
    const i = sm.findIndex((p, j) => p.v >= th && sm.slice(j + 1, j + 4).every((q) => q.v >= th - 0.04));
    if (i >= 0) out[key] = +sm[i].D.toFixed(2);
  }
  return out;
}
// calibrazione dai cicli conclusi con 'dose' (ultimi 5), con il valore a priori finche' ce ne sono meno di 3
export function calibrateDose(runs) {
  const u = runs.filter((r) => r.status === 'done' && r.dose && finite(r.dose.d15) && !['problema_tecnico', 'annullata'].includes(r.outcome))
    .sort((a, b) => a.start - b.start).slice(-5);
  const pick = (key) => {
    const v = u.map((r) => r.dose[key]).filter(finite), n = v.length, pr = DOSE_PRIOR[key];
    if (!n) return pr; const w = Math.max(0, 3 - n); return (median(v) * n + pr * w) / (n + w);
  };
  const D = { d11: pick('d11'), d13: pick('d13'), d15: pick('d15'), d18: pick('d18') };
  const pk = u.map((r) => r.dose.peakV - 1).filter((x) => finite(x) && x > 0);
  const A = Math.min(1.8, Math.max(0.95, pk.length ? median(pk) : DOSE_PRIOR.A));
  const f = (v) => (v - 1) / A, lg = (x) => Math.log(x / (1 - x));
  let k = D.d18 - D.d13 > 0.3 ? (lg(f(1.8)) - lg(f(1.3))) / (D.d18 - D.d13) : 1.3;
  k = Math.min(3, Math.max(0.6, k));
  const Dm = D.d13 - lg(f(1.3)) / k;
  const d18s = u.map((r) => r.dose.d18).filter(finite);
  const spread = d18s.length > 1 ? Math.min(0.3, Math.max(0.1, median(d18s.map((x) => Math.abs(x - median(d18s)) / median(d18s))) * 1.4826 + 0.04)) : 0.15;
  return { D, A, k, Dm, readyD: Dm + FINE_EXP / k, peakD: Dm + PICCO / k, n: u.length, spread };
}
export function calibrate(runs) { const o = calibrateOld(runs); o.dose = calibrateDose(runs); o.spread = o.dose.spread; return o; }

// Ore previste al pronto (fine esponenziale) a temperatura T costante: tempo = dose / kT(T)
export function predictCurve(cal, R, idr, T) {
  const d = cal.dose || calibrateDose([]), kt = kT(T);
  if (!(kt > 0)) return { A: d.A, k: NaN, tm: NaN, readyH: Infinity, ready90: Infinity, peakH: Infinity };
  return { A: d.A, k: d.k * kt, tm: d.Dm / kt, readyH: d.readyD / kt, ready90: (d.Dm + logit(0.9) / d.k) / kt, peakH: d.peakD / kt };
}

// Temperatura necessaria per essere pronti tra 'ore' ore (per ciascun rapporto; il rapporto non cambia la dose nei cicli osservati)
export function advise(cal, ore, idr, ratios = [1, 1.5, 2, 3]) {
  const d = cal.dose || calibrateDose([]);
  return ratios.map((R) => {
    const Treq = TdiK(d.readyD / ore);
    const feasible = Treq >= TLIM.min && Treq <= TLIM.max;
    const T = Math.min(TLIM.max, Math.max(TLIM.min, Treq));
    const cur = predictCurve(cal, R, idr, T);
    return { R, Treq, T, feasible, hours: cur.readyH, lo: cur.readyH * (1 - d.spread), hi: cur.readyH * (1 + d.spread), n: d.n, cur,
             early: !feasible && Treq < TLIM.min, late: !feasible && Treq > TLIM.max };
  });
}

// ---------------------------------------------------------------- salute e prove da fare
export const T_BANDS = [[12, 18], [18, 23], [23, 26], [26, 29.5]];
export const REF_1_1 = 3.25;                                // ore al pronto di un 1:1 a 27 C in un lievito in forma (valore di riferimento)
export function health(cal) {
  const d = cal.dose; if (!d) return null;
  return { speed: REF_D18 / d.D.d18, amp: null, hasRatio1: false, dose18: d.D.d18 };   // 1 = come un lievito in forma, <1 = piu' lento
}
export function coverage(runs) {
  const u = usableRuns(runs), ratios = [1, 1.5, 2, 3];
  return ratios.map((R) => ({ R, cells: T_BANDS.map(([a, b]) => u.filter((r) => r.ratio === R && r.tMean >= a && r.tMean < b).length) }));
}
export function nextTests(runs) {
  const cov = coverage(runs), out = [];
  const need = [[1, 3], [1, 0], [2, 0], [1, 1], [2, 1], [1.5, 2], [3, 1]];   // priorita': 1:1 caldo, 1:1 e 1:2 freddo, poi il resto
  for (const [R, b] of need) { const row = cov.find((c) => c.R === R); if (row && row.cells[b] === 0) out.push({ R, band: b }); }
  return out;
}
export function bestOption(opts) {
  const ok = opts.filter((o) => o.feasible);
  const pool = ok.length ? ok : opts;
  return [...pool].sort((a, b) => (Math.abs(a.T - 26) - Math.abs(b.T - 26)) - 0.4 * (b.n - a.n))[0];
}

// ---------------------------------------------------------------- impasto: masse e volume
// Rapporto 1:R = lievito : farina in peso; acqua = idr % della farina. Volume stimato per additivita' dei volumi
// (lievito ~1,1 g/ml, farina nell'impasto ~1,45 g/ml, acqua 1,0), corretto con un fattore k calibrato sui cicli che hanno massa e volume iniziale registrati.
export const RHO = { starter: 1.1, flour: 1.45, water: 1.0 };
export function doughMass(S, R, idr) {
  const F = S * R, W = F * idr / 100, M = S + F + W;
  return { S, F, W, M, x: M > 0 ? S / M : NaN, xFarina: F > 0 ? S / F : NaN };
}
export function rhoAdditive(S, R, idr) {
  const d = doughMass(S, R, idr);
  return d.M / (S / RHO.starter + d.F / RHO.flour + d.W / RHO.water);
}
export function densityK(runs) {
  const v = runs.filter((r) => r.massTot > 0 && r.vol0 > 0 && r.starterG > 0 && r.ratio > 0 && r.idr > 0 && r.status !== 'cancelled')
    .map((r) => (r.massTot / r.vol0) / rhoAdditive(r.starterG, r.ratio, r.idr)).filter((x) => x > 0.5 && x < 1.6);
  if (!v.length) return { k: 1, n: 0 };
  const med = median(v); return { k: v.length >= 2 ? med : (med + 1) / 2, n: v.length };
}
export function volumeSuggerito(S, R, idr, k = 1) {
  const d = doughMass(S, R, idr); return d.M / (rhoAdditive(S, R, idr) * k);
}

// ---------------------------------------------------------------- consigliere di rinfresco (2.13)
// Basato su: Landis et al., eLife/PMC8117929 (rinfreschi troppo frequenti selezionano specie veloci e inibiscono i lieviti lenti; l'acido accumulato oltre
// una finestra ottimale inibisce il lievito; l'acido acetico inibisce il lievito piu' del lattico; il freddo 4-15 C favorisce eterofermentanti/acetico e riduce la lievitazione);
// Minervini et al., AEM 2011 (a 37 C con rinfresco ogni 24 h i lieviti quasi spariscono; a 23-30 C restano stabili); MDPI Fermentation 2026, 12, 388
// (rinfreschi a 7 C riducono i batteri lattici e l'attivita'; a 15 C migliorano alcune caratteristiche); Gobbetti et al. 2020 (quoziente di fermentazione < 5, lattici >= 1e8, lieviti >= 1e6 UFC/g).
// I numeri esatti (quante ore, quale temperatura) nella letteratura non ci sono: qui sono soglie prudenti, da calibrare sui tuoi cicli.
export const FONTI_RINFRESCO = [
  ['Landis et al. 2021, la comunita\' microbica del lievito madre (eLife, PMC8117929)', 'https://pmc.ncbi.nlm.nih.gov/articles/PMC8117929/'],
  ['Temperatura e tempo di rinfresco sulla microbiota (Appl. Environ. Microbiol.)', 'https://journals.asm.org/doi/10.1128/aem.02470-10'],
  ['Fermentazione e conservazione al freddo di un lievito madre di tipo I (Fermentation 2026)', 'https://www.mdpi.com/2311-5637/12/8/388'],
  ['Trent\'anni di conoscenze sulla fermentazione del lievito madre (revisione sistematica)', 'https://www.researchgate.net/publication/347822146_Thirty_years_of_knowledge_on_sourdough_fermentation_A_systematic_review'],
];
export const T_CALDO = 23.5, T_FREDDO = 18, T_MIN_MANT = 12, T_MAX_LIEVITI = 30;
const tCiclo = (r) => (finite(r.tGrow) ? r.tGrow : r.tMean);
export function cicliValidi(runs) {
  return runs.filter((r) => r.status === 'done' && !['problema_tecnico', 'annullata'].includes(r.outcome) && finite(r.peakV)).sort((a, b) => a.start - b.start);
}
export function serieCalda(runs) {                 // quanti cicli caldi di fila alla fine dello storico
  const c = cicliValidi(runs); let n = 0;
  for (let i = c.length - 1; i >= 0; i--) { const t = tCiclo(c[i]); if (finite(t) && t >= T_CALDO) n++; else break; }
  return n;
}
// stato del lievito dall'ultimo ciclo e dai precedenti
export function statoLievito(runs) {
  const c = cicliValidi(runs), last = c[c.length - 1];
  if (!last) return { code: 'nuovo', label: 'Nessun ciclo concluso', detail: 'Servono almeno 2–3 cicli per giudicare la salute del lievito.', last: null, c };
  const prev = c.slice(-5, -1), d13 = (r) => r.dose && finite(r.dose.d13) ? r.dose.d13 : null;
  const base = prev.map(d13).filter((x) => x != null), lag = d13(last);
  const lagRatio = lag != null && base.length ? lag / median(base) : null;
  const trend3 = c.slice(-3).map(d13).filter((x) => x != null);
  const slowing = trend3.length === 3 && trend3[2] > trend3[1] * 1.08 && trend3[1] > trend3[0] * 1.08;
  const acid = last.smell === 'aceto' || last.outcome === 'acidita';
  const alcol = last.smell === 'alcol';
  const weak = last.peakV < 2.0 || last.outcome === 'poco_sviluppato' || (lagRatio != null && lagRatio > 1.25);
  const code = acid ? 'acido' : alcol ? 'affamato' : weak ? 'debole' : slowing ? 'rallenta' : 'forma';
  const label = { acido: 'Troppo acido (tendenza acetica)', affamato: 'Affamato / oltre il punto', debole: 'Poco vigoroso', rallenta: 'In rallentamento', forma: 'In forma' }[code];
  const det = [`ultimo ciclo: picco ×${last.peakV.toFixed(2)}`];
  if (lag != null) det.push(`latenza ${lag.toFixed(1)} h-eq a ×1,3${lagRatio != null ? ` (${lagRatio >= 1 ? '+' : ''}${Math.round((lagRatio - 1) * 100)}% rispetto ai precedenti)` : ''}`);
  if (last.smell) det.push(`odore: ${({ yogurt: 'yogurt', aceto: 'aceto', alcol: 'alcol/solvente', neutro: 'neutro' })[last.smell] || last.smell}`);
  return { code, label, detail: det.join(' · '), last, c, lag, lagRatio, slowing, nWarm: serieCalda(runs) };
}
// consiglio: cosa fare nel prossimo rinfresco
export function consiglia(runs, cal) {
  const st = statoLievito(runs), nW = st.nWarm || 0;
  const best = st.c.length ? [...st.c].sort((a, b) => b.peakV - a.peakV)[0] : null;
  const Rb = best ? best.ratio : 2, idrL = st.last ? st.last.idr : 45;
  const mk = (tipo, titolo, R, idr, T, motivi, quando) => {
    const cur = cal ? predictCurve(cal, R, idr, T) : null;
    return { tipo, titolo, R, idr, T, ore: cur && Number.isFinite(cur.readyH) ? cur.readyH : null, motivi, quando, stato: st };
  };
  const QUANDO_STD = 'nella fascia «plateau»: la velocità di crescita scende sotto il 50% del massimo e il volume non è ancora sceso (non aspettare il crollo).';
  if (st.code === 'nuovo') return mk('avvio', 'Rinfresco di avvio', 2, 45, 27, ['Non ci sono ancora cicli conclusi: 1 : 2 a 27 °C è un buon punto di partenza per misurare la curva.'], QUANDO_STD);
  if (st.code === 'acido')
    return mk('riequilibrio', 'Riequilibrio: diluisci l\'acido', 4, Math.min(55, idrL + 5), 28, [
      'L\'ultimo ciclo è acido (odore di aceto o esito «troppo acido»): l\'acido acetico inibisce il lievito più di quello lattico.',
      'Rinfresco più diluito (1 : 4) per togliere acido, un po\' più idratato e a 28 °C: caldo moderato e tempi brevi favoriscono i lattici e i lieviti, il freddo e le fermentazioni lunghe l\'acetico.',
      'Non andare oltre 30 °C: a 37 °C con rinfreschi ogni 24 h i lieviti quasi spariscono.'], 'prima del plateau: al 70% circa della velocità massima, per non accumulare altro acido.');
  if (st.code === 'affamato')
    return mk('anticipo', 'Rinfresco più presto', 3, idrL, 27, [
      'Odore di alcol/solvente: il lievito resta senza cibo e produce etanolo sotto stress acido.',
      'Rinfresca prima (non oltre il picco) e con un po\' più di farina (1 : 3).'], 'al 70% circa della velocità massima, prima del plateau.');
  if (nW >= 3)
    return mk('mantenimento', 'Rinfresco di riposo al freddo', 3, idrL, 15, [
      `Hai fatto ${nW} rinfreschi al caldo di fila: rinfreschi frequenti selezionano i microbi più veloci e inibiscono i lieviti lenti, e il lievito resta stressato.`,
      'Un ciclo più lento e diluito (1 : 3) a 15 °C lo riposa. Nei dati citati i rinfreschi a 15 °C hanno dato buoni risultati, quelli a 7 °C hanno ridotto i batteri lattici e l\'attività.',
      `Non scendere sotto ${T_MIN_MANT} °C (sotto è solo blocco, non rinfresco). Al ciclo dopo torna a 26–28 °C.`], QUANDO_STD);
  if (st.code === 'debole')
    return mk('recupero', 'Recupero del vigore', Rb >= 1.5 ? Rb : 2, idrL, 27, [
      'L\'ultimo ciclo è poco vigoroso (picco basso o latenza più lunga dei precedenti).',
      'Rinfresca al plateau (non prima: serve che i lieviti abbiano ripopolato) a 26–28 °C, con il rapporto che ti ha dato il picco migliore finora.',
      'Evita il freddo finché non doppia di nuovo con regolarità.'], QUANDO_STD);
  if (st.code === 'rallenta')
    return mk('riposo', 'Un ciclo di riposo', 3, idrL, 18, [
      'La latenza cresce da tre cicli: il lievito sta perdendo energia.',
      'Un ciclo più lento a 18 °C con rinfresco 1 : 3 lo riequilibra prima che il calo diventi un problema.'], QUANDO_STD);
  // in forma: alterna produzione calda e riposo
  const ultimoFreddo = st.last && tCiclo(st.last) < T_FREDDO;
  return mk('produzione', ultimoFreddo ? 'Ciclo caldo di produzione' : 'Ciclo di produzione', ultimoFreddo ? 1.5 : Math.min(2, Rb), idrL, 27, [
    'Il lievito è in forma: continua con il rapporto che ti rende meglio, a 26–28 °C.',
    nW === 2 ? 'Questo è il terzo caldo di fila: poi il prossimo sarà un ciclo di riposo.' : `Cicli caldi di fila: ${nW}. Dopo tre, il programma ti propone un ciclo di riposo a 15 °C.`], QUANDO_STD);
}
// giudizio sulla scelta fatta dall'utente nel modulo «Nuovo rinfresco»
export function giudicaScelta(runs, R, idr, T) {
  const out = [], nW = serieCalda(runs), st = statoLievito(runs);
  if (Number.isFinite(T) && T >= T_CALDO && nW >= 3) out.push(['warn', `Hai già fatto ${nW} rinfreschi al caldo di fila: un altro molto probabilmente non è la strada giusta (rinfreschi frequenti stressano il lievito e inibiscono i lieviti lenti). Il consiglio è un ciclo di riposo a 15 °C. Puoi procedere, ma la scelta è tua.`]);
  if (Number.isFinite(T) && T < T_MIN_MANT) out.push(['warn', `Sotto ${T_MIN_MANT} °C il lievito non si rinfresca: si blocca. Va bene per conservarlo, non per un rinfresco.`]);
  if (Number.isFinite(T) && T > T_MAX_LIEVITI) out.push(['warn', 'Oltre 30 °C i lieviti soffrono: a 37 °C con rinfreschi ogni 24 h sono quasi scomparsi.']);
  if (Number.isFinite(T) && T < T_FREDDO && st.code && ['debole', 'acido', 'affamato'].includes(st.code)) out.push(['warn', 'Il lievito è debole o acido: un rinfresco al freddo ora lo indebolisce ancora. Prima un ciclo caldo (26–28 °C) con rinfresco più diluito.']);
  if (R && R < 1) out.push(['warn', 'Rapporto con poco lievito: la latenza si allunga e dà più spazio ai batteri.']);
  return out;
}
