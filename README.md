# 存股小本

私人用的存股與投資建議網站。

- `index.html`：前端（密碼登入，資料透過 Supabase RPC 讀取）
- `api/scan.js`：每個交易日收盤後由 Supabase pg_cron 呼叫，抓證交所／櫃買／FinMind 行情、算規則訊號、全市場篩選、推薦績效，寫回 Supabase 並推播
- `api/notify.js`：AI 建議寫入資料庫後由資料庫觸發，推播到 iPhone
- AI 分析：Claude 排程（每日收盤後、每週日）讀取資料庫、查證最新資料後用 `sb_ai()` 寫入，建議不可修改
- 金鑰：`SB_KEY`、`VAPID_PRIVATE` 只放在 Vercel 環境變數
