// 全市場初步篩選（程式規則，不是 AI 研究、不是建議）
// 範圍：證交所＋櫃買中心「當天有成交」的全部股票與 ETF；沒有固定名額，通過條件的全部進入待研究名單。
// 高風險（槓桿反向、商品期貨 ETF、處置／注意股、低價、流動性不足）另外分類，不進一般新手推薦。

const med = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const r1 = x => x == null || !isFinite(x) ? null : +(+x).toFixed(1);

export function etfClass(code, name) {
  if (/[LR]$/.test(code) || /正2|反1|反向|槓桿|2X|兩倍|正向/i.test(name)) return '槓桿反向';
  if (/原油|黃金|白銀|期貨|VIX|美元指數|日圓|黃豆|小麥|商品/.test(name)) return '商品期貨';
  if (/B$/.test(code)) return '債券';
  if (/A$/.test(code)) return '主動式';
  if (/S&P|標普|NASDAQ|那斯達克|美國|美股|費城|道瓊|全球|日本|日經|印度|越南|中國|大陸|滬深|上証|恒生|香港|歐洲|德國|韓國|新興|國際|已開發|亞洲|東協|世界/i.test(name)) return '海外';
  if (/高息|高股息|優息|股利|收益|息收|月月/.test(name)) return '高股息';
  if (/台灣50|臺灣50|台50|中型100|MSCI|市值|領袖|加權|台灣大|臺灣大|摩台|寶島|台股指數/.test(name)) return '市值型';
  return '產業主題';
}
export const RISKY_ETF = new Set(['槓桿反向', '商品期貨']);

// 主函式：回傳候選（每個模型全部通過者）、待研究名單項目、覆蓋統計
export function screen({ T, O, rev, TM, punish = {}, notice = {}, today }) {
  const R = rev ? rev.map : {};
  const markets = [[T.q, T.pe, 'tse'], [O ? O.q : {}, O ? O.pe : null, 'otc']];
  const U = { stock: { tse: 0, otc: 0 }, etf: {}, other: 0, risky: {}, scanned: 0, missing: { no_pe: 0, no_rev: 0, short_hist: 0 } };
  const riskyList = [];
  const cands = []; const add = (model, code, name, score, metrics) => cands.push({ model, code, name, score: +(+score).toFixed(2), metrics });
  // 產業統計（只用通過基本流動性的公司）：營收年增中位數、正成長比例、近 60 日漲跌中位數
  const ind = {};
  const stocks = [];
  for (const [q, pe, mkt] of markets) for (const [code, x] of Object.entries(q || {})) {
    if (!(x.close > 0)) continue;
    if (/^\d{6}$/.test(code) && !/^00/.test(code)) continue; // 權證、牛熊證不在範圍
    if (!/^00\d{2,4}[A-Z]?$/.test(code) && !/^\d{4}$/.test(code)) { U.other++; continue; } // 特別股、存託憑證、ETN 等另計
    U.scanned++;
    const t = (TM && TM[code]) || null;
    const amt = t && t.amt20 != null ? t.amt20 : x.value;
    if (/^00\d{2,4}[A-Z]?$/.test(code)) {
      const cls = etfClass(code, x.name); U.etf[cls] = (U.etf[cls] || 0) + 1;
      if (RISKY_ETF.has(cls)) { U.risky[cls] = (U.risky[cls] || 0) + 1; riskyList.push({ code, name: x.name, why: cls }); continue; }
      if (!(amt >= 1e7)) { U.risky['ETF 成交量太少'] = (U.risky['ETF 成交量太少'] || 0) + 1; riskyList.push({ code, name: x.name, why: 'ETF 成交量太少' }); continue; }
      add('etf', code, x.name, Math.log10(amt) + (t && t.rel60 != null ? t.rel60 / 50 : 0), { close: x.close, value_e: Math.round(amt / 1e6), cls, mkt, dd: t ? t.dd : null, r60: t ? t.r60 : null });
      continue;
    }
    U.stock[mkt]++;
    const why = punish[code] ? '處置股' : notice[code] ? '注意股' : !(x.close >= 10) ? '股價低於 10 元' : !(amt >= 2e7) ? '日成交金額低於 2,000 萬（流動性不足）' : null;
    if (why) { U.risky[why] = (U.risky[why] || 0) + 1; riskyList.push({ code, name: x.name, why }); continue; }
    const v = pe ? pe[code] : null; const r = R[code];
    if (!v || !(v.pe >= 0)) U.missing.no_pe++;
    if (!r) U.missing.no_rev++;
    if (!t || !(t.nd >= 60)) U.missing.short_hist++;
    stocks.push({ code, x, v: v || {}, r, t, mkt });
    if (r && r.ind && isFinite(r.yoy)) { const k = r.ind; (ind[k] = ind[k] || { n: 0, yoy: [], r60: [] }); ind[k].n++; ind[k].yoy.push(r.yoy); if (t && t.r60 != null) ind[k].r60.push(t.r60); }
  }
  const IND = {}; for (const [k, a] of Object.entries(ind)) IND[k] = { n: a.n, yoy: r1(med(a.yoy)), pos: Math.round(a.yoy.filter(y => y > 0).length / a.yoy.length * 100), r60: r1(med(a.r60)) };
  // 同產業本益比中位數
  const indPEl = {}; for (const s of stocks) if (s.r && s.r.ind && s.v.pe > 0 && s.v.pe < 100) (indPEl[s.r.ind] = indPEl[s.r.ind] || []).push(s.v.pe);
  const indPE = Object.fromEntries(Object.entries(indPEl).map(([k, a]) => [k, { med: r1(med(a)), n: a.length }]));

  for (const { code, x, v, r, t, mkt } of stocks) {
    const fin = (r && /金融|保險/.test(r.ind)) || /^28/.test(code);
    const bad = r && isFinite(r.cum) && r.cum <= -20;
    const roe = v.pe > 0 && v.pb > 0 ? +(v.pb / v.pe * 100).toFixed(1) : null;
    const flags = [];
    if (v.yld > 15) flags.push(`殖利率 ${v.yld}% 異常偏高`);
    if (r && r.yoy > 100) flags.push(`月營收年增 ${r.yoy.toFixed(0)}%，可能低基期`);
    if (r && r.cum > 100) flags.push(`累計營收年增 ${r.cum.toFixed(0)}%`);
    if (v.pe > 0 && v.pe < 5) flags.push(`本益比 ${v.pe} 極低，可能是景氣高峰或一次性獲利`);
    if (t && t.r5 > 15) flags.push(`5 日漲 ${t.r5}%，短線過熱`);
    if ((t && t.amt20 || x.value) < 5e7) flags.push('日成交金額低於 5,000 萬，買賣可能比較不容易成交');
    const ip = r && indPE[r.ind];
    const m = { close: x.close, pe: v.pe || null, yld: v.yld ?? null, pb: v.pb || null, roe_est: roe, flags, value_e: Math.round((t && t.amt20 || x.value) / 1e6), mkt, ind: r ? r.ind : null,
      yoy: r && isFinite(r.yoy) ? r1(r.yoy) : null, cum: r && isFinite(r.cum) ? r1(r.cum) : null, ind_pe: ip ? ip.med : null,
      ma20: t ? t.ma20 : null, ma60: t ? t.ma60 : null, dd: t ? t.dd : null, r20: t ? t.r20 : null, r60: t ? t.r60 : null, rel60: t ? t.rel60 : null, vol: t ? t.vol : null };
    const trend = t && t.ma60 && x.close > t.ma20 && t.ma20 > t.ma60 && t.ma60_up;
    const hot = t && (x.close > t.ma20 * 1.12 || t.r5 > 15);
    if (!bad) {
      if (fin ? (v.pb > 0 && v.pb <= 1.2 && v.yld >= 4) : (v.pe > 0 && v.pe <= 15 && v.yld >= 4 && v.pb > 0 && v.pb <= 2))
        add('value', code, x.name, Math.min(v.yld, 10) * 1.5 + (fin ? (1.2 - v.pb) * 8 : (15 - v.pe) * 0.6 + (2 - v.pb) * 2), { ...m, basis: fin ? '金融股用淨值比' : '本益比＋淨值比＋殖利率' });
      const q = !fin && roe >= 15 && v.pe <= 25 && v.yld >= 2;
      if (q) add('quality', code, x.name, roe + Math.min(v.yld, 10) - v.pe / 5, m);
      // 優質回檔：品質或價值條件成立、比一年高點跌 15%～50%
      if ((q || (v.pe > 0 && v.pe <= 15 && v.yld >= 4)) && t && t.nd >= 120 && t.dd <= -15 && t.dd >= -50)
        add('pullback', code, x.name, -t.dd + (roe || 0), { ...m, high52: t.hi });
    }
    if (r && v.pe > 0 && v.pe <= 35 && r.yoy >= 20 && r.cum >= 15 && r.yoy < 500) {
      add('growth', code, x.name, Math.min(r.cum, 100) + Math.min(r.yoy, 100) / 2 - v.pe / 2, m);
      // 中期成長（6～12 個月）：成長＋股價站上季線且季線向上、沒有大回檔
      if (t && t.ma60 && x.close > t.ma60 && t.ma60_up && t.dd > -30 && !hot) add('growth_m', code, x.name, Math.min(r.cum, 100) + (t.rel60 || 0), { ...m, basis: '營收成長＋站上季線（中期成長候選）' });
    }
    if (r && r.yoy >= 15 && r.cum <= 5 && r.cum > -30 && r.mom > 0)
      add('recovery', code, x.name, Math.min(r.yoy, 100) - r.cum, { ...m, basis: v.pe > 0 ? '營收由衰退轉成長' : '營收由衰退轉成長（目前虧損，風險較高）' });
    // 短期波段（1～3 個月）：營收成長是理由、均線多頭、沒有過熱、成交值 ≥ 1 億
    if (r && v.pe > 0 && v.pe <= 40 && r.yoy >= 15 && r.cum >= 5 && r.yoy < 300 && trend && !hot && m.value_e >= 100)
      add('swing', code, x.name, Math.min(r.yoy, 100) / 2 + Math.min(r.cum, 100) / 2 + (t.rel60 || 0), { ...m, basis: '營收成長＋均線多頭排列＋未過熱（只是候選，不是建議）' });
    // 產業轉折（3～6 個月）：所屬產業營收中位數轉正、多數公司成長；個股營收成長且月增、剛站上季線（20 日線穿越 60 日線）
    const I = r && IND[r.ind];
    if (I && I.n >= 5 && I.yoy >= 5 && I.pos >= 55 && r.yoy > 0 && r.mom > 0 && t && t.ma60 && (t.cross || (x.close > t.ma60 && t.r20 > 0 && t.r20 <= 15 && t.rel60 > 0)) && !hot)
      add('turn', code, x.name, I.yoy + Math.min(r.yoy, 100) / 2 + (t.rel60 || 0) / 2, { ...m, ind_yoy: I.yoy, ind_pos: I.pos, basis: `${r.ind}產業營收中位數年增 ${I.yoy}%、${I.pos}% 公司成長＋股價剛轉強` });
  }
  // 待研究名單：每檔合併所有通過的模型，依優先順序排隊（短中期與多模型優先）
  const LBL = { swing: '短期波段', turn: '產業轉折', growth_m: '中期成長', growth: '營收成長', value: '價值低估', quality: '優質合理價', recovery: '景氣復甦', pullback: '優質回檔', etf: 'ETF' };
  const by = {};
  for (const c of cands) { const b = by[c.code] || (by[c.code] = { code: c.code, name: c.name, kind: c.model === 'etf' ? 'etf' : 'stock', mkt: c.metrics.mkt, ind: c.metrics.ind || c.metrics.cls || null, models: [], score: 0, m: c.metrics }); b.models.push(c.model); b.score = Math.max(b.score, c.score); }
  const items = Object.values(by).map(b => {
    const short = b.models.some(x => ['swing', 'turn', 'growth_m'].includes(x));
    const prio = +(b.models.length * 10 + (short ? 15 : 0) + Math.min(b.score, 100) / 10 + (b.kind === 'etf' ? -5 : 0)).toFixed(2);
    const mm = b.m; const bits = [mm.yoy != null ? `營收年增 ${mm.yoy}%` : null, mm.pe ? `本益比 ${mm.pe}` : null, mm.rel60 != null ? `近 60 日比大盤 ${mm.rel60 > 0 ? '+' : ''}${mm.rel60}%` : null, mm.cls || null].filter(Boolean).slice(0, 3);
    return { code: b.code, name: b.name, kind: b.kind, mkt: b.mkt, ind: b.ind, models: b.models, score: b.score, prio, reason: b.models.map(x => LBL[x]).join('、') + (bits.length ? '：' + bits.join('，') : '') };
  });
  const industries = Object.entries(IND).filter(([, a]) => a.n >= 5).map(([k, a]) => ({ ind: k, ...a, passed: items.filter(i => i.ind === k).length })).sort((a, b) => (b.yoy ?? -999) - (a.yoy ?? -999));
  return { cands, items, U, riskyList, industries, indPE };
}
