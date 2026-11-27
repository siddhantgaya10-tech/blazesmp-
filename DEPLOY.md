# Deploying the BLAZE SMP store + live dashboard

```
 players ──► store.blazesmp.net (Caddy HTTPS) ──► Node app (:3000) ──┐
                                                                      ├──► MariaDB ◄── BlazeCore plugin (Minecraft server)
 admins  ──► store.blazesmp.net/dashboard ───────────────────────────┘
```
The website and the Minecraft server never talk directly. They share one MariaDB/MySQL database: the plugin writes live status and chat,
and picks up queued dashboard actions and paid orders. So **both must reach the same database**.

## 0. What you need
* A domain (e.g. `blazesmp.net`) and a small VPS (Ubuntu 24.04, 1 GB RAM is enough) for the website + database.
* A Minecraft host that allows outgoing MySQL connections (a VPS or a panel host; free hosts like Aternos cannot run plugins).
* Razorpay account (or just use manual UPI mode at first).

## 1. DNS
Add an `A` record: `store` → your VPS IP.

## 2. Server basics (VPS, as root)
```bash
apt update && apt install -y mariadb-server ufw curl
curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt install -y nodejs
apt install -y debian-keyring debian-archive-keyring apt-transport-https && curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor -o /usr/share/keyrings/caddy.gpg \
  && curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy.list && apt update && apt install -y caddy
adduser --system --group --home /opt/blaze-store blaze
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw enable
mysql_secure_installation
```
If the Minecraft server is on a **different** machine: `ufw allow from <MC_SERVER_IP> to any port 3306` and set `bind-address = 0.0.0.0` in
`/etc/mysql/mariadb.conf.d/50-server.cnf`. Never open 3306 to everyone. If Minecraft runs on the same VPS, leave MariaDB on localhost.

## 3. Database (two steps)
1. Edit and run the first block of `deploy/setup-db.sql` (creates the database and the Minecraft user): `mysql -u root < deploy/setup-db.sql` (comment out step 2 first).
2. On the Minecraft server set `plugins/BlazeCore/database.yml`: `type: mysql`, host/port/database `blazesmp`, user `blaze_mc` and its password. Restart the server once.
   Console must show `Admin dashboard bridge online.` (the plugin created all tables).
3. Back on the VPS: `mysql -u root blazesmp < schema.sql`, then run the step-2 grants from `deploy/setup-db.sql` (website user with minimal rights).

## 4. The website
```bash
# upload the website/ folder to /opt/blaze-store (git clone, scp or rsync)
cd /opt/blaze-store && npm install --omit=dev
cp .env.example .env && nano .env      # DB_USER=blaze_web, DB_PASSWORD, ADMIN_PASSWORD (long!), Razorpay or UPI_ID, PUBLIC_URL
chown -R blaze:blaze /opt/blaze-store && chmod 600 .env
cp deploy/blaze-store.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now blaze-store
journalctl -u blaze-store -f           # expect: "BLAZE store on :3000 (...)"
cp deploy/Caddyfile /etc/caddy/Caddyfile && systemctl reload caddy   # HTTPS is automatic
```
Open `https://store.blazesmp.net`. The dashboard is at `/dashboard` (browser login: `ADMIN_USER` / `ADMIN_PASSWORD`; optional second login `MOD_USER` with limited actions).

### Docker alternative (website + database + HTTPS in one command)
`cp .env.example .env`, add `DB_ROOT_PASSWORD=...`, set `DB_USER/DB_PASSWORD/DB_NAME`, then `docker compose up -d`. If Minecraft runs elsewhere, uncomment the `ports` line for `db` and firewall 3306 to that IP.

## 5. Razorpay
1. Use **Test mode** keys first: put `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` in `.env`, restart (`systemctl restart blaze-store`).
2. Dashboard → Webhooks → URL `https://store.blazesmp.net/webhooks/razorpay`, events `payment.captured` and `order.paid`, set a secret and put it in `RAZORPAY_WEBHOOK_SECRET`.
3. Buy a pack with the test card/UPI; within ~30 s the coins arrive in game. Then swap in Live keys.
No Razorpay yet? Leave the keys empty: the site uses manual UPI (`UPI_ID`), customers send the UTR, you approve in `/admin`.

## 6. Lock it down
* `ADMIN_ALLOWED_IPS=your.home.ip` in `.env` limits `/admin` and `/dashboard` to your IPs (or put them behind Cloudflare Access).
* Long unique passwords, never reuse your Minecraft password, never commit `.env` (it is in `.gitignore`).
* Daily backup: `0 4 * * * mysqldump -u root blazesmp | gzip > /var/backups/blazesmp-$(date +\%F).sql.gz`
* The dashboard cannot run console commands. It can only run the actions in `config.yml` → `dashboard.allowed-actions`, it cannot touch OWNER or players at `protect-weight` 90+, and every action is written to the audit log as `web:<name>`.

## 7. Verify
| Check | Expected |
|---|---|
| `/dashboard` → Overview | green, TPS and players update every few seconds |
| Dashboard → Actions → Broadcast | message appears in game within ~3 s |
| Join the server, buy the smallest coin pack in test mode | coins arrive within ~30 s |
| `/youtuber` with 99,999 subscribers | rejected; 100,000 accepted and shows in `/admin` |
| Try buying OWNER / YOUTUBE via the API | refused |

**Dashboard says "server offline":** the plugin is not writing: check `database.yml type: mysql`, the `blaze_mc` password/host/firewall, the console line `Admin dashboard bridge online.`, and that `config.yml dashboard.enabled: true`.
**Orders stay "paid" but not delivered:** same cause (plugin cannot read `store_orders`) or the player name does not exist in `players`.
**Dashboard action "failed":** read the red message; it comes from the plugin (e.g. "protected player", "not online").
