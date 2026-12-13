/* 오늘의 바다 — 기상청 전국 해수욕장 날씨 조회서비스(BeachInfoservice) 기반 PWA */
'use strict';
{
const API = 'https://apis.data.go.kr/1360000/BeachInfoservice/';
// 공공데이터포털 일반 인증키. 설정 화면에서 바꿀 수 있습니다.
const DEFAULT_KEY = '096347143cff7eff3824fc06948b357a074cdd337343d1a0068094a688938ea0';
const CACHE_MIN = 10;
const POPULAR = ['해운대', '광안리', '경포', '속초', '대천', '을왕리', '협재', '함덕', '중문', '낙산'];

const $view = document.getElementById('view');
const byNum = new Map(BEACHES.map(b => [b[0], b]));

/* ---------- 공통 유틸 ---------- */
const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate());
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = name => name.replace(/\s*해수욕장$/, '');
const num = v => { const x = parseFloat(v); return Number.isFinite(x) ? x : null; };
const fmtT = d => pad(d.getHours()) + ':' + pad(d.getMinutes());
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};
const apiKey = () => store.get('apiKey', '') || DEFAULT_KEY;

// "202612131430", "2026-12-13 14:30", "1430", "14:30:00" 등 다양한 형식을 Date로
function parseDT(s, baseYmd) {
  const d = String(s ?? '').replace(/\D/g, '');
  let y, mo, da, h, mi;
  if (d.length >= 12) { y = d.slice(0, 4); mo = d.slice(4, 6); da = d.slice(6, 8); h = d.slice(8, 10); mi = d.slice(10, 12); }
  else if (d.length === 4 || d.length === 6) { if (!baseYmd) return null; y = baseYmd.slice(0, 4); mo = baseYmd.slice(4, 6); da = baseYmd.slice(6, 8); h = d.slice(0, 2); mi = d.slice(2, 4); }
  else return null;
  const r = new Date(+y, +mo - 1, +da, +h, +mi);
  return isNaN(r) ? null : r;
}

function dist(lat1, lon1, lat2, lon2) {
  const R = 6371, t = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * t / 2) ** 2 + Math.cos(lat1 * t) * Math.cos(lat2 * t) * Math.sin((lon2 - lon1) * t / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
const fmtKm = k => k < 10 ? k.toFixed(1) + 'km' : Math.round(k) + 'km';

const DIRS = ['북', '북북동', '북동', '동북동', '동', '동남동', '남동', '남남동', '남', '남남서', '남서', '서남서', '서', '서북서', '북서', '북북서'];
const dirName = deg => deg == null ? '' : DIRS[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
const SKY = { 1: '맑음', 3: '구름많음', 4: '흐림' };
const PTY = { 1: '비', 2: '비/눈', 3: '눈', 4: '소나기', 5: '빗방울', 6: '빗방울눈날림', 7: '눈날림' };
const skyText = (sky, pty) => (pty > 0 ? PTY[pty] : SKY[sky]) || '-';

/* ---------- API ---------- */
class ApiError extends Error {}

async function call(op, params, rows = 100) {
  const k = apiKey();
  const q = Object.entries({ numOfRows: rows, pageNo: 1, dataType: 'JSON', ...params })
    .map(([a, b]) => a + '=' + encodeURIComponent(b)).join('&');
  const url = API + op + '?serviceKey=' + (k.includes('%') ? k : encodeURIComponent(k)) + '&' + q;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  let text;
  try {
    const res = await fetch(url, { signal: ctl.signal });
    text = await res.text();
  } catch (e) {
    throw new ApiError(e.name === 'AbortError' ? '응답이 너무 늦어요' : '서버에 연결하지 못했어요');
  } finally { clearTimeout(timer); }
  let j;
  try { j = JSON.parse(text); } catch {
    const m = text.match(/<returnAuthMsg>([^<]*)</) || text.match(/<resultMsg>([^<]*)</) || text.match(/<errMsg>([^<]*)</);
    const msg = m ? m[1] : text.slice(0, 80);
    throw new ApiError(/SERVICE_KEY|KEY/i.test(msg) ? '인증키 오류: ' + msg : msg);
  }
  const head = j?.response?.header || {};
  if (head.resultCode === '03') return [];
  if (head.resultCode && head.resultCode !== '00') throw new ApiError(head.resultMsg || '오류 ' + head.resultCode);
  const it = j?.response?.body?.items?.item;
  return it == null ? [] : Array.isArray(it) ? it : [it];
}

function ultraBase(now) {
  const t = new Date(now - 45 * 60000);
  return { base_date: ymd(t), base_time: pad(t.getHours()) + '30' };
}
function vilBase(now) {
  const t = new Date(now - 15 * 60000);
  let h = t.getHours();
  if (h < 2) { t.setDate(t.getDate() - 1); h = 23; } else h -= (h - 2) % 3;
  return { base_date: ymd(t), base_time: pad(h) + '00' };
}

// 부이 관측(수온/파고): 최근 시각부터 거슬러 올라가며 값이 있는 관측을 찾음
async function buoy(op, field, beach) {
  for (const back of [60, 90, 150]) {
    const t = new Date(Date.now() - back * 60000);
    t.setMinutes(t.getMinutes() < 30 ? 0 : 30);
    const items = await call(op, { beach_num: beach, searchTime: ymd(t) + pad(t.getHours()) + pad(t.getMinutes()) }, 10);
    const ok = items.filter(i => num(i[field]) != null && num(i[field]) > -50);
    if (ok.length) {
      const last = ok[ok.length - 1];
      return { v: num(last[field]), at: parseDT(last.tm)?.getTime() ?? null };
    }
  }
  return null;
}

async function loadBeach(n, force) {
  const ck = 'c' + n;
  const cached = store.get(ck, null);
  const now = Date.now();
  if (!force && cached && now - cached.t < CACHE_MIN * 60000 && cached.d === ymd(new Date())) return cached;

  const today = new Date(), tom = new Date(); tom.setDate(tom.getDate() + 1);
  const jobs = {
    ultra: call('getUltraSrtFcstBeach', { beach_num: n, ...ultraBase(now) }, 100),
    vil: call('getVilageFcstBeach', { beach_num: n, ...vilBase(now) }, 1000),
    tw: buoy('getTwBuoyBeach', 'tw', n),
    wh: buoy('getWhBuoyBeach', 'wh', n),
    tide: call('getTideInfoBeach', { beach_num: n, base_date: ymd(today) }, 10),
    tide2: call('getTideInfoBeach', { beach_num: n, base_date: ymd(tom) }, 10),
    sun: call('getSunInfoBeach', { beach_num: n, base_date: ymd(today) }, 10)
  };
  const keys = Object.keys(jobs);
  const res = await Promise.allSettled(Object.values(jobs));
  const out = { t: now, d: ymd(today), errors: {} };
  res.forEach((r, i) => {
    if (r.status === 'fulfilled') out[keys[i]] = r.value;
    else out.errors[keys[i]] = r.reason?.message || '오류';
  });
  if (Object.keys(out.errors).length < keys.length) store.set(ck, out);
  return out;
}

/* ---------- 데이터 가공 ---------- */
function grid(items) {
  const m = new Map();
  for (const i of items || []) {
    const k = i.fcstDate + i.fcstTime;
    if (!m.has(k)) m.set(k, { k, date: i.fcstDate, time: i.fcstTime });
    m.get(k)[i.category] = i.fcstValue;
  }
  return [...m.values()].sort((a, b) => a.k < b.k ? -1 : 1);
}
const rainMM = v => v == null || /없음/.test(v) ? 0 : (num(String(v).replace(/[^\d.]/g, '')) ?? 0.5);

function tides(data) {
  const pts = [];
  for (const [list, base] of [[data.tide, data.d], [data.tide2, null]]) {
    for (const i of list || []) {
      const at = parseDT(i.tiTime, i.baseDate || base || data.d);
      const lv = num(i.tilevel ?? i.tiLevel);
      if (at && lv != null) pts.push({ at: at.getTime(), lv, type: String(i.tiType || '') });
    }
  }
  pts.sort((a, b) => a.at - b.at);
  const uniq = pts.filter((p, i) => !i || p.at !== pts[i - 1].at);
  uniq.forEach((p, i) => {
    const a = uniq[i - 1], b = uniq[i + 1];
    const ref = [a, b].filter(Boolean);
    p.high = ref.length ? ref.every(r => p.lv > r.lv) : /FT/i.test(p.type);
  });
  return uniq;
}

function sunTimes(data) {
  const s = (data.sun || [])[0];
  if (!s) return null;
  const f = v => {
    const d = String(v ?? '').replace(/\D/g, '');
    const hm = d.length >= 12 ? d.slice(8, 12) : d.slice(0, 4);
    if (hm.length < 4) return null;
    const r = new Date(); r.setHours(+hm.slice(0, 2), +hm.slice(2, 4), 0, 0);
    return r;
  };
  return { rise: f(s.sunrise), set: f(s.sunset) };
}

function build(data) {
  const now = new Date();
  const curKey = ymd(now) + pad(now.getHours()) + '00';
  const V = grid(data.vil), U = grid(data.ultra);
  const vAt = k => V.find(x => x.k === k) || V.find(x => x.k > k) || V[V.length - 1] || {};
  const u0 = U.find(x => x.k >= curKey) || U[0] || {};
  const v0 = vAt(curKey);

  const cur = {
    temp: num(u0.T1H) ?? num(v0.TMP),
    sky: num(u0.SKY) ?? num(v0.SKY),
    pty: num(u0.PTY) ?? num(v0.PTY) ?? 0,
    wind: num(u0.WSD) ?? num(v0.WSD),
    vec: num(u0.VEC) ?? num(v0.VEC),
    reh: num(u0.REH) ?? num(v0.REH),
    lgt: num(u0.LGT) > 0,
    pop: num(v0.POP),
    rain: rainMM(u0.RN1 ?? v0.PCP),
    tw: data.tw?.v ?? null,
    wav: data.wh?.v ?? num(v0.WAV),
    wavObs: data.wh?.v != null
  };

  // 시간별(24시간): 단기예보 + 앞 6시간은 초단기예보로 보정
  const hours = V.filter(x => x.k >= curKey).slice(0, 24).map(x => {
    const u = U.find(y => y.k === x.k) || {};
    return {
      date: x.date, time: x.time,
      temp: num(u.T1H) ?? num(x.TMP), sky: num(u.SKY) ?? num(x.SKY), pty: num(u.PTY) ?? num(x.PTY) ?? 0,
      pop: num(x.POP), wav: num(x.WAV), wind: num(u.WSD) ?? num(x.WSD)
    };
  });
  if (!hours.length) for (const u of U.filter(x => x.k >= curKey)) hours.push({ date: u.date, time: u.time, temp: num(u.T1H), sky: num(u.SKY), pty: num(u.PTY) ?? 0, pop: null, wav: null, wind: num(u.WSD) });

  // 일별 요약
  const byDay = new Map();
  for (const x of V) { if (!byDay.has(x.date)) byDay.set(x.date, []); byDay.get(x.date).push(x); }
  const days = [...byDay.entries()].slice(0, 4).map(([date, xs]) => {
    const t = xs.map(x => num(x.TMP)).filter(v => v != null);
    const tmn = xs.map(x => num(x.TMN)).find(v => v != null), tmx = xs.map(x => num(x.TMX)).find(v => v != null);
    const noon = xs.find(x => x.time === '1200') || xs.find(x => x.time >= '1200') || xs[0];
    const rainy = xs.filter(x => +x.PTY > 0 && x.time >= '0900' && x.time <= '1800');
    return {
      date, min: tmn ?? (t.length ? Math.min(...t) : null), max: tmx ?? (t.length ? Math.max(...t) : null),
      pop: Math.max(0, ...xs.map(x => num(x.POP) ?? 0)),
      wav: Math.max(0, ...xs.map(x => num(x.WAV) ?? 0)),
      sky: num(noon.SKY), pty: rainy.length ? num(rainy[0].PTY) : 0
    };
  });
  return { cur, hours, days, tides: tides(data), sun: sunTimes(data) };
}

/* ---------- 활동 추천 ---------- */
function activities(m) {
  const c = m.cur, now = Date.now(), out = [];
  const wet = c.pty > 0 || c.lgt;
  const t = c.temp, tw = c.tw, wav = c.wav, w = c.wind;

  { // 물놀이
    let lvl, txt;
    const bad = [];
    if (c.lgt) bad.push('낙뢰 예보');
    if (tw != null && tw < 18) bad.push(`수온 ${tw.toFixed(1)}°C로 차가워요`);
    if (wav != null && wav > 1) bad.push(`파고 ${wav.toFixed(1)}m로 높아요`);
    if (w != null && w >= 9) bad.push('바람이 강해요');
    if (c.pty > 0) bad.push(skyText(0, c.pty) + ' 소식');
    if (t != null && t < 20) bad.push(`기온 ${Math.round(t)}°C`);
    if (bad.length) { lvl = 'bad'; txt = bad.slice(0, 2).join(' · '); }
    else if ((tw ?? 0) >= 22 && (wav ?? 9) <= 0.5 && (w ?? 9) < 6 && (t ?? 0) >= 25) { lvl = 'good'; txt = `수온 ${tw.toFixed(1)}°C, 잔잔한 바다`; }
    else { lvl = 'ok'; txt = tw == null ? '수온 관측 없음 · 안전요원 있는 구역에서' : `수온 ${tw.toFixed(1)}°C · 조금 쌀쌀할 수 있어요`; }
    out.push({ id: 'swim', name: '물놀이', lvl, txt });
  }
  { // 서핑
    let lvl, txt;
    if (wav == null) { lvl = 'na'; txt = '파고 정보가 없어요'; }
    else if (c.lgt) { lvl = 'bad'; txt = '낙뢰 예보 — 바다에서 나오세요'; }
    else if (wav < 0.3) { lvl = 'bad'; txt = `파고 ${wav.toFixed(1)}m — 파도가 거의 없어요`; }
    else if (wav < 0.5) { lvl = 'ok'; txt = `파고 ${wav.toFixed(1)}m — 롱보드 입문용`; }
    else if (wav <= 2 && (w ?? 0) < 9) { lvl = 'good'; txt = `파고 ${wav.toFixed(1)}m — 파도 좋아요`; }
    else if (wav <= 2.5) { lvl = 'ok'; txt = `파고 ${wav.toFixed(1)}m — 숙련자 위주`; }
    else { lvl = 'bad'; txt = `파고 ${wav.toFixed(1)}m — 위험해요`; }
    if (lvl !== 'na' && lvl !== 'bad' && tw != null && tw < 20) txt += ` · 웻슈트 필수(수온 ${Math.round(tw)}°)`;
    out.push({ id: 'surf', name: '서핑', lvl, txt });
  }
  { // 산책·피크닉
    let lvl, txt;
    const tt = t == null ? '' : `기온 ${Math.round(t)}°C`;
    const ww = w == null ? '' : `바람 ${w.toFixed(1)}m/s`;
    if (wet) { lvl = 'bad'; txt = (c.lgt ? '낙뢰' : skyText(0, c.pty)) + ' — 우산 챙기세요'; }
    else if ((c.pop ?? 0) >= 60 || (w ?? 0) >= 9 || (t != null && (t < -3 || t > 33))) { lvl = 'bad'; txt = [(c.pop ?? 0) >= 60 ? `강수확률 ${c.pop}%` : '', (w ?? 0) >= 9 ? '강풍' : '', t != null && t < -3 ? '매우 추워요' : '', t != null && t > 33 ? '폭염' : ''].filter(Boolean).join(' · '); }
    else if ((c.pop ?? 0) >= 30 || (w ?? 0) >= 6 || (t != null && (t < 5 || t > 30))) { lvl = 'ok'; txt = [tt, ww].filter(Boolean).join(' · ') + ((t ?? 10) < 5 ? ' · 따뜻하게 입으세요' : (c.pop ?? 0) >= 30 ? ` · 강수확률 ${c.pop}%` : ''); }
    else { lvl = 'good'; txt = [tt, ww].filter(Boolean).join(' · ') + ' · 걷기 좋아요'; }
    out.push({ id: 'walk', name: '해변 산책', lvl, txt });
  }
  { // 갯벌·해루질 (간조)
    const lows = m.tides.filter(p => !p.high && p.at > now - 90 * 60000);
    let lvl, txt;
    if (!m.tides.length) { lvl = 'na'; txt = '물때 정보가 없어요'; }
    else if (!lows.length) { lvl = 'na'; txt = '가까운 간조가 없어요'; }
    else {
      const lo = lows[0], d = new Date(lo.at);
      const day = ymd(d) === ymd(new Date()) ? '오늘' : '내일';
      const hrs = (lo.at - now) / 3600000;
      lvl = wet ? 'ok' : hrs <= 12 ? 'good' : 'ok';
      txt = `${day} ${fmtT(d)} 간조 (${Math.round(lo.lv)}cm) · 전후 2시간이 적기`;
      if (hrs < 0) txt = `지금 간조 무렵이에요 (${fmtT(d)})`;
    }
    out.push({ id: 'flat', name: '갯벌·조개잡이', lvl, txt });
  }
  { // 노을·일출 사진
    let lvl, txt;
    const s = m.sun;
    if (!s || !s.set) { lvl = 'na'; txt = '일몰 정보가 없어요'; }
    else if (now < s.set.getTime()) {
      const k = ymd(s.set) + pad(s.set.getHours()) + '00';
      const h = m.hours.find(x => x.date + x.time >= k);
      const g = new Date(s.set.getTime() - 40 * 60000);
      const sk = h ? h.sky : m.cur.sky, pt = h ? h.pty : m.cur.pty;
      lvl = pt > 0 ? 'bad' : sk === 4 ? 'ok' : 'good';
      txt = `일몰 ${fmtT(s.set)} · 골든아워 ${fmtT(g)}부터` + (h ? ` · ${skyText(sk, pt)}` : '');
    } else {
      lvl = 'ok';
      txt = `오늘 일몰은 지났어요 · 내일 일출 약 ${s.rise ? fmtT(s.rise) : '-'}`;
    }
    out.push({ id: 'sun', name: '노을 사진', lvl, txt });
  }
  return out;
}

/* ---------- 아이콘 (인라인 SVG) ---------- */
const I = {
  sun: '<circle cx="32" cy="32" r="12" fill="#ffc531"/><g stroke="#ffc531" stroke-width="4" stroke-linecap="round"><path d="M32 6v7M32 51v7M6 32h7M51 32h7M13.6 13.6l5 5M45.4 45.4l5 5M13.6 50.4l5-5M45.4 18.6l5-5"/></g>',
  moon: '<path d="M40 10a22 22 0 1 0 14 34A18 18 0 0 1 40 10Z" fill="#ffd66b"/>',
  cloud: '<path d="M20 48h26a11 11 0 0 0 0-22 15 15 0 0 0-28.6 4A9 9 0 0 0 20 48Z" fill="#c6d4dd"/>',
  part: '<circle cx="24" cy="24" r="10" fill="#ffc531"/><g stroke="#ffc531" stroke-width="3.5" stroke-linecap="round"><path d="M24 5v5M5 24h5M10.6 10.6l3.6 3.6M37.4 10.6l-3.6 3.6"/></g><path d="M24 52h24a10 10 0 0 0 0-20 13 13 0 0 0-25 3.5A8.3 8.3 0 0 0 24 52Z" fill="#e3ebf0" stroke="#b5c6d1" stroke-width="1.5"/>',
  rain: '<path d="M18 40h28a10 10 0 0 0 0-20 14 14 0 0 0-26.8 3.5A8.3 8.3 0 0 0 18 40Z" fill="#9fb4c2"/><g stroke="#2f8fd8" stroke-width="4" stroke-linecap="round"><path d="M22 46l-3 8M33 46l-3 8M44 46l-3 8"/></g>',
  snow: '<path d="M18 40h28a10 10 0 0 0 0-20 14 14 0 0 0-26.8 3.5A8.3 8.3 0 0 0 18 40Z" fill="#b8c8d3"/><g fill="#7cc4f2"><circle cx="22" cy="50" r="3.2"/><circle cx="33" cy="54" r="3.2"/><circle cx="44" cy="50" r="3.2"/></g>',
  bolt: '<path d="M18 38h28a10 10 0 0 0 0-20 14 14 0 0 0-26.8 3.5A8.3 8.3 0 0 0 18 38Z" fill="#8ea3b1"/><path d="M34 36l-8 13h7l-4 11 12-16h-7l4-8Z" fill="#ffc531"/>',
  swim: '<circle cx="32" cy="32" r="30" fill="#d9f0fb"/><circle cx="40" cy="20" r="5" fill="#0a6fa8"/><path d="M14 34l12-7 8 5 6-4" stroke="#0a6fa8" stroke-width="4.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M8 44c5 0 5-4 10-4s5 4 10 4 5-4 10-4 5 4 10 4 5-4 8-4" stroke="#0a6fa8" stroke-width="3.5" fill="none" stroke-linecap="round"/>',
  surf: '<circle cx="32" cy="32" r="30" fill="#ffe3db"/><path d="M14 48C22 28 36 14 50 12c-2 14-16 28-36 36Z" fill="#ff5a3c"/><path d="M18 44 46 16" stroke="#fff" stroke-width="2.5"/>',
  walk: '<circle cx="32" cy="32" r="30" fill="#f6e6c4"/><g fill="#8a6a22"><ellipse cx="24" cy="40" rx="5" ry="8"/><ellipse cx="40" cy="26" rx="5" ry="8"/><circle cx="20" cy="29" r="2"/><circle cx="25" cy="28" r="2"/><circle cx="36" cy="15" r="2"/><circle cx="41" cy="14" r="2"/></g>',
  flat: '<circle cx="32" cy="32" r="30" fill="#e5efe4"/><path d="M16 40a16 16 0 0 1 32 0Z" fill="#c98a5a"/><g stroke="#fff" stroke-width="2"><path d="M32 40V25M24 40l-4-11M40 40l4-11"/></g><rect x="12" y="40" width="40" height="6" rx="3" fill="#a06a40"/>',
  sunset: '<circle cx="32" cy="32" r="30" fill="#ffe0c2"/><path d="M14 40a18 18 0 0 1 36 0Z" fill="#ff8a3c"/><path d="M8 44h48M14 50h36" stroke="#ff5a3c" stroke-width="3.5" stroke-linecap="round"/>'
};
const icon = (k, cls = '') => `<svg viewBox="0 0 64 64" class="${cls}" aria-hidden="true">${I[k]}</svg>`;
function wxIcon(sky, pty, hour) {
  if (pty === 3 || pty === 7) return 'snow';
  if (pty === 2 || pty === 6) return 'snow';
  if (pty > 0) return 'rain';
  const night = hour != null && (hour < 6 || hour >= 19);
  if (sky === 4) return 'cloud';
  if (sky === 3) return night ? 'cloud' : 'part';
  return night ? 'moon' : 'sun';
}
const ACT_ICON = { swim: 'swim', surf: 'surf', walk: 'walk', flat: 'flat', sun: 'sunset' };
const LVL = { good: '좋음', ok: '보통', bad: '비추천', na: '정보없음' };

/* ---------- 즐겨찾기 / 최근 ---------- */
const favs = () => store.get('favs', []);
const isFav = n => favs().includes(n);
function toggleFav(n) {
  const f = favs();
  store.set('favs', f.includes(n) ? f.filter(x => x !== n) : [n, ...f]);
}
function pushRecent(n) { store.set('recent', [n, ...store.get('recent', []).filter(x => x !== n)].slice(0, 6)); }

/* ---------- 화면: 홈 ---------- */
let homeQuery = '';
function beachRow(b, extra = '') {
  const f = isFav(b[0]);
  return `<li class="row"><a href="#b${b[0]}"><b>${esc(short(b[1]))}</b><small>${esc(b[1])}${extra ? ' · ' + extra : ''}</small></a>
    <button class="star" data-fav="${b[0]}" aria-pressed="${f}" aria-label="${f ? '즐겨찾기 해제' : '즐겨찾기'}">${f ? '★' : '☆'}</button></li>`;
}

function renderHome() {
  document.title = '오늘의 바다';
  const pos = store.get('pos', null);
  const near = pos ? BEACHES.map(b => [b, dist(pos.lat, pos.lon, b[2], b[3])]).sort((a, b) => a[1] - b[1]).slice(0, 8) : [];
  const fv = favs().map(n => byNum.get(n)).filter(Boolean);
  const rc = store.get('recent', []).map(n => byNum.get(n)).filter(b => b && !isFav(b[0])).slice(0, 4);
  const pop = POPULAR.map(p => BEACHES.find(b => b[1].startsWith(p))).filter(Boolean);
  const dk = b => pos ? fmtKm(dist(pos.lat, pos.lon, b[2], b[3])) : '';

  $view.innerHTML = `
  <section class="hero">
    <h1>오늘, 어느 바다로<br>갈까요?</h1>
    <p>전국 해수욕장 ${BEACHES.length}곳의 수온·파고·물때·날씨로 지금 바다에서 뭘 하기 좋은지 알려드려요.</p>
    <form class="search" id="sf" role="search">
      <input id="q" type="search" placeholder="해수욕장 이름 (예: 경포, 함덕)" autocomplete="off" value="${esc(homeQuery)}" aria-label="해수욕장 검색">
    </form>
    <div style="margin-top:10px"><button class="btn light" id="loc" type="button">◎ 내 주변 해수욕장 찾기</button></div>
    <svg class="waves" viewBox="0 0 400 46" preserveAspectRatio="none" aria-hidden="true"><path d="M0 22c40-14 60-14 100 0s60 14 100 0 60-14 100 0 60 14 100 0v24H0Z" fill="var(--bg)"/></svg>
  </section>
  <div id="res"></div>
  <div id="home-rest">
    <h2>즐겨찾기</h2>
    ${fv.length ? `<ul class="list">${fv.map(b => beachRow(b, dk(b))).join('')}</ul>` : '<p class="empty">해수욕장 화면에서 ☆를 누르면 여기 모여요.</p>'}
    ${near.length ? `<h2>내 주변</h2><ul class="list">${near.map(([b, d]) => beachRow(b, fmtKm(d))).join('')}</ul>` : ''}
    ${rc.length ? `<h2>최근 본 곳</h2><ul class="list">${rc.map(b => beachRow(b, dk(b))).join('')}</ul>` : ''}
    <h2>인기 해수욕장</h2>
    <div class="chips scroll">${pop.map(b => `<a class="chip" href="#b${b[0]}">${esc(short(b[1]))}</a>`).join('')}</div>
  </div>`;
  const q = document.getElementById('q');
  q.addEventListener('input', () => { homeQuery = q.value; showResults(); });
  document.getElementById('sf').addEventListener('submit', e => { e.preventDefault(); const a = document.querySelector('#res a'); if (a) location.hash = a.getAttribute('href'); });
  document.getElementById('loc').addEventListener('click', locate);
  if (homeQuery) showResults();
}

function showResults() {
  const res = document.getElementById('res'), rest = document.getElementById('home-rest');
  const s = homeQuery.trim().replace(/\s+/g, '');
  if (!s) { res.innerHTML = ''; rest.hidden = false; return; }
  const hits = BEACHES.filter(b => b[1].replace(/\s+/g, '').includes(s)).slice(0, 40);
  rest.hidden = true;
  res.innerHTML = `<h2>검색 결과 ${hits.length}곳</h2>` + (hits.length ? `<ul class="list">${hits.map(b => beachRow(b)).join('')}</ul>` : '<p class="empty">찾는 해수욕장이 없어요. 이름 일부만 입력해 보세요.</p>');
}

function locate() {
  const btn = document.getElementById('loc');
  if (!navigator.geolocation) { btn.textContent = '이 기기에선 위치를 쓸 수 없어요'; return; }
  btn.textContent = '위치 확인 중…';
  navigator.geolocation.getCurrentPosition(p => {
    store.set('pos', { lat: p.coords.latitude, lon: p.coords.longitude });
    renderHome();
    document.querySelector('#home-rest h2:nth-of-type(2)')?.scrollIntoView({ behavior: 'smooth' });
  }, () => { btn.textContent = '위치 권한을 허용해 주세요'; }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 });
}

/* ---------- 화면: 해수욕장 상세 ---------- */
let reqId = 0;
async function renderBeach(n, force) {
  const b = byNum.get(n);
  if (!b) { location.hash = ''; return; }
  document.title = short(b[1]) + ' · 오늘의 바다';
  pushRecent(n);
  const my = ++reqId;
  const pos = store.get('pos', null);
  const dk = pos ? ' · 여기서 ' + fmtKm(dist(pos.lat, pos.lon, b[2], b[3])) : '';
  const head = `<section class="dhead"><a class="back" href="#">‹ 목록</a>
    <div class="dtitle"><div><h1>${esc(short(b[1]))}</h1><div class="muted" style="color:#cfe6f3">${esc(b[1])}${dk}</div></div>
    <button class="star" data-fav="${n}" aria-pressed="${isFav(n)}" aria-label="즐겨찾기">${isFav(n) ? '★' : '☆'}</button></div>`;
  $view.innerHTML = head + `<div class="now"></div></section><div class="load"><div class="spin"></div>기상청 자료를 불러오는 중…</div>`;
  window.scrollTo(0, 0);

  const data = await loadBeach(n, force);
  if (my !== reqId) return;
  const errs = Object.keys(data.errors);
  if (errs.length === 7) {
    const first = Object.values(data.errors)[0];
    $view.innerHTML = head + `<div class="now"></div></section>
      <div class="err"><b>자료를 받지 못했어요.</b><br>${esc(first)}<br><span class="muted">인터넷 연결과 인증키(⚙ 설정)를 확인해 주세요. 공공데이터포털에서 키 발급 직후에는 승인까지 1~2시간 걸릴 수 있어요.</span></div>
      <div class="foot"><button class="btn" id="re">다시 시도</button></div>`;
    document.getElementById('re').onclick = () => renderBeach(n, true);
    return;
  }

  const m = build(data);
  const c = m.cur, acts = activities(m), nowH = new Date().getHours();
  const good = acts.filter(a => a.lvl === 'good');
  let title, sub;
  if (c.lgt) { title = '낙뢰 예보가 있어요. 해변을 피하세요'; sub = '실내에서 바다를 즐기세요'; }
  else if (good.length) { title = '지금 ' + good.slice(0, 2).map(a => a.name).join('·') + ' 하기 좋아요' + (good.length > 2 ? ` (외 ${good.length - 2}가지)` : ''); sub = good[0].txt; }
  else { const why = acts.find(a => a.lvl === 'bad'); title = '오늘은 바다 구경 위주로 추천해요'; sub = why ? why.txt : '조건이 무난해요'; }

  const stat = (label, v, unit, note = '') => `<div class="stat"><small>${label}</small><b>${v ?? '-'}</b>${v != null ? `<i>${unit}</i>` : ''}${note ? `<small>${note}</small>` : ''}</div>`;
  const ago = t => { if (!t) return ''; const mm = Math.round((Date.now() - t) / 60000); return mm < 60 ? `${mm}분 전 관측` : `${Math.round(mm / 60)}시간 전 관측`; };

  let lastDate = null;
  const hoursHtml = m.hours.map(h => {
    let sep = '';
    if (lastDate && h.date !== lastDate) sep = `<div class="hr d">${+h.date.slice(6)}일</div>`;
    lastDate = h.date;
    const hh = +h.time.slice(0, 2);
    return sep + `<div class="hr"><div>${hh}시</div>${icon(wxIcon(h.sky, h.pty, hh))}<b>${h.temp != null ? Math.round(h.temp) + '°' : '-'}</b>
      <div class="p">${h.pop != null ? '☂ ' + h.pop + '%' : '&nbsp;'}</div><div class="w">${h.wav != null ? '〰 ' + h.wav + 'm' : (h.wind != null ? h.wind + 'm/s' : '')}</div></div>`;
  }).join('');

  const wk = ['일', '월', '화', '수', '목', '금', '토'];
  const daysHtml = m.days.map((d, i) => {
    const dt = new Date(+d.date.slice(0, 4), +d.date.slice(4, 6) - 1, +d.date.slice(6));
    const label = i === 0 && d.date === ymd(new Date()) ? '오늘' : ['오늘', '내일', '모레', '글피'][Math.round((dt - new Date(new Date().setHours(0, 0, 0, 0))) / 86400000)] || wk[dt.getDay()];
    return `<div class="day"><div><b>${label}</b><div class="muted">${dt.getMonth() + 1}/${dt.getDate()} ${wk[dt.getDay()]}</div></div>${icon(wxIcon(d.sky, d.pty, 12))}
      <div class="rng">${skyText(d.sky, d.pty)} · ☂ ${d.pop}%${d.wav ? ` · 파고 ~${d.wav}m` : ''}</div>
      <div class="rng"><b>${d.min != null ? Math.round(d.min) : '-'}°</b> / <b>${d.max != null ? Math.round(d.max) : '-'}°</b></div></div>`;
  }).join('');

  const todayTides = m.tides.filter(p => ymd(new Date(p.at)) === ymd(new Date()));
  const upd = new Date(data.t);
  $view.innerHTML = head + `
    <div class="now">${icon(wxIcon(c.sky, c.pty, nowH), 'ico')}
      <div class="temp">${c.temp != null ? Math.round(c.temp) + '°' : '-'}</div>
      <div class="sky">${skyText(c.sky, c.pty)}${c.wind != null ? ` · ${dirName(c.vec)}풍 ${c.wind.toFixed(1)}m/s` : ''}</div></div>
    <div class="verdict"><b>${esc(title)}</b><span>${esc(sub)}</span></div></section>

    <div class="stats">
      ${stat('수온', c.tw != null ? c.tw.toFixed(1) : null, '°C', ago(data.tw?.at))}
      ${stat('파고', c.wav != null ? c.wav.toFixed(1) : null, 'm', c.wavObs ? ago(data.wh?.at) : (c.wav != null ? '예보값' : ''))}
      ${stat('바람', c.wind != null ? c.wind.toFixed(1) : null, 'm/s', c.vec != null ? dirName(c.vec) + '풍' : '')}
      ${stat('강수확률', c.pop, '%')}
      ${stat('습도', c.reh, '%')}
      ${stat('강수량', c.rain ? c.rain : 0, 'mm', '1시간')}
    </div>

    <h2>지금 하기 좋은 것</h2>
    <div class="acts">${acts.map(a => `<div class="act">${icon(ACT_ICON[a.id])}<div><h3>${a.name}</h3><p>${esc(a.txt)}</p></div><span class="tag ${a.lvl}">${LVL[a.lvl]}</span></div>`).join('')}</div>

    ${m.hours.length ? `<h2>시간별 예보</h2><div class="hours scroll">${hoursHtml}</div>` : ''}

    <h2>오늘의 물때</h2>
    ${m.tides.length ? `<div class="tide"><svg id="tsvg" role="img" aria-label="오늘 조석 곡선"></svg>
      <div class="tlist">${todayTides.map(p => `<span>${p.high ? '▲ 만조' : '▼ 간조'} <b>${fmtT(new Date(p.at))}</b> ${Math.round(p.lv)}cm</span>`).join('')}</div></div>`
      : '<p class="empty">이 해수욕장의 물때 정보가 없어요.</p>'}

    ${m.sun ? `<h2>해 뜨고 지는 시간</h2><div class="sun">
      ${stat('일출', m.sun.rise ? fmtT(m.sun.rise) : null, '')}
      ${stat('일몰', m.sun.set ? fmtT(m.sun.set) : null, '')}</div>` : ''}

    ${m.days.length ? `<h2>며칠간 바다</h2><div class="days">${daysHtml}</div>` : ''}

    ${errs.length ? `<p class="err">일부 자료를 받지 못했어요 (${errs.map(e => ({ ultra: '초단기예보', vil: '단기예보', tw: '수온', wh: '파고', tide: '물때', tide2: '내일 물때', sun: '일출몰' })[e]).join(', ')}).</p>` : ''}
    <div class="foot"><span class="muted">기상청 자료 · ${fmtT(upd)} 업데이트</span><button class="btn ghost" id="re">↻ 새로고침</button></div>`;
  document.getElementById('re').onclick = () => renderBeach(n, true);
  const svg = document.getElementById('tsvg');
  if (svg) { tideObs?.disconnect(); tideObs = new ResizeObserver(() => drawTide(svg, m.tides)); tideObs.observe(svg); }
}
let tideObs = null;

function drawTide(svg, pts) {
  const W = svg.clientWidth || 320, H = 150, padT = 26, padB = 22;
  const d0 = new Date(); d0.setHours(0, 0, 0, 0);
  const t0 = d0.getTime(), t1 = t0 + 86400000;
  // 앞뒤 극값이 없으면 반주기(약 6시간 12분) 바깥에 대칭 가정
  const P = pts.slice();
  if (P.length >= 2) {
    const half = 372 * 60000;
    if (P[0].at > t0) P.unshift({ at: P[0].at - half, lv: P[1].lv });
    if (P[P.length - 1].at < t1) P.push({ at: P[P.length - 1].at + half, lv: P[P.length - 2].lv });
  }
  const lvAt = t => {
    if (P.length < 2) return P[0]?.lv ?? 0;
    let i = P.findIndex(p => p.at >= t);
    if (i === -1) return P[P.length - 1].lv; if (i === 0) return P[0].lv;
    const a = P[i - 1], b = P[i], f = (t - a.at) / (b.at - a.at);
    return a.lv + (b.lv - a.lv) * (1 - Math.cos(Math.PI * f)) / 2;
  };
  const samples = [];
  for (let k = 0; k <= 96; k++) { const t = t0 + k * 900000; samples.push([t, lvAt(t)]); }
  const lvs = samples.map(s => s[1]);
  const lo = Math.min(...lvs), hi = Math.max(...lvs), span = hi - lo || 1;
  const x = t => (t - t0) / 86400000 * W;
  const y = v => padT + (1 - (v - lo) / span) * (H - padT - padB);
  const line = samples.map((s, i) => (i ? 'L' : 'M') + x(s[0]).toFixed(1) + ' ' + y(s[1]).toFixed(1)).join('');
  const nowX = x(Date.now());
  const marks = pts.filter(p => p.at >= t0 && p.at < t1).map(p => {
    const px = Math.min(Math.max(x(p.at), 22), W - 22), py = y(p.lv);
    return `<circle cx="${x(p.at)}" cy="${py}" r="4" fill="${p.high ? '#0a6fa8' : '#ff5a3c'}"/>
      <text x="${px}" y="${p.high ? py - 9 : py + 16}" text-anchor="middle" font-size="12" font-weight="700" fill="currentColor">${fmtT(new Date(p.at))}</text>`;
  }).join('');
  const ticks = [0, 6, 12, 18, 24].map(h => `<text x="${Math.min(Math.max(x(t0 + h * 3600000), 10), W - 10)}" y="${H - 4}" text-anchor="middle" font-size="11" fill="currentColor" opacity=".55">${h}시</text>`).join('');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = `<path d="${line}L${W} ${H - padB}L0 ${H - padB}Z" fill="#0a6fa8" opacity=".16"/>
    <path d="${line}" fill="none" stroke="#0a6fa8" stroke-width="2.5"/>
    ${nowX >= 0 && nowX <= W ? `<line x1="${nowX}" x2="${nowX}" y1="${padT - 14}" y2="${H - padB}" stroke="#ff5a3c" stroke-width="2" stroke-dasharray="4 3"/><text x="${Math.min(Math.max(nowX, 16), W - 16)}" y="${padT - 16}" text-anchor="middle" font-size="11" font-weight="700" fill="#ff5a3c">지금</text>` : ''}
    ${marks}${ticks}`;
}

/* ---------- 화면: 설정 ---------- */
function renderSetup() {
  document.title = '설정 · 오늘의 바다';
  const cur = store.get('apiKey', '');
  $view.innerHTML = `<h2 style="margin-top:20px">설정</h2>
  <form class="form" id="kf">
    <label for="key">공공데이터포털 인증키</label>
    <input id="key" autocomplete="off" spellcheck="false" placeholder="비워두면 기본 키 사용" value="${esc(cur)}">
    <p class="note">기상청_전국 해수욕장 날씨 조회서비스의 ‘일반 인증키’를 넣으세요. 입력한 키는 이 기기에만 저장돼요.</p>
    <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" type="submit">저장</button><button class="btn ghost" type="button" id="clr">캐시 지우기</button><a class="btn ghost" href="#">돌아가기</a></div>
    <p class="note" id="msg" role="status"></p>
    <p class="note">자료: 기상청 전국 해수욕장 날씨 조회서비스(초단기·단기예보, 부이 수온·파고, 조석, 일출몰). 판단 기준은 참고용이에요. 실제 입수는 현장 안전요원 안내를 따르세요.</p>
  </form>`;
  document.getElementById('kf').addEventListener('submit', e => {
    e.preventDefault();
    store.set('apiKey', document.getElementById('key').value.trim());
    clearCache();
    document.getElementById('msg').textContent = '저장했어요.';
  });
  document.getElementById('clr').onclick = () => { clearCache(); document.getElementById('msg').textContent = '캐시를 지웠어요.'; };
}
function clearCache() { try { Object.keys(localStorage).filter(k => /^c\d+$/.test(k)).forEach(k => localStorage.removeItem(k)); } catch {} }

/* ---------- 라우팅 ---------- */
function route() {
  tideObs?.disconnect();
  const h = location.hash.slice(1);
  const m = h.match(/^b(\d+)$/);
  if (m) renderBeach(+m[1]);
  else if (h === 'setup') renderSetup();
  else renderHome();
}
document.addEventListener('click', e => {
  const s = e.target.closest('[data-fav]');
  if (!s) return;
  e.preventDefault();
  const n = +s.dataset.fav;
  toggleFav(n);
  const f = isFav(n);
  document.querySelectorAll(`[data-fav="${n}"]`).forEach(x => { x.setAttribute('aria-pressed', f); x.textContent = f ? '★' : '☆'; });
});
window.addEventListener('hashchange', route);
route();

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
