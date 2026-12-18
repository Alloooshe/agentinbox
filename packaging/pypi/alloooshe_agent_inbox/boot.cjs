// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
/*
 * What the Python package starts Node.js with. It is written in old JavaScript on purpose: a Node.js too old for
 * agent-inbox still has to read this file, so that it can say so in one line instead of failing somewhere inside.
 * The version it asks for is the one in the program's own package.json.
 */
'use strict';
var path = require('path');
var url = require('url');

var app = path.join(__dirname, 'app');
var need = String(require(path.join(app, 'package.json')).engines.node).replace(/[^0-9.]/g, '').split('.').map(Number);
var have = process.versions.node.split('.').map(Number);
if (have[0] < need[0] || (have[0] === need[0] && have[1] < (need[1] || 0))) {
  console.error('agent-inbox: needs Node.js ' + need.join('.') + ' or later, and ' + process.execPath + ' is ' + process.versions.node +
    '. Set AGENT_INBOX_NODE to a newer one, or install nodejs-wheel-binaries next to this package.');
  process.exit(1);
}
import(url.pathToFileURL(path.join(app, 'dist', 'src', 'cli', 'index.js')).href).catch(function (err) {
  console.error('agent-inbox: ' + (err && err.message ? err.message : err));
  process.exit(1);
});
