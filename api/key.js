import { VAPID_PUBLIC } from './_push.js';
export default function handler(req, res) { res.setHeader('cache-control', 'public, max-age=3600'); res.status(200).json({ vapid: VAPID_PUBLIC }); }
