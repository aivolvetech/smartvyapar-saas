import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const ROOT = process.cwd();
const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage', '.sf']);
const IGNORED_FILES = new Set(['package-lock.json', 'scan-secrets.mjs']);

const SECRET_PATTERNS = [
  { name: 'Private Key', regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/ },
  { name: 'AWS Access Key', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'GitHub PAT', regex: /\bgh[pousr]_[A-Za-z0-9_]{36,}\b/ },
  { name: 'Supabase Service Role JWT', regex: /\beyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/ },
  { name: 'Generic Secret Assignment', regex: /(?:SUPABASE_SERVICE_ROLE_KEY|JWT_SECRET|DB_PASSWORD)\s*[:=]\s*['"][^'"\s]{12,}['"]/ }
];

const findings = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(fullPath);
    } else if (entry.isFile()) {
      if (IGNORED_FILES.has(entry.name)) continue;
      if (entry.name.startsWith('.env') && entry.name !== '.env.example') {
        const rel = path.relative(ROOT, fullPath).replace(/\\/g, '/');
        try {
          execSync(`git check-ignore -q "${rel}"`);
          // Properly gitignored local .env file — skip content scan
          continue;
        } catch {
          findings.push({ file: rel, rule: 'Unignored non-example .env file' });
          continue;
        }
      }
      const content = fs.readFileSync(fullPath, 'utf8');
      for (const { name, regex } of SECRET_PATTERNS) {
        if (regex.test(content)) {
          findings.push({ file: path.relative(ROOT, fullPath), rule: name });
        }
      }
    }
  }
}

walk(ROOT);

if (findings.length > 0) {
  console.error('Secret scan failed with findings:');
  for (const finding of findings) {
    console.error(` - ${finding.file}: ${finding.rule}`);
  }
  process.exit(1);
}

console.info('Secret scan passed: 0 findings.');
