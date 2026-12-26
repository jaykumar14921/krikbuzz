'use strict';
// Web Push wicket alerts: delivered by the service worker even when the tab is closed.
const webpush = require('web-push');
const db = require('./db');

db.exec(`CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, sub TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);

function vapid() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  }
  db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run('vapid', JSON.stringify(webpush.generateVAPIDKeys()));
  return JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'vapid'").get().value);
}
const keys = vapid();
webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@example.com', keys.publicKey, keys.privateKey);

// Only real browser push services, so the server can't be made to call arbitrary URLs.
const PUSH_HOSTS = /(^|\.)(googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)$/;
function subscribe(sub) {
  let url;
  try { url = new URL(sub.endpoint); } catch { return false; }
  if (url.protocol !== 'https:' || !PUSH_HOSTS.test(url.hostname) || !sub.keys?.p256dh || !sub.keys?.auth) return false;
  db.prepare('INSERT OR REPLACE INTO push_subs (endpoint, sub) VALUES (?, ?)').run(sub.endpoint, JSON.stringify(sub));
  return true;
}
function unsubscribe(endpoint) { db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(String(endpoint || '')); }

function sendWicket(ball) {
  const payload = JSON.stringify({
    title: 'WICKET! Krikbuzz Live',
    body: `${ball.wicket.playerOut} (${ball.wicket.type}), over ${ball.over}.${ball.ballInOver + 1}`,
    tag: `wkt-${ball.seq}`,
  });
  for (const row of db.prepare('SELECT endpoint, sub FROM push_subs').all()) {
    webpush.sendNotification(JSON.parse(row.sub), payload, { TTL: 60 })
      .catch(e => { if (e.statusCode === 404 || e.statusCode === 410) unsubscribe(row.endpoint); });
  }
}

module.exports = { publicKey: keys.publicKey, subscribe, unsubscribe, sendWicket };
