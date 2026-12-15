// 獲利保護回測引擎（純計算，無網路）：模擬每月定期定額，比較「續抱」與各種停利／減碼規則。
// 價格用含息還原（除息日把現金股利加回），分割用前後價格比例自動辨識。
export function totalReturn(d, c, divs) {
  const dv = new Map(); for (const x of divs || []) if (x.d && x.cash > 0) dv.set(x.d, (dv.get(x.d) || 0) + x.cash);
  const tr = [1];
  for (let i = 1; i < c.length; i++) {
    let r = (c[i] + (dv.get(d[i]) || 0)) / c[i - 1];
    if (r < 0.55 || r > 1.8) { const k = Math.round(c[i - 1] / c[i]); if (k >= 2) r = c[i] * k / c[i - 1]; else { const k2 = Math.round(c[i] / c[i - 1]); if (k2 >= 2) r = c[i] / (c[i - 1] * k2); } }
    tr.push(tr[i - 1] * r);
  }
  return tr;
}
const ma = (a, i, n) => { if (i < n - 1) return null; let s = 0; for (let j = i - n + 1; j <= i; j++) s += a[j]; return s / n; };
function vol(a, i, n = 252) { if (i < n) return null; let s = 0, s2 = 0; for (let j = i - n + 1; j <= i; j++) { const r = Math.log(a[j] / a[j - 1]); s += r; s2 += r * r; } const m = s / n; return Math.sqrt(Math.max(0, s2 / n - m * m) * 252); }
// cfg: {monthly, fee, tax, cashRate, rule:{type,...}, reentry:'trend'|'cash'|'dca', start, end}
export function sim(d, p, cfg) {
  const { monthly = 4000, fee = 0.001425, tax = 0.001, cashRate = 0.015, rule = { type: 'hold' }, reentry = 'trend', cool = 60, frac = 1 / 3 } = cfg;
  const i0 = Math.max(cfg.i0 || 0, 0), i1 = Math.min(cfg.i1 ?? p.length - 1, p.length - 1);
  let pkP = 0, gb = 0, gbPct = 0, sh = 0, cost = 0, cash = 0, put = 0, peakW = 0, mdd = 0, last = -1e9, peakProfit = 0, costs = 0, nSell = 0, nBuyBack = 0, tpLvl = 0, pend = 0, pendLeft = 0;
  const ev = []; let mon = null;
  const hi = []; // rolling 252 high
  for (let i = i0; i <= i1; i++) {
    const px = p[i];
    if (i > i0) cash *= Math.pow(1 + cashRate, 1 / 252);
    const m = d[i].slice(0, 7);
    if (m !== mon) { mon = m; put += monthly; const f = monthly * fee; sh += (monthly - f) / px; cost += monthly; costs += f;
      if (pendLeft > 0 && cash > 0) { const amt = Math.min(cash, pend); const f2 = amt * fee; sh += (amt - f2) / px; cost += amt; cash -= amt; costs += f2; pendLeft--; nBuyBack++; } }
    const mv = sh * px, upl = mv - cost; const W = mv + cash;
    if (W > peakW) peakW = W; const dd = peakW ? (W - peakW) / peakW : 0; if (dd < mdd) mdd = dd;
    { const P = W - put; if (P > pkP) pkP = P; if (pkP - P > gb) { gb = pkP - P; gbPct = pkP > 0 ? (pkP - P) / pkP : 0 } }
    let h = px; for (let j = Math.max(i0, i - 251); j <= i; j++) if (p[j] > h) h = p[j];
    const m240 = ma(p, i, 240), m60 = ma(p, i, 60), v = vol(p, i) || 0.2;
    if (upl > peakProfit) peakProfit = upl;
    // 重新投入
    if (cash > monthly && pendLeft === 0 && reentry === 'trend' && m240 && px > m240 && ma(p, i - 20, 240) && m240 > ma(p, i - 20, 240)) { pend = cash / 3; pendLeft = 3; }
    if (cash > monthly && pendLeft === 0 && reentry === 'dca') { pend = cash / 6; pendLeft = 6; }
    if (i - last < cool || sh <= 0) continue;
    let sell = 0, why = '';
    const g = cost > 0 ? upl / cost : 0;
    if (rule.type === 'retrace') { if (g >= rule.gmin * v && peakProfit > 0 && upl > 0 && (peakProfit - upl) / peakProfit >= rule.r && (!rule.trend || (m240 && px < m240))) { sell = frac; why = '獲利回落' } }
    else if (rule.type === 'vol') { if (upl > 0 && m240 && px < m240 && (px / h - 1) <= -rule.k * v) { sell = frac; why = '趨勢轉弱' } }
    else if (rule.type === 'tp') { const lv = rule.m * v * (1 + tpLvl * 0.5); if (g >= lv) { sell = rule.f || 0.25; why = '獲利達標分批'; tpLvl++ } }
    else if (rule.type === 'fixed') { if (g >= rule.g) { sell = 0.25; why = '固定停利'; } }
    if (sell > 0) {
      const q = sh * sell, gross = q * px, f = gross * fee + gross * tax; const cb = cost * sell;
      sh -= q; cost -= cb; cash += gross - f; costs += f; nSell++; last = i; peakProfit = sh * px - cost;
      ev.push({ d: d[i], why, px: +px.toFixed(3), realized: Math.round(gross - f - cb) });
    }
  }
  const W = sh * p[i1] + cash;
  return { from: d[i0], to: d[i1], put: Math.round(put), W: Math.round(W), giveback: Math.round(gb), gbPct: +(gbPct * 100).toFixed(0), mdd: +(mdd * 100).toFixed(1), nSell, nBuyBack, costs: Math.round(costs), cashEnd: Math.round(cash), ev: ev.slice(-12) };
}
export const RULES = {
  hold: { type: 'hold' },
  'retrace30': { type: 'retrace', r: 0.3, gmin: 0.5 },
  'retrace50': { type: 'retrace', r: 0.5, gmin: 0.5 },
  'retrace30+trend': { type: 'retrace', r: 0.3, gmin: 0.5, trend: 1 },
  'vol1.0': { type: 'vol', k: 1.0 }, 'vol1.5': { type: 'vol', k: 1.5 }, 'vol2.0': { type: 'vol', k: 2.0 },
  'tp1σ': { type: 'tp', m: 1, f: 0.2 }, 'tp1.5σ': { type: 'tp', m: 1.5, f: 0.2 }, 'tp2σ': { type: 'tp', m: 2 }, 'tp3σ': { type: 'tp', m: 3 },
  'fixed20%': { type: 'fixed', g: 0.2 },
};
export function study(code, d, c, divs, opt = {}) {
  const p = totalReturn(d, c, divs); const n = p.length;
  const tax = opt.tax ?? 0.001;
  const run = (i0, i1) => { const o = {}; for (const [k, r] of Object.entries(RULES)) for (const re of (k === 'hold' ? ['-'] : ['trend', 'dca', 'cash'])) o[k + (re === '-' ? '' : '/' + re)] = sim(d, p, { rule: r, reentry: re === '-' ? 'cash' : re, tax, i0, i1 }); return o; };
  const half = Math.floor(n / 2);
  const res = { code, n, from: d[0], to: d[n - 1], vol: +(vol(p, n - 1, Math.min(n - 2, 252 * 5)) * 100).toFixed(1), full: run(0, n - 1), h1: run(0, half), h2: run(half, n - 1) };
  // 年度最大回撤（含息價格）
  let pk = 0, worst = 0, wd = ''; for (let i = 0; i < n; i++) { if (p[i] > pk) pk = p[i]; const dd = p[i] / pk - 1; if (dd < worst) { worst = dd; wd = d[i] } } res.worstDD = { pct: +(worst * 100).toFixed(1), d: wd };
  return res;
}
// 組合再平衡回測：每月照定期定額金額買入；band>0 時，任一檔比重超過目標 band 個百分點就賣出超出部分，錢平均補到低於目標的標的。
export function portfolio(series, target, monthlyAmt, opt = {}) {
  const { band = 0, fee = 0.001425, taxOf = () => 0.001, lock = 0, park = '00865B', step = 0.15, lf = 0.2 } = opt;
  let lvl = 1, pkP = 0, gb = 0, gbPct = 0, locked = 0; const cb = {};
  const codes = Object.keys(series); const dates = series[codes[0]].d.filter(x => codes.every(c => series[c].m.has(x)));
  const sh = Object.fromEntries(codes.map(c => [c, 0])); let put = 0, costs = 0, mon = null, peak = 0, mdd = 0, nSell = 0; const T = Object.values(target).reduce((a, b) => a + b, 0);
  for (const d of dates) {
    const px = Object.fromEntries(codes.map(c => [c, series[c].m.get(d)]));
    if (d.slice(0, 7) !== mon) { mon = d.slice(0, 7);
      for (const c of codes) { const a = monthlyAmt[c] || 0; put += a; sh[c] += a * (1 - fee) / px[c]; costs += a * fee; cb[c] = (cb[c] || 0) + a; }
      if (lock) { const W0 = codes.reduce((s, c) => s + sh[c] * px[c], 0), g = (W0 - put) / put;
        if (g >= lvl * step) { const eq = codes.filter(c => c !== park && sh[c] > 0).sort((a, b) => (sh[b] * px[b] - cb[b]) - (sh[a] * px[a] - cb[a]))[0];
          if (eq && sh[eq] * px[eq] > cb[eq]) { const q = sh[eq] * lf, amt = q * px[eq], f = amt * (fee + taxOf(eq)); locked += amt - f - cb[eq] * lf; cb[eq] *= 1 - lf; sh[eq] -= q; sh[park] += (amt - f) * (1 - fee) / px[park]; cb[park] = (cb[park] || 0) + amt - f; costs += f + (amt - f) * fee; nSell++; lvl++; } }
        else if (lvl > 1 && g < (lvl - 2) * step) lvl = Math.max(1, lvl - 1); }
      if (band > 0) { const W = codes.reduce((s, c) => s + sh[c] * px[c], 0); let free = 0;
        for (const c of codes) { const w = sh[c] * px[c] / W, t = target[c] / T; if (w > t + band) { const amt = (w - t) * W; const f = amt * (fee + taxOf(c)); sh[c] -= amt / px[c]; free += amt - f; costs += f; nSell++; } }
        if (free > 0) { const under = codes.filter(c => sh[c] * px[c] / W < target[c] / T); const tot = under.reduce((s, c) => s + (target[c] / T * W - sh[c] * px[c]), 0);
          for (const c of under) { const a = free * (target[c] / T * W - sh[c] * px[c]) / tot; sh[c] += a * (1 - fee) / px[c]; costs += a * fee; } } } }
    const W = codes.reduce((s, c) => s + sh[c] * px[c], 0); if (W > peak) peak = W; const dd = (W - peak) / peak; if (dd < mdd) mdd = dd;
    { const P = W - put; if (P > pkP) pkP = P; if (pkP - P > gb) { gb = pkP - P; gbPct = pkP > 0 ? gb / pkP : 0 } }
  }
  const last = dates[dates.length - 1]; const W = codes.reduce((s, c) => s + sh[c] * series[c].m.get(last), 0);
  return { from: dates[0], to: last, put: Math.round(put), W: Math.round(W), giveback: Math.round(gb), gbPct: +(gbPct * 100).toFixed(0), locked: Math.round(locked), mdd: +(mdd * 100).toFixed(1), nSell, costs: Math.round(costs), w: Object.fromEntries(codes.map(c => [c, +(sh[c] * series[c].m.get(last) / W * 100).toFixed(1)])) };
}
// 停利「領現金」回測：每天收盤判斷、隔一個交易日收盤成交（不用未來資料）。賣出的錢領出來不再投入，計入總資產比較。
// rule: hold | port（整體獲利每 step 一級，賣最賺那檔 frac；park 有值=轉買該檔） | asset（單檔獲利每 aStep 一級，賣該檔 aFrac） | both（asset + port 領現）
export function cashout(series, monthlyAmt, opt = {}) {
  const { fee = 0.001425, taxOf = () => 0.001, rule = 'hold', step = 0.15, frac = 0.1, park = null, aStep = 0.3, aFrac = 0.2, gap = 60, bond = c => /B$/.test(c), from = null, rearm = 'prev', pStep = 0.25 } = opt; const anc = {};
  const codes = Object.keys(series);
  const dates = series[codes[0]].d.filter(x => (!from || x >= from) && codes.every(c => series[c].m.has(x)));
  const sh = {}, cb = {}, eff = {}, lastSell = {}; for (const c of codes) { sh[c] = 0; cb[c] = 0; eff[c] = 0; lastSell[c] = -1e9; }
  let put = 0, cash = 0, realized = 0, prinOut = 0, costs = 0, nSell = 0, mon = null, pEff = 0, pLast = -1e9;
  let pkT = 0, gbT = 0, gbTp = 0, pkU = 0, gbU = 0, gbUp = 0; const pend = []; const ev = [];
  const sell = (c, q, px, i, why) => { if (q <= 0) return; const amt = q * px, f = amt * (fee + taxOf(c)), basis = cb[c] * q / sh[c];
    sh[c] -= q; cb[c] -= basis; costs += f; nSell++; lastSell[c] = i; const net = amt - f;
    if (park && rule === 'port') { sh[park] += net * (1 - fee) / series[park].m.get(dates[i]); cb[park] += net; costs += net * fee; }
    else { cash += net; prinOut += basis; } realized += net - basis; if (ev.length < 400) ev.push([dates[i], c, why, Math.round(net), Math.round(net - basis)]); };
  for (let i = 0; i < dates.length; i++) {
    const d = dates[i]; const px = Object.fromEntries(codes.map(c => [c, series[c].m.get(d)]));
    // 前一天決定的賣出，今天收盤成交
    while (pend.length) { const [c, f, why] = pend.shift(); if (sh[c] > 0) sell(c, sh[c] * f, px[c], i, why); }
    if (d.slice(0, 7) !== mon) { mon = d.slice(0, 7);
      for (const c of codes) { const a = monthlyAmt[c] || 0; if (!a) continue; put += a; sh[c] += a * (1 - fee) / px[c]; costs += a * fee; cb[c] += a; } }
    const mv = c => sh[c] * px[c];
    const W = codes.reduce((s, c) => s + mv(c), 0), CB = codes.reduce((s, c) => s + cb[c], 0);
    const T = W + cash - put, U = W - CB;
    if (T > pkT) pkT = T; if (pkT - T > gbT) { gbT = pkT - T; gbTp = pkT > 0 ? gbT / pkT : 0; }
    if (U > pkU) pkU = U; if (pkU - U > gbU) { gbU = pkU - U; gbUp = pkU > 0 ? gbU / pkU : 0; }
    if (rule === 'asset' || rule === 'both') for (const c of codes) { if (bond(c) || sh[c] <= 0 || cb[c] <= 0) continue;
      const g = mv(c) / cb[c] - 1, L = Math.max(Math.floor(g / aStep), 0);
      if (eff[c] > 0 && (rearm === 'prev' ? g < (eff[c] - 1) * aStep : rearm === 'loss' ? g < 0 : false)) eff[c] = L;
      if (L >= 1 && L > eff[c] && i - lastSell[c] >= gap) { pend.push([c, aFrac, `單檔+${Math.round(g * 100)}%`]); eff[c] = L; } }
    // B 遞進式：第一次 +aStep（以實際成本）；之後要「還原權息、分割後的價格」比上一個觸發門檻價再漲 pStep，且當時仍賺錢。定期定額攤低成本不會單獨觸發。
    if (rule === 'prog') for (const c of codes) { if (bond(c) || sh[c] <= 0 || cb[c] <= 0) continue;
      const g = mv(c) / cb[c] - 1;
      if (!anc[c]) { if (g >= aStep) { let a = cb[c] / sh[c] * (1 + aStep); while (px[c] >= a * (1 + pStep)) a *= 1 + pStep; anc[c] = a; pend.push([c, aFrac, `首次+${Math.round(g * 100)}%`]); } }
      else if (g > 0 && px[c] >= anc[c] * (1 + pStep)) { let a = anc[c]; while (px[c] >= a * (1 + pStep)) a *= 1 + pStep; anc[c] = a; pend.push([c, aFrac, `比上次門檻再漲${Math.round(pStep * 100)}%`]); } }
    if (rule === 'port' || rule === 'both') { const g = CB > 0 ? U / CB : 0, L = Math.max(Math.floor(g / step), 0);
      if (pEff > 0 && g < (pEff - 1) * step) pEff = L;
      if (L >= 1 && L > pEff && i - pLast >= (rule === 'both' || opt.gap ? gap : 0)) { const top = codes.filter(c => !bond(c) && sh[c] > 0 && mv(c) > cb[c]).sort((a, b) => (mv(b) - cb[b]) - (mv(a) - cb[a]))[0];
        if (top && !pend.find(p => p[0] === top)) pend.push([top, frac, `整體+${Math.round(g * 100)}%`]); pEff = L; pLast = i; } }
  }
  const last = dates[dates.length - 1]; const W = codes.reduce((s, c) => s + sh[c] * series[c].m.get(last), 0);
  const yrs = (new Date(last) - new Date(dates[0])) / 3.156e10;
  return { from: dates[0], to: last, put: Math.round(put), W: Math.round(W), cash: Math.round(cash), total: Math.round(W + cash), prinOut: Math.round(prinOut), realized: Math.round(realized), costs: Math.round(costs), nSell, perYear: +(nSell / yrs).toFixed(1),
    gbTotal: Math.round(gbT), gbTotalPct: +(gbTp * 100).toFixed(0), gbBook: Math.round(gbU), gbBookPct: +(gbUp * 100).toFixed(0), ev: ev.slice(-12) };
}
