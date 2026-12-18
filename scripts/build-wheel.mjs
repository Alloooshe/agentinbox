#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
/**
 * Builds the pip package: dist/pypi/alloooshe_agent_inbox-<version>-py3-none-any.whl.
 *
 * The wheel is packaging/pypi (a small Python module that starts Node.js) with the program beside it in app/:
 * the npm package as it would be published (npm pack) and its production dependencies, exactly as package-lock.json
 * names them. The version comes from package.json here, so no Python file carries one that could fall behind.
 * Run `npm run wheel`, which builds first. It needs uv, or python3 with the `build` module.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const stage = join(root, 'dist', 'pypi-stage');
const out = join(root, 'dist', 'pypi');
const moduleDir = join(stage, 'alloooshe_agent_inbox');
const app = join(moduleDir, 'app');

const shell = process.platform === 'win32';
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', shell });

/** npm writes 1.2.3-beta.4 and Python writes 1.2.3b4. */
function pythonVersion(v) {
  const m = v.match(/^(\d+\.\d+\.\d+)(?:-(alpha|beta|rc)\.(\d+))?$/);
  if (!m) throw new Error(`Cannot write "${v}" as a Python version. Use x.y.z, or x.y.z-alpha.N, x.y.z-beta.N or x.y.z-rc.N.`);
  return m[1] + (m[2] ? { alpha: 'a', beta: 'b', rc: 'rc' }[m[2]] + m[3] : '');
}

/** Every file under a folder, as paths from that folder. Links are returned and not followed. */
function walk(dir, base = dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    const st = lstatSync(path);
    return st.isDirectory() ? walk(path, base) : [{ path: relative(base, path), link: st.isSymbolicLink() }];
  });
}

/** The names in a zip file, read from the list at its end. */
function zipNames(file) {
  const buf = readFileSync(file);
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error(`${file} is not a zip file`);
  const count = buf.readUInt16LE(end + 10);
  if (count === 0xffff) throw new Error(`${file} holds too many files to check here (zip64)`);
  const names = [];
  for (let at = buf.readUInt32LE(end + 16), i = 0; i < count; i++) {
    const [name, extra, comment] = [buf.readUInt16LE(at + 28), buf.readUInt16LE(at + 30), buf.readUInt16LE(at + 32)];
    names.push(buf.toString('utf8', at + 46, at + 46 + name));
    at += 46 + name + extra + comment;
  }
  return names;
}

const version = pythonVersion(pkg.version);
rmSync(stage, { recursive: true, force: true });
cpSync(join(root, 'packaging', 'pypi'), stage, { recursive: true, filter: (src) => !/__pycache__|\.pyc$/.test(src) });

// The program: what npm would publish, then the dependencies the lock file names.
const tarball = run('npm', ['pack', '--silent', '--pack-destination', stage], root).trim().split('\n').pop();
run('tar', ['-xzf', join(stage, tarball), '-C', stage]);
rmSync(join(stage, tarball));
renameSync(join(stage, 'package'), app);
if (!existsSync(join(app, 'dist', 'src', 'cli', 'index.js'))) throw new Error('The build is missing from the package. Run `npm run wheel`, which builds first.');
copyFileSync(join(root, 'package-lock.json'), join(app, 'package-lock.json'));
run('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], app);
// Command links and npm's own notes: nothing the program reads, and a wheel cannot hold a link.
for (const extra of ['package-lock.json', 'node_modules/.bin', 'node_modules/.package-lock.json']) rmSync(join(app, extra), { recursive: true, force: true });

// The wheel says it runs anywhere (py3-none-any). A compiled addon or a link would make that untrue.
const files = walk(app);
const native = files.filter((f) => /\.node$|(^|[\\/])binding\.gyp$/.test(f.path));
if (native.length) throw new Error(`A dependency has a compiled addon, so one wheel no longer fits every platform:\n  ${native.map((f) => f.path).join('\n  ')}`);
const links = files.filter((f) => f.link);
if (links.length) throw new Error(`A wheel cannot hold links:\n  ${links.map((f) => f.path).join('\n  ')}`);

writeFileSync(join(moduleDir, '_version.py'), `__version__ = "${version}"\n`);

const name = `alloooshe_agent_inbox-${version}-py3-none-any.whl`;
const wheel = join(out, name);
mkdirSync(out, { recursive: true });
rmSync(wheel, { force: true });
const has = (cmd) => { try { execFileSync(cmd, ['--version'], { stdio: 'ignore', shell }); return true; } catch { return false; } };
if (has('uv')) run('uv', ['build', '--wheel', '--out-dir', out, stage], root);
else if (has('python3')) run('python3', ['-m', 'build', '--wheel', '--outdir', out, stage], root);
else throw new Error('Building the wheel needs uv (https://docs.astral.sh/uv/) or python3 with the build module.');
if (!existsSync(wheel)) throw new Error(`The build did not write ${wheel}`);

// A build tool that quietly skipped a folder would leave a wheel that installs and then cannot start.
const inside = new Set(zipNames(wheel));
const must = ['boot.cjs', '__init__.py', 'app/package.json', 'app/NOTICE', 'app/src/relay/LICENSE', 'app/dist/src/cli/index.js',
  ...Object.keys(pkg.dependencies).map((dep) => `app/node_modules/${dep}/package.json`)];
const missing = must.filter((f) => !inside.has(`alloooshe_agent_inbox/${f}`));
if (missing.length) throw new Error(`The wheel is missing:\n  ${missing.join('\n  ')}`);
const staged = files.length;
const packed = [...inside].filter((f) => f.startsWith('alloooshe_agent_inbox/app/')).length;
if (packed !== staged) throw new Error(`The wheel holds ${packed} of the program's ${staged} files.`);

const sum = createHash('sha256').update(readFileSync(wheel)).digest('hex');
console.log(`${wheel}\nsha256 ${sum}\n${staged} program files, ${(lstatSync(wheel).size / 1048576).toFixed(1)} MB`);
console.log(`Try it:    uv tool run --from ${wheel} agent-inbox status\nUpload it: uv publish ${wheel}`);
