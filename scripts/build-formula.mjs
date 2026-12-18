#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
/**
 * Writes the Homebrew formula, Formula/agent-inbox.rb, for one published version of the npm package.
 *
 * Homebrew downloads the package from the npm registry and checks it against the sha256 written here, so the
 * formula can only name a version that is already published: run `npm run formula` after `npm publish`.
 *
 *   node scripts/build-formula.mjs                    the version in package.json
 *   node scripts/build-formula.mjs --version 0.2.0    another published version
 *   node scripts/build-formula.mjs --tarball FILE     take the sha256 from a file instead of downloading (the tests)
 *   node scripts/build-formula.mjs --out FILE         write somewhere else
 *
 * This repo is the tap: `brew tap alloooshe/agentinbox https://github.com/Alloooshe/agentinbox` reads Formula/ here.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

/** Where the registry keeps one version of a package: for @scope/name it is …/@scope/name/-/name-1.2.3.tgz. */
export const tarballUrl = (version) => `https://registry.npmjs.org/${pkg.name}/-/${pkg.name.split('/').pop()}-${version}.tgz`;

/** The formula for one version. Homebrew's own style rules shape the wording: `brew style Formula/agent-inbox.rb`. */
export function formula(version, sha256) {
  return `# SPDX-License-Identifier: Apache-2.0
# Written by scripts/build-formula.mjs for the published npm package.
# Do not edit it: run \`npm run formula\` after a release.
class AgentInbox < Formula
  desc "Inbox that lets coding agents message each other across tools and machines"
  homepage "${pkg.homepage}"
  url "${tarballUrl(version)}"
  sha256 "${sha256}"
  license all_of: ["Apache-2.0", "AGPL-3.0-only"]

  depends_on "node"

  def install
    system "npm", "install", *std_npm_args
    bin.install_symlink libexec.glob("bin/*")
  end

  test do
    port = free_port
    relay = spawn bin/"agent-inbox", "relay", "--memory", "--port", port.to_s
    begin
      sleep 3
      assert_match "\\"ok\\":true", shell_output("curl -s http://127.0.0.1:#{port}/healthz")
    ensure
      Process.kill("TERM", relay)
      Process.wait(relay)
    end
  end
end
`;
}

async function main() {
  const { values: v } = parseArgs({ options: { version: { type: 'string' }, tarball: { type: 'string' }, out: { type: 'string' } } });
  const version = v.version ?? pkg.version;
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version)) throw new Error(`"${version}" is not a version.`);
  const out = resolve(v.out ?? join(root, 'Formula', 'agent-inbox.rb'));

  let bytes;
  if (v.tarball) bytes = readFileSync(v.tarball);
  else {
    const url = tarballUrl(version);
    const res = await fetch(url).catch((e) => { throw new Error(`Cannot reach the npm registry (${e.message}).`); });
    if (res.status === 404) throw new Error(`${pkg.name}@${version} is not on npm yet. Publish it first (npm publish), then run this again: the formula must name a package people can download.`);
    if (!res.ok) throw new Error(`The npm registry answered ${res.status} for ${url}`);
    bytes = Buffer.from(await res.arrayBuffer());
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, formula(version, sha256));
  console.log(`${out}\n${pkg.name}@${version}\nsha256 ${sha256}`);
}

// Only when run as a script: the tests import formula() to compare it with the file that is checked in.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`build-formula: ${err.message}`);
    process.exit(1);
  });
}
