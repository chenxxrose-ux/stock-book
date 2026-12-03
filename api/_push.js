// 推播：把還沒推過的訊號、AI 建議、週計畫送到已訂閱的 iPhone
import webpush from 'web-push';
import { sbw } from './_sb.js';
export const VAPID_PUBLIC = 'BKMtrYAOgDzuY8enlArOmJ3nLDlZzcRexA8fs_fSWT95lN_mk5I3apPP5kzvAiXIHsK_mlsy5sO5rhovp44uM9o';
const CAT = { buy: '建議買進', add: '建議加碼', trim: '建議減碼', sell: '建議賣出', hold: '繼續持有', wait: '等待進場', watch: '長期觀察', pause: '暫停投入', dca: '定期定額', swap: '建議換股' };
export async function pushPending() {
  const u = await sbw('unpushed');
  const msgs = [];
  const recent = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
  const IMP = { alert: '重要', warn: '注意' };
  const sig = (u.signals || []).filter(s => (s.level === 'alert' || s.level === 'warn') && s.date >= recent && !s.dup); // 舊訊號不補推；同一檔同一種訊號 5 天內推過就不再推（仍標記已處理）
  if (sig.length) msgs.push({ title: sig.length === 1 ? '存股小本：' + sig[0].text.split('。')[0] : `存股小本：${sig.length} 個持股訊號`, body: sig.map(s => `【${IMP[s.level]}】${s.text}`).join('\n').slice(0, 300) });
  const act = (u.advice || []).filter(a => !['hold', 'watch', 'dca'].includes(a.cat));
  if (act.length) msgs.push({ title: 'AI 投資建議：' + act.map(a => `${CAT[a.cat]} ${a.name}`).join('、').slice(0, 60), body: act.map(a => `${CAT[a.cat]} ${a.name} ${a.code}：${a.payload.action || ''}`).join('\n').slice(0, 300) });
  for (const p of u.plans || []) if (p.kind === 'weekly') msgs.push({ title: '本週投資計畫出爐', body: (p.payload.headline || (p.no_trade ? '本週無須交易' : '有操作建議')).slice(0, 200) });
  let sent = 0; const gone = [], errs = [];
  if (msgs.length && u.subs.length) {
    webpush.setVapidDetails('https://stockbook-tw.vercel.app', VAPID_PUBLIC, process.env.VAPID_PRIVATE);
    for (const s of u.subs) for (const m of msgs) {
      try { await webpush.sendNotification(s, JSON.stringify(m), { TTL: 86400, urgency: 'high' }); sent++; }
      catch (e) { if (e.statusCode === 404 || e.statusCode === 410) { gone.push(s.endpoint); break; } errs.push(String(e.statusCode || e.message || e).slice(0, 60)); }
    }
  }
  // 沒有訂閱時不標記已推，等訂閱後補推
  // 全部送失敗時不標記已推（只處理已取消的手機），下次排程再補送
  const allFailed = msgs.length > 0 && sent === 0 && errs.length > 0;
  if (allFailed) { if (gone.length) await sbw('pushed', { signals: [], advice: [], plans: [], gone }); }
  else if (u.subs.length || gone.length) await sbw('pushed', { signals: (u.signals || []).map(s => s.id), advice: (u.advice || []).map(a => a.id), plans: (u.plans || []).map(p => p.id), gone });
  // 推播結果寫進排程紀錄：沒有訂閱、全部失敗都要看得到
  if (msgs.length && u.subs.length) await sbw('run', { job: 'push', ok: sent > 0 && !errs.length, data_date: null, note: !u.subs.length ? `有 ${msgs.length} 則通知待送，但還沒有手機開啟通知（保留到開啟後補送）` : `送出 ${sent} 則${errs.length ? `；失敗 ${errs.length}（${[...new Set(errs)].join('、')}）` : ''}${gone.length ? `；${gone.length} 支手機已取消訂閱` : ''}` });
  return { messages: msgs.length, subs: u.subs.length, sent, gone: gone.length, errors: errs.length };
}
