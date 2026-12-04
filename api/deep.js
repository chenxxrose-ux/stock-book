// 短中期深度研究資料收集（免費來源）：基本面八季、十二個月營收、技術面、籌碼、重大訊息、交叉查核。
// 只收集與計算，不下結論；結果寫進 sb_deep，AI 依這份資料＋自行查證的新聞／法說會判斷。
// 每一段都標來源、資料日期與可查連結；抓不到的寫進 missing，不補假資料。
import { sbd, sbw, authed } from './_sb.js';
import { fm, auditOne } from './audit.js';

const UA = { 'user-agent': 'Mozilla/5.0 (stock-book personal tracker)' };
const iso = d => new Date(d).toISOString().slice(0, 10);
const r2 = v => v == null || !isFinite(v) ? null : +(+v).toFixed(2);
const getJSON = async (url, t = 15000) => { const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(t) }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };
const getText = async (url, t = 20000) => { const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(t) }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); };
const avg = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
const ma = (c, n) => c.length >= n ? avg(c.slice(-n)) : null;
const FM = (ds, code) => `https://finmindtrade.com/analysis/#/data/document（資料集 ${ds}，代號 ${code}）`;

function technical(px, idx) {
  const c = px.map(r => Number(r.close)), v = px.map(r => Number(r.Trading_Volume)), val = px.map(r => Number(r.Trading_money));
  const last = px[px.length - 1], close = c[c.length - 1];
  const M = { ma5: ma(c, 5), ma10: ma(c, 10), ma20: ma(c, 20), ma60: ma(c, 60), ma120: ma(c, 120) };
  const slope = n => c.length >= n + 5 ? (ma(c, n) / avg(c.slice(-n - 5, -5)) - 1) * 100 : null;
  // 週線：每週最後一個交易日收盤
  const wk = []; for (const r of px) { const d = new Date(r.date); const k = `${d.getUTCFullYear()}-${Math.floor((d - new Date(Date.UTC(d.getUTCFullYear(), 0, 1))) / 6048e5)}`; if (wk.length && wk[wk.length - 1].k === k) wk[wk.length - 1].c = Number(r.close); else wk.push({ k, c: Number(r.close) }); }
  const wc = wk.map(w => w.c); const wma10 = ma(wc, 10), wma10p = wc.length >= 14 ? avg(wc.slice(-14, -4)) : null;
  // 支撐／壓力：近 20、60 日低點與高點（用收盤與盤中高低）
  const hi = n => Math.max(...px.slice(-n).map(r => Number(r.max))), lo = n => Math.min(...px.slice(-n).map(r => Number(r.min)));
  // 波動：20 日日報酬標準差（年化）、14 日平均真實波幅
  const ret = c.slice(1).map((x, i) => x / c[i] - 1); const r20 = ret.slice(-20); const sd = r20.length ? Math.sqrt(avg(r20.map(x => (x - avg(r20)) ** 2))) : null;
  let atr = null; if (px.length > 15) { const tr = px.slice(-14).map((r, i, a) => { const pc = Number((i ? a[i - 1] : px[px.length - 15]).close); return Math.max(Number(r.max) - Number(r.min), Math.abs(Number(r.max) - pc), Math.abs(Number(r.min) - pc)); }); atr = avg(tr); }
  let peak = -Infinity, mdd = 0; for (const x of c.slice(-245)) { peak = Math.max(peak, x); mdd = Math.min(mdd, x / peak - 1); }
  // RSI14
  let g = 0, l = 0; for (const x of ret.slice(-14)) { if (x > 0) g += x; else l -= x; } const rsi = g + l ? 100 * g / (g + l) : null;
  // 相對大盤：同期報酬差
  const rel = n => { if (!idx || idx.length < n + 1 || c.length < n + 1) return null; const ic = idx.map(r => Number(r.close)); return r2(((c[c.length - 1] / c[c.length - 1 - n]) - (ic[ic.length - 1] / ic[ic.length - 1 - n])) * 100); };
  const v5 = ma(v, 5), v20 = ma(v, 20);
  // 突破／假突破：今天收盤創 60 日新高、但量沒放大（低於 20 日均量 1.2 倍）→ 假突破風險
  const brk = close >= hi(60) * 0.995, volOk = v5 && v20 ? v5 / v20 >= 1.2 : null;
  const notes = [];
  if (brk) notes.push(volOk ? '收盤接近 60 日新高，量能放大（突破，但要看能否站穩）' : '收盤接近 60 日新高但量能沒有放大，有假突破風險');
  if (M.ma20 && close > M.ma20 * 1.15) notes.push(`股價高於 20 日均線 ${r2((close / M.ma20 - 1) * 100)}%，短線偏熱，追高風險大`);
  if (rsi != null && rsi > 75) notes.push(`RSI ${r2(rsi)}，短線過熱`);
  if (M.ma60 && close < M.ma60) notes.push('股價在 60 日均線下方，中期趨勢偏弱');
  return {
    date: last.date, close, ...Object.fromEntries(Object.entries(M).map(([k, x]) => [k, r2(x)])),
    ma20_slope: r2(slope(20)), ma60_slope: r2(slope(60)), above: { ma20: M.ma20 ? close > M.ma20 : null, ma60: M.ma60 ? close > M.ma60 : null, ma120: M.ma120 ? close > M.ma120 : null },
    week_trend: wma10 && wma10p ? (wma10 > wma10p ? '週線 10 週均線向上' : '週線 10 週均線向下') : null, week_close: wc.slice(-6),
    support: { d20: lo(20), d60: lo(60) }, resist: { d20: hi(20), d60: hi(60), d245: hi(Math.min(245, px.length)) },
    vol_ann_pct: sd != null ? r2(sd * Math.sqrt(245) * 100) : null, atr14: r2(atr), mdd_1y_pct: r2(mdd * 100), rsi14: r2(rsi),
    vol5_vs_20: v5 && v20 ? r2(v5 / v20) : null, value20_avg_m: r2(ma(val, 20) / 1e6), rel20: rel(20), rel60: rel(60),
    ret: { d5: c.length > 5 ? r2((close / c[c.length - 6] - 1) * 100) : null, d20: c.length > 20 ? r2((close / c[c.length - 21] - 1) * 100) : null, d60: c.length > 60 ? r2((close / c[c.length - 61] - 1) * 100) : null },
    notes,
  };
}

function quarters(fs, bs) {
  const by = t => fs.filter(r => r.type === t).sort((a, b) => a.date < b.date ? -1 : 1);
  const map = {}; const put = (t, k) => by(t).forEach(r => { (map[r.date] = map[r.date] || { q: r.date })[k] = Number(r.value); });
  put('Revenue', 'rev'); put('GrossProfit', 'gp'); put('OperatingIncome', 'op'); put('EPS', 'eps'); put('IncomeAfterTaxes', 'ni'); put('TotalNonoperatingIncomeAndExpense', 'nonop'); put('PreTaxIncome', 'pre');
  const bsd = {}; for (const r of bs) { (bsd[r.date] = bsd[r.date] || {})[r.type] = Number(r.value); }
  const Q = Object.values(map).sort((a, b) => a.q < b.q ? -1 : 1).slice(-8).map(x => {
    const b = bsd[x.q] || {};
    return { q: x.q, rev_m: x.rev != null ? r2(x.rev / 1e6) : null, eps: x.eps ?? null, gm: x.rev ? r2(x.gp / x.rev * 100) : null, om: x.rev ? r2(x.op / x.rev * 100) : null,
      nonop_share: x.pre ? r2(x.nonop / x.pre * 100) : null, inv_m: b.Inventories != null ? r2(b.Inventories / 1e6) : null, ar_m: (b.AccountsReceivableNet ?? b.NotesAndAccountsReceivableNet) != null ? r2((b.AccountsReceivableNet ?? b.NotesAndAccountsReceivableNet) / 1e6) : null,
      contract_liab_m: (b.ContractLiabilities ?? b.CurrentContractLiabilities) != null ? r2((b.ContractLiabilities ?? b.CurrentContractLiabilities) / 1e6) : null,
      debt_ratio: b.Liabilities && b.TotalAssets ? r2(b.Liabilities / b.TotalAssets * 100) : null };
  });
  // 年增：同一季對比一年前
  Q.forEach((x, i) => { const p = Q[i - 4]; x.rev_yoy = p && p.rev_m ? r2((x.rev_m / p.rev_m - 1) * 100) : null; x.eps_yoy = p && p.eps ? r2((x.eps / Math.abs(p.eps) - Math.sign(p.eps)) * 100) : null; });
  return Q;
}

function chips(inst, mg, sbl) {
  const days = [...new Set(inst.map(r => r.date))].sort();
  const net = (names, n) => { const ds = new Set(days.slice(-n)); return Math.round(inst.filter(r => ds.has(r.date) && names.some(k => r.name === k)).reduce((s, r) => s + Number(r.buy) - Number(r.sell), 0) / 1000); };
  const F = ['Foreign_Investor', 'Foreign_Dealer_Self'], T = ['Investment_Trust'], D = ['Dealer_self', 'Dealer_Hedging'];
  const out = { unit: '張（1 張＝1000 股）', last: days[days.length - 1] || null };
  for (const [k, n] of [['d5', 5], ['d20', 20], ['d60', 60]]) out[k] = { foreign: net(F, n), trust: net(T, n), dealer: net(D, n) };
  if (mg && mg.length) { const s = mg.sort((a, b) => a.date < b.date ? -1 : 1); const a = s[s.length - 1], b = s[Math.max(0, s.length - 21)];
    out.margin = { date: a.date, balance: Number(a.MarginPurchaseTodayBalance), chg20: Number(a.MarginPurchaseTodayBalance) - Number(b.MarginPurchaseTodayBalance), short: Number(a.ShortSaleTodayBalance), short_chg20: Number(a.ShortSaleTodayBalance) - Number(b.ShortSaleTodayBalance), unit: '張' }; }
  if (sbl && sbl.length) { const s = sbl.sort((a, b) => a.date < b.date ? -1 : 1); const a = s[s.length - 1], b = s[Math.max(0, s.length - 21)]; const k = 'SBLShortSalesCurrentDayBalance';
    if (a[k] != null) out.sbl = { date: a.date, balance: Math.round(Number(a[k]) / 1000), chg20: Math.round((Number(a[k]) - Number(b[k])) / 1000), unit: '張' }; }
  return out;
}

// 集保股權分散（每週）：大戶＝持有 1000 張以上（第 15 級），散戶＝50 張以下（第 1～8 級）
async function tdcc(code, missing) {
  try {
    const csv = await getText('https://opendata.tdcc.com.tw/getOD.ashx?id=1-5', 25000);
    const rows = csv.replace(/^\uFEFF/, '').split(/\r?\n/).map(l => l.split(',').map(x => x.replace(/"/g, '').trim())).filter(r => r[1] === code);
    if (!rows.length) { missing.push('集保股權分散：查無此代號'); return null; }
    const lv = Object.fromEntries(rows.map(r => [Number(r[2]), { holders: Number(r[3]), pct: Number(r[5]) }]));
    const d = rows[0][0].replace(/\D/g, ''); const date = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
    const snap = { code, date, big_pct: lv[15] ? lv[15].pct : null, retail_pct: +[1, 2, 3, 4, 5, 6, 7, 8].reduce((s, k) => s + (lv[k] ? lv[k].pct : 0), 0).toFixed(2), holders: lv[17] ? lv[17].holders : null };
    await sbd('tdcc', [snap]); const hist = await sbd('tdcc_get', { code });
    return { latest: snap, history: hist.slice(-8), note: hist.length < 2 ? '集保公開資料只提供最新一週；週變化從本系統開始記錄後才有' : null, src: { title: '集保結算所 集保戶股權分散表', url: 'https://opendata.tdcc.com.tw/getOD.ashx?id=1-5', date } };
  } catch (e) { missing.push('集保股權分散：' + String(e.message || e).slice(0, 60)); return null; }
}

async function news(code, missing) {
  const out = []; const src = [];
  for (const [u, name] of [['https://openapi.twse.com.tw/v1/opendata/t187ap04_L', '證交所 上市公司每日重大訊息'], ['https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap04_O', '櫃買中心 上櫃公司每日重大訊息']]) {
    try { const d = await getJSON(u); src.push({ title: name, url: u }); for (const r of d || []) { const c = r['公司代號'] || r.SecuritiesCompanyCode || r.CompanyCode; if (String(c).trim() === code) out.push({ date: r['發言日期'] || r['出表日期'] || r.Date, title: r['主旨 '] || r['主旨'] || r.Subject, text: String(r['說明'] || r.Description || '').slice(0, 600), src: name }); } }
    catch (e) { missing.push(`${name}：${String(e.message || e).slice(0, 40)}`); }
  }
  let media = [];
  try { media = (await fm('TaiwanStockNews', code, iso(Date.now() - 14 * 864e5))).slice(-12).map(r => ({ date: r.date, title: r.title, link: r.link, source: r.source })); }
  catch (e) { missing.push('媒體新聞（FinMind TaiwanStockNews）：' + String(e.message || e).slice(0, 40)); }
  if (!media.length) missing.push('媒體新聞：免費資料源查無近 14 天新聞，需由 AI 另外搜尋查證');
  return { material: out, media, src, note: '重大訊息只涵蓋當日公告；更早的消息、法說會與產業新聞由 AI 另外查證並附連結' };
}

export async function deepOne(code) {
  const t0 = Date.now(); const missing = [], sources = [], checks = [];
  const y = n => iso(Date.now() - n * 864e5);
  const S = (title, url, date) => sources.push({ title, url, date });
  const safe = async (name, p) => { try { return await p; } catch (e) { missing.push(`${name}：${String(e.message || e).slice(0, 60)}`); return null; } };
  const [px, idx, fs, bs, rev, inst, mg, sbl, per, hold] = await Promise.all([
    safe('股價歷史', fm('TaiwanStockPrice', code, y(420))), safe('加權指數', fm('TaiwanStockPrice', 'TAIEX', y(420))),
    safe('綜合損益表', fm('TaiwanStockFinancialStatements', code, y(900))), safe('資產負債表', fm('TaiwanStockBalanceSheet', code, y(900))),
    safe('月營收', fm('TaiwanStockMonthRevenue', code, y(800))), safe('三大法人', fm('TaiwanStockInstitutionalInvestorsBuySell', code, y(100))),
    safe('融資融券', fm('TaiwanStockMarginPurchaseShortSale', code, y(45))), safe('借券賣出餘額', fm('TaiwanDailyShortSaleBalances', code, y(45))),
    safe('本益比歷史', fm('TaiwanStockPER', code, y(30))), fm('TaiwanStockHoldingSharesPer', code, y(70)).catch(() => null)]);
  const out = { code, at: new Date().toISOString(), missing, sources, checks };
  if (!px || px.length < 130) { missing.push('股價歷史不足 130 個交易日，無法做技術面'); }
  else { out.tech = technical(px, idx); S('FinMind 台股日成交（源自證交所／櫃買）', FM('TaiwanStockPrice', code), out.tech.date); }
  if (fs && fs.length) { out.quarters = quarters(fs, bs || []); S('FinMind 財報（源自公開資訊觀測站）', FM('TaiwanStockFinancialStatements', code), out.quarters.length ? out.quarters[out.quarters.length - 1].q : null); if (out.quarters.length < 8) missing.push(`財報只有 ${out.quarters.length} 季（要求 8 季）`); }
  else missing.push('查無財報');
  if (rev && rev.length) {
    const s = rev.sort((a, b) => a.date < b.date ? -1 : 1).map(r => ({ ym: `${r.revenue_year}-${String(r.revenue_month).padStart(2, '0')}`, rev: Number(r.revenue) }));
    const m = Object.fromEntries(s.map(x => [x.ym, x.rev]));
    out.revenue = s.slice(-12).map(x => { const [yy, mm] = x.ym.split('-'); const p = m[`${+yy - 1}-${mm}`]; return { ym: x.ym, rev_m: r2(x.rev / 1e6), yoy: p ? r2((x.rev / p - 1) * 100) : null }; });
    const last3 = s.slice(-3).reduce((a, x) => a + x.rev, 0), prev3 = s.slice(-15, -12).reduce((a, x) => a + x.rev, 0); out.revenue_3m_yoy = prev3 ? r2((last3 / prev3 - 1) * 100) : null;
    S('FinMind 月營收（源自公開資訊觀測站）', FM('TaiwanStockMonthRevenue', code), out.revenue.length ? out.revenue[out.revenue.length - 1].ym : null);
    if (out.revenue.length < 12) missing.push(`月營收只有 ${out.revenue.length} 個月`);
  } else missing.push('查無月營收');
  if (inst && inst.length) { out.chips = chips(inst, mg || [], sbl || []); S('FinMind 三大法人／融資融券／借券（源自證交所、櫃買）', FM('TaiwanStockInstitutionalInvestorsBuySell', code), out.chips.last); }
  if (hold && hold.length) {
    const ds = [...new Set(hold.map(r => r.date))].sort(); const at = d => { const rs = hold.filter(r => r.date === d); const big = rs.filter(r => /1,000,001|以上|more/.test(r.HoldingSharesLevel)).reduce((s, r) => s + Number(r.percent), 0); return { date: d, big_pct: r2(big) }; };
    out.holders = { weeks: ds.slice(-8).map(at), src: 'FinMind 集保股權分散' };
  } else out.holders = await tdcc(code, missing);
  // 基本面查核（現金流、負債、業外、股利、景氣高峰）沿用財報查核
  try { const mk = per && per.length ? per[per.length - 1] : null; const a = await auditOne({ code, metrics: { close: out.tech ? out.tech.close : null, pe: mk ? Number(mk.PER) : null, pb: mk ? Number(mk.PBR) : null, yld: mk ? Number(mk.dividend_yield) : null } });
    out.audit = { flags: a.flags, severe: a.severe, eps_ttm: a.metrics.eps_ttm, ocf_ytd: a.metrics.ocf_ytd, fcf_ytd: a.metrics.fcf_ytd, ocf_to_ni: a.metrics.ocf_to_ni, debt_ratio: a.metrics.debt_ratio, nonop_ratio: a.metrics.nonop_ratio, eps_jump: a.metrics.eps_jump, val: a.metrics.val, checks: a.metrics.checks };
    (a.metrics.checks || []).forEach(c => checks.push({ item: c.item, a: `證交所／櫃買 ${c.raw}`, b: `自行計算 ${c.calc}（${c.how}）`, ok: c.ok }));
  } catch (e) { missing.push('財報查核：' + String(e.message || e).slice(0, 60)); }
  // 交叉查核 1：最新月營收（FinMind）vs 證交所／櫃買每月營收彙總表
  try {
    const lr = out.revenue && out.revenue[out.revenue.length - 1];
    let row = null; for (const u of ['https://openapi.twse.com.tw/v1/opendata/t187ap05_L', 'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap05_O']) { try { const d = await getJSON(u); row = (d || []).find(r => String(r['公司代號'] || r.CompanyCode || '').trim() === code); if (row) { S(u.includes('twse') ? '證交所 上市公司每月營業收入彙總表' : '櫃買中心 上櫃公司每月營業收入彙總表', u, row['資料年月'] || null); break; } } catch {} }
    if (row && lr) { const v = Number(row['營業收入-當月營收'] || row['當月營收']) / 1e3; const ok = Math.abs(v - lr.rev_m) <= Math.max(1, lr.rev_m * 0.01); const ym = String(row['資料年月'] || ''); checks.push({ item: `月營收 ${/^\d{5}$/.test(ym) ? (+ym.slice(0, 3) + 1911) + '/' + ym.slice(3) : ym}`, a: `FinMind ${lr.ym} ${lr.rev_m} 百萬`, b: `交易所彙總表 ${r2(v)} 百萬`, ok }); }
    else missing.push('月營收交叉查核：交易所彙總表查無此代號或資料月份不同');
  } catch (e) { missing.push('月營收交叉查核：' + String(e.message || e).slice(0, 40)); }
  // 交叉查核 2：季營收加總 vs 月營收加總
  if (out.quarters && out.quarters.length && rev && rev.length) {
    const q = out.quarters[out.quarters.length - 1]; const [yy, mm] = q.q.split('-').map(Number); const ms = [mm - 2, mm - 1, mm].map(x => `${yy}-${String(x).padStart(2, '0')}`);
    const s = rev.filter(r => ms.includes(`${r.revenue_year}-${String(r.revenue_month).padStart(2, '0')}`)).reduce((a, r) => a + Number(r.revenue), 0) / 1e6;
    if (s && q.rev_m) checks.push({ item: `${q.q.slice(0, 7)} 季營收`, a: `財報 ${q.rev_m} 百萬`, b: `三個月月營收加總 ${r2(s)} 百萬`, ok: Math.abs(s / q.rev_m - 1) <= 0.03 });
  }
  // 交叉查核 3：收盤價（FinMind）vs 本系統證交所／櫃買收盤
  out.news = await news(code, missing);
  // 事件日曆：月營收每月 10 日前、季報法定期限
  const now = new Date(); const yr = now.getUTCFullYear(); const dl = [[`${yr}-03-31`, '年報'], [`${yr}-05-15`, '第一季財報'], [`${yr}-08-14`, '第二季財報'], [`${yr}-11-14`, '第三季財報'], [`${yr + 1}-03-31`, '年報']].filter(x => x[0] >= iso(now));
  out.calendar = { next_revenue: `每月 10 日前公布上月營收`, next_report: dl[0] ? { date: dl[0][0], what: dl[0][1] + '法定公告期限' } : null };
  out.ms = Date.now() - t0;
  return out;
}

export default async function handler(req, res) {
  if (!authed(req)) return res.status(401).json({ error: 'unauthorized' });
  const codes = String(req.query.codes || req.query.code || '').split(',').filter(c => /^[0-9A-Z]{4,6}$/.test(c)).slice(0, 3);
  if (!codes.length) return res.status(400).json({ error: 'codes required' });
  const done = [], fail = [];
  for (const c of codes) { try { const d = await deepOne(c); await sbd('deep', d); done.push({ code: c, missing: d.missing.length, checks: d.checks.length }); } catch (e) { fail.push(`${c} ${String(e.message || e).slice(0, 80)}`); } }
  try { await sbw('run', { job: 'deep', ok: !fail.length, data_date: null, note: `深度資料 ${done.map(d => `${d.code}（缺 ${d.missing} 項、查核 ${d.checks} 項）`).join('、')}${fail.length ? '；失敗 ' + fail.join('、') : ''}` }); } catch {}
  res.status(200).json({ ok: !fail.length, done, fail });
}
