// SPDX-License-Identifier: Apache-2.0
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const out = join(root, 'dist/pages');
// Only ship the walkthrough. Design notes and deployment configuration stay private.
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'assets'), { recursive: true });
for (const name of ['LICENSE', 'NOTICE']) copyFileSync(join(root, name), join(out, name));
for (const name of ['index.html', 'guide.css', 'guide.js',
  ...['agent-inbox.png', 'team-demo.mp4', 'antigravity.svg', 'claude.svg', 'codex.svg', 'gemini.svg', 'github.svg',
    'font-licenses.txt', 'icons-credits.json', 'instrument.woff2', 'mono.woff2', 'motion.css', 'motion.js']
    .map(asset => 'assets/' + asset)]) {
  copyFileSync(join(root, 'docs', name), join(out, name));
}
copyFileSync(join(root, 'docs/project-page.md'), join(out, 'README.md'));
writeFileSync(join(out, '.nojekyll'), '');
