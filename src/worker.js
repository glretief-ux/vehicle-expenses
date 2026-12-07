// Vehicle Expenses - Cloudflare Worker + D1
// Say "add 1200 in petrol" -> stored. Dashboard at "/".
// Bindings needed: DB (D1), secret API_TOKEN. Optional vars: CURRENCY, TIMEZONE.

const CATEGORIES = [
  ['Fuel', /\b(petrol|fuel|viel|vuel|vuul|diesel|gas|gasoline|fill[- ]?up|filling|tank)\b/],
  ['Service', /\b(service|servicing|oil change|oil|grease|filters?)\b/],
  ['Tyres', /\b(tyres?|tires?|alignment|balancing)\b/],
  ['Repairs', /\b(repairs?|repaired|mechanic|garage|brakes?|battery|clutch|gearbox|exhaust|windscreen|shocks?|parts?|fix|fixed)\b/],
  ['Insurance', /\b(insurance|insured|premium)\b/],
  ['Licence', /\b(licen[cs]e|licen[cs]ing|registration|roadworthy|disc)\b/],
  ['Tolls & Parking', /\b(tolls?|parking|e-?tag)\b/],
  ['Washing', /\b(car ?wash|wash|valet|polish|detailing)\b/],
  ['Fines', /\b(fines?|tickets?|speeding)\b/],
];

const NUM = '(\\d{1,3}(?:[,\\s]\\d{3})+(?:\\.\\d+)?|\\d+(?:[.,]\\d+)?)';

function toNum(s) {
  s = String(s).trim();
  if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(',', '.'); // 12,50 -> 12.50
  else s = s.replace(/[,\s]/g, '');
  return parseFloat(s);
}


const SMALL = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

// Watch dictation often writes 1200 as "one 200", "one and 200" or "twelve hundred".
function fixSpokenNumbers(t) {
  // Afrikaans/Dutch number words that dictation produces with an accent
  t = t.replace(/\b(een|ein)\b/g, 'one').replace(/\btwee\b/g, 'two').replace(/\bdrie\b/g, 'three').replace(/\bvier\b/g, 'four').replace(/\bvyf\b/g, 'five');
  // "one two hundred" = twelve hundred = 1200
  t = t.replace(/\bone\s+(two|three|four|five|six|seven|eight|nine)\s+hundred\b/g, (m, n) => String((10 + SMALL[n]) * 100));
  // "one 200", "one and 200", "twelve 200" -> 1200
  t = t.replace(/\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen)\s+(?:and\s+)?(\d{3})\b/g, (m, w, d) => String(SMALL[w]) + d);
  // "1 and 200" -> 1200
  t = t.replace(/\b(\d{1,3})\s+and\s+(\d{3})\b/g, '$1$2');
  // fully spelled-out numbers, only when no digits are present
  if (!/\d/.test(t)) {
    const words = t.split(/\s+/);
    const out = [];
    let i = 0;
    const isNum = (w) => w in SMALL || w in TENS || w === 'hundred' || w === 'thousand';
    while (i < words.length) {
      if (isNum(words[i])) {
        let total = 0, cur = 0, j = i;
        while (j < words.length && (isNum(words[j]) || (words[j] === 'and' && j + 1 < words.length && isNum(words[j + 1])))) {
          const w = words[j];
          if (w in SMALL) cur += SMALL[w];
          else if (w in TENS) cur += TENS[w];
          else if (w === 'hundred') cur = (cur || 1) * 100;
          else if (w === 'thousand') { total += (cur || 1) * 1000; cur = 0; }
          j++;
        }
        out.push(String(total + cur));
        i = j;
      } else { out.push(words[i]); i++; }
    }
    t = out.join(' ');
  }
  return t;
}

// Turns dictated text into a structured expense (or an undo command).
export function parseExpense(input) {
  let t = String(input || '').toLowerCase().replace(/[€$£]/g, ' ').trim();
  if (!t) return { error: 'I heard nothing. Say for example: add 1200 in petrol.' };
  if (/^(undo|delete (the )?last|remove (the )?last|cancel (the )?last)/.test(t)) return { action: 'undo' };

  t = fixSpokenNumbers(t);
  let daysAgo = 0;
  if (/\byesterday\b/.test(t)) { daysAgo = 1; t = t.replace(/\byesterday\b/g, ' '); }
  t = t.replace(/\btoday\b/g, ' ');

  let odometer = null, litres = null;
  t = t.replace(new RegExp(NUM + '\\s*(?:km|kms|kilometres|kilometers)\\b'), (m, n) => { odometer = Math.round(toNum(n)); return ' '; });
  t = t.replace(new RegExp(NUM + '\\s*(?:litres?|liters?|ltrs?|l)\\b'), (m, n) => { litres = toNum(n); return ' '; });

  const m = t.match(new RegExp(NUM));
  let amount;
  if (m) {
    amount = toNum(m[1]);
    t = t.replace(m[0], ' ');
  } else if (litres != null) {
    amount = litres; // only one number was said, and it was heard as litres: treat it as the amount
    litres = null;
  } else {
    return { error: 'I did not catch an amount. Say for example: add 1200 in petrol.' };
  }
  if (!(amount > 0) || amount > 10000000) return { error: 'That amount looks wrong: ' + amount };

  let category = 'Other';
  for (const [name, re] of CATEGORIES) if (re.test(t)) { category = name; break; }

  const filler = /\b(at|add|added|adding|spend|spent|paid|pay|expense|for|on|in|of|the|a|an|my|car|to|rand|rands|euros?|dollars?|r)\b/g;
  const note = t.replace(filler, ' ').replace(/[^\p{L}\p{N}\s&'-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);

  return { amount, category, note: note || null, odometer, litres, daysAgo };
}

function dayInTz(tz, daysAgo) {
  const d = new Date(Date.now() - (daysAgo || 0) * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

function authorised(request, env) {
  const given = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const real = env.API_TOKEN || '';
  if (!real || given.length !== real.length) return false;
  let diff = 0;
  for (let i = 0; i < real.length; i++) diff |= given.charCodeAt(i) ^ real.charCodeAt(i);
  return diff === 0;
}

let ready = false;
async function init(env) {
  if (ready) return;
  await env.DB.prepare(
    'CREATE TABLE IF NOT EXISTS expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, amount REAL NOT NULL, category TEXT NOT NULL, note TEXT, vehicle TEXT, odometer INTEGER, litres REAL, day TEXT NOT NULL, created_at TEXT NOT NULL, raw TEXT)'
  ).run();
  await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_expenses_day ON expenses(day)').run();
  ready = true;
}

const money = (env, n) => (env.CURRENCY || 'R') + Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });

async function totals(env, prefix) {
  const r = await env.DB.prepare('SELECT COALESCE(SUM(amount),0) AS total, COUNT(*) AS n FROM expenses WHERE day LIKE ?').bind(prefix + '%').first();
  return { total: r.total, count: r.n };
}

async function handleAdd(request, env, tz) {
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const raw = body.text != null ? String(body.text) : '';
  let p;
  if (body.amount != null && !raw) {
    p = { amount: Number(body.amount), category: body.category || 'Other', note: body.note || null, odometer: body.odometer || null, litres: body.litres || null, daysAgo: 0 };
    if (!(p.amount > 0)) return json({ ok: false, say: 'Invalid amount.' }, 400);
  } else {
    p = parseExpense(raw);
  }
  if (p.error) return json({ ok: false, say: p.error }, 400);

  if (p.action === 'undo') {
    const last = await env.DB.prepare('SELECT id, amount, category FROM expenses ORDER BY id DESC LIMIT 1').first();
    if (!last) return json({ ok: true, say: 'Nothing to undo.' });
    await env.DB.prepare('DELETE FROM expenses WHERE id = ?').bind(last.id).run();
    return json({ ok: true, say: 'Removed ' + money(env, last.amount) + ' ' + last.category + '.' });
  }

  const day = dayInTz(tz, p.daysAgo);
  const vehicle = body.vehicle ? String(body.vehicle).slice(0, 40) : null;
  await env.DB.prepare('INSERT INTO expenses (amount, category, note, vehicle, odometer, litres, day, created_at, raw) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(p.amount, p.category, p.note, vehicle, p.odometer, p.litres, day, new Date().toISOString(), raw || null).run();
  const month = await totals(env, day.slice(0, 7));
  return json({
    ok: true,
    say: 'Added ' + money(env, p.amount) + ' ' + p.category + '. This month: ' + money(env, month.total) + '.',
    entry: { amount: p.amount, category: p.category, note: p.note, day },
    month_total: month.total,
  });
}

async function handleSummary(env, tz) {
  const today = dayInTz(tz, 0);
  const [month, year, all] = await Promise.all([totals(env, today.slice(0, 7)), totals(env, today.slice(0, 4)), totals(env, '')]);
  const cat = async (prefix) => (await env.DB.prepare('SELECT category, SUM(amount) AS total, COUNT(*) AS n FROM expenses WHERE day LIKE ? GROUP BY category ORDER BY total DESC').bind(prefix + '%').all()).results;
  const [catMonth, catYear] = await Promise.all([cat(today.slice(0, 7)), cat(today.slice(0, 4))]);
  const months = (await env.DB.prepare('SELECT substr(day,1,7) AS month, SUM(amount) AS total FROM expenses GROUP BY month ORDER BY month DESC LIMIT 12').all()).results;
  const recent = (await env.DB.prepare('SELECT id, amount, category, note, vehicle, odometer, litres, day FROM expenses ORDER BY day DESC, id DESC LIMIT 50').all()).results;
  return json({ today, currency: env.CURRENCY || 'R', month, year, all, catMonth, catYear, months, recent });
}

async function handleCsv(env) {
  const rows = (await env.DB.prepare('SELECT id, day, category, amount, note, vehicle, odometer, litres FROM expenses ORDER BY day, id').all()).results;
  const esc = (v) => (v == null ? '' : '"' + String(v).replace(/"/g, '""') + '"');
  const head = 'id,date,category,amount,note,vehicle,odometer,litres';
  const body = rows.map((r) => [r.id, r.day, r.category, r.amount, r.note, r.vehicle, r.odometer, r.litres].map(esc).join(',')).join('\n');
  return new Response(head + '\n' + body + '\n', { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="vehicle-expenses.csv"' } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const tz = env.TIMEZONE || 'Africa/Johannesburg';
    if (request.method === 'GET' && url.pathname === '/') {
      return new Response(PAGE.replace('__CUR__', JSON.stringify(env.CURRENCY || 'R')), {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
      });
    }
    if (!url.pathname.startsWith('/api/')) return new Response('Not found', { status: 404 });
    if (!authorised(request, env)) return json({ ok: false, say: 'Not authorised.' }, 401);
    try {
      await init(env);
      if (request.method === 'POST' && url.pathname === '/api/add') return await handleAdd(request, env, tz);
      if (request.method === 'GET' && url.pathname === '/api/summary') return await handleSummary(env, tz);
      if (request.method === 'GET' && url.pathname === '/api/export.csv') return await handleCsv(env);
      const del = url.pathname.match(/^\/api\/expenses\/(\d+)$/);
      if (request.method === 'DELETE' && del) {
        await env.DB.prepare('DELETE FROM expenses WHERE id = ?').bind(Number(del[1])).run();
        return json({ ok: true });
      }
      return json({ ok: false, say: 'Unknown endpoint.' }, 404);
    } catch (e) {
      return json({ ok: false, say: 'Server error: ' + (e && e.message ? e.message : e) }, 500);
    }
  },
};

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#0b1020">
<meta name="apple-mobile-web-app-capable" content="yes">
<title>Vehicle Expenses</title>
<style>
:root{--bg:#0b1020;--card:#151b30;--ink:#f1f4ff;--mute:#8e99b8;--line:#232b47}
*{box-sizing:border-box}
body{margin:0;background:radial-gradient(1200px 600px at 10% -10%,#1d2a6b55,transparent),radial-gradient(900px 500px at 100% 0,#7b2ff755,transparent),var(--bg);color:var(--ink);font:16px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;padding:0 0 40px;min-height:100vh}
.wrap{max-width:780px;margin:auto;padding:0 16px}
header{padding:calc(env(safe-area-inset-top) + 22px) 0 6px;display:flex;align-items:center;gap:12px}
.logo{width:44px;height:44px;border-radius:14px;background:linear-gradient(135deg,#ff7a18,#ff3d81);display:grid;place-items:center;font-size:24px;box-shadow:0 6px 18px #ff3d8155}
h1{font-size:22px;margin:0;letter-spacing:-.01em}
.sub{color:var(--mute);font-size:13px}
.add{margin:16px 0 4px;display:flex;gap:8px;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:8px}
.add input{flex:1;background:transparent;border:0;color:var(--ink);font-size:16px;padding:10px 12px;outline:none;min-width:0}
.add button{background:linear-gradient(135deg,#00c6ff,#7b2ff7);color:#fff;border:0;border-radius:12px;padding:10px 20px;font-weight:700;font-size:15px}
#msg{min-height:22px;margin:8px 4px;font-size:14px;color:#4ade80}
#msg.err{color:#ff6b81}
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-top:6px}
.stat{border-radius:16px;padding:14px 12px;color:#fff;position:relative;overflow:hidden}
.stat:nth-child(1){background:linear-gradient(135deg,#7b2ff7,#f107a3)}
.stat:nth-child(2){background:linear-gradient(135deg,#00c6ff,#0072ff)}
.stat:nth-child(3){background:linear-gradient(135deg,#11998e,#38ef7d)}
.stat span{font-size:12px;opacity:.9;text-transform:uppercase;letter-spacing:.06em}
.stat b{display:block;font-size:21px;margin:4px 0 2px}
.stat small{opacity:.85;font-size:12px}
.panel{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:16px;margin-top:16px}
h2{font-size:13px;color:var(--mute);margin:0 0 12px;text-transform:uppercase;letter-spacing:.08em}
.donutrow{display:flex;gap:18px;align-items:center;flex-wrap:wrap}
.donut{width:150px;height:150px;border-radius:50%;position:relative;flex:none}
.donut::after{content:"";position:absolute;inset:26px;background:var(--card);border-radius:50%}
.donut div{position:absolute;inset:0;display:grid;place-items:center;text-align:center;z-index:1;font-weight:700;font-size:15px}
.donut small{display:block;color:var(--mute);font-weight:400;font-size:11px}
.legend{flex:1;min-width:180px}
.lg{display:flex;align-items:center;justify-content:space-between;padding:6px 0;font-size:14px}
.lg i{width:12px;height:12px;border-radius:4px;display:inline-block;margin-right:8px}
.lg em{font-style:normal;color:var(--mute);font-size:12px;margin-left:6px}
.bar{margin:10px 0}.bar .t{display:flex;justify-content:space-between;font-size:14px;margin-bottom:4px}
.bar .tr{height:10px;background:#0d1226;border-radius:6px;overflow:hidden}
.bar .f{height:100%;border-radius:6px}
.cols{display:flex;align-items:flex-end;gap:8px;height:150px;padding-top:10px}
.col{flex:1;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;height:100%;min-width:0}
.col .b{width:100%;max-width:38px;border-radius:8px 8px 3px 3px;background:linear-gradient(180deg,#ff7a18,#ff3d81)}
.col small{font-size:10px;color:var(--mute);margin-top:6px;white-space:nowrap}
.col .v{font-size:10px;color:var(--ink);margin-bottom:3px}
.item{display:flex;align-items:center;gap:12px;padding:11px 0;border-bottom:1px solid var(--line)}
.item:last-child{border-bottom:0}
.ic{width:40px;height:40px;border-radius:12px;display:grid;place-items:center;font-size:20px;flex:none}
.item .m{flex:1;min-width:0}
.item .m div{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.item small{color:var(--mute);font-size:12px}
.item b{font-size:16px}
.x{background:transparent;border:1px solid var(--line);color:var(--mute);border-radius:8px;width:30px;height:30px;font-size:14px;margin-left:8px}
.foot{display:flex;gap:10px;margin-top:18px}
.ghost{background:transparent;border:1px solid var(--line);color:var(--mute);border-radius:10px;padding:9px 14px;font-size:14px}
.empty{color:var(--mute);font-size:14px;padding:6px 0}
@media(max-width:420px){.stat b{font-size:17px}}
</style></head><body><div class="wrap">
<header><div class="logo">&#128663;</div><div><h1>Vehicle Expenses</h1><div class="sub" id="sub">Your running costs, all in one place</div></div></header>
<div class="add"><input id="txt" placeholder="add 1200 in petrol" autocomplete="off"><button id="go">Add</button></div>
<div id="msg"></div>
<div class="stats" id="cards"></div>
<div class="panel"><h2>This month</h2><div class="donutrow"><div class="donut" id="donut"></div><div class="legend" id="legend"></div></div></div>
<div class="panel"><h2>This year by category</h2><div id="caty"></div></div>
<div class="panel"><h2>Monthly totals</h2><div class="cols" id="months"></div></div>
<div class="panel"><h2>Recent entries</h2><div id="recent"></div></div>
<div class="foot"><button class="ghost" id="csv">Download CSV</button><button class="ghost" id="tok">Change token</button></div>
</div>
<script>
var CUR=__CUR__;var token='';try{token=localStorage.getItem('vt')||''}catch(e){}
var COL={'Fuel':['#ff7a18','&#9981;'],'Service':['#00c6ff','&#128295;'],'Tyres':['#a78bfa','&#128739;'],'Repairs':['#ff3d81','&#128297;'],'Insurance':['#38ef7d','&#128737;'],'Licence':['#facc15','&#128196;'],'Tolls & Parking':['#22d3ee','&#127359;'],'Washing':['#60a5fa','&#128703;'],'Fines':['#f87171','&#9888;'],'Other':['#94a3b8','&#128230;']};
function cc(c){return (COL[c]||COL.Other)}
function el(tag,cls,text){var e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e}
function fmt(n){return CUR+Number(n).toLocaleString(undefined,{maximumFractionDigits:2})}
function icon(c){var d=el('div','ic');d.style.background=cc(c)[0]+'33';d.innerHTML=cc(c)[1];return d}
function askToken(){var t=prompt('Enter your access token');if(t){token=t.trim();try{localStorage.setItem('vt',token)}catch(e){}load()}}
function api(path,opt){opt=opt||{};opt.headers=Object.assign({Authorization:'Bearer '+token},opt.headers||{});
  return fetch(path,opt).then(function(r){if(r.status===401){askToken();throw new Error('auth')}return r})}
function donut(rows,total){var d=document.getElementById('donut'),lg=document.getElementById('legend');d.textContent='';lg.textContent='';
  if(!rows.length||!total){d.style.background='#232b47';var c0=el('div');c0.appendChild(el('span','',fmt(0)));d.appendChild(c0);lg.appendChild(el('div','empty','Nothing recorded this month yet'));return}
  var acc=0,parts=[];rows.forEach(function(r){var s=acc/total*100;acc+=r.total;parts.push(cc(r.category)[0]+' '+s+'% '+(acc/total*100)+'%')});
  d.style.background='conic-gradient('+parts.join(',')+')';
  var c=el('div');c.appendChild(el('span','',fmt(total)));c.appendChild(el('small','','this month'));d.appendChild(c);
  rows.forEach(function(r){var l=el('div','lg');var a=el('span');var i=el('i');i.style.background=cc(r.category)[0];a.appendChild(i);a.appendChild(document.createTextNode(r.category));
    var b=el('span');b.appendChild(document.createTextNode(fmt(r.total)));b.appendChild(el('em','',Math.round(r.total/total*100)+'%'));l.appendChild(a);l.appendChild(b);lg.appendChild(l)})}
function bars(id,rows){var box=document.getElementById(id);box.textContent='';var max=0;rows.forEach(function(r){if(r.total>max)max=r.total});
  if(!rows.length){box.appendChild(el('div','empty','Nothing yet'));return}
  rows.forEach(function(r){var b=el('div','bar');var t=el('div','t');t.appendChild(el('span','',r.category));t.appendChild(el('span','',fmt(r.total)));b.appendChild(t);
    var tr=el('div','tr');var f=el('div','f');f.style.width=(max?Math.round(r.total/max*100):0)+'%';f.style.background='linear-gradient(90deg,'+cc(r.category)[0]+','+cc(r.category)[0]+'aa)';tr.appendChild(f);b.appendChild(tr);box.appendChild(b)})}
function load(){if(!token){askToken();return}
  api('/api/summary').then(function(r){return r.json()}).then(function(d){
    var c=document.getElementById('cards');c.textContent='';
    [['This month',d.month],['This year',d.year],['All time',d.all]].forEach(function(x){var k=el('div','stat');k.appendChild(el('span','',x[0]));k.appendChild(el('b','',fmt(x[1].total)));k.appendChild(el('small','',x[1].count+' entries'));c.appendChild(k)});
    donut(d.catMonth,d.month.total);bars('caty',d.catYear);
    var m=document.getElementById('months');m.textContent='';var rows=d.months.slice().reverse(),mx=0;rows.forEach(function(x){if(x.total>mx)mx=x.total});
    if(!rows.length)m.appendChild(el('div','empty','Nothing yet'));
    rows.forEach(function(x){var col=el('div','col');col.appendChild(el('div','v',Math.round(x.total).toLocaleString()));var b=el('div','b');b.style.height=Math.max(4,Math.round(x.total/mx*100))+'px';col.appendChild(b);col.appendChild(el('small','',x.month.slice(2)));m.appendChild(col)});
    var rc=document.getElementById('recent');rc.textContent='';
    if(!d.recent.length)rc.appendChild(el('div','empty','No entries yet. Say: add 1200 in petrol'));
    d.recent.forEach(function(x){var i=el('div','item');i.appendChild(icon(x.category));var l=el('div','m');l.appendChild(el('div','',x.category+(x.note?' - '+x.note:'')));
      l.appendChild(el('small','',x.day+(x.vehicle?' - '+x.vehicle:'')+(x.litres?' - '+x.litres+' L':'')+(x.odometer?' - '+x.odometer+' km':'')));i.appendChild(l);
      i.appendChild(el('b','',fmt(x.amount)));var del=el('button','x','x');del.onclick=function(){if(confirm('Delete this entry?'))api('/api/expenses/'+x.id,{method:'DELETE'}).then(load)};i.appendChild(del);rc.appendChild(i)})
  }).catch(function(){})}
function add(){var v=document.getElementById('txt').value.trim();if(!v)return;
  api('/api/add',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text:v})}).then(function(r){return r.json()}).then(function(d){
    var m=document.getElementById('msg');m.textContent=d.say||'';m.className=d.ok?'':'err';if(d.ok){document.getElementById('txt').value='';load()}}).catch(function(){})}
document.getElementById('go').onclick=add;
document.getElementById('txt').onkeydown=function(e){if(e.key==='Enter')add()};
document.getElementById('tok').onclick=askToken;
document.getElementById('csv').onclick=function(){api('/api/export.csv').then(function(r){return r.blob()}).then(function(b){var a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='vehicle-expenses.csv';a.click()})};
load();
<\/script></body></html>`;
