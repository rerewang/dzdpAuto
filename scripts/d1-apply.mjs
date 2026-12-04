import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const remote = process.argv.includes('--remote');
const root = process.cwd();
const dbName = 'dzdp-auto-test';

function runSql({ command, file }) {
  const args = ['--yes', 'wrangler@4.58.0', 'd1', 'execute', dbName, remote ? '--remote' : '--local', '--env', 'test', '--json'];
  if (!remote && process.env.D1_PERSIST_TO) args.push('--persist-to', process.env.D1_PERSIST_TO);
  if (command) args.push('--command', command);
  if (file) args.push('--file', file);
  const result = spawnSync('npx', args, { encoding: 'utf8', cwd: root });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || '');
    process.stderr.write(result.stdout || '');
    process.exit(result.status || 1);
  }
  const text = result.stdout || '';
  const start = text.indexOf('[');
  if (start < 0) return [];
  return JSON.parse(text.slice(start)).flatMap(entry => entry.results || []);
}

function runFile(path) {
  let file = path;
  if (remote) {
    const sql = readFileSync(path, 'utf8').replace(/^\s*PRAGMA\b.*$/gmi, '');
    file = join(mkdtempSync(join(tmpdir(), 'dzdp-d1-')), basename(path));
    writeFileSync(file, sql);
  }
  runSql({ file });
}

runSql({
  command: `CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`
});

const migrations = readdirSync(join(root, 'migrations')).filter(name => name.endsWith('.sql')).sort();
const members = runSql({ command: "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'members'" });
if (members.length === 0) {
  runFile(join(root, 'schema.sql'));
  const values = migrations.map(name => `('${name.replaceAll("'", "''")}')`).join(',');
  if (values) runSql({ command: `INSERT INTO schema_migrations (name) VALUES ${values}` });
  console.log(`initialized ${migrations.length} migrations from schema.sql`);
} else {
  const applied = new Set(runSql({ command: 'SELECT name FROM schema_migrations' }).map(row => row.name));
  for (const name of migrations) {
    if (applied.has(name)) continue;
    runFile(join(root, 'migrations', name));
    runSql({ command: `INSERT INTO schema_migrations (name) VALUES ('${name.replaceAll("'", "''")}')` });
    console.log(`applied ${name}`);
  }
}
console.log('d1-apply-ok');
