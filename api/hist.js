// 回測用長期歷史：向 FinMind 取日收盤與除權息結果（公開資料），直接回傳 JSON，不寫入資料庫。
// 只接受帶伺服器金鑰的呼叫（資料庫 sb_call），避免被當成公開代理。?code=0050&start=2003-01-01
import { authed } from './_sb.js';
const UA = { 'user-agent': 'Mozilla/5.0 (stock-book personal tracker)', accept: 'application/json' };
async function fm(ds, code, from) {
  let err;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(`https://api.finmindtrade.com/api/v4/data?dataset=${ds}&data_id=${code}&start_date=${from}`, { headers: UA, signal: AbortSignal.timeout(30000) });
      const d = await r.json(); if (d.status !== 200) throw new Error(d.msg || 'FinMind ' + d.status); return d.data || [];
    } catch (e) { err = e; await new Promise(z => setTimeout(z, 1500 * (i + 1))); }
  }
  throw err;
}
export default async function handler(req, res) {
  if (!authed(req)) return res.status(403).json({ error: 'forbidden' });
  const code = String(req.query.code || '').toUpperCase(); const from = String(req.query.start || '2003-01-01');
  if (!/^[0-9A-Z]{4,6}$/.test(code) || !/^\d{4}-\d{2}-\d{2}$/.test(from)) return res.status(400).json({ error: 'bad args' });
  try {
    const px = await fm('TaiwanStockPrice', code, from);
    let dv = []; try { dv = await fm('TaiwanStockDividendResult', code, from) } catch (e) { dv = [{ error: String(e.message || e) }] }
    res.status(200).json({ code, src: 'FinMind TaiwanStockPrice / TaiwanStockDividendResult', n: px.length,
      d: px.map(r => r.date), c: px.map(r => r.close), div: dv });
  } catch (e) { res.status(502).json({ error: String(e.message || e) }) }
}
