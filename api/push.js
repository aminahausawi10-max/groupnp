import webpush from 'web-push';
import pg from 'pg';

const { Client } = pg;

const PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY || 'BNJX1QtVY4I9zpQQScWVm1HVRUgBkdZYs1lJXxgZV4KdKDrzLUncwkLdNQc5V6TVX52hKd6xCTGlpQEDkBsjiq4';
const PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY || 'a7yBEqiyB_pe-9OmP4y76vweY7c65IfBGNgkB8Zf794';

webpush.setVapidDetails('mailto:admin@gmail.com', PUBLIC_KEY, PRIVATE_KEY);

async function getDb() {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query(`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id SERIAL PRIMARY KEY,
      user_id INT NOT NULL,
      endpoint TEXT UNIQUE NOT NULL,
      subscription_json TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  return client;
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  const action = (req.query && req.query.action) || '';

  if (req.method === 'GET' && action === 'vapid_public_key') {
    return res.status(200).json({ ok: true, publicKey: PUBLIC_KEY });
  }

  let db;
  try {
    db = await getDb();

    if (req.method === 'POST' && action === 'subscribe') {
      const { user_id, subscription } = req.body || {};
      if (!subscription || !subscription.endpoint) {
        return res.status(400).json({ ok: false, error: 'Invalid subscription.' });
      }
      await db.query(
        `INSERT INTO push_subscriptions (user_id, endpoint, subscription_json)
         VALUES ($1, $2, $3)
         ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, subscription_json = EXCLUDED.subscription_json`,
        [Number(user_id) || 0, subscription.endpoint, JSON.stringify(subscription)]
      );
      return res.status(200).json({ ok: true });
    }

    if (req.method === 'POST' && action === 'send_call') {
      const { title, body, meeting_id } = req.body || {};
      const rows = (await db.query('SELECT endpoint, subscription_json FROM push_subscriptions')).rows;
      const payload = JSON.stringify({
        title: title || 'Inuwa Membership Group — Incoming Call',
        body: body || 'Admin started a live meeting. Tap to answer!',
        meeting_id: meeting_id || null,
      });

      let sent = 0;
      for (const row of rows) {
        try {
          await webpush.sendNotification(JSON.parse(row.subscription_json), payload);
          sent++;
        } catch (err) {
          if (err.statusCode === 410 || err.statusCode === 404) {
            await db.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [row.endpoint]);
          }
        }
      }
      return res.status(200).json({ ok: true, sent });
    }

    return res.status(400).json({ ok: false, error: 'Unknown push action.' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  } finally {
    if (db) await db.end().catch(() => {});
  }
}
