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
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Vehicle Expenses</title>
<style>
:root{--bg:#0f1419;--card:#1a222c;--ink:#e8edf2;--mute:#8b98a6;--acc:#f5a623;--line:#2a3542}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.4 -apple-system,Segoe UI,Roboto,sans-serif;padding:16px;max-width:760px;margin:auto}
h1{font-size:22px;margin:4px 0 14px}h2{font-size:15px;color:var(--mute);margin:22px 0 8px;text-transform:uppercase;letter-spacing:.05em}
.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
.card{background:var(--card);border-radius:12px;padding:12px}
.card b{display:block;font-size:20px;margin-top:2px}.card span{color:var(--mute);font-size:12px}
.row{display:flex;gap:8px}
input{flex:1;background:var(--card);border:1px solid var(--line);color:var(--ink);border-radius:10px;padding:12px;font-size:16px}
button{background:var(--acc);color:#111;border:0;border-radius:10px;padding:12px 16px;font-weight:700;font-size:15px}
button.ghost{background:transparent;color:var(--mute);border:1px solid var(--line);padding:6px 10px;font-weight:400}
.bar{margin:6px 0}.bar div.t{display:flex;justify-content:space-between;font-size:14px}
.bar div.f{height:8px;background:var(--acc);border-radius:4px;margin-top:3px}
.item{display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid var(--line)}
.item small{color:var(--mute);display:block}
#msg{color:var(--acc);min-height:20px;margin-top:8px;font-size:14px}
</style></head><body>
<h1>Vehicle Expenses</h1>
<div class="row"><input id="txt" placeholder="add 1200 in petrol" autocomplete="off"><button id="go">Add</button></div>
<div id="msg"></div>
<div class="cards" id="cards"></div>
<h2>This month by category</h2><div id="catm"></div>
<h2>This year by category</h2><div id="caty"></div>
<h2>Monthly totals</h2><div id="months"></div>
<h2>Recent</h2><div id="recent"></div>
<p><button class="ghost" id="csv">Download CSV</button> <button class="ghost" id="tok">Change token</button></p>
<script>
var CUR=__CUR__;var token='';try{token=localStorage.getItem('vt')||''}catch(e){}
function el(tag,cls,text){var e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e}
function fmt(n){return CUR+Number(n).toLocaleString(undefined,{maximumFractionDigits:2})}
function askToken(){var t=prompt('Enter your access token');if(t){token=t.trim();try{localStorage.setItem('vt',token)}catch(e){}load()}}
function api(path,opt){opt=opt||{};opt.headers=Object.assign({Authorization:'Bearer '+token},opt.headers||{});
  return fetch(path,opt).then(function(r){if(r.status===401){askToken();throw new Error('auth')}return r})}
function bars(id,rows){var box=document.getElementById(id);box.textContent='';var max=0;rows.forEach(function(r){if(r.total>max)max=r.total});
  if(!rows.length){box.appendChild(el('div','card','Nothing yet'));return}
  rows.forEach(function(r){var b=el('div','bar');var t=el('div','t');t.appendChild(el('span','',r.category));t.appendChild(el('span','',fmt(r.total)));b.appendChild(t);
    var f=el('div','f');f.style.width=(max?Math.round(r.total/max*100):0)+'%';b.appendChild(f);box.appendChild(b)})}
function load(){if(!token){askToken();return}
  api('/api/summary').then(function(r){return r.json()}).then(function(d){
    var c=document.getElementById('cards');c.textContent='';
    [['This month',d.month],['This year',d.year],['All time',d.all]].forEach(function(x){var k=el('div','card');k.appendChild(el('span','',x[0]));k.appendChild(el('b','',fmt(x[1].total)));k.appendChild(el('span','',x[1].count+' entries'));c.appendChild(k)});
    bars('catm',d.catMonth);bars('caty',d.catYear);
    var m=document.getElementById('months');m.textContent='';
    d.months.forEach(function(x){var i=el('div','item');i.appendChild(el('span','',x.month));i.appendChild(el('b','',fmt(x.total)));m.appendChild(i)});
    var rc=document.getElementById('recent');rc.textContent='';
    d.recent.forEach(function(x){var i=el('div','item');var l=el('div');l.appendChild(el('span','',x.category+(x.note?' - '+x.note:'')));
      var s=el('small','',x.day+(x.vehicle?' - '+x.vehicle:'')+(x.litres?' - '+x.litres+' L':'')+(x.odometer?' - '+x.odometer+' km':''));l.appendChild(s);i.appendChild(l);
      var r=el('div');r.appendChild(el('b','',fmt(x.amount)+' '));var del=el('button','ghost','x');del.onclick=function(){if(confirm('Delete this entry?'))api('/api/expenses/'+x.id,{method:'DELETE'}).then(load)};r.appendChild(del);i.appendChild(r);rc.appendChild(i)})
  }).catch(function(){})}
function add(){var v=document.getElementById('txt').value.trim();if(!v)return;
  api('/api/add',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text:v})}).then(function(r){return r.json()}).then(function(d){
    document.getElementById('msg').textContent=d.say||'';if(d.ok){document.getElementById('txt').value='';load()}}).catch(function(){})}
document.getElementById('go').onclick=add;
document.getElementById('txt').onkeydown=function(e){if(e.key==='Enter')add()};
document.getElementById('tok').onclick=askToken;
document.getElementById('csv').onclick=function(){api('/api/export.csv').then(function(r){return r.blob()}).then(function(b){var a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='vehicle-expenses.csv';a.click()})};
load();
</script></body></html>`;
