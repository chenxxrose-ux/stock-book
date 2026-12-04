// 候選股財報查核（FinMind 免費資料）：獲利品質、業外收益、景氣高峰、負債、現金流、股利、減資／分割、資料期間。
// 異常不刪除，只標記；有「嚴重」標記的股票，AI 必須寫查核說明才能給買進建議（資料庫會檢查）。
import { sba, sbw, authed } from './_sb.js';

const UA = { 'user-agent': 'Mozilla/5.0 (stock-book personal tracker)' };
export const fm = async (ds, code, from) => {
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(`https://api.finmindtrade.com/api/v4/data?dataset=${ds}&data_id=${code}&start_date=${from}`, { headers: UA, signal: AbortSignal.timeout(15000) });
      const d = await r.json(); if (d.status !== 200) throw new Error(d.msg || 'FinMind ' + d.status); return d.data || [];
    } catch (e) { if (i) throw e; await new Promise(z => setTimeout(z, 1500)); }
  }
};
const iso = d => new Date(d).toISOString().slice(0, 10);
const pct = v => v == null || !isFinite(v) ? null : +(v * 100).toFixed(1);

const q = (a, p) => a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : null;
export function valuation(out, m, per) {
  const v = { src: 'FinMind 每日本益比（證交所／櫃買）＋財報 EPS', note: [] };
  const pes = (per || []).map(r => Number(r.PER)).filter(x => x > 0 && x < 200).sort((a, b) => a - b);
  const days = (per || []).length; v.hist_years = +(days / 245).toFixed(1);
  if (pes.length >= 245) { v.hist_p20 = +q(pes, 0.2).toFixed(1); v.hist_p50 = +q(pes, 0.5).toFixed(1); v.hist_p80 = +q(pes, 0.8).toFixed(1); }
  v.ind = m.ind || null; v.ind_pe = m.ind_pe ?? null; v.ind_n = m.ind_n ?? null; v.pe_now = m.pe ?? null;
  const ttm = out.eps_ttm, prev = out.eps_ttm_prev;
  if (!(ttm > 0)) { v.ok = false; v.why = '近四季沒有獲利，不用本益比估值'; return v; }
  v.growth = prev > 0 ? pct(ttm / prev - 1) : null;
  const cyc = (out.eps_jump != null && out.eps_jump >= 2.5) || (prev != null && prev <= 0);
  v.cyclical = cyc;
  if (cyc) {
    // 景氣循環股：高峰時本益比最低、最危險，改用股價淨值比（自己過去 5 年區間）× 每股淨值
    const pbs = (per || []).map(r => Number(r.PBR)).filter(x => x > 0 && x < 50).sort((a, b) => a - b);
    v.method = '股價淨值比';
    if (!(out.bvps > 0) || pbs.length < 245) { v.ok = false; v.why = '景氣循環股需要每股淨值與 5 年股價淨值比資料，資料不足不估值'; return v; }
    v.pb_lo = +q(pbs, 0.2).toFixed(2); v.pb_mid = +q(pbs, 0.5).toFixed(2); v.pb_hi = +q(pbs, 0.8).toFixed(2); v.bvps = +out.bvps.toFixed(2);
    v.note.push('獲利處在景氣高峰或剛轉盈，本益比會失真，改用「股價淨值比」估值');
    v.note.push(`自己過去 ${v.hist_years} 年股價淨值比：便宜 ${v.pb_lo}、合理 ${v.pb_mid}、偏貴 ${v.pb_hi} 倍 × 每股淨值 ${v.bvps} 元`);
    v.fair_lo = +(v.bvps * v.pb_lo).toFixed(1); v.fair_mid = +(v.bvps * v.pb_mid).toFixed(1); v.fair_hi = +(v.bvps * v.pb_hi).toFixed(1);
    v.buy_below = +Math.min(v.fair_lo, v.fair_mid * 0.85).toFixed(1);
    if (m.close) { v.upside_pct = pct(v.fair_mid / m.close - 1); v.zone = m.close <= v.buy_below ? '低於買進價' : m.close <= v.fair_mid ? '合理偏低' : m.close <= v.fair_hi ? '合理偏貴' : '偏貴'; }
    v.ok = true; return v;
  }
  v.method = '本益比';
  let basis = ttm, basisName = '近四季 EPS';
  // 未來獲利：沒有免費的分析師共識，只用近四季成長率打折推估，並明講是推估
  let g = v.growth == null ? 0 : Math.max(-20, Math.min(15, v.growth / 2));
  if (m.cum != null && m.cum < -10) { g = Math.min(g, Math.max(-20, m.cum / 2)); v.note.push(`今年累計營收衰退 ${m.cum}%，未來獲利往下估`); }
  v.eps_basis = +basis.toFixed(2); v.eps_basis_name = basisName; v.eps_fwd_est = +(basis * (1 + g / 100)).toFixed(2); v.fwd_growth_used = +g.toFixed(1);
  v.note.push(`未來一年 EPS 是簡化推估：用近四季成長率 ${v.growth ?? '—'}% 的一半往前推（上限 15%、下限 -20%）。沒有考慮景氣、匯率、新產品與一次性損益，不是分析師預估；EPS 差 10%，合理價也差約 10%`);
  // 倍數：先看自己過去 5 年的本益比區間；同業中位數只用來壓低過高的倍數
  let lo, mid, hi;
  if (v.hist_p50) { lo = v.hist_p20; mid = v.hist_p50; hi = v.hist_p80; v.note.push(`倍數用自己過去 ${v.hist_years} 年本益比：便宜 ${lo}、合理 ${mid}、偏貴 ${hi} 倍（20／50／80 百分位）`); }
  else if (v.ind_pe) { mid = v.ind_pe; lo = +(mid * 0.8).toFixed(1); hi = +(mid * 1.2).toFixed(1); v.note.push(`歷史資料不足，倍數用同產業（${v.ind}，${v.ind_n} 家）本益比中位數 ${mid} 倍`); }
  else { v.ok = false; v.why = '沒有歷史本益比也沒有同業資料，無法估值'; return v; }
  if (v.ind_pe && mid > v.ind_pe * 1.5) { const k = v.ind_pe * 1.5 / mid; lo = +(lo * k).toFixed(1); mid = +(mid * k).toFixed(1); hi = +(hi * k).toFixed(1); v.note.push(`自身歷史倍數比同業中位數 ${v.ind_pe} 倍高很多，倍數壓到同業的 1.5 倍以內`); }
  if (v.growth != null && v.growth < 0) { hi = mid; mid = +((lo + mid) / 2).toFixed(1); v.note.push('獲利衰退中，合理倍數往下調'); }
  v.pe_lo = lo; v.pe_mid = mid; v.pe_hi = hi;
  const e = v.eps_fwd_est;
  v.fair_lo = +(e * lo).toFixed(1); v.fair_mid = +(e * mid).toFixed(1); v.fair_hi = +(e * hi).toFixed(1);
  v.buy_below = +Math.min(v.fair_lo, v.fair_mid * 0.85).toFixed(1); // 安全邊際：比合理價低至少 15%
  if (m.close) { v.upside_pct = pct(v.fair_mid / m.close - 1); v.zone = m.close <= v.buy_below ? '低於買進價' : m.close <= v.fair_mid ? '合理偏低' : m.close <= v.fair_hi ? '合理偏貴' : '偏貴'; }
  v.ok = true; return v;
}

export async function auditOne(c) {
  const code = c.code, m = c.metrics || {};
  const y2 = iso(Date.now() - 730 * 864e5);
  const [fs, bs, cf, dv, cr, sp, per] = await Promise.all([
    fm('TaiwanStockFinancialStatements', code, y2), fm('TaiwanStockBalanceSheet', code, iso(Date.now() - 400 * 864e5)),
    fm('TaiwanStockCashFlowsStatement', code, iso(Date.now() - 400 * 864e5)), fm('TaiwanStockDividend', code, y2),
    fm('TaiwanStockCapitalReductionReferencePrice', code, y2).catch(() => null), fm('TaiwanStockSplitPrice', code, y2).catch(() => null),
    fm('TaiwanStockPER', code, iso(Date.now() - 5 * 365 * 864e5)).catch(() => [])]);
  const flags = []; let severe = false;
  const F = (t, sev = false) => { flags.push({ t, sev }); if (sev) severe = true; };
  const by = (rows, type) => rows.filter(r => r.type === type).sort((a, b) => a.date < b.date ? -1 : 1);
  const eps = by(fs, 'EPS'), ni = by(fs, 'IncomeAfterTaxes'), pre = by(fs, 'PreTaxIncome'), non = by(fs, 'TotalNonoperatingIncomeAndExpense'), rev = by(fs, 'Revenue'), gp = by(fs, 'GrossProfit');
  const out = { unit: '元（新台幣）', src: 'FinMind（公開資訊觀測站財報）' };
  if (!eps.length) { F('查無財報資料，無法查核', true); return { code, name: c.name, metrics: out, flags, severe }; }
  const last = eps[eps.length - 1].date; out.fs_period = last;
  if ((Date.now() - new Date(last)) / 864e5 > 200) F(`最新財報是 ${last}，資料過舊`, true);
  const sum = (a, n, off = 0) => { const s = a.slice(Math.max(0, a.length - n - off), a.length - off); return s.length === n ? s.reduce((x, r) => x + Number(r.value), 0) : null; };
  out.eps_q = eps.slice(-8).map(r => ({ d: r.date, v: Number(r.value) }));
  out.eps_ttm = sum(eps, 4); out.eps_ttm_prev = sum(eps, 4, 4);
  if (out.eps_ttm != null && out.eps_ttm <= 0) F(`近四季 EPS ${out.eps_ttm.toFixed(2)}，沒有獲利`, true);
  const n4 = sum(non, 4), p4 = sum(pre, 4);
  out.nonop_ratio = p4 ? pct(n4 / p4) : null;
  if (out.nonop_ratio != null && out.nonop_ratio > 30) F(`業外收益占稅前淨利 ${out.nonop_ratio}%，獲利可能含一次性收入`, out.nonop_ratio > 50);
  // 景氣高峰：最新一季 EPS 對比一年前同期四季平均
  const base = eps.slice(-8, -4).map(r => Number(r.value)); const avgB = base.length === 4 ? base.reduce((a, b) => a + b, 0) / 4 : null;
  const lq = Number(eps[eps.length - 1].value);
  out.eps_jump = avgB && avgB > 0 ? +(lq / avgB).toFixed(1) : null;
  if (out.eps_jump != null && out.eps_jump >= 2.5) F(`最新一季 EPS 是去年平均的 ${out.eps_jump} 倍，可能處於景氣高峰，本益比會失真`, out.eps_jump >= 4);
  if (avgB != null && avgB <= 0 && lq > 0) F(`去年同期平均虧損、最新一季 EPS ${lq}，屬景氣循環轉盈，低本益比是高峰獲利造成的`, lq >= 1);
  const r4 = sum(rev, 4), g4 = sum(gp, 4); out.gross_margin = r4 ? pct(g4 / r4) : null;
  // 資產負債
  const lastBS = bs.length ? bs.map(r => r.date).sort().pop() : null; const bv = t => { const r = bs.find(x => x.date === lastBS && x.type === t); return r ? Number(r.value) : null; };
  const liab = bv('Liabilities'), ta = bv('TotalAssets'), eq = bv('EquityAttributableToOwnersOfParent') ?? bv('Equity');
  const capStock = bv('OrdinaryShare') ?? bv('CapitalStock'); const sh = capStock ? capStock / 10 : null; out.bvps = eq && sh ? +(eq / sh).toFixed(2) : null; // 普通股股本 ÷ 面額 10 元 = 股數（面額非 10 元的公司對帳會不符，會被標出來）
  out.bs_period = lastBS; out.debt_ratio = liab && ta ? pct(liab / ta) : null;
  const fin = /^28|^58/.test(code) || /金融|保險/.test(m.ind || '');
  if (!fin && out.debt_ratio != null && out.debt_ratio > 60) F(`負債比 ${out.debt_ratio}%`, out.debt_ratio > 75);
  out.roe_real = eq && ni.length >= 4 ? pct(sum(ni, 4) / eq) : null; out.roe_note = '近四季稅後淨利 ÷ 最新股東權益';
  if (m.roe_est != null && out.roe_real != null && Math.abs(m.roe_est - out.roe_real) > Math.max(10, out.roe_real * 0.5)) F(`估算 ROE ${m.roe_est}% 與財報 ROE ${out.roe_real}% 差距大，以財報為準`);
  // 現金流（台灣財報現金流量表是年初累計數）
  const lastCF = cf.length ? cf.map(r => r.date).sort().pop() : null; const cv = t => { const r = cf.find(x => x.date === lastCF && x.type === t); return r ? Number(r.value) : null; };
  const ocf = cv('CashFlowsFromOperatingActivities') ?? cv('NetCashInflowFromOperatingActivities'), capex = cv('PropertyAndPlantAndEquipment');
  out.cf_period = lastCF;
  if (ocf != null) {
    const yr = lastCF.slice(0, 4); const niY = ni.filter(r => r.date.startsWith(yr) && r.date <= lastCF).reduce((s, r) => s + Number(r.value), 0);
    out.ocf_ytd = Math.round(ocf); out.capex_ytd = capex != null ? Math.round(capex) : null; out.fcf_ytd = capex != null ? Math.round(ocf + Math.min(0, capex)) : null;
    out.ocf_to_ni = niY > 0 ? pct(ocf / niY) : null;
    if (ocf < 0) /建材營造/.test(m.ind || '') ? F('今年累計營業現金流為負（營建業買地、在建工程常見，需看推案與預售）') : F('今年累計營業現金流為負，獲利沒有變成現金', true);
    else if (out.ocf_to_ni != null && out.ocf_to_ni < 50) F(`營業現金流只有淨利的 ${out.ocf_to_ni}%`);
    if (out.fcf_ytd != null && out.fcf_ytd < 0) F('今年累計自由現金流為負');
  } else F('查無現金流量表');
  // 股利：用「除息日」算近 12 個月實際已發放的現金股利（已公告未除息的另列），避免把不同期間加在一起
  const today = iso(Date.now()), y1 = iso(Date.now() - 365 * 864e5);
  const exd = r => (r.CashExDividendTradingDate || r.date || '').slice(0, 10);
  const cashOf = r => Number(r.CashEarningsDistribution || 0) + Number(r.CashStatutorySurplus || 0);
  const paid = dv.filter(r => exd(r) > y1 && exd(r) <= today && cashOf(r) > 0), upcoming = dv.filter(r => exd(r) > today && cashOf(r) > 0);
  const cash = paid.reduce((s, r) => s + cashOf(r), 0), surplus = paid.reduce((s, r) => s + Number(r.CashStatutorySurplus || 0), 0);
  out.cash_div_1y = +cash.toFixed(4); out.div_from_surplus = +surplus.toFixed(4);
  out.div_detail = paid.map(r => ({ ex: exd(r), period: r.year, cash: +cashOf(r).toFixed(4) }));
  out.div_upcoming = upcoming.map(r => ({ ex: exd(r), period: r.year, cash: +cashOf(r).toFixed(4) }));
  out.div_basis = `近 12 個月除息（${y1} 之後、${today} 以前）實際發放的現金股利`;
  if (m.close) out.div_yield_calc = pct(cash / m.close);
  if (surplus > 0) F(`近一年配息中 ${surplus.toFixed(2)} 元來自資本公積，不是本業獲利`, surplus > cash / 2);
  // 一致性驗算：交易所公布的殖利率／本益比 vs 用股價、股利、EPS 自己算
  const checks = [], corr = []; const hasSplit = !!((cr && cr.length) || (sp && sp.length));
  if (m.close) {
    if (m.yld != null && out.div_yield_calc != null) {
      const ok = Math.abs(m.yld - out.div_yield_calc) <= Math.max(1, m.yld * 0.15);
      checks.push({ item: '殖利率', raw: m.yld, calc: out.div_yield_calc, ok, how: `${out.cash_div_1y} 元 ÷ 股價 ${m.close}` });
      if (!ok) corr.push(hasSplit
        ? { field: '殖利率', raw: m.yld + '%', fixed: '暫不採用', use: 'none', reason: `交易所 ${m.yld}% 與用實際股利自算的 ${out.div_yield_calc}% 不一致；近兩年有減資或面額變更，股利是變更前的每股金額、股價是變更後的，兩邊都可能失真，等人工確認` }
        : { field: '殖利率', raw: m.yld + '%', fixed: out.div_yield_calc + '%', use: 'calc', reason: `交易所數字與實際發放的股利對不起來；改用${out.div_basis}（${out.div_detail.map(d => d.ex.replace(/-/g, '/') + ' ' + d.cash + ' 元').join('＋') || '無'}）÷ 股價 ${m.close}` });
    }
    if (m.pe > 0 && out.eps_ttm > 0) {
      const pe = +(m.close / out.eps_ttm).toFixed(2), ok = Math.abs(pe - m.pe) <= m.pe * 0.2;
      checks.push({ item: '本益比', raw: m.pe, calc: pe, ok, how: `股價 ${m.close} ÷ 近四季 EPS ${out.eps_ttm.toFixed(2)}` });
      if (!ok) corr.push({ field: '本益比', raw: m.pe, fixed: '暫不採用', use: 'none', calc: pe, reason: `交易所 ${m.pe} 倍與「股價 ${m.close} ÷ 近四季 EPS ${out.eps_ttm.toFixed(2)}（至 ${out.fs_period}）」算出的 ${pe} 倍不一致${hasSplit ? '；近兩年有減資或面額變更，每股數字可能未還原' : '；可能是財報期間不同'}。無法確認哪個正確，不用本益比估值` });
    }
    if (m.pb > 0 && eq && sh) {
      const bvps = eq / sh, pb = +(m.close / bvps).toFixed(2), ok = Math.abs(pb - m.pb) <= m.pb * 0.2;
      checks.push({ item: '淨值比', raw: m.pb, calc: pb, ok, how: `股價 ${m.close} ÷ 每股淨值 ${bvps.toFixed(2)}` });
    }
  }
  out.checks = checks; out.corr = corr;
  const yc = corr.find(c => c.field === '殖利率'); out.yld_used = yc ? (yc.use === 'calc' ? out.div_yield_calc : null) : (m.yld ?? out.div_yield_calc ?? null);
  if (corr.length) F(`數據對不起來：${corr.map(c => `${c.field} 交易所 ${c.raw}${c.use === 'calc' ? ` → 改用 ${c.fixed}` : '（暫不採用）'}`).join('；')}`, corr.some(c => c.use === 'none'));
  if (out.yld_used > 15) F(`實際殖利率 ${out.yld_used}% 異常偏高，可能是特殊股利或減資退還，不能當成每年可領`, true);
  // 估值（程式計算，AI 只負責解釋）：自身歷史本益比區間 × 同業比較 × 成長 × 景氣循環
  out.val = corr.some(c => c.field === '本益比') ? { ok: false, why: '交易所本益比與財報 EPS 對不起來，不估值（避免用錯的每股數字算出錯的價格）' } : valuation(out, m, per);
  if (cr && cr.length) F(`近兩年有減資（${cr.map(r => r.date).join('、')}），股價與每股數據要用還原後比較`, false);
  if (sp && sp.length) F(`近兩年有股票分割或面額變更（${sp.map(r => r.date).join('、')}）`, false);
  if (m.yoy != null && m.yoy > 100) F(`月營收年增 ${m.yoy}%，可能是去年基期過低`);
  return { code, name: c.name, metrics: out, flags, severe };
}

export default async function handler(req, res) {
  if (!authed(req)) return res.status(401).json({ error: 'unauthorized' });
  const limit = Math.min(15, Number(req.query.limit) || 10);
  const t0 = Date.now(); const done = [], fail = [];
  try {
    const todo = req.query.codes ? await sba('todo', { codes: String(req.query.codes).split(',').filter(c => /^[0-9A-Z]{4,6}$/.test(c)).slice(0, 15) }) : await sba('todo', { limit, force: req.query.force === '1' });
    for (const c of todo) {
      if (Date.now() - t0 > 45000) break;
      try { done.push(await auditOne(c)); } catch (e) { fail.push(`${c.code} ${String(e.message || e).slice(0, 60)}`); }
    }
    if (done.length) await sba('audit', done);
    const note = `查核 ${done.length} 檔（嚴重異常 ${done.filter(d => d.severe).length}）${fail.length ? `；失敗 ${fail.join('、')}` : ''}；剩餘待查 ${Math.max(0, todo.length - done.length - fail.length)}`;
    if (todo.length) await sbw('run', { job: 'audit', ok: !fail.length || done.length > 0, data_date: null, note });
    res.status(200).json({ ok: true, done: done.map(d => ({ code: d.code, severe: d.severe, flags: d.flags.map(f => f.t) })), fail });
  } catch (e) {
    try { await sbw('run', { job: 'audit', ok: false, data_date: null, note: '查核失敗：' + String(e.message || e).slice(0, 200) }); } catch {}
    res.status(500).json({ error: String(e.message || e) });
  }
}
