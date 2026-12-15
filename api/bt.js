// 獲利保護回測：抓長期歷史（FinMind 公開資料）→ 用 _bt.js 模擬，回傳結果（不寫入資料庫）。只接受伺服器金鑰呼叫。
import { authed } from './_sb.js';
import { study, totalReturn, portfolio } from './_bt.js';
const UA = { 'user-agent': 'Mozilla/5.0 (stock-book personal tracker)', accept: 'application/json' };
async function fm(ds, code, from, extra = '') {
  let err;
  for (let i = 0; i < 3; i++) {
    try { const r = await fetch(`https://api.finmindtrade.com/api/v4/data?dataset=${ds}&data_id=${code}&start_date=${from}${extra}`, { headers: UA, signal: AbortSignal.timeout(30000) });
      const d = await r.json(); if (d.status !== 200) throw new Error(d.msg || 'FinMind ' + d.status); return d.data || []; }
    catch (e) { err = e; await new Promise(z => setTimeout(z, 1500 * (i + 1))); }
  }
  throw err;
}
async function load(code) {
  const px = await fm('TaiwanStockPrice', code, '2003-01-01');
  let divs = (await fm('TaiwanStockDividendResult', code, '2003-01-01').catch(() => [])).filter(x => x.stock_or_cache_dividend === '息' || x.stock_or_cache_dividend == null).map(x => ({ d: x.date, cash: +x.stock_and_cache_dividend || 0 }));
  let src = 'DividendResult';
  if (!divs.length) { const a = await fm('TaiwanStockDividend', code, '2003-01-01').catch(() => []); divs = a.filter(x => x.CashExDividendTradingDate).map(x => ({ d: x.CashExDividendTradingDate, cash: (+x.CashEarningsDistribution || 0) + (+x.CashStatutorySurplus || 0) })); src = 'Dividend'; }
  const ok = px.filter(r => +r.close > 0); return { d: ok.map(r => r.date), c: ok.map(r => +r.close), divs, src };
}
const TAX = { '00865B': 0, '00679B': 0 };
export default async function handler(req, res) {
  if (!authed(req)) return res.status(403).json({ error: 'forbidden' });
  const codes = String(req.query.codes || '0050,006208,0056,00919,00646,00662,00865B').toUpperCase().split(',').filter(c => /^[0-9A-Z]{4,6}$/.test(c)).slice(0, 8);
  try {
    const H = {}; for (const c of codes) H[c] = await load(c);
    const out = { at: new Date().toISOString(), src: 'FinMind（證交所／櫃買中心日收盤、除權息結果）', per: {}, port: null };
    for (const c of codes) { const h = H[c]; out.per[c] = { ...study(c, h.d, h.c, h.divs, { tax: TAX[c] ?? 0.001 }), divSrc: h.src, nDiv: h.divs.length }; }
    const pc = { '006208': '006208', '00919': H['00919'] && H['0056'] ? '0056' : null, '00646': '00646', '00662': '00662', '00865B': '00865B' };
    if (Object.values(pc).every(c => c && H[c])) {
      const series = {}; for (const [k, c] of Object.entries(pc)) { const h = H[c]; const tr = totalReturn(h.d, h.c, h.divs); series[k] = { d: h.d, m: new Map(h.d.map((x, i) => [x, tr[i]])) }; }
      const amt = { '006208': 4000, '00919': 1000, '00646': 4000, '00662': 3000, '00865B': 2000 };
      const taxOf = c => TAX[c] ?? 0.001;
      out.port = { note: '00919 用 0056 代替（00919 2022/10 才上市）', target: amt, hold: portfolio(series, amt, amt, { taxOf }), band5: portfolio(series, amt, amt, { band: 0.05, taxOf }), band10: portfolio(series, amt, amt, { band: 0.10, taxOf }), lock15: portfolio(series, amt, amt, { lock: 1, step: 0.15, taxOf }), lock10: portfolio(series, amt, amt, { lock: 1, step: 0.10, taxOf }), lock15_10: portfolio(series, amt, amt, { lock: 1, step: 0.15, lf: 0.1, taxOf }), lock15band10: portfolio(series, amt, amt, { lock: 1, step: 0.15, band: 0.10, taxOf }) };
    }
    res.status(200).json(out);
  } catch (e) { res.status(502).json({ error: String(e.message || e) }) }
}
