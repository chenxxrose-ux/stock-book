// 盤中風險監控（交易日 09:00～13:30，每 20 分鐘）：短中期部位、有效的短中期建議，以及所有持股的智慧停利。
// 行情來源：證交所基本市況報導，拿不到時用 Yahoo Finance（延遲約 20 分鐘）；都會標示成交時間與延遲，不是即時停損單。
// 這裡只做規則檢查與通知（停損、停利、接近條件、到期、重大訊息）；深度判斷由當晚 AI 分析處理。
import { sbd, sbw, authed } from './_sb.js';
import { pushPending } from './_push.js';

const UA = { 'user-agent': 'Mozilla/5.0 (stock-book personal tracker)', referer: 'https://mis.twse.com.tw/stock/index.jsp' };
const N = v => { const x = Number(v); return isFinite(x) && v !== '' && v != null && v !== '-' ? x : null; };
const fmt = n => 'NT$' + Math.round(Math.abs(n)).toLocaleString('en-US');
const feeOf = (amt, sh, S) => { if (!(amt > 0)) return 0; const f = Math.floor(amt * 0.001425 * (N(S.fee_disc) || 1)); return Math.max(sh < 1000 ? (N(S.fee_min_odd) ?? 1) : (N(S.fee_min) ?? 20), f); };
const taxOf = (amt, code) => /B$/.test(code) ? 0 : /^00/.test(code) ? Math.floor(amt * 0.001) : Math.floor(amt * 0.003);
// 賣出淨損益：賣出金額 − 手續費 − 證交稅 − 這些股數的成本（成本含買進手續費）
export const netSell = (code, sh, px, avg, S) => { const amt = sh * px; return amt - feeOf(amt, sh, S) - taxOf(amt, code) - sh * avg; };

async function mis(codes, mkt) {
  const ex = codes.flatMap(c => mkt[c] ? [`${mkt[c]}_${c}.tw`] : [`tse_${c}.tw`, `otc_${c}.tw`]).join('|');
  const q = `/stock/api/getStockInfo.jsp?ex_ch=${encodeURIComponent(ex)}&json=1&delay=0&_=${Date.now()}`;
  // 證交所 MIS 的 https 憑證鏈不完整，Node 會驗證失敗；失敗時改用同一個官方網站的 http（只讀公開行情，不傳任何金鑰）
  const go = async base => { const h0 = await fetch(base + '/stock/index.jsp', { headers: UA, signal: AbortSignal.timeout(8000) }); const ck = (h0.headers.getSetCookie ? h0.headers.getSetCookie() : [h0.headers.get('set-cookie') || '']).map(c => c.split(';')[0]).filter(Boolean).join('; ');
    return fetch(base + q, { headers: { ...UA, ...(ck ? { cookie: ck } : {}) }, signal: AbortSignal.timeout(10000) }); };
  let r; try { r = await go('https://mis.twse.com.tw'); }
  catch (e) { r = await go('http://mis.twse.com.tw').catch(e2 => { throw new Error(`MIS 連線失敗（https: ${e.cause && e.cause.code || e.message}；http: ${e2.cause && e2.cause.code || e2.message}）`); }); }
  if (!r.ok) throw new Error('MIS HTTP ' + r.status);
  const txt = await r.text(); let d;
  try { d = JSON.parse(txt); } catch { throw new Error('MIS 回傳不是行情資料：' + txt.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)); }
  return (d.msgArray || []).map(m => { const bid = N(String(m.b || '').split('_')[0]), ask = N(String(m.a || '').split('_')[0]);
    const px = N(m.z) ?? (bid && ask ? (bid + ask) / 2 : bid ?? ask);
    return { code: m.c, name: m.n, px, qtime: m.tlong ? new Date(Number(m.tlong)).toISOString() : null, src: '證交所基本市況報導', extra: { last: N(m.z), bid, ask, prev: N(m.y), high: N(m.h), low: N(m.l), vol: N(m.v) } }; }).filter(q => q.px);
}

// 備援：Yahoo Finance 公開圖表資料（台股報價延遲約 20 分鐘）；證交所 MIS 對海外機房會先回瀏覽器驗證頁，不硬闖
async function yahoo(codes, mkt) {
  const out = [];
  await Promise.all(codes.map(async c => {
    for (const sfx of mkt[c] === 'otc' ? ['TWO', 'TW'] : ['TW', 'TWO']) {
      try { const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${c}.${sfx}?interval=1m&range=1d`, { headers: { 'user-agent': UA['user-agent'] }, signal: AbortSignal.timeout(8000) });
        if (!r.ok) continue; const m = (await r.json())?.chart?.result?.[0]?.meta; const px = N(m && m.regularMarketPrice); if (!px) continue;
        out.push({ code: c, name: null, px, qtime: m.regularMarketTime ? new Date(m.regularMarketTime * 1000).toISOString() : null, src: 'Yahoo Finance（延遲約 20 分鐘）', extra: { prev: N(m.chartPreviousClose), high: N(m.regularMarketDayHigh), low: N(m.regularMarketDayLow) } }); return; } catch {}
    }
  }));
  return out;
}
// 即時成交價：Yahoo 奇摩股市公開報價（exchangeDataDelayedBy=0），和券商 App 同步
async function twyahoo(codes, mkt) {
  const sy = codes.map(c => `${c}.${mkt[c] === 'otc' ? 'TWO' : 'TW'}`).join(',');
  const r = await fetch(`https://tw.stock.yahoo.com/_td-stock/api/resource/StockServices.stockList;fields=avgPrice;symbols=${sy}`, { headers: { 'user-agent': UA['user-agent'] }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('奇摩股市 HTTP ' + r.status);
  const d = await r.json();
  return (Array.isArray(d) ? d : []).map(e => ({ code: String(e.symbol || '').replace(/\.TWO?$/, ''), name: e.symbolName || null, px: N(e.price && e.price.raw), qtime: e.regularMarketTime || null, src: '即時成交價（Yahoo 奇摩股市）',
    extra: { prev: N(e.regularMarketPreviousClose && e.regularMarketPreviousClose.raw), chg: N(e.change && e.change.raw), vol: N(e.volume), live: true } })).filter(q => q.px > 0 && q.qtime && codes.includes(q.code));
}

// 先用即時成交價，再用證交所，最後用 Yahoo 延遲報價；回傳的每筆都標來源與成交時間
async function quotes(codes, mkt) {
  let Q = [], err = null; try { Q = await twyahoo(codes, mkt); } catch (e) { err = String(e.message || e).slice(0, 80); }
  let rest = codes.filter(c => !Q.find(q => q.code === c));
  if (rest.length) { try { Q = Q.concat(await mis(rest, mkt)); err = null; } catch (e) { err = String(e.message || e).slice(0, 80); } }
  const miss = codes.filter(c => !Q.find(q => q.code === c));
  if (miss.length) { const y = await yahoo(miss, mkt); Q = Q.concat(y); if (y.length) err = null; else if (!err) err = '查不到行情'; }
  return { Q, err };
}

async function material(codes) {
  const out = [];
  for (const u of ['https://openapi.twse.com.tw/v1/opendata/t187ap04_L', 'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap04_O']) {
    try { const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(10000) }); const d = await r.json(); for (const x of d || []) { const c = String(x['公司代號'] || x.SecuritiesCompanyCode || '').trim(); if (codes.includes(c)) out.push({ code: c, title: String(x['主旨 '] || x['主旨'] || x.Subject || '').trim() }); } } catch {}
  }
  return out;
}

export default async function handler(req, res) {
  if (!authed(req)) return res.status(401).json({ error: 'unauthorized' });
  if (req.query.probe) { try { const c = String(req.query.probe).split(',').filter(x => /^[0-9A-Z]{4,6}$/.test(x)).slice(0, 5); const { Q, err } = await quotes(c, {}); return res.status(200).json({ ok: Q.length > 0, now: new Date().toISOString(), q: Q, err }); } catch (e) { return res.status(200).json({ ok: false, error: String(e.message || e) }); } }
  const tp = new Date(Date.now() + 8 * 3600e3); const hm = tp.getUTCHours() * 60 + tp.getUTCMinutes(); const wd = tp.getUTCDay();
  const today = tp.toISOString().slice(0, 10);
  if (req.query.force !== '1' && (wd === 0 || wd === 6 || hm < 540 || hm > 815)) return res.status(200).json({ skipped: 'outside trading hours' });
  try {
    const W = await sbd('watchlist'); const S = W.settings || {};
    const pos = (W.positions || []).filter(p => p.open && p.plan);
    const adv = (W.advice || []).filter(a => ['buy', 'add'].includes(a.cat));
    const mkt = Object.fromEntries((W.holdings || []).map(h => [h.code, h.market === 'otc' ? 'otc' : 'tse']));
    const hold = (W.holdings || []).filter(h => N(h.shares) > 0).map(h => h.code);
    const codes = [...new Set([...pos.map(p => p.code), ...adv.map(a => a.code), ...hold])];
    if (!codes.length) return res.status(200).json({ ok: true, codes: 0 });
    const { Q, err: qerr } = await quotes(codes, mkt);
    if (Q.length) await sbd('quotes', Q);
    const QM = Object.fromEntries(Q.map(q => [q.code, q]));
    const sig = []; const S2 = (code, kind, level, text) => sig.push({ date: today, code, kind, level, text });
    const when = q => { if (!q.qtime) return '成交時間不明'; const t = new Date(new Date(q.qtime).getTime() + 8 * 3600e3); const lag = Math.max(0, Math.round((Date.now() - new Date(q.qtime)) / 6e4)); return `${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')} 成交價${lag >= 2 ? `，約延遲 ${lag} 分鐘` : ''}${/Yahoo/.test(q.src) ? '，來源 Yahoo' : ''}`; };
    for (const p of pos) {
      const q = QM[p.code]; if (!q) continue; const pl = p.plan; const nm = q.name || (W.holdings || []).find(h => h.code === p.code)?.name || p.code;
      const stop = N(pl.stop && pl.stop.px); const T = (pl.targets || []).map(t => ({ px: N(t.px), pct: N(t.sell_pct) || 100 })).filter(t => t.px);
      const sh = N(p.shares), avg = N(p.avg);
      if (stop && q.px <= stop) { const net = netSell(p.code, sh, q.px, avg, S); S2(p.code, 'stop_hit', 'alert', `${nm} 盤中 ${q.px}（${when(q)}）已跌破停損價 ${stop}。依原計畫建議賣出全部 ${sh.toLocaleString()} 股，以這個價格估算扣除交易成本後${net < 0 ? `淨賠 ${fmt(net)}` : `淨賺 ${fmt(net)}`}（${(net / (sh * avg) * 100).toFixed(1)}%）。原因：跌破停損代表原本的上漲理由可能不成立，照紀律先出場，避免虧損擴大。`); }
      else if (stop && q.px <= stop * 1.02) S2(p.code, 'near_stop', 'warn', `${nm} 盤中 ${q.px}（${when(q)}），離停損價 ${stop} 只差 ${((q.px / stop - 1) * 100).toFixed(1)}%。若收盤跌破，依計畫要賣出 ${sh.toLocaleString()} 股，預估淨賠約 ${fmt(netSell(p.code, sh, stop, avg, S))}。`);
      T.forEach((t, i) => {
        const n = i === T.length - 1 ? sh : Math.min(sh, Math.max(1, Math.round(sh * t.pct / 100))); // 最後一個目標：剩下的全部賣出
        const net = netSell(p.code, n, q.px, avg, S);
        if (q.px >= t.px) S2(p.code, 'target' + (i + 1), 'alert', `${nm} 盤中 ${q.px}（${when(q)}）已到第${i ? '二' : '一'}停利目標 ${t.px}。建議賣出 ${n.toLocaleString()} 股（持股的 ${Math.round(n / sh * 100)}%），預估扣除交易成本後可獲利 ${fmt(net)}。這是依目前價格試算，成交價不同金額會變。`);
        else if (q.px >= t.px * 0.98) S2(p.code, 'near_t' + (i + 1), 'warn', `${nm} 盤中 ${q.px}（${when(q)}），已接近第${i ? '二' : '一'}停利目標 ${t.px}。到價時建議賣出 ${n.toLocaleString()} 股，預估可獲利約 ${fmt(netSell(p.code, n, t.px, avg, S))}。`);
      });
      if (pl.review_by) { const left = Math.round((new Date(pl.review_by) - new Date(today)) / 864e5); if (left <= 5 && left >= 0) S2(p.code, 'review_due', 'warn', `${nm} 原訂最晚 ${pl.review_by.replace(/-/g, '/')} 重新評估（還有 ${left} 天）。今晚 AI 會檢查上漲理由是否還在；理由不在就照計畫出場，不會改列長期持有。`); }
    }
    const held = new Set(pos.map(p => p.code));
    for (const a of adv) {
      if (held.has(a.code)) continue; const q = QM[a.code]; if (!q) continue; const p = a.payload || {}; const lo = N(p.price_lo), hi = N(p.price_hi), stop = N(p.stop && p.stop.px);
      if (stop && q.px <= stop) S2(a.code, 'below_range', 'alert', `${a.name} 盤中 ${q.px}（${when(q)}）已跌到停損價 ${stop} 以下，還沒買的話先不要買：這個短中期建議失效，今晚 AI 會重新研究。`);
      else if (lo && hi && q.px >= lo && q.px <= hi) S2(a.code, 'entry_zone', 'warn', `${a.name} 盤中 ${q.px}（${when(q)}）進入研究時設定的價格區間 ${lo}～${hi}。價格到了不等於可以買：請先在網站確認這檔狀態是「符合研究設定的買進條件」（研究仍有效、資料最新）。買不買由你決定；買了請在網站記錄。`);
    }
    // 智慧停利（B-10 遞進式：首次 +25% 賣 10%，之後股價比上一門檻再漲 25% 且仍獲利才再賣 10%；賣出的錢領現金）：行情必須是今天、30 分鐘內的成交價才計算，避免休市或延遲資料發出錯誤指令
    let prot = null, protNote = '';
    const fresh = q => { const at = q && q.qtime ? Date.parse(q.qtime) : NaN, age = Date.now() - at; return Number.isFinite(at) && age >= 0 && age < 30 * 6e4 && new Date(at + 8 * 3600e3).toISOString().slice(0, 10) === today && Number.isFinite(Number(q.px)) && Number(q.px) > 0; };
    if (hold.length) {
      const bad = hold.filter(c => !fresh(QM[c]));
      if (bad.length) protNote = `停利檢查略過：${bad.join('、')} 沒有今天 30 分鐘內的成交價（可能休市、延遲或抓取失敗）`;
      else try {
        prot = await sbd('protect', { px: Object.fromEntries(hold.map(c => [c, QM[c].px])), mark: true, src: '盤中' });
        const f = n => fmt(n), D8 = s => String(s).replace(/-/g, '/');
        const nt = ((prot && prot.new_tp) || []).map(t => t.plan).sort((a, b) => b.realized - a.realized);
        nt.forEach((pl, k) => { const q = QM[pl.code];
          // 不明確的確認結果仍可提醒使用者查看，但不得直接提供掛單指令。
          const at = typeof pl.chk_at === 'string' ? Date.parse(pl.chk_at) : NaN, age = Date.now() - at;
          const h = (W.holdings || []).find(x => x.code === pl.code);
          const positive = v => (typeof v === 'number' || typeof v === 'string' && v.trim() !== '') && Number.isFinite(Number(v)) && Number(v) > 0;
          const confirmed = pl.chk_ok === true && Number.isFinite(at) && age >= 0 && age <= 35 * 6e4 &&
            new Date(at + 8 * 3600e3).toISOString().slice(0, 10) === today && hm >= 545 && hm < 810 &&
            /^\d{4}-\d{2}-\d{2}$/.test(String(pl.review_by || '')) && Number.isFinite(Date.parse(pl.review_by)) && pl.review_by >= today &&
            fresh(q) && [pl.chk_px, pl.trig_px, pl.limit_px, pl.avg_cost, pl.shares].every(positive) &&
            Number(pl.chk_px) >= Number(pl.trig_px) && Number(pl.chk_px) > Number(pl.avg_cost) &&
            h && positive(h.shares) && positive(h.cost) && Number.isInteger(Number(pl.shares)) && Number(pl.shares) <= Number(h.shares) &&
            Number(pl.chk_px) * Number(h.shares) > Number(h.cost) && Number(q.px) >= Number(pl.trig_px) && Number(q.px) * Number(h.shares) > Number(h.cost);
          if (!confirmed) { S2(pl.code, 'protect', 'alert', `停利檢視：${pl.name}（${pl.code}）有新的停利紀錄，但有效行情或確認結果尚未完整。暫時不要下單。請等網站獲利保護顯示「建議賣出」後再操作。`); return; }
          const why = pl.kind === 'next' ? `股價比上一次停利價（換算除權息、分割後約 ${Number(pl.anchor_px).toFixed(2)} 元）又漲了 25% 以上，而且現在還是賺錢` : `帳面獲利第一次到 +25%（平均成本 ${Number(pl.avg_cost).toFixed(2)} 元，現在 ${Number(pl.ref_px).toFixed(2)} 元）`;
          S2(pl.code, 'protect', 'alert', `停利提醒${nt.length > 1 ? `（第 ${k + 1} 優先）` : ''}：今天建議賣 ${pl.name}（${pl.code}）一小部分。要做的事：券商 App 選「${Number(pl.shares) < 1000 ? '零股' : '整股'}」→「賣出」→「限價」，賣 ${pl.shares} 股（你有 ${pl.hold_shares} 股），價格填 ${Number(pl.limit_px).toFixed(2)} 元（不保證成交），現在到今天 13:30 收盤前掛單。預估拿回 ${f(pl.cash_back)}（賣出 ${f(pl.amount)} − 手續費 ${f(pl.fee)} − 證交稅 ${f(pl.tax)}；其中收回成本 ${f(pl.principal_back)}、真正賺到 ${f(pl.realized)}），實際以券商成交回報為準。為什麼：${why}${pl.reissue ? '（上次沒成交，用最新價格重新提醒）' : ''}，先把一小部分獲利換成現金，不是預測會跌。要注意：今天沒成交不用追價，下一個交易日要等網站用新行情重新確認、顯示「建議賣出」才再掛，確認前不要照這則舊建議掛單；${D8(pl.review_by)} 會用最新價格再提醒一次，股價跌回 ${Number(pl.trig_px).toFixed(2)} 元以下就這次不賣。賣完還剩 ${pl.remaining} 股，定期定額照扣；拿回的錢直接領出來用。下一次股價大約到 ${Number(pl.next_px).toFixed(2)} 元才會再提醒。成交後到網站按「券商成交後，記錄賣出」登記；網站不會替你下單。價格是盤中 ${when(q)}。`); });
        const ar = prot && prot.amt_review;
        if (ar) { const t = ar.top || {}, tp = ar.top_plan || {};
          S2(null, 'protect_amt', 'warn', `獲利檢視：你的整體帳面獲利第一次到 ${f(ar.level_amt)}（現在約 ${f(ar.profit)}）。賺最多的是 ${t.name || ''}（${t.code || ''}），帳面賺 ${f(t.upl || 0)}（+${Number(t.pct || 0).toFixed(1)}%），占全部持股 ${t.weight}%。這是評估提醒，不是賣出指令：還沒到單檔 +25% 門檻就不需要賣；如果想提前落袋，可參考賣 ${tp.shares} 股、預計領回 ${f(tp.cash_back || 0)}（其中真正賺到 ${f(tp.realized || 0)}）。`); }
        const rv = prot && prot.review;
        if (rv && rv.new) { const worst = (rv.contrib || []).filter(x => x.change < 0).slice(0, 2).map(x => `${x.name}少 ${f(x.change)}`).join('、');
          S2(null, 'protect_review', 'warn', `獲利縮水提醒（今天沒有要賣的股票）：整體獲利最多曾到 ${f(rv.peak)}（${D8(rv.peak_d)}），現在約 ${f(rv.now)}，少了 ${f(rv.giveback)}（${rv.giveback_pct}%）${worst ? `，主要是${worst}` : ''}。${Number(rv.now) >= 0 ? '現在仍是賺錢，縮水的是獲利，不是本金。' : '現在已跌破買進成本，是帳面虧損。'}這不是賣出指令：下跌本身不是賣的理由，單檔到停利門檻才會建議賣。下一步：到網站看「獲利保護」每一檔的狀況。`); }
      } catch (e) { protNote = '停利檢查失敗：' + String(e.message || e).slice(0, 80); }
    }
    const mat = await material([...held, ...(W.holdings || []).map(h => h.code)]);
    for (const m of mat) S2(m.code, 'news', 'warn', `${m.code} 今天發布重大訊息：「${m.title.slice(0, 60)}」。今晚 AI 會判斷對原本的投資理由有沒有影響。`);
    if (sig.length) await sbw('signals', sig);
    const p = sig.length ? await pushPending() : null;
    // 狀態：完整成功 / 部分成功（有行情缺漏或停利略過）/ 停利失敗 / 行情失敗
    const protFail = /失敗/.test(protNote), protSkip = !prot && !protFail && !!protNote, partQ = !qerr && Q.length < codes.length;
    const status = qerr ? 'failed' : protFail ? 'failed' : (protSkip || partQ) ? 'partial' : 'ok';
    const pushNote = sig.length ? (p && p.sent ? `，已推播 ${p.messages} 則（送出 ${p.sent} 次${p.errors ? `，${p.errors} 次失敗` : ''}）` : p && p.errors ? `，推播失敗 ${p.errors} 次` : p && p.messages === 0 ? '，都已推播過，不重複' : p && !p.subs ? '，沒有已訂閱的裝置' : '，未推播') : '';
    await sbw('run', { job: 'watch', ok: status === 'ok', data_date: today, note: `[${({ ok: '完整成功', partial: '部分成功', failed: '失敗' })[status]}] 盤中檢查 ${codes.length} 檔${qerr ? `；行情抓取失敗（${qerr}）` : `，取得 ${Q.length} 檔行情`}${prot ? `；停利檢查完成（整體 ${Number(prot.pct).toFixed(1)}%${(prot.new_tp || []).length ? `，${prot.new_tp.length} 檔到停利門檻` : '，沒有新的停利提醒'}）` : protNote ? '；' + protNote : ''}${sig.length ? `；訊號 ${sig.length} 則${pushNote}` : ''}` });
    res.status(status === 'failed' ? 502 : 200).json({ ok: status === 'ok', status, codes: codes.length, quotes: Q.length, signals: sig.length, push: p, qerr, protect: prot ? { pct: prot.pct, new_tp: (prot.new_tp || []).length, amt: !!prot.amt_review, review: !!(prot.review && prot.review.new) } : protNote || null });
  } catch (e) {
    try { await sbw('run', { job: 'watch', ok: false, data_date: null, note: '盤中檢查失敗：' + String(e.message || e).slice(0, 150) }); } catch {}
    res.status(500).json({ error: String(e.message || e) });
  }
}
