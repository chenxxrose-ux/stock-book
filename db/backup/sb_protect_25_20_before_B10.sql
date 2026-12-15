-- 備份：B-10 切換前的正式 sb_protect（單檔每 +25 個百分點賣 20%，2026-12-15 上午版本）
-- 用途：可復原紀錄。不要直接執行，除非使用者同意回到舊規則。
-- 對應舊設定 sb_cfg k='protect'：{"a_step":25,"a_frac":20,"amt_step":20000,"dd_min":20000,"dd_pct":25,"dd_amt":5000,"chosen":"2026-12-15 使用者定版：單檔每+25%賣當時持股20%、整體獲利每2萬檢視、回吐預警"}
CREATE OR REPLACE FUNCTION public.sb_protect(p jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  cfg jsonb := coalesce((select v::jsonb from sb_cfg where k='protect'), '{}'::jsonb);
  a_step numeric := coalesce((cfg->>'a_step')::numeric, 25);
  a_frac numeric := coalesce((cfg->>'a_frac')::numeric, 20);
  amt_step numeric := coalesce((cfg->>'amt_step')::numeric, 20000);
  dd_min numeric := coalesce((cfg->>'dd_min')::numeric, 20000);
  dd_pct numeric := coalesce((cfg->>'dd_pct')::numeric, 25);
  dd_amt numeric := coalesce((cfg->>'dd_amt')::numeric, 5000);
  ovr boolean := (p ? 'px'); mk boolean := coalesce((p->>'mark')::boolean, false); src text := coalesce(p->>'src','每日');
  v_d date; H jsonb; tot_cost numeric; tot_mv numeric; tot_upl numeric; pct numeric; real_tot numeric; out_tot numeric; wd_tot numeric;
  pk numeric; pk_d date; gb numeric; bpk numeric; rows jsonb := '[]'::jsonb; e jsonb; new_tp jsonb := '[]'::jsonb;
  c text; sh numeric; px numeric; cst numeric; upl numeric; gp numeric; L int; hd int; st text; note text; tk sb_tp; ts jsonb; n_lvl int;
  q numeric; lim numeric; tick numeric; amt numeric; fee numeric; tax numeric; back numeric; prin numeric; realz numeric; pl jsonb; risk numeric;
  amt_k int; amt_last int; amt_new jsonb := null; dd jsonb := null; dd_last numeric; contrib jsonb; top jsonb;
begin
  if not ovr and not coalesce((p->>'norec')::boolean,false) then perform sb_pnl_rec(null); end if;
  v_d := (select max(d) from sb_pnl where code='_all');
  select jsonb_agg(jsonb_build_object('code',x.code,'name',x.name,'shares',x.shares,'cost',x.cost,'px',x.px,'mv',round(x.shares*x.px,2),'upl',round(x.shares*x.px-x.cost,2),'bond',x.code ~ 'B$') order by x.shares*x.px desc)
    into H
  from (select h.code, h.name, h.shares, h.cost,
           coalesce((p->'px'->>h.code)::numeric, (select q2.px from sb_pnl q2 where q2.d=v_d and q2.code=h.code)) px
        from sb_holding h where h.shares > 0) x where x.px is not null;
  select sum((x->>'cost')::numeric), sum((x->>'mv')::numeric), sum((x->>'upl')::numeric) into tot_cost, tot_mv, tot_upl from jsonb_array_elements(H) x;
  pct := round(tot_upl / nullif(tot_cost,0) * 100, 2);
  select coalesce(sum(t.realized),0), coalesce(sum(t.shares*t.price - coalesce(t.fee,0) - coalesce(t.tax,0)),0) into real_tot, out_tot
    from sb_trade t where t.side='sell' and not coalesce(t.void,false);
  wd_tot := (select coalesce(sum(w.amount),0) from sb_withdraw w where not w.void);
  bpk := greatest(coalesce((select max(z.upl) from sb_pnl z where z.code='_all'), tot_upl), tot_upl);
  select z.upl + coalesce((select sum(t.realized) from sb_trade t where t.side='sell' and not coalesce(t.void,false) and t.date<=z.d),0), z.d into pk, pk_d
    from sb_pnl z where z.code='_all' order by 1 desc, z.d limit 1;
  if pk is null or tot_upl + real_tot > pk then pk := tot_upl + real_tot; pk_d := v_d; end if;
  gb := greatest(pk - (tot_upl + real_tot), 0);

  for e in select * from jsonb_array_elements(H) loop
    c := e->>'code'; sh := (e->>'shares')::numeric; px := (e->>'px')::numeric; cst := (e->>'cost')::numeric; upl := (e->>'upl')::numeric;
    gp := round(upl / nullif(cst,0) * 100, 2); L := greatest(floor(coalesce(gp,0) / a_step)::int, 0); note := null; pl := null; st := '續抱'; hd := 0;
    if (e->>'bond')::boolean then st := '債券不停利';
    else
      hd := coalesce((select max(t.lvl) from sb_tp t where t.code=c and ((sb_tp_state(t))->>'state' in ('已成交','部分成交','略過')
              or (select count(*) from sb_tp t2 where t2.code=c and t2.lvl=t.lvl) >= 2)), 0);
      tk := null;
      select * into tk from sb_tp t where t.code=c and t.status='待執行' order by t.id desc limit 1;
      ts := case when tk.id is null then null else sb_tp_state(tk) end;
      q := greatest(floor(sh * a_frac / 100), 1); tick := case when px < 50 then 0.01 else 0.05 end; lim := floor(px / tick) * tick;
      amt := q * lim; fee := sb_fee(amt, q); tax := sb_tax(amt, c); back := amt - fee - tax; prin := round(cst / sh * q, 0); realz := back - prin;
      risk := greatest(q * (lim - cst / sh * (1 + greatest(L - 1, 0) * a_step / 100)), 0);
      pl := jsonb_build_object('code', c, 'name', e->>'name', 'shares', q, 'hold_shares', sh, 'sell_pct', round(q / sh * 100, 1),
        'gain_pct', gp, 'upl', upl, 'level_pct', L * a_step, 'next_pct', (L + 1) * a_step, 'ref_px', px, 'limit_px', lim, 'amount', amt, 'fee', fee, 'tax', tax,
        'cash_back', back, 'principal_back', prin, 'realized', realz, 'remaining', sh - q, 'review_by', (v_d + 7),
        'risk_back_to_prev', round(risk), 'prev_level_pct', greatest(L - 1, 0) * a_step,
        'weight', round((e->>'mv')::numeric / nullif(tot_mv,0) * 100, 1),
        'weight_after', round(((e->>'mv')::numeric - q * lim) / nullif(tot_mv - q * lim, 0) * 100, 1));
      if ts is not null and ts->>'state' in ('待執行','未成交') then
        if L > tk.lvl and L > hd then
          if mk then update sb_tp set status='已失效', closed_at=now(), note='獲利再跨過 +' || (L * a_step) || '%，改用新的建議（不疊加賣出比例）' where id=tk.id;
            insert into sb_tp(d, code, lvl, src, plan) values (v_d, c, L, src, pl) returning to_jsonb(sb_tp.*) into ts; new_tp := new_tp || ts; end if;
          st := '分批減碼';
        elsif ts->>'state' = '未成交' then
          n_lvl := (select count(*) from sb_tp t where t.code=c and t.lvl=tk.lvl);
          if mk then
            if L >= tk.lvl and n_lvl < 2 then
              update sb_tp set status='已失效', closed_at=now(), note='到期沒有成交，用最新價格重新提醒一次' where id=tk.id;
              insert into sb_tp(d, code, lvl, src, plan) values (v_d, c, tk.lvl, src, pl || jsonb_build_object('level_pct', tk.lvl * a_step, 'reissue', true)) returning to_jsonb(sb_tp.*) into ts; new_tp := new_tp || ts;
            else
              update sb_tp set status='已失效', closed_at=now(), note=case when L < tk.lvl then '到期沒有成交，獲利已回到門檻以下，這次不賣' else '重新提醒後仍沒有成交，這一級不再提醒' end where id=tk.id;
            end if;
          end if;
          st := case when L >= tk.lvl and n_lvl < 2 then '分批減碼' else '續抱' end;
          if st = '續抱' then note := case when L < tk.lvl then '上次的停利建議到期沒有成交，獲利已回到門檻以下，這次不賣' else '上次的停利建議到期沒有成交，這一級不再提醒；到 +' || ((greatest(L, hd, tk.lvl) + 1) * a_step) || '% 會再評估' end; end if;
        else st := '分批減碼'; note := '已發出停利建議，等你執行或記錄交易'; end if;
      elsif L >= 1 and L > hd then
        if mk then insert into sb_tp(d, code, lvl, src, plan) values (v_d, c, L, src, pl) returning to_jsonb(sb_tp.*) into ts; new_tp := new_tp || ts; end if;
        st := '分批減碼';
      elsif gp >= (greatest(L, hd) + 1) * a_step - 5 then st := '觀察停利'; note := '快到 +' || ((greatest(L, hd) + 1) * a_step) || '% 停利門檻';
      elsif hd >= 1 and L <= hd then note := '+' || (hd * a_step) || '% 這一級已處理，到 +' || ((hd + 1) * a_step) || '% 才會再提醒';
      end if;
    end if;
    rows := rows || (e || jsonb_build_object('pct', gp, 'weight', round((e->>'mv')::numeric / nullif(tot_mv,0) * 100, 1), 'level', L,
      'next_pct', case when (e->>'bond')::boolean then null else (greatest(L, hd) + 1) * a_step end,
      'next_px', case when (e->>'bond')::boolean then null else round(cst / sh * (1 + (greatest(L, hd) + 1) * a_step / 100), 2) end,
      'next_gap', case when (e->>'bond')::boolean then null else round(cst * (1 + (greatest(L, hd) + 1) * a_step / 100) - (e->>'mv')::numeric) end,
      'status', st, 'note', note, 'plan', case when (e->>'bond')::boolean then null else pl end));
  end loop;

  amt_k := floor(bpk / amt_step)::int;
  amt_last := (select max(lg.lvl) from sb_protect_log lg where lg.code='_amt');
  if amt_last is null then
    amt_last := greatest(floor(coalesce((select max(z.upl) from sb_pnl z where z.code='_all' and z.d < v_d), 0) / amt_step)::int, 0);
    if mk then insert into sb_protect_log(d, lvl, pct, code, src, plan) values (v_d, amt_last, pct, '_amt', '上線基準', jsonb_build_object('note','上線前已達到的金額，不補發提醒')); end if;
  end if;
  select x into top from jsonb_array_elements(rows) x where not (x->>'bond')::boolean order by (x->>'upl')::numeric desc limit 1;
  if floor(tot_upl / amt_step)::int > amt_last and tot_upl > 0 then
    amt_new := jsonb_build_object('level_amt', floor(tot_upl / amt_step) * amt_step, 'profit', tot_upl, 'top', top - 'plan', 'top_plan', top->'plan');
    if mk then insert into sb_protect_log(d, lvl, pct, code, src, plan) values (v_d, floor(tot_upl / amt_step)::int, pct, '_amt', src, amt_new); end if;
  end if;

  if pk >= dd_min and gb >= pk * dd_pct / 100 and gb >= dd_amt then
    select coalesce(jsonb_agg(jsonb_build_object('code', z.code, 'name', h.name, 'change', round(coalesce((select (x->>'upl')::numeric from jsonb_array_elements(rows) x where x->>'code'=z.code), 0) - z.upl)) order by coalesce((select (x->>'upl')::numeric from jsonb_array_elements(rows) x where x->>'code'=z.code), 0) - z.upl), '[]')
      into contrib from sb_pnl z join sb_holding h on h.code=z.code where z.d=pk_d and z.code<>'_all';
    dd := jsonb_build_object('peak', pk, 'peak_d', pk_d, 'now', tot_upl + real_tot, 'giveback', gb, 'giveback_pct', round(gb / pk * 100), 'contrib', contrib);
    dd_last := (select max((lg.plan->>'peak')::numeric) from sb_protect_log lg where lg.code='_dd');
    if dd_last is null and not exists (select 1 from sb_protect_log lg where lg.code='_dd') then
      if mk then insert into sb_protect_log(d, lvl, pct, code, src, plan) values (v_d, 0, pct, '_dd', '上線基準', dd); end if;
      dd := dd || '{"new":false,"baseline":true}';
    elsif pk >= coalesce(dd_last, 0) + dd_amt then
      dd := dd || '{"new":true}';
      if mk then insert into sb_protect_log(d, lvl, pct, code, src, plan) values (v_d, 0, pct, '_dd', src, dd); end if;
    else dd := dd || '{"new":false}'; end if;
  end if;

  return jsonb_build_object(
    'date', v_d, 'live', ovr, 'track_from', (select min(d) from sb_pnl where code='_all'),
    'cost', tot_cost, 'mv', tot_mv, 'profit', tot_upl, 'pct', pct, 'book_peak', bpk,
    'realized_total', real_tot, 'cashout_total', round(out_tot), 'principal_out', round(out_tot - real_tot), 'withdrawn_total', wd_tot,
    'peak', pk, 'peak_d', pk_d, 'giveback', gb, 'giveback_pct', case when pk > 0 then round(gb/pk*100, 0) end,
    'divs', (select coalesce(sum(t.shares*t.price),0) from sb_trade t where t.side='div' and not coalesce(t.void,false)),
    'next_amt', (greatest(floor(tot_upl / amt_step)::int, coalesce(amt_last, 0)) + 1) * amt_step,
    'new_tp', new_tp, 'amt_review', amt_new, 'review', dd,
    'tps', (select coalesce(jsonb_agg(to_jsonb(t) || sb_tp_state(t) order by t.id desc), '[]') from (select * from sb_tp order by id desc limit 12) t),
    'status', case when exists (select 1 from jsonb_array_elements(rows) r where r->>'status'='分批減碼') then '分批減碼'
                   when exists (select 1 from jsonb_array_elements(rows) r where r->>'status'='觀察停利') then '觀察停利' else '續抱' end,
    'rows', rows,
    'withdraws', (select coalesce(jsonb_agg(to_jsonb(w) order by w.date desc, w.id desc), '[]') from (select * from sb_withdraw where not void order by date desc, id desc limit 10) w),
    'rule', jsonb_build_object('a_step', a_step, 'a_frac', a_frac, 'amt_step', amt_step, 'dd_min', dd_min, 'dd_pct', dd_pct, 'dd_amt', dd_amt));
end $function$;
