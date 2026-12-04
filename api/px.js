// 全市場日線：每天把上市＋上櫃「全部」股票與 ETF 的開高低收量存進資料庫（免費官方資料），
// 讓全市場的均線、回檔、相對強弱可以用資料庫一次算完，不必一檔一檔向外部服務查。
// ?date=YYYY-MM-DD 抓指定日；?backfill=N 往回補 N 個還沒抓過的日子（第一次建立一年歷史用，排程每幾分鐘補一點）
import { sbd, authed } from './_sb.js';

const UA = { 'user-agent': 'Mozilla/5.0 (stock-book personal tracker)', accept: 'application/json' };
const num = v => { if (v == null) return null; const s = String(v).replace(/<[^>]+>/g, '').replace(/[,\s+]/g, ''); if (s === '' || /^-+$/.test(s)) return null; const x = Number(s); return isFinite(x) ? x : null; };
async function getJSON(url) {
  let err;
  for (let i = 0; i < 3; i++) {
    try { const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(r.status + ' ' + url); return await r.json(); }
    catch (e) { err = e; await new Promise(z => setTimeout(z, 1200 * (i + 1))); }
  }
  throw err;
}
const fx = (fields, ...names) => { const f = fields.map(x => String(x).replace(/<[^>]+>/g, '').trim()); for (const n of names) { const i = f.findIndex(x => x === n || x.startsWith(n)); if (i >= 0) return i; } return -1; };

// 上市：證交所每日收盤行情（全部，不含權證）＋加權指數
export async function twseDay(d) {
  const j = await getJSON(`https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${d.replace(/-/g, '')}&type=ALLBUT0999&response=json`);
  if (j.stat && j.stat !== 'OK') return { holiday: true, rows: [] };
  const rows = []; let tx = null;
  for (const t of j.tables || []) {
    const f = t.fields || [];
    const ic = fx(f, '證券代號');
    if (ic >= 0) {
      const [io, ih, il, icl, iv, ia] = [fx(f, '開盤價'), fx(f, '最高價'), fx(f, '最低價'), fx(f, '收盤價'), fx(f, '成交股數'), fx(f, '成交金額')];
      for (const r of t.data || []) { const c = num(r[icl]); const code = String(r[ic]).trim(); if (c && /^[0-9A-Z]{4,6}$/.test(code)) rows.push({ code, o: num(r[io]), h: num(r[ih]), l: num(r[il]), c, v: num(r[iv]), amt: num(r[ia]) }); }
    } else if (fx(f, '指數') === 0) {
      for (const r of t.data || []) if (String(r[0]).trim() === '發行量加權股價指數') tx = num(r[1]);
    }
  }
  if (tx) rows.push({ code: 'TAIEX', c: tx });
  return { holiday: rows.length < 100, rows };
}
// 上櫃：櫃買中心每日收盤行情（所有證券，不含權證）
export async function tpexDay(d) {
  const j = await getJSON(`https://www.tpex.org.tw/www/zh-tw/afterTrading/otc?date=${encodeURIComponent(d.replace(/-/g, '/'))}&type=EW&response=json`);
  const t = (j.tables || [])[0]; if (!t || !t.data || !t.data.length) return { holiday: true, rows: [] };
  const f = t.fields; const [ic, icl, io, ih, il, iv, ia] = [fx(f, '代號'), fx(f, '收盤'), fx(f, '開盤'), fx(f, '最高'), fx(f, '最低'), fx(f, '成交股數'), fx(f, '成交金額')];
  const rows = [];
  for (const r of t.data) { const c = num(r[icl]); const code = String(r[ic]).trim(); if (c && /^[0-9A-Z]{4,6}$/.test(code)) rows.push({ code, o: num(r[io]), h: num(r[ih]), l: num(r[il]), c, v: num(r[iv]), amt: num(r[ia]) }); }
  return { holiday: rows.length < 100, rows };
}
export async function fetchDay(d) {
  const [a, b] = await Promise.allSettled([twseDay(d), tpexDay(d)]);
  if (a.status !== 'fulfilled') throw new Error('上市 ' + d + '：' + String(a.reason && a.reason.message || a.reason).slice(0, 80));
  if (a.value.holiday) return { d, ok: false, n: 0, rows: [] };
  const rows = a.value.rows.concat(b.status === 'fulfilled' ? b.value.rows : []);
  return { d, ok: true, n: rows.length, otc: b.status === 'fulfilled' && !b.value.holiday, rows };
}
export async function saveDay(x) {
  // 分段寫入，避免單次請求太大
  for (let i = 0; i < x.rows.length; i += 1500) await sbd('px', { d: x.d, rows: x.rows.slice(i, i + 1500) });
  await sbd('px_day', { d: x.d, ok: x.ok, n: x.n, src: x.ok ? (x.otc ? '證交所＋櫃買中心' : '證交所（櫃買缺）') : '休市' });
}

export default async function handler(req, res) {
  if (!authed(req)) return res.status(401).json({ error: 'unauthorized' });
  const t0 = Date.now(); const done = [], fail = [];
  try {
    let dates = [];
    if (req.query.date) dates = [String(req.query.date)];
    else if (req.query.backfill) dates = await sbd('px_next', { n: Math.min(8, Number(req.query.backfill) || 4) });
    for (const d of dates) {
      if (Date.now() - t0 > 45000) break;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
      try { const x = await fetchDay(d); if (!x.ok && !x.n && req.query.date) { done.push({ d, holiday: true }); await saveDay(x); continue; } await saveDay(x); done.push({ d, n: x.n, ok: x.ok }); }
      catch (e) { fail.push({ d, e: String(e.message || e).slice(0, 100) }); }
      await new Promise(z => setTimeout(z, 1500)); // 對官方網站客氣一點（避免被限流）
    }
    res.status(200).json({ ok: !fail.length, done, fail });
  } catch (e) { res.status(500).json({ error: String(e.message || e) }); }
}
