# Deploy the store + dashboard on Vercel

The site is already prepared: `api/index.js` exports the Express app, `vercel.json` sends every request to it, and `public/` is served as static files.

## Read this first
1. **You need a database that Vercel can reach over the internet.** Vercel runs serverless functions, so `localhost` databases do not work. Use a managed MySQL/MariaDB-compatible
   service that allows public TLS connections (for example TiDB Cloud, Aiven, Railway) or your own VPS MariaDB opened to the internet **with TLS and a strong password**
   (Vercel has no fixed IP, so you cannot IP-allowlist it). The **Minecraft server connects to the same database**, so it must be reachable from there too.
2. **Vercel's free Hobby plan is for non-commercial use.** Selling ranks and coins is commercial, so check Vercel's current terms and use the Pro plan for the live store.
3. Rate limits on the site are per serverless instance (not global). The admin pages are still protected by passwords and, optionally, `ADMIN_ALLOWED_IPS`.
4. Razorpay's webhook is only a backup; the normal path is the browser verifying the payment. Test the webhook in Razorpay test mode before relying on it.

## Steps
### A. Database
1. Create the database `blazesmp` at your provider and note host, port, user, password. Turn on TLS if there is a switch.
2. Minecraft server → `plugins/BlazeCore/database.yml`:
   ```yaml
   type: mysql
   mysql: { host: <host>, port: <port>, database: blazesmp, username: <user>, password: "<password>", ssl: true }
   ```
   Restart the server once; the console must say `Admin dashboard bridge online.` (the plugin creates all tables).
3. In the provider's SQL console run `schema.sql` from this folder (website tables). If you can create a second restricted user, use the grants from `deploy/setup-db.sql` for it.

### B. Push the code to GitHub
Put the `website/` folder in a (private) GitHub repo. `.gitignore` already excludes `.env` and `node_modules`. Never commit secrets.

### C. Create the Vercel project
1. vercel.com → **Add New… → Project** → import the repo. If the site is in a subfolder, set **Root Directory** to `website`.
2. Framework Preset: **Other**. Leave Build Command and Output Directory empty. Install Command: `npm install`.
3. **Environment Variables** (Settings → Environment Variables, for Production):

| Name | Value |
|---|---|
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | from your provider |
| `DB_SSL` | `true` (if your provider requires TLS) |
| `ADMIN_USER`, `ADMIN_PASSWORD` | admin login (password 10+ characters, make it long) |
| `MOD_USER`, `MOD_PASSWORD` | optional moderator login |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Razorpay (start with test keys) |
| `UPI_ID` | only if you use manual UPI mode (leave the Razorpay keys empty) |
| `PUBLIC_URL` | `https://store.blazesmp.net` |
| `YOUTUBER_MIN_SUBSCRIBERS` | `100000` |
| `ADMIN_ALLOWED_IPS` | optional, your IPs comma-separated (note: breaks if your home IP changes) |

4. Click **Deploy**. `vercel.json` pins the function to Mumbai (`bom1`); change `regions` to match your database's region for speed.

### D. Domain
Project → **Settings → Domains** → add `store.blazesmp.net` → Vercel shows the DNS record to create (usually a `CNAME` for `store`). HTTPS is automatic.

### E. Razorpay
Dashboard → Webhooks → URL `https://store.blazesmp.net/webhooks/razorpay`, events `payment.captured` and `order.paid`, secret = `RAZORPAY_WEBHOOK_SECRET`. Redeploy after changing env vars.

### CLI alternative
```bash
npm i -g vercel && cd website && vercel      # first run links the project
vercel env add DB_HOST production            # repeat for every variable above
vercel --prod
```

## Verify
| Check | Expected |
|---|---|
| `https://store.blazesmp.net` | store page with ₹ prices |
| `/dashboard` (browser login) | Overview turns green within ~10 s of the Minecraft server running |
| Dashboard → Actions → Broadcast | appears in game in ~3 s |
| Buy a coin pack with Razorpay test mode | coins arrive in game within ~30 s |
| `/youtuber` with 99,999 subs | rejected |

## Troubleshooting
* **500 on every page:** Vercel → project → Logs. Usually a wrong `DB_*` value or `DB_SSL` mismatch (`ETIMEDOUT`/`handshake` errors = firewall or TLS).
* **Overview says offline:** the plugin is not writing: `database.yml type: mysql`, `ssl: true`, correct host, and check the console line above.
* **"Too many connections":** your provider's connection cap is low; the site already uses 2 per instance. Use the provider's pooler endpoint if it has one.
* **Orders stay paid but undelivered:** the plugin cannot read the database or the player name is not in `players`.
* **Slow first load:** cold start of the serverless function; the dashboard polls every 4 s, so it stays warm while open.
