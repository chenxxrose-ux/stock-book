// 伺服器端共用：呼叫 Supabase RPC（金鑰只放在 Vercel 環境變數，不進前端）
export const SB_URL = 'https://bhaxitqzdrcndshxgvtx.supabase.co/rest/v1/rpc/';
export const ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJoYXhpdHF6ZHJjbmRzaHhndnR4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTE3MjQzNTYsImV4cCI6MjEwNzMwMDM1Nn0.IsCAAhW3qXim5Hp8aCSlyMq5MJoyHVKLD8h0Wq7lZKI';
export const sbw = (kind, p) => rpcKey('sb_write', kind, p);
export const sba = (kind, p) => rpcKey('sb_audit_io', kind, p);
export const sbd = (kind, p) => rpcKey('sb_deep_io', kind, p);
async function rpcKey(fn, kind, p) {
  const r = await fetch(SB_URL + fn, {
    method: 'POST',
    headers: { apikey: ANON, Authorization: 'Bearer ' + ANON, 'content-type': 'application/json' },
    body: JSON.stringify({ p_key: process.env.SB_KEY, p_kind: kind, p: p ?? {} }),
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`${fn} ${kind} ${r.status} ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}
export const authed = req => {
  const k = req.headers['x-key'] || (req.query && req.query.k);
  return !!process.env.SB_KEY && k === process.env.SB_KEY;
};
