# 存股小本：AI 分析流程（給 Claude 排程用）

資料庫：Supabase 專案 `bhaxitqzdrcndshxgvtx`（用 Supabase 連接器 `execute_sql`）。
網站：https://stockbook-tw.vercel.app 。使用者在 iPhone 上看，繁體中文。
所有判斷都是一般投資參考，不是專業投資建議；永遠不替使用者下單。

## 鐵則
1. 先讀資料庫，再查證，再寫入。查不到的數字寫「查無」，不得捏造。
2. 最近一次 `sb_run` 的 `scan` 必須是今天（或最近交易日）且 ok，否則**不產生任何買賣建議**，只寫一筆 `sb_run`（job=`ai_daily`/`ai_weekly`, ok=false, note=原因）。
3. 規則訊號（`sb_signal`）與候選（`sb_cand`，六種模型）不是建議；要經過查證與估值才可寫成 AI 建議。
9. L5 紀律：最新資料、獨立檢查前提、多來源、反向推理（這筆建議最可能錯在哪）、估值合理性、樂觀／基本／悲觀三情境、風險報酬比。數字計算用 SQL 或程式算，不要心算。
10. 檢查代號、名稱、日期、還原價、除權息、分割。檔數一律算「不重複證券」。缺價時寫「缺價」，不得用成本代替。
11. 依產業用合適的估值：金融用淨值比、景氣循環股看淨值比與循環位置、成長股看本益比與成長率、ETF 看追蹤指數、費用率、折溢價，不設目標價（指數型）。
4. 目標價必須寫出計算依據（例如 本益比 × 預估 EPS、殖利率回推、淨值比區間、ETF 用均值回歸或不設目標價並說明）。
5. 原始建議不可修改（資料庫會擋）。改變看法就寫一筆新的，`reason` 說明為什麼推翻前一筆。
6. 沒有足夠安全邊際就不要推薦買進，寫 `no_trade=true`。不為了給建議而交易。
7. 每個建議都考慮：使用者每月定期定額 14,000、`sb_cfg` 的 `cash`（可用現金）、現有配置集中度（台股與半導體偏重）。
8. 至少兩個可靠來源交叉查核（證交所、公開資訊觀測站、櫃買中心、公司法說、主流財經媒體）。

12. 所有金額、股數、手續費、證交稅、實現損益、交易後配置一律用 `select sb_calc('{"code":"2330","side":"buy","price":1000,"amount":14000}')`（或 shares）計算，不要心算。配置比例、預估報酬也用 SQL 算。
13. 個股買進／加碼／換股前必須有 30 天內的 `sb_audit` 查核（`/api/audit` 每個交易日 17:50 起自動跑，也可 `select sb_call('/api/audit?codes=2330,2454')`）。有嚴重異常（severe）時要在 payload 寫 `audit_note` 說明查核結論，資料庫會檢查。殖利率異常、營收低基期、景氣高峰、業外收益、減資分割、負債與現金流都要看。估算 ROE（淨值比 ÷ 本益比）不得當成財報 ROE。
14. 投資條件（`sb_cfg` settings：goal、horizon、monthly_budget、max_dd、emergency、single_max、trade_style）沒填就寫「尚未設定」並用保守做法，不得自行假設。不建議挪用生活費或緊急預備金；可用現金 0 時只給「有資金時」的優先計畫。
15. 資料版本：寫入時資料庫會自動附上 `data_ver`。每次執行先比對 `sb_ver()` 與最新 plan 的 `payload->'data_ver_detail'`；掃描、持股、交易、現金、投資條件任何一項變了，就要重新分析，不能只看行情日期。

## 讀資料
```sql
select * from sb_holding;
select * from sb_market;
select * from sb_signal where date = (select max(date) from sb_signal);
select model, code, name, score, metrics from sb_cand where date = (select max(date) from sb_cand) order by model, score desc;
select * from sb_snapshot order by date desc limit 30;
select * from sb_etf_meta;
select * from sb_trade where not void order by date desc limit 20;
select v from sb_cfg where k='settings';  -- 投資條件與手續費
select sb_ver();  -- 目前資料版本
select payload->'data_ver_detail' from sb_plan order by created desc limit 1;  -- 上次分析用的版本
select code, date, flags, severe, metrics from sb_audit where date > current_date-30;
-- 最近 14 天 AI 已研究過的代號（避免重複研究）
select distinct code from sb_advice where created > now() - interval '14 days';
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
   "priority":"高／中／低",
   "entry":"一次買進／分 N 批（每批價位與金額）",
   "price_lo": 0, "price_hi": 0,
   "target_px": 0, "stop_px": 0,
   "fair_value":"合理價與依據",
   "upside":"潛在報酬 %（程式算）", "downside":"潛在虧損 %（程式算）",
   "scenarios":{"樂觀":"…","基本":"…","悲觀":"…"},
   "sources":[{"title":"來源名稱 日期","url":"https://..."}]
 }}]}$j$::jsonb);
```
buy/add/trim/sell/swap 必須有 action, price_range, amount, shares, horizon, style, target, exit, reason, risks, sources, valid_until, data_time，以及數字欄位 price_lo, price_hi（資料庫會檢查）。target_px / stop_px 填數字才能自動驗證是否到價；指數型 ETF 不設目標價與停損時填 null 並在 target 寫「不適用：指數化長期持有」。
賣出類（trim/sell/swap）的 shares、remaining、net_pl 要用程式算：賣出金額 − 手續費（0.1425% × 設定折扣，最低 fee_min）− 證交稅（ETF 0.1%、債券 ETF 0%、個股 0.3%）− 對應成本。換股要比較兩邊風險報酬與換股成本。
可用現金是 0 時仍要研究，值得的機會寫 `wait`（給 trigger_price 與 price_lo/price_hi），放進等待進場名單。
`wait` 要給 `trigger_price`（到價時伺服器會發訊號，隔天再由 AI 確認）。

ETF 成分資料（資產頁的產業、重疊、台積電曝險用；每週日更新一次，查發行投信官網）：
```sql
select sb_ai('etf_meta', $j$[{"code":"006208","name":"富邦台50","region":"台股","asset":"股票",
  "top":[{"name":"台積電","pct":60.1}],"sectors":[{"name":"半導體","pct":70}],"tsmc":60.1,
  "source":"富邦投信 2026-12-05","asof":"2026-12-05"}]$j$::jsonb);
```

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
1. 讀資料。若今天的 scan 沒成功 → 記 ai_daily 失敗並結束（網站會顯示「尚未完成分析」）。
2. 需要處理的事件（任一個就要查證）：`alert` 訊號、`entry` 到價、`recheck`（價格比上次建議變動 8% 以上）、`recheck_hold`（持股剛異動）、`sb_cand` 出現 14 天內沒研究過且分數在該模型前 3 名的新候選（每天最多研究 2 檔）。
3. 都沒有 → 只寫一筆 daily plan（no_trade=true，headline「今日無須交易」，summary 簡述大盤與持股），記 ai_daily 成功，結束。不在討論串發訊息。
4. 有事件 → 查證最新消息與數據；需要動作就寫 advice（會推播）與 daily plan；不需要就寫 daily plan 說明為什麼不動，新候選研究完寫 `wait` 或 `watch`。在討論串用 3 行內告訴使用者結論。

## 每週流程（週日 08:55）
1. 讀資料與本週所有訊號、過去建議與 `sb_perf` 績效（含 verdict；承認錯誤、說明原因）。比較 AI 建議與 `sb_trade` 使用者實際交易。
2. 逐檔重新評估全部持股：長期持有／維持定期定額／額外加碼／調整每月扣款／暫停投入／分批減碼／全部出清／換股，每檔寫一筆 advice。
3. 每種模型（價值、成長、優質、復甦、回檔、ETF）挑最好的 1 檔，共 2～6 檔深入研究（財報、營收、EPS、毛利率、現金流、估值、法人、產業、技術面）；值得的寫 buy 或 wait，否則 watch 或不寫。
4. 更新 `sb_etf_meta`（持股 ETF 前十大、產業、台積電權重）。
5. 寫 weekly plan（headline、points、next_week、allocation 目標配置，並說明再平衡優先用新資金與定期定額調整，不輕易賣出）。美元債券 ETF 不是緊急預備金。
6. 記 ai_weekly，並在討論串用 5 行內摘要（結論先講）。

## 全市場研究（kind = research，候選大幅更新或使用者要求時）
1. 合併重複入選多模型的股票，看查核結果與持股、年限、資金、配置。
2. 分五類：buy（值得買進）、wait（等待合理價格，給 trigger_price）、watch（長期觀察）寫進 `sb_ai('advice')`；不適合與排除寫在 research plan：
```sql
select sb_ai('plan', $j${"kind":"research","no_trade":true,"payload":{
  "summary":"兩三句結論",
  "priority":["有資金時第 1 優先：…（金額用 sb_calc 算）"],
  "groups":{"unfit":[{"code":"3260","name":"威剛","models":["growth"],"reason":"…"}],
            "exclude":[{"code":"5314","name":"世紀","models":["quality"],"reason":"…"}]}}}$j$::jsonb);
insert into sb_run(job, ok, data_date, note) values ('ai_research', true, current_date, '研究 N 檔：買進 a、等待 b、觀察 c、不適合 d、排除 e');
```
