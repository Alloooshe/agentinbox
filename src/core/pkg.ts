// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
import { readFileSync } from 'node:fs';

/** package.json is the one place the npm name and the version are written. It sits three folders above dist/src/core. */
const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { name: string; version: string };

export const PKG_NAME = pkg.name;
export const PKG_VERSION = pkg.version;
/** How a harness starts the CLI when it is not installed: the exact published version, so a plugin runs the code it was released with. */
export const NPX_SPEC = `${PKG_NAME}@${PKG_VERSION}`;
