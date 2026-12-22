/**
 * Fetches the site's own zod validators (Docs-Template src/config/schemas.ts)
 * at a pinned commit, verifies the content hash, and writes it to
 * vendor/docs-template/schemas.ts (gitignored). The schemas are deliberately
 * not copied into this repo so the gate always matches what the site runs.
 *
 * To update: bump COMMIT and SHA256 together after reviewing the new schemas.
 *
 * It also fetches the investor pitch-deck validator (SubZeroDev.com
 * src/content/pitch-deck.ts) the same way, from PITCH_DECK below. That pin must name the merged
 * commit, never a branch or PR head. A failure to fetch or verify it fails this script, and so
 * the build, the tests and the release.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

const COMMIT = '8cc1ca1871536e0cfafd531ab5fff28c944a2ac6';
const SHA256 = '098f7e8e2fc135de96b24385225e11af06a1268d5df6b4c9374c6e5781f103f7';
const URL = `https://raw.githubusercontent.com/The-Running-Dev/Docs-Template/${COMMIT}/src/config/schemas.ts`;
const OUT = path.join(__dirname, '..', 'vendor', 'docs-template', 'schemas.ts');

export type FilePin = { repo: string; filePath: string; commit: string; sha256: string; out: string };

/**
 * The authoritative pitch-deck validator at the merged commit (SubZeroDev.com PR #163, adds visual).
 * Bump commit and sha256 together, only to a merged commit, after reviewing the change.
 */
export const PITCH_DECK: FilePin = {
  repo: 'The-Running-Dev/SubZeroDev.com',
  filePath: 'src/content/pitch-deck.ts',
  commit: '2e595065dd04ae547caeaa9c4c75923bc42d2ca1',
  sha256: '70c61b6ccad0a05aa7bdb34f345ab9bc2aa09e62ac5af0409907a12cd1a897de',
  out: path.join(__dirname, '..', 'vendor', 'subzerodev-com', 'pitch-deck.ts')
};

/** Fetches one file at an immutable commit and writes it only if its SHA-256 matches the pin. */
export async function fetchPinned(pin: FilePin, fetchImpl: typeof fetch = fetch): Promise<string> {
  const url = `https://raw.githubusercontent.com/${pin.repo}/${pin.commit}/${pin.filePath}`;
  const res = await fetchImpl(url);

  if (!res.ok) {
    throw new Error(`Fetching ${url} failed: HTTP ${res.status}`);
  }

  const body = await res.text();
  const actual = crypto.createHash('sha256').update(body).digest('hex');

  if (actual !== pin.sha256) {
    throw new Error(`${pin.filePath} at ${pin.commit} has sha256 ${actual}, expected ${pin.sha256}`);
  }

  fs.mkdirSync(path.dirname(pin.out), { recursive: true });
  fs.writeFileSync(pin.out, body, 'utf-8');

  return body;
}

async function main(): Promise<void> {
  await fetchPinned(PITCH_DECK);
  console.log(`[INFO] Fetched pitch-deck validator @ ${PITCH_DECK.commit.slice(0, 7)}`);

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

if (process.argv[1] && /fetch-schemas\.ts$/.test(process.argv[1])) main().catch(error => {
  console.error(`[ERROR] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
