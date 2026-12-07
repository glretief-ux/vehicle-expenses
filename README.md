# Vehicle Expenses (Apple Watch voice → Cloudflare)

Say "add 1200 in petrol" to your watch. It is stored in a free Cloudflare D1 database. A dashboard shows the totals.

## 1. Set up Cloudflare (about 5 minutes, works from the iPad browser)

1. Cloudflare dashboard → **Storage & Databases → D1 → Create database**. Name it `vehicle-expenses`.
2. **Workers & Pages → Create → Create Worker**. Name it `vehicle-expenses` and press Deploy.
3. Press **Edit code**, delete everything, paste all of `worker.js`, then **Deploy**.
4. Worker → **Settings → Bindings → Add → D1 database**. Variable name `DB`, select `vehicle-expenses`.
5. Worker → **Settings → Variables and Secrets → Add**.
   - Secret `API_TOKEN` = a long random password you invent.
   - Text `CURRENCY` = `R` (use `€` if you prefer).
   - Text `TIMEZONE` = `Africa/Johannesburg` (or `Europe/Brussels`).
6. Open your Worker URL (`https://vehicle-expenses.<you>.workers.dev`). Enter the token once. The table creates itself on the first request.

## 2. Apple Watch Shortcut

In the Shortcuts app (iPhone or iPad, syncs to the watch), create a shortcut named **Car**:

1. **Dictate Text** (language: English, stop listening: after pause).
2. **Get Contents of URL**
   - URL: `https://vehicle-expenses.<you>.workers.dev/api/add`
   - Method: **POST**
   - Headers: `Authorization` = `Bearer YOUR_TOKEN`
   - Request Body: **JSON**, one field: `text` (Text) = *Dictated Text*
3. **Get Dictionary Value**: key `say`, from *Contents of URL*.
4. **Speak Text** (or Show Result) = *Dictionary Value*.
5. Shortcut details → turn on **Show on Apple Watch**.

Use it: raise your wrist, say "Hey Siri, Car", wait for the prompt, then say "add 1200 in petrol". The watch replies "Added R1,200 Fuel. This month: R5,400." You can also tap the shortcut on the watch or put it on the Ultra's Action button.

## What you can say

- "add 1200 in petrol" / "add 850 diesel 40 litres at 85,000 km"
- "add 3500 for the service", "spent 4200 on tyres", "add 95 car wash"
- Categories: Fuel, Service, Tyres, Repairs, Insurance, Licence, Tolls & Parking, Washing, Fines. Anything else is filed as Other.
- "add 500 petrol yesterday" back-dates it.
- "undo" or "delete last" removes the last entry.
- Say digits ("1200"), not words ("twelve hundred").

## Optional: multiple vehicles

Add a `vehicle` field (Text, for example `Hilux`) to the JSON body in step 2. It is stored and shown on the dashboard.

## Developer notes

`npm i -D wrangler`, set `database_id` in `wrangler.toml`, `npx wrangler secret put API_TOKEN`, `npx wrangler deploy`. `npm test` runs the parser tests.
