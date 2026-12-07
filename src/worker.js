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
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS vehicles (name TEXT PRIMARY KEY)').run();
  ready = true;
}

const money = (env, n) => (env.CURRENCY || 'R') + Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });

function vf(v) {
  if (!v) return { w: '', b: [] };
  if (v === '__default') return { w: " AND (vehicle IS NULL OR vehicle = '')", b: [] };
  return { w: ' AND vehicle = ? COLLATE NOCASE', b: [v] };
}
async function vehicleNames(env) {
  return (await env.DB.prepare('SELECT name FROM vehicles ORDER BY rowid').all()).results.map((r) => r.name);
}
async function totals(env, prefix, v) {
  const f = vf(v);
  const r = await env.DB.prepare('SELECT COALESCE(SUM(amount),0) AS total, COUNT(*) AS n FROM expenses WHERE day LIKE ?' + f.w).bind(prefix + '%', ...f.b).first();
  return { total: r.total, count: r.n };
}

function lev(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
// returns the text with the vehicle name removed, or null. Tolerates one wrong letter (dictation: Elize/Eliza/Elise)
function findVehicle(text, name) {
  const n = name.toLowerCase().trim();
  const words = text.split(/\s+/);
  const single = !/\s/.test(n);
  for (let i = 0; i < words.length; i++) {
    const w = words[i].toLowerCase().replace(/[^\p{L}\p{N}'-]/gu, '');
    if (!w) continue;
    if (w === n || (single && n.length >= 4 && w.length >= 4 && lev(w, n) <= 1)) { words.splice(i, 1); return words.join(' '); }
  }
  if (!single && text.toLowerCase().includes(n)) return text.toLowerCase().replace(n, ' ');
  return null;
}
async function handleAdd(request, env, tz) {
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const raw = body.text != null ? String(body.text) : '';
  let vehicle = body.vehicle ? String(body.vehicle).trim().slice(0, 40) : null;
  let textIn = raw;
  if (raw) {
    for (const name of await vehicleNames(env)) {
      const hit = findVehicle(textIn, name);
      if (hit) { vehicle = name; textIn = hit; break; }
    }
  }
  let p;
  if (body.amount != null && !raw) {
    p = { amount: Number(body.amount), category: body.category || 'Other', note: body.note || null, odometer: body.odometer || null, litres: body.litres || null, daysAgo: Math.max(0, Math.min(366, Number(body.days_ago) || 0)) };
    if (!(p.amount > 0)) return json({ ok: false, say: 'Invalid amount.' }, 400);
  } else {
    p = parseExpense(textIn);
  }
  if (p.error) return json({ ok: false, say: p.error }, 400);

  if (p.action === 'undo') {
    const last = await env.DB.prepare('SELECT id, amount, category FROM expenses ORDER BY id DESC LIMIT 1').first();
    if (!last) return json({ ok: true, say: 'Nothing to undo.' });
    await env.DB.prepare('DELETE FROM expenses WHERE id = ?').bind(last.id).run();
    return json({ ok: true, say: 'Removed ' + money(env, last.amount) + ' ' + last.category + '.' });
  }

  const day = dayInTz(tz, p.daysAgo);
  await env.DB.prepare('INSERT INTO expenses (amount, category, note, vehicle, odometer, litres, day, created_at, raw) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(p.amount, p.category, p.note, vehicle, p.odometer, p.litres, day, new Date().toISOString(), raw || null).run();
  const month = await totals(env, day.slice(0, 7));
  return json({
    ok: true,
    say: 'Added ' + money(env, p.amount) + ' ' + p.category + (vehicle ? ' for ' + vehicle : '') + '. This month: ' + money(env, month.total) + '.',
    entry: { amount: p.amount, category: p.category, note: p.note, day },
    month_total: month.total,
  });
}

async function handleSummary(env, tz, v) {
  const f = vf(v);
  const today = dayInTz(tz, 0);
  const [month, year, all] = await Promise.all([totals(env, today.slice(0, 7), v), totals(env, today.slice(0, 4), v), totals(env, '', v)]);
  const cat = async (prefix) => (await env.DB.prepare('SELECT category, SUM(amount) AS total, COUNT(*) AS n FROM expenses WHERE day LIKE ?' + f.w + ' GROUP BY category ORDER BY total DESC').bind(prefix + '%', ...f.b).all()).results;
  const [catMonth, catYear] = await Promise.all([cat(today.slice(0, 7)), cat(today.slice(0, 4))]);
  const months = (await env.DB.prepare('SELECT substr(day,1,7) AS month, SUM(amount) AS total FROM expenses WHERE 1=1' + f.w + ' GROUP BY month ORDER BY month DESC LIMIT 12').bind(...f.b).all()).results;
  const grid = (await env.DB.prepare("SELECT substr(day,1,7) AS month, category, SUM(amount) AS total FROM expenses WHERE 1=1" + f.w + " GROUP BY month, category ORDER BY month DESC LIMIT 120").bind(...f.b).all()).results;
  const recent = (await env.DB.prepare('SELECT id, amount, category, note, vehicle, odometer, litres, day FROM expenses WHERE 1=1' + f.w + ' ORDER BY day DESC, id DESC LIMIT 50').bind(...f.b).all()).results;
  return json({ today, currency: env.CURRENCY || 'R', month, year, all, catMonth, catYear, months, grid, recent, vehicles: await vehicleNames(env) });
}

async function handleCsv(env) {
  const rows = (await env.DB.prepare('SELECT id, day, category, amount, note, vehicle, odometer, litres FROM expenses ORDER BY day, id').all()).results;
  const esc = (v) => (v == null ? '' : '"' + String(v).replace(/"/g, '""') + '"');
  const head = 'id,date,category,amount,note,vehicle,odometer,litres';
  const body = rows.map((r) => [r.id, r.day, r.category, r.amount, r.note, r.vehicle, r.odometer, r.litres].map(esc).join(',')).join('\n');
  return new Response(head + '\n' + body + '\n', { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="vehicle-expenses.csv"' } });
}


// ---- MCP endpoint so the Claude app (phone, watch) can add and read expenses ----
const MCP_TOOLS = [
  {
    name: 'add_expense',
    description: 'Record a vehicle expense (fuel, service, tyres, repairs, insurance, licence, tolls and parking, washing, fines, other). Use this whenever the user says things like "add 1200 petrol" or "R450 car wash for Elize". Pass vehicle only if the user names one.',
    inputSchema: {
      type: 'object',
      properties: {
        amount: { type: 'number', description: 'Amount in rand' },
        category: { type: 'string', enum: ['Fuel', 'Service', 'Tyres', 'Repairs', 'Insurance', 'Licence', 'Tolls & Parking', 'Washing', 'Fines', 'Other'] },
        note: { type: 'string', description: 'Specific item, e.g. Diesel, Brakes, Oil change' },
        vehicle: { type: 'string', description: 'Vehicle name, e.g. Elize. Omit for the default car (My car).' },
        litres: { type: 'number', description: 'Litres, for fuel only' },
        odometer: { type: 'integer', description: 'Odometer in km' },
        days_ago: { type: 'integer', description: '0 for today, 1 for yesterday' }
      },
      required: ['amount', 'category']
    }
  },
  {
    name: 'expense_summary',
    description: 'Totals for this month, this year and all time with a breakdown by category, plus the latest entries. Optionally for one vehicle (use My car for the default one).',
    inputSchema: { type: 'object', properties: { vehicle: { type: 'string' } } }
  },
  {
    name: 'undo_last_expense',
    description: 'Delete the most recently added expense.',
    inputSchema: { type: 'object', properties: {} }
  }
];

async function mcpCall(env, tz, name, args) {
  args = args || {};
  if (name === 'add_expense') {
    const veh = args.vehicle && !/^my car$/i.test(String(args.vehicle)) ? String(args.vehicle) : null;
    let vehicle = veh;
    if (veh) {
      const names = await vehicleNames(env);
      const hit = names.find((n) => n.toLowerCase() === veh.toLowerCase()) || names.find((n) => findVehicle(veh, n));
      if (hit) vehicle = hit;
    }
    const r = await handleAdd(new Request('https://x/api/add', { method: 'POST', body: JSON.stringify({ amount: args.amount, category: args.category, note: args.note, vehicle, litres: args.litres, odometer: args.odometer, days_ago: args.days_ago }) }), env, tz);
    return (await r.json()).say;
  }
  if (name === 'undo_last_expense') {
    const r = await handleAdd(new Request('https://x/api/add', { method: 'POST', body: JSON.stringify({ text: 'undo' }) }), env, tz);
    return (await r.json()).say;
  }
  if (name === 'expense_summary') {
    let v = args.vehicle ? String(args.vehicle) : '';
    if (/^my car$/i.test(v)) v = '__default';
    const d = await (await handleSummary(env, tz, v)).json();
    const cur = d.currency;
    const f = (n) => cur + Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
    const cats = (rows) => rows.map((r) => r.category + ' ' + f(r.total)).join(', ') || 'none';
    return [
      'Vehicle: ' + (v === '__default' ? 'My car' : v || 'all') + (d.vehicles.length ? ' (vehicles: My car, ' + d.vehicles.join(', ') + ')' : ''),
      'This month: ' + f(d.month.total) + ' (' + d.month.count + ' entries). By category: ' + cats(d.catMonth),
      'This year: ' + f(d.year.total) + '. By category: ' + cats(d.catYear),
      'All time: ' + f(d.all.total),
      'Latest: ' + d.recent.slice(0, 5).map((r) => r.day + ' ' + r.category + ' ' + f(r.amount) + (r.vehicle ? ' (' + r.vehicle + ')' : '')).join('; ')
    ].join('\n');
  }
  throw new Error('Unknown tool');
}

async function handleMcp(request, env, tz) {
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { allow: 'POST' } });
  let msg;
  try { msg = await request.json(); } catch (e) { return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400); }
  const one = async (m) => {
    if (m.id === undefined) return null; // notification
    const ok = (result) => ({ jsonrpc: '2.0', id: m.id, result });
    try {
      if (m.method === 'initialize') return ok({ protocolVersion: (m.params && m.params.protocolVersion) || '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'vehicle-expenses', version: '1.0.0' } });
      if (m.method === 'ping') return ok({});
      if (m.method === 'tools/list') return ok({ tools: MCP_TOOLS });
      if (m.method === 'tools/call') {
        try {
          await init(env);
          const text = await mcpCall(env, tz, m.params && m.params.name, m.params && m.params.arguments);
          return ok({ content: [{ type: 'text', text: String(text) }] });
        } catch (e) {
          return ok({ content: [{ type: 'text', text: 'Error: ' + (e && e.message ? e.message : e) }], isError: true });
        }
      }
      return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } };
    } catch (e) {
      return { jsonrpc: '2.0', id: m.id, error: { code: -32603, message: 'Internal error' } };
    }
  };
  if (Array.isArray(msg)) {
    const out = (await Promise.all(msg.map(one))).filter(Boolean);
    return out.length ? json(out) : new Response(null, { status: 202 });
  }
  const res = await one(msg);
  return res ? json(res) : new Response(null, { status: 202 });
}

function tokenMatches(given, env) {
  const real = env.API_TOKEN || '';
  if (!real || given.length !== real.length) return false;
  let diff = 0;
  for (let i = 0; i < real.length; i++) diff |= given.charCodeAt(i) ^ real.charCodeAt(i);
  return diff === 0;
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
    if (url.pathname.startsWith('/mcp/')) {
      let given = ''; try { given = decodeURIComponent(url.pathname.slice(5)); } catch (e) {}
      if (!tokenMatches(given, env)) return new Response('Not found', { status: 404 });
      return await handleMcp(request, env, tz);
    }
    if (!url.pathname.startsWith('/api/')) return new Response('Not found', { status: 404 });
    if (!authorised(request, env)) return json({ ok: false, say: 'Not authorised.' }, 401);
    try {
      await init(env);
      if (request.method === 'POST' && url.pathname === '/api/add') return await handleAdd(request, env, tz);
      if (request.method === 'GET' && url.pathname === '/api/summary') return await handleSummary(env, tz, url.searchParams.get('vehicle') || '');
      if (url.pathname === '/api/vehicles') {
        if (request.method === 'GET') return json({ ok: true, vehicles: await vehicleNames(env) });
        if (request.method === 'POST') {
          let b = {}; try { b = await request.json(); } catch (e) {}
          const name = String(b.name || '').trim().slice(0, 40);
          if (!name) return json({ ok: false, say: 'Give the vehicle a name.' }, 400);
          await env.DB.prepare('INSERT OR IGNORE INTO vehicles (name) VALUES (?)').bind(name).run();
          return json({ ok: true, say: 'Vehicle added: ' + name, vehicles: await vehicleNames(env) });
        }
      }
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
.donut div{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;z-index:1;font-weight:700;font-size:15px}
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
.cv{width:100%;height:280px;display:block;touch-action:pan-y;cursor:grab;border-radius:12px;background:radial-gradient(ellipse at 50% 80%,#1c2756,transparent 70%)}
.hint{color:var(--mute);font-size:12px;margin-top:6px;text-align:center}
select,.full,.frow input{width:100%;background:#0d1226;border:1px solid var(--line);color:var(--ink);border-radius:12px;padding:12px;font-size:16px;outline:none;margin-bottom:8px}
select{appearance:none;-webkit-appearance:none;background-image:linear-gradient(45deg,transparent 50%,#8e99b8 50%),linear-gradient(135deg,#8e99b8 50%,transparent 50%);background-position:calc(100% - 20px) 50%,calc(100% - 14px) 50%;background-size:6px 6px;background-repeat:no-repeat}
.frow{display:flex;gap:8px}.frow input{flex:1;min-width:0}
.frow button{background:linear-gradient(135deg,#ff7a18,#ff3d81);color:#fff;border:0;border-radius:12px;padding:0 22px;font-weight:700;font-size:15px;margin-bottom:8px}
.or{color:var(--mute);font-size:12px;margin:6px 2px 6px}
.panel .add{margin:0;border-radius:14px}
.chips{display:flex;gap:8px;overflow-x:auto;padding:12px 0 2px;-webkit-overflow-scrolling:touch}
.chip{flex:none;background:var(--card);border:1px solid var(--line);color:var(--mute);border-radius:999px;padding:8px 16px;font-size:14px;font-weight:600}
.chip.on{background:linear-gradient(135deg,#00c6ff,#7b2ff7);color:#fff;border-color:transparent}
.chip.plus{border-style:dashed;color:#00c6ff}
@media(max-width:420px){.stat b{font-size:17px}}
</style></head><body><div class="wrap">
<header><div class="logo">&#128663;</div><div><h1>Vehicle Expenses</h1><div class="sub" id="sub">Your running costs, all in one place</div></div></header>
<div class="chips" id="chips"></div>
<div class="panel" style="margin-top:12px"><h2>Add an expense</h2>
<select id="veh"></select>
<select id="item"></select>
<div class="frow"><input id="amt" type="number" inputmode="decimal" placeholder="Amount" step="0.01"><button id="addf">Add</button></div>
<div class="frow" id="extra"><input id="lit" type="number" inputmode="decimal" placeholder="Litres" step="0.01"><input id="odo" type="number" inputmode="numeric" placeholder="Odometer km"></div>
<input id="nt" class="full" placeholder="Note (optional)" autocomplete="off">
<div class="or">or type it, like the watch does</div>
<div class="add"><input id="txt" placeholder="add 1200 in petrol" autocomplete="off"><button id="go">Add</button></div></div>
<div id="msg"></div>
<div class="stats" id="cards"></div>
<div class="panel"><h2>This month</h2><div class="donutrow"><div class="donut" id="donut"></div><div class="legend" id="legend"></div></div></div>
<div class="panel"><h2>3D: months by category</h2><canvas class="cv" id="cv1"></canvas><div class="hint">Drag left or right to rotate</div></div>
<div class="panel"><h2>3D: this year by category</h2><canvas class="cv" id="cv2" style="height:240px"></canvas><div class="hint">Drag to rotate</div></div>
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
/*3D*/
var YAW1=-0.6,YAW2=0.5,AUTO=true;
function hexRgb(h){return [parseInt(h.slice(1,3),16),parseInt(h.slice(3,5),16),parseInt(h.slice(5,7),16)]}
function shade(h,f){var c=hexRgb(h);return 'rgb('+Math.min(255,Math.round(c[0]*f))+','+Math.min(255,Math.round(c[1]*f))+','+Math.min(255,Math.round(c[2]*f))+')'}
function view(p,a,pt){var x=p[0]*Math.cos(a)+p[2]*Math.sin(a),z0=-p[0]*Math.sin(a)+p[2]*Math.cos(a),y=p[1];
  return [x,y*Math.cos(pt)-z0*Math.sin(pt),y*Math.sin(pt)+z0*Math.cos(pt)]}
function prismFaces(pr,a,pt){var poly=pr.poly,n=poly.length,ar=0,i;
  for(i=0;i<n;i++){var q=poly[(i+1)%n];ar+=poly[i][0]*q[1]-q[0]*poly[i][1]}
  var sg=ar>=0?1:-1,faces=[];
  var topPts=poly.map(function(p){return [p[0],pr.y1,p[1]]});
  var nt=view([0,1,0],a,pt);
  if(nt[2]>0)faces.push({pts:topPts.map(function(p){return view(p,a,pt)}),col:shade(pr.color,1.12),z:0});
  for(i=0;i<n;i++){var p1=poly[i],p2=poly[(i+1)%n],dx=p2[0]-p1[0],dz=p2[1]-p1[1];
    var nm=view([sg*dz,0,-sg*dx],a,pt);
    if(nm[2]>0.001){var L=Math.sqrt(dx*dx+dz*dz)||1,lit=0.55+0.35*(nm[0]/L*-1+0.5);
      faces.push({pts:[[p1[0],pr.y0,p1[1]],[p2[0],pr.y0,p2[1]],[p2[0],pr.y1,p2[1]],[p1[0],pr.y1,p1[1]]].map(function(p){return view(p,a,pt)}),col:shade(pr.color,Math.max(0.45,Math.min(0.95,lit))),z:0})}}
  faces.forEach(function(f){var s=0;f.pts.forEach(function(p){s+=p[2]});f.z=s/f.pts.length});
  return faces}
function drawScene(cv,scene,a,pt,sc,after,ox,oy){var dpr=window.devicePixelRatio||1,w=cv.clientWidth,h=cv.clientHeight;
  if(cv.width!==Math.round(w*dpr)){cv.width=Math.round(w*dpr);cv.height=Math.round(h*dpr)}
  var g=cv.getContext('2d');g.setTransform(dpr,0,0,dpr,0,0);g.clearRect(0,0,w,h);
  var s=sc*Math.min(w,h*1.5)/2,cx=w*(ox||0.5),cy=h*(oy||0.62);
  function P(v){return [cx+v[0]*s,cy-v[1]*s]}
  var items=scene.map(function(pr){var c=view([pr.cx,(pr.y0+pr.y1)/2,pr.cz],a,pt);return {pr:pr,z:c[2]}});
  items.sort(function(x,y){if(x.pr.floor!==y.pr.floor)return x.pr.floor?-1:1;return x.z-y.z});
  items.forEach(function(it){var fs=prismFaces(it.pr,a,pt);fs.sort(function(x,y){return x.z-y.z});
    fs.forEach(function(f){g.beginPath();f.pts.forEach(function(p,i){var q=P(p);if(i)g.lineTo(q[0],q[1]);else g.moveTo(q[0],q[1])});g.closePath();g.fillStyle=f.col;g.fill();g.strokeStyle='rgba(255,255,255,0.10)';g.lineWidth=1;g.stroke()})});
  if(after)after(g,function(p){return P(view(p,a,pt))})}
function boxPoly(x,z,r){return [[x-r,z-r],[x+r,z-r],[x+r,z+r],[x-r,z+r]]}
function barsScene(grid){var months=[],cats=[],val={};
  grid.forEach(function(r){if(months.indexOf(r.month)<0)months.push(r.month);if(cats.indexOf(r.category)<0)cats.push(r.category);val[r.month+'|'+r.category]=r.total});
  months.sort();months=months.slice(-6);cats.sort();
  var mx=0;grid.forEach(function(r){if(months.indexOf(r.month)>=0&&r.total>mx)mx=r.total});
  var M=months.length,C=cats.length,sx=M>1?2/(M-1):0,sz=C>1?1.4/(C-1):0,r=Math.min(0.17,(M>1?sx:1)*0.36),rz=Math.min(0.17,(C>1?sz:1)*0.36),scene=[];
  scene.push({poly:[[-1.3,-0.95],[1.3,-0.95],[1.3,0.95],[-1.3,0.95]],y0:-0.04,y1:0,color:'#1b2447',cx:0,cz:0,floor:true});
  months.forEach(function(m,i){cats.forEach(function(c,j){var v=val[m+'|'+c];if(!v)return;var x=M>1?-1+i*sx:0,z=C>1?-0.7+j*sz:0,h=Math.max(0.03,v/mx*1.2);
    scene.push({poly:[[x-r,z-rz],[x+r,z-rz],[x+r,z+rz],[x-r,z+rz]],y0:0,y1:h,color:cc(c)[0],cx:x,cz:z,tag:fmt(v)})})});
  return {scene:scene,months:months,cats:cats,sx:sx,sz:sz,M:M,C:C}}
function drawBars(cv,D,a){if(!D)return;var S=barsScene(D);
  drawScene(cv,S.scene,a,0.6,0.56,function(g,P){g.font='11px -apple-system,sans-serif';g.textAlign='center';g.fillStyle='#8e99b8';
    S.months.forEach(function(m,i){var q=P([S.M>1?-1+i*S.sx:0,0,1.0]);g.fillText(m.slice(2),q[0],q[1])});
    g.textAlign='left';S.cats.forEach(function(c,j){var q=P([1.38,0,S.C>1?-0.7+j*S.sz:0]);g.fillStyle=cc(c)[0];g.fillText(c.split(' ')[0],q[0]+2,q[1])})},0.4,0.62)}
function pieScene(rows){var tot=0;rows.forEach(function(r){tot+=r.total});if(!tot)return {scene:[],tot:0};
  var scene=[],a0=-Math.PI/2;
  rows.forEach(function(r){var da=r.total/tot*Math.PI*2,n=Math.max(2,Math.ceil(da/0.12)),poly=[[0,0]],k;
    for(k=0;k<=n;k++){var t=a0+da*k/n;poly.push([Math.cos(t),Math.sin(t)])}
    var mid=a0+da/2,ex=0.06;
    poly=poly.map(function(p){return [p[0]+Math.cos(mid)*ex,p[1]+Math.sin(mid)*ex]});
    scene.push({poly:poly,y0:0,y1:0.28,color:cc(r.category)[0],cx:Math.cos(mid)*0.5,cz:Math.sin(mid)*0.5,mid:mid,cat:r.category,pc:Math.round(r.total/tot*100)});a0+=da});
  return {scene:scene,tot:tot}}
function drawPie(cv,rows,a){if(!rows)return;var S=pieScene(rows);if(!S.scene.length)return;
  drawScene(cv,S.scene,a,0.85,0.66,function(g,P){g.font='bold 11px -apple-system,sans-serif';g.textAlign='center';g.fillStyle='#fff';
    S.scene.forEach(function(pr){if(pr.pc<6)return;var q=P([Math.cos(pr.mid)*0.65,0.29,Math.sin(pr.mid)*0.65]);g.fillText(pr.pc+'%',q[0],q[1]+4)})},0.5,0.55)}
/*END3D*/
var G1=null,G2=null,VEH='',VL=[];
function renderVeh(){var ch=document.getElementById('chips');ch.textContent='';
  [['','All'],['__default','My car']].concat(VL.map(function(n){return [n,n]})).forEach(function(x){var b=el('button','chip'+(VEH===x[0]?' on':''),x[1]);b.onclick=function(){VEH=x[0];renderVeh();load()};ch.appendChild(b)});
  var pl=el('button','chip plus','+ Vehicle');pl.onclick=function(){var n=prompt('Name of the new vehicle (one word is best, for voice)');if(!n)return;
    api('/api/vehicles',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:n})}).then(function(r){return r.json()}).then(function(d){if(d.vehicles){VL=d.vehicles;VEH=n.trim();renderVeh();load()}})};ch.appendChild(pl);
  var vs=document.getElementById('veh'),cur=vs.value;vs.textContent='';
  [['__default','My car']].concat(VL.map(function(n){return [n,n]})).forEach(function(x){var o=document.createElement('option');o.value=x[0];o.textContent=x[1];vs.appendChild(o)});
  vs.value=(VEH&&VEH!=='')?VEH:(cur||'__default')}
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
  api('/api/summary?vehicle='+encodeURIComponent(VEH)).then(function(r){return r.json()}).then(function(d){
    if(d.vehicles&&JSON.stringify(d.vehicles)!==JSON.stringify(VL)){VL=d.vehicles;renderVeh()}
    var c=document.getElementById('cards');c.textContent='';
    [['This month',d.month],['This year',d.year],['All time',d.all]].forEach(function(x){var k=el('div','stat');k.appendChild(el('span','',x[0]));k.appendChild(el('b','',fmt(x[1].total)));k.appendChild(el('small','',x[1].count+' entries'));c.appendChild(k)});
    donut(d.catMonth,d.month.total);bars('caty',d.catYear);G1=d.grid;G2=d.catYear;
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
  api('/api/add',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(VEH&&VEH!=='__default'?{text:v,vehicle:VEH}:{text:v})}).then(function(r){return r.json()}).then(function(d){
    var m=document.getElementById('msg');m.textContent=d.say||'';m.className=d.ok?'':'err';if(d.ok){document.getElementById('txt').value='';load()}}).catch(function(){})}
var ITEMS={'Fuel':['Petrol 93','Petrol 95','Diesel','Fuel (other)'],'Service':['Full service','Minor service','Oil change','Filters','Service (other)'],'Tyres':['New tyres','Puncture repair','Wheel alignment','Wheel balancing','Tyres (other)'],'Repairs':['Brakes','Battery','Clutch','Gearbox','Exhaust','Windscreen','Shocks','Electrical','Bodywork','Repair (other)'],'Insurance':['Car insurance','Excess payment'],'Licence':['Licence disc renewal','Roadworthy test','Registration'],'Tolls & Parking':['Toll','Parking','E-tag top-up'],'Washing':['Car wash','Valet','Polish and detailing'],'Fines':['Speeding fine','Parking fine','Fine (other)'],'Other':['Accessories','Other expense']};
(function(){var sel=document.getElementById('item');Object.keys(ITEMS).forEach(function(c){var g=document.createElement('optgroup');g.label=c;ITEMS[c].forEach(function(it){var o=document.createElement('option');o.value=c+'|'+it;o.textContent=it;g.appendChild(o)});sel.appendChild(g)});
  function tog(){document.getElementById('extra').style.display=sel.value.split('|')[0]==='Fuel'?'flex':'none'}sel.onchange=tog;tog()})();
function addForm(){var sel=document.getElementById('item').value.split('|'),amt=parseFloat(document.getElementById('amt').value);
  var m=document.getElementById('msg');if(!(amt>0)){m.textContent='Enter an amount first.';m.className='err';return}
  var note=document.getElementById('nt').value.trim(),it=sel[1],lit=parseFloat(document.getElementById('lit').value),odo=parseInt(document.getElementById('odo').value,10);
  var vv=document.getElementById('veh').value;var body={amount:amt,category:sel[0],note:note?(it+' - '+note):it};if(vv&&vv!=='__default')body.vehicle=vv;if(lit>0&&sel[0]==='Fuel')body.litres=lit;if(odo>0&&sel[0]==='Fuel')body.odometer=odo;
  api('/api/add',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}).then(function(r){return r.json()}).then(function(d){
    m.textContent=d.say||'';m.className=d.ok?'':'err';if(d.ok){['amt','lit','odo','nt'].forEach(function(i){document.getElementById(i).value=''});load()}}).catch(function(){})}
document.getElementById('addf').onclick=addForm;
document.getElementById('go').onclick=add;
document.getElementById('txt').onkeydown=function(e){if(e.key==='Enter')add()};
document.getElementById('tok').onclick=askToken;
document.getElementById('csv').onclick=function(){api('/api/export.csv').then(function(r){return r.blob()}).then(function(b){var a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='vehicle-expenses.csv';a.click()})};
function frame(){if(AUTO){YAW1+=0.004;YAW2+=0.006}
  var c1=document.getElementById('cv1'),c2=document.getElementById('cv2');if(c1&&G1)drawBars(c1,G1,YAW1);if(c2&&G2)drawPie(c2,G2,YAW2);requestAnimationFrame(frame)}
function drag(id,set){var c=document.getElementById(id),x0=null;c.addEventListener('pointerdown',function(e){x0=e.clientX;AUTO=false;try{c.setPointerCapture(e.pointerId)}catch(z){}});
  c.addEventListener('pointermove',function(e){if(x0===null)return;set((e.clientX-x0)*0.012);x0=e.clientX});
  c.addEventListener('pointerup',function(){x0=null});c.addEventListener('pointercancel',function(){x0=null})}
drag('cv1',function(d){YAW1+=d});drag('cv2',function(d){YAW2+=d});
renderVeh();load();requestAnimationFrame(frame);
<\/script></body></html>`;
