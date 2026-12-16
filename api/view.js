// 純文字版：不需要 JavaScript，給 AI 工具或列印閱讀。只有在資料庫開啟「公開讀取」時才有內容。
import { SB_URL, ANON } from './_sb.js';
const CAT = { buy: '建議買進', add: '建議加碼', trim: '建議減碼', sell: '建議賣出', hold: '繼續持有', wait: '等待進場', watch: '長期觀察', pause: '暫停投入', dca: '定期定額', swap: '建議換股' };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tw = s => s ? new Date(new Date(s).getTime() + 8 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') : '—';
export default async function handler(req, res) {
  const r = await fetch(SB_URL + 'sb_read', { method: 'POST', headers: { apikey: ANON, Authorization: 'Bearer ' + ANON, 'content-type': 'application/json' }, body: JSON.stringify({ p_pin: '' }) });
  res.setHeader('content-type', 'text/html; charset=utf-8'); res.setHeader('cache-control', 'no-store');
  if (!r.ok) return res.status(403).send('<!doctype html><meta charset=utf-8><p>此頁目前需要密碼，請到首頁登入。</p>');
  const D = await r.json(); const M = D.market || {};
  // 候選清單另外讀（sb_read 不再帶這份大資料）；讀不到就顯示讀取失敗，不當成沒有候選
  let candErr = false;
  if (!D.candidates) { try { const c = await fetch(SB_URL + 'sb_cands', { method: 'POST', headers: { apikey: ANON, Authorization: 'Bearer ' + ANON, 'content-type': 'application/json' }, body: JSON.stringify({ p_pin: '' }) }); if (c.ok) D.candidates = (await c.json())?.candidates || []; else candErr = true } catch { candErr = true } }
  const H = D.holdings || [];
  const val = h => M[h.code]?.close ? h.shares * M[h.code].close : 0; // 缺價不用成本代替
  const mv = H.reduce((s, h) => s + val(h), 0), cost = H.reduce((s, h) => s + Number(h.cost), 0);
  const seen = new Set(); const cur = (D.advice || []).filter(a => { if (seen.has(a.code)) return false; seen.add(a.code); return true; });
  const plan = D.plan, wk = D.weekly;
  const kv = p => Object.entries(p || {}).filter(([k]) => k !== 'sources').map(([k, v]) => `<li><b>${esc(k)}</b>：${esc(typeof v === 'object' ? JSON.stringify(v) : v)}</li>`).join('') + ((p && p.sources) || []).map(s => `<li>來源：<a href="${esc(s.url)}">${esc(s.title || s.url)}</a></li>`).join('');
  const html = `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>存股小本（純文字版）</title>
<body style="font:16px/1.6 system-ui,sans-serif;max-width:760px;margin:0 auto;padding:16px">
<h1>存股小本（純文字版）</h1>
<p>產生時間（台灣）：${tw(new Date().toISOString())}。最後成功收盤掃描：${tw(D.last_ok?.at)}，行情日期 ${esc(D.last_ok?.data_date || '—')}。最近 AI 執行：${tw(D.last_ai?.at)}（${D.last_ai?.ok ? '成功' : '失敗或無'}）。</p>
<h2>今天要做什麼</h2>
${plan ? `<p><b>${esc(plan.no_trade ? '今日無須交易' : plan.payload.headline)}</b>（AI 分析，${tw(plan.created)}，資料日 ${esc(plan.data_date)}）</p><ul>${(plan.payload.todo || []).map(t => `<li>${esc(t)}</li>`).join('')}</ul><p>${esc(plan.payload.summary || '')}</p>` : '<p>尚無 AI 分析。</p>'}
<h2>持股（收盤價計）</h2>
<p>市值約 ${Math.round(mv).toLocaleString()} 元，成本 ${Math.round(cost).toLocaleString()} 元，未實現損益 ${Math.round(mv - cost).toLocaleString()} 元（${((mv / cost - 1) * 100).toFixed(1)}%）。可用現金 ${esc(D.cash)} 元。</p>
<table border="1" cellpadding="4" style="border-collapse:collapse"><tr><th>代號</th><th>名稱</th><th>股數</th><th>成本</th><th>收盤</th><th>漲跌%</th><th>市值</th><th>佔比</th><th>一年高點</th><th>回檔%</th><th>每月扣款</th></tr>
${H.map(h => { const m = M[h.code] || {}; return `<tr><td>${esc(h.code)}</td><td>${esc(h.name)}</td><td>${h.shares}</td><td>${h.cost}</td><td>${m.close ?? '—'}</td><td>${m.pct ?? '—'}</td><td>${Math.round(val(h))}</td><td>${(val(h) / mv * 100).toFixed(1)}%</td><td>${m.high52 ? Number(m.high52).toFixed(2) : '—'}</td><td>${m.dd ?? '—'}</td><td>${h.monthly}</td></tr>`; }).join('')}</table>
<p>加權指數：${M.TAIEX ? `${M.TAIEX.close}（${M.TAIEX.pct}%），距一年高點 ${M.TAIEX.dd}%` : '—'}</p>
<h2>規則訊號（伺服器規則，不是 AI 建議）</h2><ul>${(D.signals || []).filter(s => s.level !== 'void').slice(0, 10).map(s => `<li>${esc(s.date)} ${esc(s.text)}</li>`).join('') || '<li>無</li>'}</ul>
<h2>各檔最新 AI 建議</h2>${cur.map(a => `<h3>${esc(CAT[a.cat] || a.cat)}：${esc(a.name)} ${esc(a.code)}（${tw(a.created)}，建議時價 ${a.price_at ?? '—'}，有效至 ${esc(a.valid_until || '—')}）</h3><ul>${kv(a.payload)}</ul>`).join('') || '<p>尚無。</p>'}
<h2>本週投資策略</h2>${wk ? `<p><b>${esc(wk.payload.headline || '')}</b>（${tw(wk.created)}）</p><ul>${(wk.payload.points || []).map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : '<p>第一份週檢討在週日。</p>'}
<h2>規則篩選候選（未經 AI 分析，不是建議）</h2><ul>${candErr ? '<li>候選清單暫時讀取失敗</li>' : ''}${(D.candidates || []).map(c => `<li>[${esc(c.model)}] ${esc(c.code)} ${esc(c.name)}：${esc(Object.entries(c.metrics || {}).map(([k, v]) => k + ' ' + v).join('、'))}</li>`).join('') || '<li>無</li>'}</ul>
<h2>排程紀錄</h2><ul>${(D.runs || []).map(r => `<li>${tw(r.at)} ${esc(r.job)} ${r.ok ? '成功' : '失敗'}：${esc(r.note)}</li>`).join('')}</ul>
<p>資料來源：證交所、櫃買中心、FinMind；AI 分析由 Claude 排程產生。非專業投資建議。</p></body></html>`;
  res.status(200).send(html);
}
