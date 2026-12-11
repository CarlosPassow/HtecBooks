// Starts HtecBooks on a throwaway database and returns a signed-in API client.
const path = require('node:path'), os = require('node:os');
process.env.DB_FILE = path.join(os.tmpdir(), `htecbooks-test-${process.pid}-${Date.now()}.db`);
process.env.SMTP_HOST = 'json';
process.env.STRIPE_SECRET_KEY = 'sk_test_fake';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';

async function start() {
  const { server } = require('../server.js');
  await new Promise((r) => server.listen(0, r));
  const root = `http://localhost:${server.address().port}`;
  process.env.PUBLIC_URL = root;
  let cookie = '';
  const request = async (p, method = 'GET', body, headers = {}) => {
    const r = await fetch(root + p, { method, redirect: 'manual', headers: { 'Content-Type': 'application/json', cookie, ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
    return r;
  };
  const call = async (p, method = 'GET', body) => {
    const r = await request('/api' + p, method, body);
    const j = await r.json(); if (!r.ok) throw new Error(j.error); return j;
  };
  await call('/auth/setup', 'POST', { username: 'admin', password: 'correct horse battery' });
  const acc = Object.fromEntries((await call('/accounts')).map((a) => [a.code, a.id]));
  return { server, root, call, request, acc, logout: () => { cookie = ''; } };
}
module.exports = { start };
