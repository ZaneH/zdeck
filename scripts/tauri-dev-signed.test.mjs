import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const script = resolve('scripts/tauri-dev-signed.sh');
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'zdeck signing '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'node_modules', '.bin');
  mkdirSync(bin, { recursive: true });
  const executable = (name, source) => {
    const path = join(bin, name);
    writeFileSync(path, `#!/bin/sh\n${source}\n`, { mode: 0o755 });
    return path;
  };
  executable('uname', 'echo "${TEST_PLATFORM:-Darwin}"');
  executable('codesign', 'printf "%s\\n" "$@" > "$TEST_DIR/sign-args"; exit "${TEST_SIGN_EXIT:-0}"');
  executable('tauri', 'printf "%s\\n" "$@" > "$TEST_DIR/tauri-args"; printf "%s\\n%s" "$CARGO_TARGET_AARCH64_APPLE_DARWIN_RUNNER" "$CARGO_TARGET_X86_64_APPLE_DARWIN_RUNNER" > "$TEST_DIR/runners"');
  const app = executable('app with spaces', 'printf "%s" "$1" > "$TEST_DIR/launched"');
  const run = (args = [], env = {}) => spawnSync('bash', [script, ...args], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`,
      TEST_DIR: dir, ZDECK_DEV_SIGNING_IDENTITY: 'zDeck Local Development', ...env },
  });
  return { dir, app, run };
}

test('sets both Cargo runners and forwards Tauri arguments', (t) => {
  const { dir, run } = fixture(t);
  assert.equal(run(['--no-watch']).status, 0);
  assert.equal(readFileSync(join(dir, 'tauri-args'), 'utf8'), 'dev\n--no-watch\n');
  const runners = readFileSync(join(dir, 'runners'), 'utf8').split('\n');
  assert.equal(runners[0], runners[1]);
  assert.equal(runners[0], 'bash ../scripts/tauri-dev-signed.sh --run-binary');
});

test('Cargo-style whitespace splitting launches the runner in a checkout with spaces', (t) => {
  const { dir, app, run } = fixture(t);
  mkdirSync(join(dir, 'scripts'));
  mkdirSync(join(dir, 'src-tauri'));
  writeFileSync(join(dir, 'scripts', 'tauri-dev-signed.sh'), readFileSync(script));
  assert.equal(run().status, 0);
  const [runner] = readFileSync(join(dir, 'runners'), 'utf8').split('\n');
  const [command, ...args] = runner.split(/\s+/);
  const result = spawnSync(command, [...args, app, 'argument with spaces'], {
    cwd: join(dir, 'src-tauri'), encoding: 'utf8',
    env: { ...process.env, PATH: `${join(dir, 'node_modules', '.bin')}:${process.env.PATH}`,
      TEST_DIR: dir, ZDECK_DEV_SIGNING_IDENTITY: 'zDeck Local Development' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(dir, 'launched'), 'utf8'), 'argument with spaces');
});

test('signs before launch and preserves binary arguments with spaces', (t) => {
  const { dir, app, run } = fixture(t);
  assert.equal(run(['--run-binary', app, 'argument with spaces']).status, 0);
  assert.equal(readFileSync(join(dir, 'sign-args'), 'utf8'), `--force\n--sign\nzDeck Local Development\n--identifier\ncom.deck.local\n${app}\n`);
  assert.equal(readFileSync(join(dir, 'launched'), 'utf8'), 'argument with spaces');
});

test('refuses unsigned fallback, missing identity and unsupported platforms', (t) => {
  const { dir, app, run } = fixture(t);
  assert.notEqual(run(['--run-binary', app], { TEST_SIGN_EXIT: '1' }).status, 0);
  assert.equal(existsSync(join(dir, 'launched')), false);
  for (const env of [{ ZDECK_DEV_SIGNING_IDENTITY: '' }, { ZDECK_DEV_SIGNING_IDENTITY: '-' }, { TEST_PLATFORM: 'Linux' }]) {
    assert.notEqual(run([], env).status, 0);
  }
  assert.equal(existsSync(join(dir, 'tauri-args')), false);
});
