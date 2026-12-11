// Sign-in: users with scrypt-hashed passwords and cookie sessions.
const crypto = require('node:crypto');

const COOKIE = 'hb_session';
const SESSION_DAYS = 14;
const MAX_FAILS = 10, FAIL_WINDOW_MS = 15 * 60 * 1000;

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const [, salt, key] = String(stored).split('$');
  if (!salt || !key) return false;
  const k = crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 64);
  return crypto.timingSafeEqual(k, Buffer.from(key, 'hex'));
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
function cookies(req) {
  return Object.fromEntries(String(req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
}

module.exports = function auth({ get, run, all, bad, HttpError, on, raw, publicUrl }) {
  const fails = new Map(); // ip|username -> [failure timestamps]
  // Secure cookie only when this request came over HTTPS (via the reverse proxy), so office
  // computers can still sign in over plain http://<computer>:3000 on the local network.
  const secure = (req) => !!req && (!!req.socket.encrypted || (!!process.env.TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https'));

  function checkPassword(pw) {
    if (typeof pw !== 'string' || pw.length < 10) bad('Password must be at least 10 characters');
  }
  function startSession(userId, req) {
    const token = crypto.randomBytes(32).toString('base64url');
    run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
    run('INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?,?,?)', sha(token), userId, Date.now() + SESSION_DAYS * 864e5);
    return `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure(req) ? '; Secure' : ''}`;
  }
  const publicUser = (u) => u && { id: u.id, username: u.username, name: u.name };

  function userFromRequest(req) {
    const token = cookies(req)[COOKIE];
    if (!token) return null;
    const s = get('SELECT * FROM sessions WHERE token_hash=? AND expires_at > ?', sha(token), Date.now());
    return s ? publicUser(get('SELECT * FROM users WHERE id=?', s.user_id)) : null;
  }

  const ok = (data, cookie) => raw(200, JSON.stringify(data), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(cookie ? { 'Set-Cookie': cookie } : {}) });

  on('GET', '/api/auth/me', (p, b, q, req) => ({ user: userFromRequest(req), setupNeeded: !get('SELECT 1 FROM users LIMIT 1') }), { public: true });

  // First run only: create the first administrator.
  on('POST', '/api/auth/setup', (p, b, q, req) => {
    if (get('SELECT 1 FROM users LIMIT 1')) throw new HttpError(403, 'Already set up');
    if (!b.username) bad('Username is required');
    checkPassword(b.password);
    const id = Number(run('INSERT INTO users(username, name, password_hash) VALUES (?,?,?)', b.username.trim(), b.name || b.username, hashPassword(b.password)).lastInsertRowid);
    return ok({ user: publicUser(get('SELECT * FROM users WHERE id=?', id)) }, startSession(id, req));
  }, { public: true });

  on('POST', '/api/auth/login', (p, b, q, req) => {
    const now = Date.now();
    const key = `${req.ip}|${String(b.username || '').trim().toLowerCase()}`; // lock the account from that address only
    const recent = (fails.get(key) || []).filter((t) => now - t < FAIL_WINDOW_MS);
    if (recent.length >= MAX_FAILS) throw new HttpError(429, 'Too many failed attempts. Try again in 15 minutes.');
    const u = get('SELECT * FROM users WHERE username=?', String(b.username || '').trim());
    if (!u || !verifyPassword(String(b.password || ''), u.password_hash)) {
      recent.push(now); fails.set(key, recent);
      throw new HttpError(401, 'Wrong username or password');
    }
    fails.delete(key);
    return ok({ user: publicUser(u) }, startSession(u.id, req));
  }, { public: true });

  on('POST', '/api/auth/logout', (p, b, q, req) => {
    const token = cookies(req)[COOKIE];
    if (token) run('DELETE FROM sessions WHERE token_hash=?', sha(token));
    return ok({ ok: true }, `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
  }, { public: true });

  // User management (any signed-in user; this is a small trusted team).
  on('GET', '/api/users', () => all('SELECT id, username, name, created_at FROM users ORDER BY username'));
  on('POST', '/api/users', (p, b) => {
    if (!b.username) bad('Username is required');
    checkPassword(b.password);
    try { run('INSERT INTO users(username, name, password_hash) VALUES (?,?,?)', b.username.trim(), b.name || b.username, hashPassword(b.password)); }
    catch (e) { if (/UNIQUE/.test(e.message)) bad('That username is taken'); throw e; }
    return { ok: true };
  });
  on('DELETE', '/api/users/:id', (p, b, q, req) => {
    if (Number(p.id) === req.user.id) bad('You cannot delete yourself');
    run('DELETE FROM users WHERE id=?', p.id);
    return { ok: true };
  });
  on('POST', '/api/users/me/password', (p, b, q, req) => {
    const u = get('SELECT * FROM users WHERE id=?', req.user.id);
    if (!verifyPassword(String(b.current || ''), u.password_hash)) bad('Current password is wrong');
    checkPassword(b.password);
    run('UPDATE users SET password_hash=? WHERE id=?', hashPassword(b.password), u.id);
    run('DELETE FROM sessions WHERE user_id=?', u.id);
    return ok({ ok: true }, startSession(u.id, req));
  });

  return { userFromRequest, hashPassword };
};
