# BLAZE SMP store
`npm install && cp .env.example .env` (edit) `&& npm start` - needs Node 20+ and the same MySQL/MariaDB database as BlazeCore.
Edit prices in `prices.json`. Admin panel: `/admin` (HTTP basic auth from `.env`). Razorpay webhook URL: `/webhooks/razorpay` (events: payment.captured, order.paid).
