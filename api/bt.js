// 獲利保護回測：抓長期歷史（FinMind 公開資料）→ 用 _bt.js 模擬，回傳結果（不寫入資料庫）。只接受伺服器金鑰呼叫。
import { authed, SB_URL, ANON } from './_sb.js';
import { study, totalReturn, portfolio, cashout } from './_bt.js';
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
  // mode=divps：只抓持股的每股現金股利（除息日）存進資料庫，給正式停利的「還原權息」門檻用
  if (req.query.mode === 'divps') {
    try { const rows = [];
      for (const c of codes) { let a = (await fm('TaiwanStockDividendResult', c, '2019-01-01').catch(() => [])).filter(x => x.stock_or_cache_dividend === '息' || x.stock_or_cache_dividend == null).map(x => ({ code: c, d: x.date, cash: +x.stock_and_cache_dividend || 0, src: 'FinMind DividendResult' }));
        if (!a.length) a = (await fm('TaiwanStockDividend', c, '2019-01-01').catch(() => [])).filter(x => x.CashExDividendTradingDate).map(x => ({ code: c, d: x.CashExDividendTradingDate, cash: (+x.CashEarningsDistribution || 0) + (+x.CashStatutorySurplus || 0), src: 'FinMind Dividend' }));
        rows.push(...a); }
      const r = await fetch(SB_URL + 'sb_divps_io', { method: 'POST', headers: { apikey: ANON, Authorization: 'Bearer ' + ANON, 'content-type': 'application/json' }, body: JSON.stringify({ p_key: process.env.SB_KEY, p: rows }) });
      const t = await r.text(); if (!r.ok) throw new Error('sb_divps_io ' + r.status + ' ' + t.slice(0, 120));
      return res.status(200).json({ ok: true, codes, rows: rows.length, db: JSON.parse(t) }); }
    catch (e) { return res.status(500).json({ error: String(e.message || e) }); }
  }
  try {
    const H = {}; for (const c of codes) H[c] = await load(c);
    if (req.query.mode === 'cash') {
      const ser = (map) => Object.fromEntries(Object.entries(map).map(([k, c]) => { const h = H[c]; const tr = totalReturn(h.d, h.c, h.divs); return [k, { d: h.d, m: new Map(h.d.map((x, i) => [x, tr[i]])) }]; }));
      const taxOf = c => TAX[c] ?? (/B$/.test(c) ? 0 : 0.001);
      // 00919 2022/10 才上市：上市前用 0056 的報酬接起來，上市後用 00919 本身（不再整段用 0056 代替）
      const splice = (code, proxy) => { const a = H[code], b = H[proxy]; const ta = totalReturn(a.d, a.c, a.divs), tb = totalReturn(b.d, b.c, b.divs);
        const m = new Map(a.d.map((x, i) => [x, ta[i]])); const f0 = a.d[0]; const ib = b.d.indexOf(f0); const k = ib >= 0 ? ta[0] / tb[ib] : 1;
        const d = [...b.d.filter(x => x < f0), ...a.d]; b.d.forEach((x, i) => { if (x < f0) m.set(x, tb[i] * k); }); return { d, m }; };
      const ser2 = map => { const o = ser(Object.fromEntries(Object.entries(map).filter(([k]) => k !== '00919'))); if (map['00919']) o['00919'] = splice('00919', '0056'); return o; };
      const W = {
        real: { note: '你的 5 檔全部用實際代號，從 00919 上市後（2022/11）開始', s: ser({ '006208': '006208', '00919': '00919', '00646': '00646', '00662': '00662', '00865B': '00865B' }), amt: { '006208': 4000, '00919': 1000, '00646': 4000, '00662': 3000, '00865B': 2000 }, from: '2022-11-01' },
        mix: { note: '你的 5 檔與每月金額；00919 上市前（2022/10 以前）用 0056 接起來，之後用 00919 實際價格；00865B 2019/11 上市，從那時開始', s: ser2({ '006208': '006208', '00919': '0056', '00646': '00646', '00662': '00662', '00865B': '00865B' }), amt: { '006208': 4000, '00919': 1000, '00646': 4000, '00662': 3000, '00865B': 2000 } },
        eq4: { note: '不含債券 4 檔，00662 2016/06 上市起；00919 上市前用 0056 接起來', s: ser2({ '006208': '006208', '00919': '0056', '00646': '00646', '00662': '00662' }), amt: { '006208': 4000, '00919': 1000, '00646': 4000, '00662': 3000 } },
        tw50: { note: '只買 0050 每月 14,000，2003 起（含 2008 金融海嘯）', s: ser({ '0050': '0050' }), amt: { '0050': 14000 } },
      };
      const V = { hold: { rule: 'hold' }, old: { rule: 'port', step: 0.15, frac: 0.1, park: '00865B' }, port15_10: { rule: 'port', step: 0.15, frac: 0.1 }, port20_20: { rule: 'port', step: 0.2, frac: 0.2 } };
      for (const a of [0.2, 0.3, 0.4, 0.5]) for (const f of [0.1, 0.2, 0.25]) V[`a${a * 100}_${f * 100}`] = { rule: 'asset', aStep: a, aFrac: f };
      for (const a of [0.3, 0.4]) for (const f of [0.1, 0.2]) V[`both${a * 100}_${f * 100}`] = { rule: 'both', aStep: a, aFrac: f, step: 0.15, frac: 0.1 };
      if (req.query.set === '3') { for (const k of Object.keys(V)) if (!['hold', 'old', 'port15_10'].includes(k)) delete V[k];
        V.a60_15 = { rule: 'asset', aStep: 0.6, aFrac: 0.15 };
        V.a25_20 = { rule: 'asset', aStep: 0.25, aFrac: 0.2, gap: 0, rearm: 'never' };
        V.a25_20_loss = { rule: 'asset', aStep: 0.25, aFrac: 0.2, gap: 0, rearm: 'loss' };
        V.a25_20_prev = { rule: 'asset', aStep: 0.25, aFrac: 0.2, gap: 60, rearm: 'prev' }; }
      if (req.query.set === '4') { for (const k of Object.keys(V)) if (k !== 'hold') delete V[k];
        V.A = { rule: 'asset', aStep: 0.25, aFrac: 0.2, gap: 0, rearm: 'never' };
        V.B = { rule: 'prog', aStep: 0.25, aFrac: 0.2, pStep: 0.25 };
        V.B15 = { rule: 'prog', aStep: 0.25, aFrac: 0.15, pStep: 0.25 };
        V.B30 = { rule: 'prog', aStep: 0.25, aFrac: 0.2, pStep: 0.3 };
        V.B10 = { rule: 'prog', aStep: 0.25, aFrac: 0.1, pStep: 0.25 }; delete V.B30; }
      if (req.query.set === '2') { for (const k of Object.keys(V)) if (!['hold', 'old', 'a50_10', 'port15_10'].includes(k)) delete V[k];
        for (const a of [0.6, 0.75, 1]) for (const f of [0.1, 0.15]) V[`a${a * 100}_${f * 100}`] = { rule: 'asset', aStep: a, aFrac: f };
        V.a50_15 = { rule: 'asset', aStep: 0.5, aFrac: 0.15 }; V.a50_10g120 = { rule: 'asset', aStep: 0.5, aFrac: 0.1, gap: 120 }; V.a50_10g250 = { rule: 'asset', aStep: 0.5, aFrac: 0.1, gap: 250 };
        V.port15_10g120 = { rule: 'port', step: 0.15, frac: 0.1, gap: 120 }; }
      const out = { at: new Date().toISOString(), win: {} };
      for (const [k, w] of Object.entries(W)) { if (k === 'eq4' || k === 'tw50') { /* ok */ } const r = {}; for (const [n, v] of Object.entries(V)) { if (n === 'old' && !w.s['00865B']) continue; const x = cashout(w.s, w.amt, { ...v, taxOf, from: w.from || null }); if (!['a25_20', 'a25_20_loss', 'a60_15', 'A', 'B'].includes(n)) delete x.ev; r[n] = x; } out.win[k] = { note: w.note, r }; }
      return res.status(200).json(out);
    }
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
