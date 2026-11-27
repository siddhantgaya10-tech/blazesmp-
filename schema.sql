-- Run once if you prefer to create tables yourself (the server also creates them on start).
CREATE TABLE IF NOT EXISTS store_orders (id VARCHAR(36) PRIMARY KEY, username VARCHAR(32), kind VARCHAR(8), item VARCHAR(32), amount BIGINT, duration_days INT, price_inr INT, status VARCHAR(20), created BIGINT, delivered INT, delivered_at BIGINT, payment_ref VARCHAR(64));
CREATE TABLE IF NOT EXISTS yt_applications (id VARCHAR(36) PRIMARY KEY, username VARCHAR(32), channel_name VARCHAR(100), channel_url VARCHAR(200), subscribers INT, email VARCHAR(120), discord VARCHAR(60), videos TEXT, about TEXT, status VARCHAR(16), created BIGINT, reviewed_by VARCHAR(40));
CREATE TABLE IF NOT EXISTS server_status (id INT PRIMARY KEY, updated BIGINT, data MEDIUMTEXT);
CREATE TABLE IF NOT EXISTS admin_commands (id VARCHAR(36) PRIMARY KEY, created BIGINT, actor VARCHAR(40), action VARCHAR(20), args TEXT, status VARCHAR(12), result VARCHAR(255));
CREATE TABLE IF NOT EXISTS chat_log (ts BIGINT, name VARCHAR(32), msg VARCHAR(256));
