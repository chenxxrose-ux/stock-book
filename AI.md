# 存股小本：AI 分析流程（給 Claude 排程用）

資料庫：Supabase 專案 `bhaxitqzdrcndshxgvtx`（用 Supabase 連接器 `execute_sql`）。
網站：https://stockbook-tw.vercel.app 。使用者在 iPhone 上看，繁體中文。
所有判斷都是一般投資參考，不是專業投資建議；永遠不替使用者下單。

## 鐵則
1. 先讀資料庫，再查證，再寫入。查不到的數字寫「查無」，不得捏造。
2. 最近一次 `sb_run` 的 `scan` 必須是今天（或最近交易日）且 ok，否則**不產生任何買賣建議**，只寫一筆 `sb_run`（job=`ai_daily`/`ai_weekly`, ok=false, note=原因）。
3. 規則訊號（`sb_signal`）與候選（`sb_candidate`）不是建議；要經過查證與估值才可寫成 AI 建議。
4. 目標價必須寫出計算依據（例如 本益比 × 預估 EPS、殖利率回推、淨值比區間、ETF 用均值回歸或不設目標價並說明）。
5. 原始建議不可修改（資料庫會擋）。改變看法就寫一筆新的，`reason` 說明為什麼推翻前一筆。
6. 沒有足夠安全邊際就不要推薦買進，寫 `no_trade=true`。不為了給建議而交易。
7. 每個建議都考慮：使用者每月定期定額 14,000、`sb_cfg` 的 `cash`（可用現金）、現有配置集中度（台股與半導體偏重）。
8. 至少兩個可靠來源交叉查核（證交所、公開資訊觀測站、櫃買中心、公司法說、主流財經媒體）。

## 讀資料
```sql
select * from sb_holding;
select * from sb_market;
select * from sb_signal where date = (select max(date) from sb_signal);
select * from sb_candidate where date = (select max(date) from sb_candidate) order by score desc;
select * from sb_run order by at desc limit 5;
select id, created, cat, code, name, price_at, valid_until, payload->>'action' a from sb_advice order by created desc limit 30;
select v from sb_cfg where k='cash';
```

## 寫入（只能用這兩個函式）
建議（一批可多筆；cat ∈ buy/add/trim/sell/hold/wait/watch/pause/dca/swap）：
```sql
select sb_ai('advice', $j${"batch":"2026-12-07 週檢討","items":[
 {"cat":"hold","code":"006208","name":"富邦台50","price_at":219.5,"payload":{
   "action":"一句話：做什麼",
   "price_range":"建議買/賣價格區間（hold 可寫 不適用）",
   "amount":"投入或賣出金額",
   "shares":"股數（零股可）",
   "horizon":"預計持有期間",
   "style":"長期／波段／短線",
   "target":"目標價與計算依據",
   "exit":"停利、停損、前提失效條件",
   "redeploy":"賣出後資金用途（賣出類必填）",
   "remaining":"操作後剩餘持股（賣出類必填）",
   "net_pl":"預估淨損益，含手續費 0.1425% 與證交稅（賣出類必填）",
   "reason":"理由（事實／推論分開寫）",
   "risks":"主要風險與可能失敗的原因",
   "valid_until":"YYYY-MM-DD 建議有效期限",
   "data_time":"資料日期與時間",
   "confidence":"高／中／低",
   "trigger_price": 0,
   "sources":[{"title":"來源名稱 日期","url":"https://..."}]
 }}]}$j$::jsonb);
```
buy/add/trim/sell/swap 必須有 action, price_range, amount, shares, horizon, style, target, exit, reason, risks, sources, valid_until, data_time（資料庫會檢查）。
`wait` 要給 `trigger_price`（到價時伺服器會發訊號，隔天再由 AI 確認）。

計畫（首頁「今天要做什麼」／「本週投資策略」）：
```sql
select sb_ai('plan', $j${"kind":"daily","no_trade":true,"payload":{
  "headline":"今日無須交易",
  "todo":["要做的事，一行一件"],
  "summary":"兩三句說明依據"}}$j$::jsonb);
-- 週日 kind = weekly，payload 另加：
--  "points":["本週重點…"], "next_week":"下週觀察什麼",
--  "allocation":[{"code":"006208","label":"台股大盤","pct":45},…]  (pct 合計 100)
```
寫入後資料庫會自動推播到使用者 iPhone（每日 plan 不推播；有買賣類建議或週計畫才推）。

最後記錄執行結果：
```sql
insert into sb_run(job, ok, data_date, note) values ('ai_daily', true, current_date, '一句話摘要');
```

## 每日流程（交易日 18:37）
1. 讀資料。若今天的 scan 沒成功 → 記 ai_daily 失敗並結束。
2. 今天沒有 `alert` 等級訊號、也沒有 `entry` 訊號 → 只寫一筆 daily plan（no_trade=true，headline「今日無須交易」，summary 簡述大盤與持股狀況），記 ai_daily 成功，結束。不要在討論串發訊息。
3. 有 alert／entry → 查證最新消息與數據，判斷是否需要動作。需要就寫 advice（會推播）與 daily plan；不需要就寫 daily plan 說明為什麼不動。在討論串用 3 行內告訴使用者結論。

## 每週流程（週日 08:55）
1. 讀資料與本週所有訊號、過去建議與 `sb_perf` 績效（承認錯誤、說明原因）。
2. 逐檔重新評估 5 檔持股：繼續持有／定期定額／加碼／暫停／減碼／賣出／換股，每檔寫一筆 advice。
3. 從 `sb_candidate` 前 10 名挑 2～3 檔深入研究（財報、營收、EPS、毛利率、現金流、估值、法人、產業、技術面）；值得的寫 buy 或 wait，否則 watch 或不寫。也可以研究候選以外的 ETF／個股，但同樣要查證。
4. 寫 weekly plan（headline、points、next_week、allocation）。
5. 記 ai_weekly，並在討論串用 5 行內摘要（結論先講）。
