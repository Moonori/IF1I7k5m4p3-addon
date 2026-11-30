// Instance secret. It encrypts the harvest cache at rest (portal credentials
// and credential-bearing stream URLs must not sit on disk in plain text).

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Keep using the old proxy-secret file when it exists so encrypted harvest
// state written by earlier versions still decrypts after upgrading.
function defaultSecretFile() {
  const legacy = path.join(process.cwd(), 'data', 'proxy-secret');
  if (fs.existsSync(legacy)) return legacy;
  return path.join(process.cwd(), 'data', 'secret');
}

// Path traversal guard: the secret file must resolve inside the working dir.
function resolveSecretFile() {
  const configured = process.env.F1_SECRET_FILE || defaultSecretFile();
  const resolved = path.resolve(configured);
  const root = path.resolve(process.cwd());
  if (!resolved.startsWith(root + path.sep) && resolved !== root) {
    throw new Error(`F1_SECRET_FILE escapes the working directory: ${configured}`);
  }
  return resolved;
}
const SECRET_FILE = resolveSecretFile();

function loadSecret() {
  // PROXY_SECRET was the name used before the stream relay was removed.
  const fromEnv = process.env.F1_SECRET || process.env.PROXY_SECRET;
  if (fromEnv) return fromEnv;
  try {
    const s = fs.readFileSync(SECRET_FILE, 'utf8').trim();
    if (s.length >= 16) return s;
  } catch { /* create it below */ }
  const s = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(path.dirname(SECRET_FILE), { recursive: true });
    fs.writeFileSync(SECRET_FILE, s, { encoding: 'utf8', mode: 0o600 });
  } catch { /* ephemeral secret is still usable */ }
  return s;
}

const SECRET = loadSecret();

/** Shared instance secret used to encrypt the harvest cache. */
export function getSecret() {
  return SECRET;
}
