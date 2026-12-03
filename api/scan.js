// 每個交易日收盤後由資料庫排程（pg_cron）呼叫：抓行情 → 驗證 → 算持股訊號 → 全市場規則篩選 → 寫回 Supabase → 推播。
// 同一天已成功就不重跑；行情還沒更新就記錄失敗，等下一次重試。不產生任何 AI 建議（那是 Claude 排程的工作）。
import { sbw, authed } from './_sb.js';
import { pushPending } from './_push.js';

const UA = { 'user-agent': 'Mozilla/5.0 (stock-book personal tracker)', accept: 'application/json' };
const num = v => { if (v == null) return NaN; const s = String(v).replace(/[,\s+]/g, ''); if (s === '' || s === '--' || s === '-') return NaN; return Number(s); };
const twToday = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const ymd = s => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
const rocToIso = s => { s = String(s).replace(/\D/g, ''); const y = Number(s.slice(0, s.length - 4)) + 1911; return `${y}-${s.slice(-4, -2)}-${s.slice(-2)}`; };
async function getJSON(url, tries = 3) {
  let err;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error(`${r.status} ${url}`);
      return await r.json();
    } catch (e) { err = e; await new Promise(z => setTimeout(z, 1500 * (i + 1))); }
  }
  throw err;
}

// 證交所有時回 JSON、有時回 CSV（第一欄是日期）：兩種都吃，統一成 {date, fields, data}
async function getTable(url) {
  let err;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`${r.status} ${url}`);
      const t = (await r.text()).replace(/^\uFEFF/, '').trim();
      if (t.startsWith('{')) { const d = JSON.parse(t); if (d.stat && d.stat !== 'OK') throw new Error('stat ' + d.stat); return { date: d.date, fields: d.fields, data: d.data }; }
      const rows = t.split(/\r?\n/).map(csvRow).filter(r => r.length > 3);
      const hi = Math.max(0, rows.findIndex(r => r.some(x => x.includes('代號'))));
      const fields = rows[hi].map(x => x.trim()); const data = rows.slice(hi + 1).filter(r => r.length >= fields.length - 1 && /^[0-9A-Z]{4,6}$/.test((r[fields.findIndex(x => x.includes('代號'))] || '').trim()));
      const di = fields.indexOf('日期'); const raw = di >= 0 && data[0] ? data[0][di] : ((rows[0] && rows[0][0] || '').match(/(\d{2,3})年(\d{2})月(\d{2})日/) || []).slice(1).join('');
      return { date: raw.includes('/') ? raw : raw.replace(/\D/g, ''), fields, data };
    } catch (e) { err = e; await new Promise(z => setTimeout(z, 1500 * (i + 1))); }
  }
  throw err;
}
function csvRow(line) { const out = []; let cur = '', q = false; for (const ch of line) { if (ch === '"') q = !q; else if (ch === ',' && !q) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out.map(x => x.trim().replace(/^=/, '')); }
const normDate = s => { s = String(s || '').trim(); if (/^\d{8}$/.test(s)) return ymd(s); if (/^\d{3}\/\d{2}\/\d{2}$/.test(s) || /^\d{6,7}$/.test(s)) return rocToIso(s); return s; };

// 上市：全部收盤價＋本益比/殖利率/淨值比（證交所，含資料日期）
async function twse() {
  const d = await getTable('https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY_ALL?response=json');
  if (!d.data || !d.data.length) throw new Error('TWSE STOCK_DAY_ALL 無資料');
  const f = d.fields; const ix = n => f.indexOf(n);
  const q = {};
  for (const r of d.data) {
    const close = num(r[ix('收盤價')]);
    q[r[ix('證券代號')].trim()] = { name: r[ix('證券名稱')].trim(), close, chg: num(r[ix('漲跌價差')]), value: num(r[ix('成交金額')]), mkt: 'tse' };
  }
  let pe = {};
  try {
    const b = await getTable('https://www.twse.com.tw/rwd/zh/afterTrading/BWIBBU_ALL?response=json');
    const g = b.fields, j = n => g.findIndex(x => x.includes(n));
    for (const r of b.data) pe[String(r[j('代號')] || '').trim()] = { pe: num(r[j('本益比')]), yld: num(r[j('殖利率')]), pb: num(r[j('淨值比')]) };
  } catch (e) { pe = null; console.log('BWIBBU', String(e)); }
  return { date: normDate(d.date), q, pe };
}

// 上櫃：收盤價＋本益比（櫃買中心 OpenAPI）
async function tpex() {
  const d = await getJSON('https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes');
  const q = {}; let date = null;
  for (const r of d) {
    const code = (r.SecuritiesCompanyCode || r.Code || '').trim(); if (!code) continue;
    date = date || rocToIso(r.Date);
    q[code] = { name: (r.CompanyName || r.Name || '').trim(), close: num(r.Close), chg: num(r.Change), value: num(r.TransactionAmount ?? r.TradeAmount), mkt: 'otc' };
  }
  let pe = {};
  try {
    const p = await getJSON('https://www.tpex.org.tw/openapi/v1/tpex_mainboard_peratio_analysis');
    for (const r of p) { const c = (r.SecuritiesCompanyCode || '').trim(); if (c) pe[c] = { pe: num(r.PriceEarningRatio), yld: num(r.YieldRatio), pb: num(r.PriceBookRatio) }; }
  } catch (e) { pe = null; }
  return { date, q, pe };
}

// 歷史價（FinMind 免費版，一年多）：算 52 週高點、均線、回檔
async function history(code, from) {
  const d = await getJSON(`https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockPrice&data_id=${code}&start_date=${from}`, 2);
  return adjustSplits((d.data || []).map(r => ({ date: r.date, close: Number(r.close), high: Number(r.max) })).filter(r => r.close > 0));
}
// 分割／反分割還原：單日價格跳動超過 ±45%（台股漲跌幅 10%，ETF 也極少）視為分割，把之前的價格等比例調整
function adjustSplits(h) {
  for (let i = h.length - 1; i > 0; i--) {
    const r = h[i].close / h[i - 1].close;
    if (r < 0.55 || r > 1.8) { for (let j = 0; j < i; j++) { h[j].close *= r; h[j].high *= r; } }
  }
  return h;
}
const splitJump = (h, close) => { const last = h[h.length - 1]; if (!last) return 1; const r = close / last.close; return r < 0.55 || r > 1.8 ? r : 1; };
const ma = (a, n) => a.length >= n ? a.slice(-n).reduce((s, x) => s + x.close, 0) / n : null;

export default async function handler(req, res) {
  if (!authed(req)) return res.status(401).json({ error: 'unauthorized' });
  const force = req.query && req.query.force === '1';
  const today = twToday();
  const log = [];
  try {
    const st = await sbw('state');
    if (!force && st.last_ok === today) { const p = await pushPending(); return res.status(200).json({ skipped: 'already done', push: p }); }

    const [a, b] = await Promise.allSettled([twse(), tpex()]);
    if (a.status !== 'fulfilled') throw new Error('上市行情抓取失敗：' + a.reason);
    const T = a.value, O = b.status === 'fulfilled' ? b.value : null;
    if (!O) log.push('上櫃行情抓取失敗：' + b.reason);
    // 資料驗證：日期必須是今天，且筆數合理
    if (T.date !== today) {
      await sbw('run', { job: 'scan', ok: false, data_date: T.date, note: `行情尚未更新（證交所最新 ${T.date}，今天 ${today}），不產生訊號` });
      return res.status(200).json({ stale: true, twse_date: T.date });
    }
    if (Object.keys(T.q).length < 900) throw new Error('上市資料筆數過少：' + Object.keys(T.q).length);
    const Q = { ...(O && O.date === today ? O.q : {}), ...T.q };
    if (O && O.date !== today) log.push(`上櫃資料日期 ${O.date} 非今日，上櫃部分略過`);

    const holds = st.holdings || [];
    const codes = [...new Set([...holds.map(h => h.code), ...(st.watch || [])])];
    const from = new Date(Date.now() - 400 * 864e5).toISOString().slice(0, 10);
    const market = [];
    const hist = {};
    for (const code of [...codes, 'TAIEX']) {
      let h = [];
      try { h = await history(code, from); } catch (e) { log.push(`${code} 歷史價失敗`); }
      const q = code === 'TAIEX' ? null : Q[code];
      if (q && isFinite(q.close) && (!h.length || h[h.length - 1].date < today)) { const r = splitJump(h, q.close); if (r !== 1) for (const x of h) { x.close *= r; x.high *= r; } h.push({ date: today, close: q.close, high: q.close }); }
      hist[code] = h;
      const last = h[h.length - 1];
      if (!last) continue;
      const prev = h[h.length - 2];
      const hi = Math.max(...h.filter(x => x.date >= new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10)).map(x => x.close));
      const close = q && isFinite(q.close) ? q.close : last.close;
      const chg = q && isFinite(q.chg) ? q.chg : prev ? +(close - prev.close).toFixed(2) : null;
      market.push({ code, name: code === 'TAIEX' ? '加權指數' : (q ? q.name : code), close, chg, pct: chg != null && close - chg ? +(chg / (close - chg) * 100).toFixed(2) : null,
        date: code === 'TAIEX' ? last.date : (q ? today : last.date), high52: hi, ma20: ma(h, 20), ma60: ma(h, 60), ma240: ma(h, 240), dd: +((close / hi - 1) * 100).toFixed(2),
        extra: { src: q ? (q.mkt === 'tse' ? '證交所' : '櫃買中心') + ' ' + today : 'FinMind ' + last.date } });
    }
    const M = Object.fromEntries(market.map(m => [m.code, m]));
    const missing = holds.filter(h => !M[h.code] || M[h.code].date !== today).map(h => h.code);
    if (missing.length) log.push('今日缺價：' + missing.join('、'));

    // 持股訊號（只有規則，不是 AI 建議）
    const sig = [];
    const S = (code, kind, level, text) => sig.push({ date: today, code, kind, level, text });
    const total = holds.reduce((s, h) => s + h.shares * (M[h.code]?.close || 0), 0);
    for (const h of holds) {
      const m = M[h.code]; if (!m || m.date !== today) continue;
      const w = total ? h.shares * m.close / total * 100 : 0;
      if (m.pct != null && m.pct <= -5) S(h.code, 'day_drop', 'alert', `${h.name} 今天跌 ${m.pct}%（收 ${m.close}）。先不要恐慌賣出，AI 會在今晚分析是否影響長期持有。`);
      if (m.dd <= -20) S(h.code, 'dd20', 'alert', `${h.name} 從一年高點 ${m.high52} 回檔 ${m.dd}%。定期定額照扣；AI 會評估是否加碼。`);
      else if (m.dd <= -10) S(h.code, 'dd10', 'warn', `${h.name} 從一年高點回檔 ${m.dd}%。`);
      if (h.code === '006208' && w > 65) S(h.code, 'over65', 'warn', `富邦台50 佔持股 ${w.toFixed(0)}%，超過 65%，集中度偏高。`);
      else if (w > 70) S(h.code, 'over70', 'warn', `${h.name} 佔持股 ${w.toFixed(0)}%，過度集中。`);
    }
    const tx = M.TAIEX;
    if (tx && tx.dd <= -15) S('TAIEX', 'mkt15', 'alert', `加權指數從一年高點回檔 ${tx.dd}%，市場進入修正。`);
    // 等待進場名單：到達 AI 給的觸發價
    for (const wv of st.waits || []) {
      const m = M[wv.code]; const t = Number(wv.payload && wv.payload.trigger_price);
      if (m && m.date === today && t && m.close <= t) S(wv.code, 'entry', 'alert', `${wv.payload.name || wv.code} 收 ${m.close}，已到 AI 設定的進場價 ${t}。今晚 AI 會重新確認再給買進建議。`);
    }
    // 扣款日前一天提醒（每月 30 號；2 月用月底）
    const t = new Date(today + 'T00:00:00Z'); const dim = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
    const dca = Math.min(30, dim); const gap = dca - t.getUTCDate(); const wd = t.getUTCDay();
    if (gap === 1 || (wd === 5 && gap >= 1 && gap <= 3)) S(null, 'dca' + dca, 'warn', `${t.getUTCMonth() + 1}/${dca} 定期定額扣款 $${holds.reduce((s, h) => s + h.monthly, 0).toLocaleString()}，請確認帳戶餘額。`);

    // 全市場規則篩選（候選，不是建議）：流動性、估值、殖利率、淨值比
    const cands = [];
    for (const src of [[T.q, T.pe], [O && O.date === today ? O.q : {}, O && O.pe]]) {
      const [q, pe] = src; if (!pe) continue;
      for (const [code, x] of Object.entries(q)) {
        const v = pe[code]; if (!v || !/^\d{4}$/.test(code)) continue;
        if (!(x.close > 10) || !(x.value >= 5e7)) continue;
        if (!(v.pe > 0 && v.pe <= 15 && v.yld >= 4 && v.pb > 0 && v.pb <= 2)) continue;
        const score = +(v.yld * 1.5 + (15 - v.pe) * 0.6 + (2 - v.pb) * 2).toFixed(2);
        cands.push({ code, name: x.name, score, metrics: { close: x.close, pe: v.pe, yld: v.yld, pb: v.pb, value_e: Math.round(x.value / 1e6), mkt: x.mkt } });
      }
    }
    cands.sort((p, q) => q.score - p.score);

    // 推薦績效：7/30/90/180/365 日，含現金股利、交易成本、最大回撤，對照 0050（含息）
    const perf = [];
    try {
      const todo = (st.perf_todo || []).slice(0, 8);
      const H = [7, 30, 90, 180, 365];
      const divs = async code => { try { const d = await getJSON(`https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockDividendResult&data_id=${code}&start_date=2025-01-01`, 2); return (d.data || []).map(x => ({ date: x.date, cash: Number(x.stock_and_cache_dividend || x.cash_dividend || 0) })); } catch { return []; } };
      const tr = (h, dv, from, to, p0) => { const seg = h.filter(x => x.date >= from && x.date <= to); if (!seg.length) return null; const end = seg[seg.length - 1]; const d = dv.filter(x => x.date > from && x.date <= to).reduce((s, x) => s + x.cash, 0); let pk = p0, mdd = 0; for (const x of seg) { pk = Math.max(pk, x.close); mdd = Math.min(mdd, x.close / pk - 1); } return { end, d, mdd }; };
      let bh = null, bd = null;
      for (const a of todo) {
        const from = new Date(new Date(a.created).getTime() + 8 * 3600e3).toISOString().slice(0, 10);
        const h = hist[a.code] && hist[a.code][0]?.date <= from ? hist[a.code] : await history(a.code, from);
        const dv = await divs(a.code);
        if (!bh) { bh = await history('0050', '2025-01-01'); bd = await divs('0050'); }
        const b0 = bh.find(x => x.date >= from);
        for (const n of H) {
          if (a.done.includes(n)) continue;
          const to = new Date(new Date(from).getTime() + n * 864e5).toISOString().slice(0, 10);
          if (to > today) continue;
          const r = tr(h, dv, from, to, Number(a.price_at)); if (!r) continue;
          const sell = ['sell', 'trim'].includes(a.cat);
          const cost = 0.001425 * 2 + 0.001; // 買賣手續費＋ETF 證交稅（個股 0.3% 時略低估）
          let ret = (r.end.close + r.d) / Number(a.price_at) - 1 - cost; if (sell) ret = -ret; // 賣出建議：之後下跌＝建議正確
          const b1 = bh.filter(x => x.date <= to).pop(); const bdv = bd.filter(x => x.date > from && x.date <= to).reduce((s, x) => s + x.cash, 0);
          perf.push({ advice_id: a.id, horizon: n, date: to, price: r.end.close, div: r.d, ret: +(ret * 100).toFixed(2), bench_ret: b0 && b1 ? +(((b1.close + bdv) / b0.close - 1) * 100).toFixed(2) : null, mdd: +(r.mdd * 100).toFixed(2) });
        }
      }
      if (perf.length) await sbw('perf', perf);
    } catch (e) { log.push('績效計算失敗：' + String(e.message || e).slice(0, 80)); }

    await sbw('market', market);
    const r = await sbw('signals', sig);
    if (cands.length) await sbw('candidates', { date: today, items: cands.slice(0, 20) });
    await sbw('run', { job: 'scan', ok: true, data_date: today, note: [`上市 ${Object.keys(T.q).length} 檔（估值 ${T.pe ? Object.keys(T.pe).length : '失敗'}）${O ? `、上櫃 ${Object.keys(O.q).length} 筆（估值 ${O.pe ? Object.keys(O.pe).length : '失敗'}）` : ''}`, `訊號 ${sig.length}（新 ${r.new}）`, `候選 ${cands.length}`, ...log].join('；') });
    const p = await pushPending();
    res.status(200).json({ ok: true, date: today, signals: sig.length, candidates: cands.length, log, push: p });
  } catch (e) {
    try { await sbw('run', { job: 'scan', ok: false, data_date: null, note: '掃描失敗：' + String(e.message || e).slice(0, 300) }); } catch {}
    res.status(500).json({ error: String(e.message || e), log });
  }
}
