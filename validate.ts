/**
 * Validates the emitted artifacts/portfolio/*.json with the site's own
 * validators (schemaRegistry from Docs-Template). Validates the serialized
 * JSON, not the in-memory YAML, because that is what browsers fetch.
 *
 * Run with: node --conditions=import --import tsx validate.ts [dir]
 * (subzerodev-data-json/zod is ESM import-only, hence --conditions=import.)
 * Exits nonzero on any failure.
 */
import * as fs from 'fs';
import * as path from 'path';

export type SchemaId = 'projects' | 'portfolio' | 'cv';
type Validator = (raw: unknown) => { ok: true } | { ok: false; message: string };

export const FILES: ReadonlyArray<{ file: string; schema: SchemaId }> = [
  { file: 'projects.json', schema: 'projects' },
  { file: 'portfolioData.json', schema: 'portfolio' },
  { file: 'cvData.json', schema: 'cv' }
];

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value as object).length === 0;

  return false;
}

export function validateFiles(dir: string, registry: Record<SchemaId, Validator>): string[] {
  const errors: string[] = [];

  for (const { file, schema } of FILES) {
    const full = path.join(dir, file);

    if (!fs.existsSync(full)) {
      errors.push(`${file}: missing (${full})`);
      continue;
    }

    let parsed: unknown;

    try {
      parsed = JSON.parse(fs.readFileSync(full, 'utf-8'));
    } catch (error) {
      errors.push(`${file}: invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }

    if (isEmpty(parsed)) {
      errors.push(`${file}: must not be null, {} or []`);
      continue;
    }

    const result = registry[schema](parsed);

    if (!result.ok) {
      errors.push(`${file}: fails '${schema}' schema: ${result.message}`);
    }
  }

  return errors;
}

async function main(): Promise<void> {
  const dir = process.argv[2] ?? path.join(__dirname, 'artifacts', 'portfolio');
  const { schemaRegistry } = await import('./vendor/docs-template/schemas');
  const errors = validateFiles(dir, schemaRegistry as Record<SchemaId, Validator>);

  if (errors.length > 0) {
    errors.forEach(e => console.error(`[ERROR] ${e}`));
    console.error(`[ERROR] Validation Failed: ${errors.length} problem(s) in ${dir}`);
    process.exit(1);
  }

  console.log(`[INFO] Validation Passed: ${FILES.length} file(s) in ${dir}`);
}

if (process.argv[1] && /validate\.ts$/.test(process.argv[1])) {
  main().catch(error => {
    console.error(`[ERROR] Validation Failed: ${error instanceof Error ? error.stack : String(error)}`);
    process.exit(1);
  });
}
