import { strict as assert } from 'assert';
import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { test } from 'node:test';
import { FILES, validateFiles } from '../validate';
import { schemaRegistry } from '../vendor/docs-template/schemas';

const FIXTURES = path.join(__dirname, 'fixtures');
const ROOT = path.join(__dirname, '..');
const registry = schemaRegistry as Parameters<typeof validateFiles>[1];

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'data-validate-'));
}

/** Directory with all three files valid, then optional overrides (raw text). */
function dirWith(overrides: Record<string, string> = {}): string {
  const dir = tmp();

  for (const { file } of FILES) {
    const base = file.replace('.json', '');
    fs.copyFileSync(path.join(FIXTURES, `${base}.valid.json`), path.join(dir, file));
  }

  for (const [file, text] of Object.entries(overrides)) {
    fs.writeFileSync(path.join(dir, file), text);
  }

  return dir;
}

test('all valid fixtures pass', () => {
  assert.deepEqual(validateFiles(dirWith(), registry), []);
});

for (const { file } of FILES) {
  const base = file.replace('.json', '');
  const invalid = fs.readFileSync(path.join(FIXTURES, `${base}.invalid.json`), 'utf-8');

  test(`${file}: invalid fixture fails`, () => {
    const errors = validateFiles(dirWith({ [file]: invalid }), registry);

    assert.equal(errors.length, 1);
    assert.match(errors[0], new RegExp(`^${file}: fails`));
  });

  for (const empty of ['null', '{}', '[]']) {
    test(`${file}: ${empty} fails`, () => {
      const errors = validateFiles(dirWith({ [file]: empty }), registry);

      assert.equal(errors.length, 1);
      assert.match(errors[0], /must not be null, \{\} or \[\]/);
    });
  }

  test(`${file}: missing fails`, () => {
    const dir = dirWith();
    fs.rmSync(path.join(dir, file));

    assert.match(validateFiles(dir, registry)[0], /missing/);
  });

  test(`${file}: malformed JSON fails`, () => {
    assert.match(validateFiles(dirWith({ [file]: '{nope' }), registry)[0], /invalid JSON/);
  });
}

test('YAML Date-shaped lastModified serializes to a string that passes', () => {
  const src = tmp();
  const out = tmp();
  const yaml = [
    '- category: Desktop',
    '  subCategories:',
    '    - name: Windows',
    '      projects:',
    '        - title: A',
    '          lastModified: 2025-08-24T00:00:00Z',
    '          summary: s'
  ].join('\n');

  fs.mkdirSync(path.join(src, 'portfolio'));
  fs.writeFileSync(path.join(src, 'portfolio', 'projects.yml'), yaml);
  execFileSync('npx', ['data-json-yaml', src, out], { cwd: ROOT, stdio: 'pipe' });

  const emitted = JSON.parse(fs.readFileSync(path.join(out, 'portfolio', 'projects.json'), 'utf-8'));
  const value = emitted[0].subCategories[0].projects[0].lastModified;

  assert.equal(typeof value, 'string');
  assert.match(value, /^2025-08-24T00:00:00(\.000)?Z$/);

  const result = registry.projects(emitted);

  assert.equal(result.ok, true);
});

test('CLI exits nonzero on invalid data and zero on valid data', () => {
  const run = (dir: string) =>
    spawnSync(process.execPath, ['--conditions=import', '--import', 'tsx', 'validate.ts', dir], {
      cwd: ROOT,
      encoding: 'utf-8'
    });

  assert.equal(run(dirWith()).status, 0);
  assert.equal(run(dirWith({ 'projects.json': '[]' })).status, 1);
});
