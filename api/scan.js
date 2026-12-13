// 每個交易日收盤後由資料庫排程（pg_cron）呼叫：抓行情 → 驗證 → 算持股訊號 → 全市場規則篩選 → 寫回 Supabase → 推播。
// 同一天已成功就不重跑；行情還沒更新就記錄失敗，等下一次重試。不產生任何 AI 建議（那是 Claude 排程的工作）。
import { sbw, sba, sbd, authed } from './_sb.js';
import { auditOne } from './audit.js';
import { pushPending } from './_push.js';
import { fetchDay, saveDay } from './px.js';
import { screen } from './_screen.js';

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
  return adjustSplits((d.data || []).map(r => ({ date: r.date, close: Number(r.close), high: Number(r.max), low: Number(r.min), open: Number(r.open), vol: Number(r.Trading_Volume) })).filter(r => r.close > 0));
}
// 分割／反分割還原：單日價格跳動超過 ±45%（台股漲跌幅 10%，ETF 也極少）視為分割，把之前的價格等比例調整
function adjustSplits(h) {
  for (let i = h.length - 1; i > 0; i--) {
    const r = h[i].close / h[i - 1].close;
    if (r < 0.55 || r > 1.8) { for (let j = 0; j < i; j++) { h[j].close *= r; h[j].high *= r; h[j].low *= r; h[j].open *= r; } }
  }
  return h;
}
const splitJump = (h, close) => { const last = h[h.length - 1]; if (!last) return 1; const r = close / last.close; return r < 0.55 || r > 1.8 ? r : 1; };
const ma = (a, n) => a.length >= n ? a.slice(-n).reduce((s, x) => s + x.close, 0) / n : null;

// 月營收（證交所／櫃買中心 OpenAPI，含產業別）
async function revenue() {
  const map = {}; let ym = null;
  for (const u of ['https://openapi.twse.com.tw/v1/opendata/t187ap05_L', 'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap05_O']) {
    try {
      const d = await getJSON(u, 2);
      for (const r of d) {
        const c = String(r['公司代號'] || '').trim(); if (!c) continue;
        const y = String(r['資料年月'] || ''); if (y) { const iso = `${Number(y.slice(0, -2)) + 1911}-${y.slice(-2)}`; if (!ym || iso > ym) ym = iso; }
        map[c] = { ind: r['產業別'] || '', yoy: num(r['營業收入-去年同月增減(%)']), mom: num(r['營業收入-上月比較增減(%)']), cum: num(r['累計營業收入-前期比較增減(%)']), ym: y };
      }
    } catch (e) { console.log('revenue', u, String(e)); }
  }
  return Object.keys(map).length > 500 ? { ym, map } : null;
}

const MODEL = { swing: '短期波段', turn: '產業轉折', growth_m: '中期成長', value: '價值低估', growth: '營收獲利成長', quality: '優質合理價', recovery: '景氣復甦', pullback: '優質回檔', etf: '長期配置 ETF' };
// 六種模型（第六種「優質回檔」要歷史價，在 handler 裡補）。排除：低價股、成交額過低（流動性）、虧損或無本益比、營收大幅衰退
function models(T, O, rev, log) {
  const out = { value: [], growth: [], quality: [], recovery: [], etf: [] };
  const R = rev ? rev.map : {};
  // 同產業本益比中位數（上市＋上櫃、只算 0～100 倍的獲利公司），估值時跟同業比較用
  const indL = {};
  for (const pe of [T.pe, O && O.pe]) if (pe) for (const [c, v] of Object.entries(pe)) { const r = R[c]; if (r && r.ind && v && v.pe > 0 && v.pe < 100) (indL[r.ind] = indL[r.ind] || []).push(v.pe); }
  const indPE = {}; for (const [k, a] of Object.entries(indL)) { a.sort((x, y) => x - y); indPE[k] = { med: +a[Math.floor(a.length / 2)].toFixed(1), n: a.length }; }
  for (const [q, pe] of [[T.q, T.pe], [O ? O.q : {}, O && O.pe]]) {
    for (const [code, x] of Object.entries(q)) {
      if (/^00\d{2,4}[A-Z]?$/.test(code)) {
        if (!(x.value >= 1e8) || !(x.close > 0) || /正2|反1|反向|槓桿|2X|兩倍/i.test(x.name) || /[LR]$/.test(code)) continue;
        const cls = /B$/.test(code) ? '債券' : /S&P|標普|NASDAQ|那斯達克|美國|費城|道瓊|全球/i.test(x.name) ? '美股／全球' : /高息|高股息|優息|股利|收益/.test(x.name) ? '高股息' : /台灣50|臺灣50|台50|中型100|MSCI|市值|領袖|加權/.test(x.name) ? '台股市值型' : null;
        if (cls) out.etf.push({ model: 'etf', code, name: x.name, score: +Math.log10(x.value).toFixed(2), metrics: { close: x.close, value_e: Math.round(x.value / 1e6), cls, mkt: x.mkt } });
        continue;
      }
      if (!/^\d{4}$/.test(code) || !pe) continue;
      const v = pe[code]; const r = R[code];
      if (!v || !(x.close > 10) || !(x.value >= 5e7)) continue;
      const fin = (r && /金融|保險/.test(r.ind)) || /^28/.test(code);
      const bad = r && isFinite(r.cum) && r.cum <= -20; // 營收累計衰退兩成以上，視為基本面轉差
      const roe = v.pe > 0 && v.pb > 0 ? +(v.pb / v.pe * 100).toFixed(1) : null; // 估算值（淨值比 ÷ 本益比），不是財報 ROE
      // 異常值只標記、不刪除；要經 /api/audit 查核
      const flags = [];
      if (v.yld > 15) flags.push(`殖利率 ${v.yld}% 異常偏高`);
      if (r && r.yoy > 100) flags.push(`月營收年增 ${r.yoy.toFixed(0)}%，可能低基期`);
      if (r && r.cum > 100) flags.push(`累計營收年增 ${r.cum.toFixed(0)}%`);
      if (v.pe > 0 && v.pe < 5) flags.push(`本益比 ${v.pe} 極低，可能是景氣高峰或一次性獲利`);
      const m = { close: x.close, pe: v.pe, yld: v.yld, pb: v.pb, roe_est: roe, flags, value_e: Math.round(x.value / 1e6), mkt: x.mkt, ind: r ? r.ind : null, yoy: r && isFinite(r.yoy) ? +r.yoy.toFixed(1) : null, cum: r && isFinite(r.cum) ? +r.cum.toFixed(1) : null, ind_pe: r && indPE[r.ind] ? indPE[r.ind].med : null, ind_n: r && indPE[r.ind] ? indPE[r.ind].n : null };
      if (!bad) {
        if (fin ? (v.pb > 0 && v.pb <= 1.2 && v.yld >= 4) : (v.pe > 0 && v.pe <= 15 && v.yld >= 4 && v.pb > 0 && v.pb <= 2))
          out.value.push({ model: 'value', code, name: x.name, score: +(Math.min(v.yld, 10) * 1.5 + (fin ? (1.2 - v.pb) * 8 : (15 - v.pe) * 0.6 + (2 - v.pb) * 2)).toFixed(2), metrics: { ...m, basis: fin ? '金融股用淨值比' : '本益比＋淨值比＋殖利率' } });
        if (!fin && roe >= 15 && v.pe <= 25 && v.yld >= 2 && x.value >= 1e8)
          out.quality.push({ model: 'quality', code, name: x.name, score: +(roe + Math.min(v.yld, 10) - v.pe / 5).toFixed(2), metrics: m });
      }
      if (r && v.pe > 0 && v.pe <= 35 && r.yoy >= 20 && r.cum >= 15 && r.yoy < 500)
        out.growth.push({ model: 'growth', code, name: x.name, score: +(Math.min(r.cum, 100) + Math.min(r.yoy, 100) / 2 - v.pe / 2).toFixed(2), metrics: m });
      if (r && v.pe > 0 && r.yoy >= 15 && r.cum <= 5 && r.cum > -30 && r.mom > 0)
        out.recovery.push({ model: 'recovery', code, name: x.name, score: +(Math.min(r.yoy, 100) - r.cum).toFixed(2), metrics: m });
    }
  }
  // 2026-12-04 使用者要看全部：每個模型列出所有通過條件的股票（依分數排序，安全上限 80 檔）
  const top = { value: 80, growth: 80, quality: 80, recovery: 80 };
  const res = [];
  for (const k of Object.keys(top)) res.push(...out[k].sort((a, b) => b.score - a.score).slice(0, top[k]));
  const byCls = {}; for (const e of out.etf.sort((a, b) => b.score - a.score)) { const c = e.metrics.cls; byCls[c] = (byCls[c] || 0) + 1; if (byCls[c] <= 10) res.push(e); }
  return res;
}

export default async function handler(req, res) {
  const t0 = Date.now();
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
    // 試跑：用最新一個交易日的資料做全市場篩選，只回傳統計，不寫入任何東西（檢查用）
    if (req.query.dry === '1') {
      const rv = await revenue(); const tt = await sbd('tech', { d: T.date }); const O2 = O && O.date === T.date ? O : null;
      const SC = screen({ T, O: O2, rev: rv, TM: tt.m || {}, today: T.date });
      const byM = SC.cands.reduce((a, c) => (a[c.model] = (a[c.model] || 0) + 1, a), {});
      return res.status(200).json({ date: T.date, otc: !!O2, days: tt.days, U: SC.U, passed: SC.items.length, byM, grades: SC.items.reduce((a, i) => (a[i.grade] = (a[i.grade] || 0) + 1, a), {}), top: SC.items.sort((a, b) => b.prio - a.prio).slice(0, 10).map(i => i.grade + ' ' + i.prio + ' ' + i.code + ' ' + i.name + ' ' + i.reason), ind: SC.industries.slice(0, 6) });
    }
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
      // 訊號用白話寫：發生什麼事 → 跟你的關係 → 現在要做什麼 → 為什麼
      const loss = m.chg != null ? Math.round(-m.chg * h.shares) : null;
      if (m.pct != null && m.pct <= -5) S(h.code, 'day_drop', 'alert', `${h.name} 今天跌 ${Math.abs(m.pct)}%（收 ${m.close}）。這檔占你持股 ${w.toFixed(0)}%${loss ? `，今天帳面少了約 $${loss.toLocaleString()}` : ''}。現在不用賣：單日大跌在長期投資很常見，先確認原因再決定；今晚 AI 會查是公司出問題還是整體市場下跌。`);
      if (m.dd <= -20) S(h.code, 'dd20', 'alert', `${h.name} 比一年內最高價 ${m.high52} 跌了 ${Math.abs(m.dd)}%（這叫「回撤」）。你每月扣 $${(h.monthly || 0).toLocaleString()}，現在同樣的錢能買到更多股數。不用停扣；今晚 AI 會評估要不要多買。`);
      else if (m.dd <= -10) S(h.code, 'dd10', 'warn', `${h.name} 比一年內最高價跌了 ${Math.abs(m.dd)}%。對你的影響：帳面獲利變少，但定期定額會買到比較便宜的價格。不用做任何事。`);
      if (h.code === '006208' && w > 65) S(h.code, 'over65', 'warn', `富邦台50 占你持股 ${w.toFixed(0)}%，超過 65%。台股大跌時，你的資產會跟著跌得比較多。不用賣；之後多的錢先放其他 ETF，讓比例慢慢降下來（這叫「資產再平衡」）。`);
      else if (w > 70) S(h.code, 'over70', 'warn', `${h.name} 占你持股 ${w.toFixed(0)}%，太集中在一檔。這檔下跌時，你整體資產會受很大影響。先不用賣，新的錢優先放其他標的。`);
    }
    const tx = M.TAIEX;
    if (tx && tx.dd <= -15) S('TAIEX', 'mkt15', 'alert', `台股大盤比一年內高點跌了 ${Math.abs(tx.dd)}%，市場在「修正」（下跌超過一成）。你的 006208、00919 會跟著受影響。不用做任何事：定期定額照扣，下跌時反而買到比較多股數；不要因為害怕而停扣或賣出。`);
    // 等待進場名單：到達 AI 給的觸發價
    // 到價不等於買進：先馬上重新查核財報，基本面變差就明講不買；沒變差也要等 AI 重新確認投資前提
    for (const wv of st.waits || []) {
      const m = M[wv.code]; const t = Number(wv.payload && wv.payload.trigger_price);
      if (!(m && m.date === today && t && m.close <= t)) continue;
      const nm = wv.name || wv.payload.name || wv.code; let chk = null;
      try { const v = (T.pe[wv.code] || (O && O.pe && O.pe[wv.code])) || {}; chk = await auditOne({ code: wv.code, name: nm, metrics: { close: m.close, pe: v.pe, yld: v.yld, pb: v.pb } }); await sba('audit', [chk]); } catch (e) { log.push('到價複查失敗 ' + wv.code + '：' + String(e.message || e).slice(0, 60)); }
      if (chk && chk.severe) S(wv.code, 'entry', 'alert', `${nm} 跌到 ${m.close}，到了先前設定的等待價 ${t}，但重新查財報發現問題：${chk.flags.filter(f => f.sev).map(f => f.t).join('；').slice(0, 120)}。先不要買：股價下跌可能是因為公司變差，不是變便宜。`);
      else S(wv.code, 'entry', 'warn', `${nm} 跌到 ${m.close}，到了先前設定的等待價 ${t}。財報初步複查${chk ? '沒有發現新的嚴重問題' : '暫時失敗'}。現在先不要下單：今晚 AI 會重新確認買進理由還成立，才會給你價格、股數和金額。`);
    }
    // 建議重新驗證：價格比建議當時變動 8% 以上、或持股剛異動
    for (const a of st.active || []) {
      const m = M[a.code]; if (!m || m.date !== today || !a.price_at) continue;
      const ch = (m.close / Number(a.price_at) - 1) * 100;
      if (Math.abs(ch) >= 8) S(a.code, 'recheck', 'warn', `${m.name} 收 ${m.close}，比 AI 上次建議時（${a.price_at}）${ch > 0 ? '漲' : '跌'}了 ${Math.abs(ch).toFixed(1)}%，原本的建議可能不適用了。不用動作，今晚 AI 會用新價格重新判斷。`);
    }
    // 跌破買進區間：原本的分批計畫先失效，今晚 AI 重新研究（重大風險，一定推播）
    for (const a of st.active || []) {
      if (!['buy', 'add'].includes(a.cat)) continue;
      // 與網站 recheck() 同一規則：recheck_below → 短中期停損價 → 依時間分批：研究價 −3% → 買進區間下緣 −3%
      const m = M[a.code]; if (!(m && m.date === today)) continue;
      const lo = Number(a.price_lo), ref = Number(a.price_at) || lo, rb = Number(a.recheck_below), stop = Number(a.stop);
      const timed = Array.isArray(a.batches) && a.batches.some(b => b && b.when);
      const swing = a.strategy && a.strategy !== 'long';
      const line = rb ? rb : swing && stop ? stop : timed && ref ? +(ref * 0.97).toFixed(2) : lo ? +(lo * 0.97).toFixed(2) : null;
      if (line && m.close < line) S(a.code, 'below_range', 'alert', `${a.name || m.name} 收 ${m.close}，低於研究時設定的重新評估線 ${line}（研究時價格 ${ref}）。原本的建議先失效，不要照原計畫買。今晚 AI 會重新評估，給新的建議或取消。`);
    }
    for (const c of st.holding_changed || []) S(c, 'recheck_hold', 'info', `${c} 你的持股剛有變動，今晚 AI 會用新的股數重新計算比例和建議。`);
    // 扣款日前一天提醒（每月 30 號；2 月用月底）
    const t = new Date(today + 'T00:00:00Z'); const dim = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
    const day = Number((holds.find(h => h.monthly > 0) || {}).dca_day) || 30; const dca = Math.min(day, dim); const gap = dca - t.getUTCDate(); const wd = t.getUTCDay();
    if (gap === 1 || (wd === 5 && gap >= 1 && gap <= 3)) S(null, 'dca' + dca, 'warn', `${t.getUTCMonth() + 1}/${dca} 定期定額扣款 $${holds.reduce((s, h) => s + h.monthly, 0).toLocaleString()}，請確認扣款帳戶有足夠的錢，餘額不足會扣款失敗、這個月就少買一次。`);

    // 全市場六種規則模型（只產生候選名單，不是建議；AI 要再深入研究）
    const rev = await revenue();
    if (!rev) log.push('月營收抓取失敗，成長／復甦模型略過');
    // 全市場日線存檔＋全市場技術指標（資料庫計算，不再一檔一檔查外部服務）
    let TM = {}, days = 0;
    try { const x = await fetchDay(today); if (x.ok) await saveDay(x); const tt = await sbd('tech', { d: today }); TM = tt.m || {}; days = tt.days || 0; }
    catch (e) { log.push('全市場日線／技術指標失敗：' + String(e.message || e).slice(0, 80)); }
    // 處置股、注意股（證交所＋櫃買中心公告）
    const punish = {}, notice = {};
    for (const [u, box] of [['https://openapi.twse.com.tw/v1/announcement/punish', punish], ['https://openapi.twse.com.tw/v1/announcement/notetrans', notice], ['https://www.tpex.org.tw/openapi/v1/tpex_disposal_information', punish], ['https://www.tpex.org.tw/openapi/v1/tpex_trading_warning_information', notice]]) {
      try { const d = await getJSON(u, 1); for (const x of d || []) { const c = String(x.Code || x.SecuritiesCompanyCode || x['證券代號'] || '').trim(); if (/^\d{4}$/.test(c)) box[c] = 1; } } catch (e) { log.push('處置／注意名單部分失敗'); }
    }
    // 重新納入：今天有重要重大訊息的公司（就算之前排除過）
    const triggers = [];
    try {
      const KW = /營收|獲利|盈餘|財測|財務預測|法說|合併|收購|併購|處分|增資|減資|股利|配息|訂單|擴產|停工|停產|裁罰|重編|更正|董事會決議|策略聯盟|得標|簽約/;
      for (const u of ['https://openapi.twse.com.tw/v1/opendata/t187ap04_L', 'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap04_O']) {
        try { const d = await getJSON(u, 1); for (const x of d || []) { const c = String(x['公司代號'] || x.SecuritiesCompanyCode || '').trim(); const t = String(x['主旨 '] || x['主旨'] || x.Subject || '').trim(); if (/^\d{4}$/.test(c) && KW.test(t)) triggers.push({ code: c, trig: '重大訊息：' + t.slice(0, 60) }); } } catch {}
      }
    } catch {}
    // 接近先前設定的進場價（等待名單的觸發價、有效買進建議的區間上緣）
    const waits = {}; for (const wv of st.waits || []) { const t = Number(wv.payload && wv.payload.trigger_price); if (t) waits[wv.code] = t; }
    for (const a of st.active || []) if (['buy', 'add'].includes(a.cat) && Number(a.price_hi) && !waits[a.code]) waits[a.code] = Number(a.price_hi);
    const trig = Object.fromEntries(triggers.map(x => [x.code, x.trig]));
    let SC;
    try { SC = screen({ T, O: O && O.date === today ? O : null, rev, TM, punish, notice, today, waits, trig }); }
    catch (e) { log.push('全市場篩選失敗，改用舊版規則：' + String(e.message || e).slice(0, 80)); SC = { cands: models(T, O && O.date === today ? O : null, rev, log), items: [], U: {}, riskyList: [], industries: [] }; }
    const cands = SC.cands;
    let qc = null; try { qc = await sbd('queue', { items: SC.items, triggers }); } catch (e) { log.push('待研究名單更新失敗：' + String(e.message || e).slice(0, 80)); }
    try {
      const byM = cands.reduce((a, c) => (a[c.model] = (a[c.model] || 0) + 1, a), {});
      await sbd('coverage', { d: today, scan_at: new Date().toISOString(), hist_days: days, universe: SC.U, passed: SC.items.length, by_model: byM, grades: SC.items.reduce((a, i) => (a[i.grade] = (a[i.grade] || 0) + 1, a), {}), triggers: triggers.length,
        industries: SC.industries.slice(0, 60), risky: SC.riskyList.slice(0, 400), queue: qc, src: { tse: true, otc: !!(O && O.date === today), rev: rev ? rev.ym : null } });
    } catch (e) { log.push('覆蓋統計寫入失敗：' + String(e.message || e).slice(0, 80)); }
    const nC = new Set(cands.map(c => c.code)).size;

    // 短中期建議的結果追蹤（每一筆正式建議都算，含未成交與停損；不只算你有買的）
    // 規則：建議隔天起，最低價碰到第一批買價才算成交（開盤更低就用開盤價）；同一天同時碰到停損和停利，保守算停損；到 review_by 用收盤價出場
    try {
      const outs = []; const cost = c => 0.001425 * 2 + (/^00/.test(c) ? 0.001 : 0.003);
      let tx2 = null;
      for (const a of (st.swing_out || []).slice(0, 10)) {
        if (Date.now() - t0 > 50000) break;
        const P = a.plan || {}; const e = Number(P.rows && P.rows[0] && P.rows[0].px), stop = Number(P.stop); const T = (P.targets || []).map(t => ({ px: Number(t.px), pct: Number(t.pct) || 100 }));
        if (!e || !stop || !T.length) continue;
        const d0 = new Date(new Date(a.created).getTime() + 8 * 3600e3 + 864e5).toISOString().slice(0, 10);
        const h = (await history(a.code, d0).catch(() => [])).filter(x => x.date >= d0); if (!tx2) tx2 = await history('TAIEX', '2026-01-01').catch(() => []);
        const end = a.review_by || a.valid_until || today; const o = { advice_id: a.id, strategy: a.strategy, status: '未成交' };
        let fill = null, left = 100, got = 0, low = Infinity;
        for (const x of h) {
          if (!fill) { if (x.date > (a.valid_until || end)) break; if (x.low <= e) { fill = { date: x.date, px: Math.min(e, x.open || e) }; o.status = '持有中'; } else continue; }
          low = Math.min(low, x.low);
          if (x.low <= stop) { const px = Math.min(stop, x.open || stop); got += left / 100 * px; left = 0; o.stop_hit = true; o.status = o.t1_hit ? '部分停利後停損' : '停損'; o.exit_date = x.date; o.exit_px = px; break; }
          T.forEach((t, i) => { if (left > 0 && !o['t' + (i + 1) + '_hit'] && x.high >= t.px) { const q = i === T.length - 1 ? left : Math.min(left, t.pct); got += q / 100 * t.px; left -= q; o['t' + (i + 1) + '_hit'] = true; } });
          if (left <= 0) { o.status = '停利'; o.exit_date = x.date; o.exit_px = T[T.length - 1].px; break; }
          if (x.date >= end) { got += left / 100 * x.close; left = 0; o.status = o.t1_hit ? '部分停利後到期' : '到期出場'; o.exit_date = x.date; o.exit_px = x.close; break; }
        }
        if (!fill && end < today) o.status = '未成交';
        if (fill) {
          o.entry_date = fill.date; o.entry_px = fill.px; const last = h[h.length - 1]; const mark = left > 0 ? got + left / 100 * last.close : got;
          o.ret_net = +((mark / fill.px - 1 - cost(a.code)) * 100).toFixed(2); o.mdd = +((low / fill.px - 1) * 100).toFixed(2);
          o.days = Math.round((new Date(o.exit_date || last.date) - new Date(fill.date)) / 864e5);
          const b0 = tx2.find(x => x.date >= fill.date), b1 = tx2.filter(x => x.date <= (o.exit_date || last.date)).pop(); if (b0 && b1) o.bench_ret = +((b1.close / b0.close - 1) * 100).toFixed(2);
          if (left > 0) o.note = '尚未出場，報酬用最新收盤價試算（帳面）';
        }
        outs.push(o);
      }
      if (outs.length) await sbd('outcome', outs);
    } catch (e) { log.push('短中期績效計算失敗：' + String(e.message || e).slice(0, 80)); }

    // 推薦績效：7/30/90/180/365 日，含現金股利、交易成本、最大回撤，對照 0050（含息）
    const perf = [];
    try {
      const todo = (st.perf_todo || []).slice(0, 8);
      const H = [7, 30, 90, 180, 365];
      const divs = async code => { try { const d = await getJSON(`https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockDividendResult&data_id=${code}&start_date=2025-01-01`, 2); return (d.data || []).map(x => ({ date: x.date, cash: Number(x.stock_and_cache_dividend || x.cash_dividend || 0) })); } catch { return []; } };
      const tr = (h, dv, from, to, p0) => { const seg = h.filter(x => x.date >= from && x.date <= to); if (!seg.length) return null; const end = seg[seg.length - 1]; const d = dv.filter(x => x.date > from && x.date <= to).reduce((s, x) => s + x.cash, 0); let pk = p0, mdd = 0, lo = Infinity, hi = -Infinity; for (const x of seg) { pk = Math.max(pk, x.close); mdd = Math.min(mdd, x.close / pk - 1); lo = Math.min(lo, x.close); hi = Math.max(hi, x.close); } return { end, d, mdd, lo, hi }; };
      // 基準：台股→0050（含息）；美股 ETF→00646（S&P500）；債券 ETF→不比較
      const US = /^(00646|00662|00757|00830|00670L|00668|00924|00850)$/;
      const benchOf = code => /B$/.test(code) ? null : US.test(code) ? (code === '00646' ? '00662' : '00646') : (code === '0050' ? '006208' : '0050');
      const BH = {};
      const bench = async c => { if (!c) return null; if (!BH[c]) BH[c] = { h: await history(c, '2025-01-01'), d: await divs(c) }; return BH[c]; };
      const N = v => { const x = Number(v); return isFinite(x) && x > 0 ? x : null; };
      for (const a of todo) {
        const from = new Date(new Date(a.created).getTime() + 8 * 3600e3).toISOString().slice(0, 10);
        const h = hist[a.code] && hist[a.code][0]?.date <= from ? hist[a.code] : await history(a.code, from);
        const dv = await divs(a.code);
        const B = await bench(benchOf(a.code));
        const b0 = B && B.h.find(x => x.date >= from);
        const P = a.payload || {}; const lo = N(P.price_lo), hiP = N(P.price_hi), tgt = N(P.target_px), stp = N(P.stop_px), trg = N(P.trigger_price);
        for (const n of H) {
          if (a.done.includes(n)) continue;
          const to = new Date(new Date(from).getTime() + n * 864e5).toISOString().slice(0, 10);
          if (to > today) continue;
          const r = tr(h, dv, from, to, Number(a.price_at)); if (!r) continue;
          const sell = ['sell', 'trim', 'pause'].includes(a.cat);
          const cost = 0.001425 * 2 + (/^00/.test(a.code) ? 0.001 : 0.003); // 買賣手續費（未折扣）＋證交稅（ETF 0.1%、個股 0.3%）
          let ret = (r.end.close + r.d) / Number(a.price_at) - 1 - cost; if (sell) ret = -ret; // 賣出／暫停：之後下跌＝建議正確
          let bret = null;
          if (B && b0) { const b1 = B.h.filter(x => x.date <= to).pop(); const bdv = B.d.filter(x => x.date > from && x.date <= to).reduce((s, x) => s + x.cash, 0); bret = +(((b1.close + bdv) / b0.close - 1) * 100).toFixed(2); }
          let touched = null, target_hit = null, stop_hit = null, verdict;
          if (['buy', 'add', 'swap'].includes(a.cat)) {
            touched = hiP ? r.lo <= hiP : null; target_hit = tgt ? r.hi >= tgt : null; stop_hit = stp ? r.lo <= stp : null;
            verdict = touched === false ? '未到買價' : stop_hit ? '觸及停損' : target_hit ? '達到目標價' : bret == null ? (ret > 0 ? '目前獲利' : '目前虧損') : ret * 100 > bret ? '優於基準' : '落後基準';
          } else if (['sell', 'trim'].includes(a.cat)) {
            touched = lo ? r.hi >= lo : null; verdict = touched === false ? '未到賣價' : ret > 0 ? '賣對（之後下跌）' : '賣早了（之後上漲）';
          } else if (a.cat === 'wait') {
            touched = trg ? r.lo <= trg : null; verdict = touched ? '已到進場價' : touched === false ? '未到進場價' : '無觸發價';
          } else if (a.cat === 'pause') {
            verdict = ret > 0 ? '暫停正確（之後下跌）' : '暫停錯過漲幅';
          } else {
            verdict = bret == null ? (ret > 0 ? '持有獲利' : '持有虧損') : ret * 100 >= bret ? '持有優於基準' : '持有落後基準';
          }
          perf.push({ advice_id: a.id, horizon: n, date: to, price: r.end.close, div: r.d, ret: +(ret * 100).toFixed(2), bench_ret: bret, mdd: +(r.mdd * 100).toFixed(2), touched, target_hit, stop_hit, verdict });
        }
      }
      if (perf.length) await sbw('perf', perf);
    } catch (e) { log.push('績效計算失敗：' + String(e.message || e).slice(0, 80)); }

    await sbw('market', market);
    const r = await sbw('signals', sig);
    if (cands.length) await sbw('cand', { date: today, items: cands });
    // 每日資產快照：缺價的持股不用成本代替，直接記錄缺哪幾檔
    const priced = holds.filter(h => M[h.code] && M[h.code].date === today);
    await sbw('snapshot', { date: today, mv: Math.round(priced.reduce((s, h) => s + h.shares * M[h.code].close, 0)), cost: Math.round(holds.reduce((s, h) => s + Number(h.cost), 0)), cash: st.cash, missing: missing.join(',') || null });
    const cnt = (q, pe) => { const k = Object.keys(q); const st = k.filter(c => /^\d{4}$/.test(c)).length, etf = k.filter(c => /^00\d{2,4}[A-Z]?$/.test(c)).length; return `股票 ${st} 檔、ETF ${etf} 檔（估值 ${pe ? Object.keys(pe).filter(c => /^\d{4}$/.test(c)).length + ' 檔' : '失敗'}）`; };
    const byModel = Object.entries(cands.reduce((a, c) => (a[c.model] = (a[c.model] || 0) + 1, a), {})).map(([k, v]) => `${MODEL[k]} ${v}`).join('、');
    await sbw('run', { job: 'scan', ok: true, data_date: today, note: [`上市 ${cnt(T.q, T.pe)}`, O ? `上櫃 ${cnt(O.q, O.pe)}` : '上櫃 失敗', `訊號 ${sig.length}（新 ${r.new}）`, `候選 ${nC} 檔（${byModel || '無'}）`, rev ? `月營收 ${rev.ym}` : '', ...log].filter(Boolean).join('；') });
    const p = await pushPending();
    res.status(200).json({ ok: true, date: today, signals: sig.length, candidates: nC, log, push: p });
  } catch (e) {
    try { await sbw('run', { job: 'scan', ok: false, data_date: null, note: '掃描失敗：' + String(e.message || e).slice(0, 300) }); } catch {}
    res.status(500).json({ error: String(e.message || e), log });
  }
}
