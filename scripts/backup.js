// Safe backup while HtecBooks is running: node scripts/backup.js [folder]
// Writes backups/htecbooks-YYYY-MM-DD-HHMM.db and keeps the newest 60.
const fs = require('node:fs'), path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const root = path.join(__dirname, '..');
const src = process.env.DB_FILE || path.join(root, 'data', 'htecbooks.db');
const dir = path.resolve(process.argv[2] || path.join(root, 'backups'));
fs.mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-');
const out = path.join(dir, `htecbooks-${stamp}.db`);
new DatabaseSync(src, { readOnly: true }).exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
const old = fs.readdirSync(dir).filter((f) => /^htecbooks-.*\.db$/.test(f)).sort().reverse().slice(60);
for (const f of old) fs.unlinkSync(path.join(dir, f));
console.log('Backup written to', out);
