// 候選股財報查核（FinMind 免費資料）：獲利品質、業外收益、景氣高峰、負債、現金流、股利、減資／分割、資料期間。
// 異常不刪除，只標記；有「嚴重」標記的股票，AI 必須寫查核說明才能給買進建議（資料庫會檢查）。
import { sba, sbw, authed } from './_sb.js';

const UA = { 'user-agent': 'Mozilla/5.0 (stock-book personal tracker)' };
const fm = async (ds, code, from) => {
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(`https://api.finmindtrade.com/api/v4/data?dataset=${ds}&data_id=${code}&start_date=${from}`, { headers: UA, signal: AbortSignal.timeout(15000) });
      const d = await r.json(); if (d.status !== 200) throw new Error(d.msg || 'FinMind ' + d.status); return d.data || [];
    } catch (e) { if (i) throw e; await new Promise(z => setTimeout(z, 1500)); }
  }
};
const iso = d => new Date(d).toISOString().slice(0, 10);
const pct = v => v == null || !isFinite(v) ? null : +(v * 100).toFixed(1);

export async function auditOne(c) {
  const code = c.code, m = c.metrics || {};
  const y2 = iso(Date.now() - 730 * 864e5);
  const [fs, bs, cf, dv, cr, sp] = await Promise.all([
    fm('TaiwanStockFinancialStatements', code, y2), fm('TaiwanStockBalanceSheet', code, iso(Date.now() - 400 * 864e5)),
    fm('TaiwanStockCashFlowsStatement', code, iso(Date.now() - 400 * 864e5)), fm('TaiwanStockDividend', code, y2),
    fm('TaiwanStockCapitalReductionReferencePrice', code, y2).catch(() => null), fm('TaiwanStockSplitPrice', code, y2).catch(() => null)]);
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
  // 股利：資本公積配發、特殊股利
  const recent = dv.filter(r => r.date >= iso(Date.now() - 400 * 864e5));
  const cash = recent.reduce((s, r) => s + Number(r.CashEarningsDistribution || 0) + Number(r.CashStatutorySurplus || 0), 0);
  const surplus = recent.reduce((s, r) => s + Number(r.CashStatutorySurplus || 0), 0);
  out.cash_div_1y = +cash.toFixed(4); out.div_from_surplus = +surplus.toFixed(4);
  if (m.close) out.div_yield_calc = pct(cash / m.close);
  if (surplus > 0) F(`近一年配息中 ${surplus.toFixed(2)} 元來自資本公積，不是本業獲利`, surplus > cash / 2);
  if (out.div_yield_calc > 15 || m.yld > 15) F(`殖利率 ${Math.max(out.div_yield_calc || 0, m.yld || 0).toFixed(1)}% 異常偏高，可能是特殊股利或減資退還，不能當成每年可領`, true);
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
