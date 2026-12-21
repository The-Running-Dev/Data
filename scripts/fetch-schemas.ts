/**
 * Fetches the site's own zod validators (Docs-Template src/config/schemas.ts)
 * at a pinned commit, verifies the content hash, and writes it to
 * vendor/docs-template/schemas.ts (gitignored). The schemas are deliberately
 * not copied into this repo so the gate always matches what the site runs.
 *
 * To update: bump COMMIT and SHA256 together after reviewing the new schemas.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

const COMMIT = '8cc1ca1871536e0cfafd531ab5fff28c944a2ac6';
const SHA256 = '098f7e8e2fc135de96b24385225e11af06a1268d5df6b4c9374c6e5781f103f7';
const URL = `https://raw.githubusercontent.com/The-Running-Dev/Docs-Template/${COMMIT}/src/config/schemas.ts`;
const OUT = path.join(__dirname, '..', 'vendor', 'docs-template', 'schemas.ts');

async function main(): Promise<void> {
  const res = await fetch(URL);

  if (!res.ok) {
    throw new Error(`Fetching ${URL} failed: HTTP ${res.status}`);
  }

  const body = await res.text();
  const actual = crypto.createHash('sha256').update(body).digest('hex');

  if (actual !== SHA256) {
    throw new Error(`schemas.ts at ${COMMIT} has sha256 ${actual}, expected ${SHA256}`);
  }

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, body, 'utf-8');

  console.log(`[INFO] Fetched Docs-Template schemas.ts @ ${COMMIT.slice(0, 7)}`);
}

main().catch(error => {
  console.error(`[ERROR] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
