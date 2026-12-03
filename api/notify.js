import { authed } from './_sb.js';
import { pushPending } from './_push.js';
export default async function handler(req, res) {
  if (!authed(req)) return res.status(401).json({ error: 'unauthorized' });
  try { res.status(200).json(await pushPending()); } catch (e) { res.status(500).json({ error: String(e.message || e) }); }
}
