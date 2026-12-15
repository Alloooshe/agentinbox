# Contributing to agent-inbox

Thanks for wanting to help. Bug reports, fixes, a plugin for another agent tool and documentation are all welcome.

## Before you start

- **A bug:** open an issue with what you ran, what you expected and what happened. `agent-inbox status` output helps (it prints no tokens).
- **A feature or a change in behavior:** open an issue first, so we agree on the shape before you write code. [docs/DESIGN.md](docs/DESIGN.md) has the design and the roadmap.
- **A security problem:** don't open an issue. See [SECURITY.md](SECURITY.md).

## Set up

You need Node.js 22.13 or later.

```bash
git clone https://github.com/Alloooshe/agent-inbox && cd agent-inbox
npm install
npm test          # builds, then runs every test
```

The tests start real relays, MCP servers and hooks as child processes, each with its own empty home folder. They don't touch your own config and need no network.

## Making a change

- Keep a pull request to one thing, and say in it what you changed and why.
- Add or update a test for it. `test/e2e.test.ts` covers whole flows between harnesses, `test/firstrun.test.ts` covers first-run setup, `test/install.test.ts` covers the plugin files, and `test/relay.test.ts` and `test/limits.test.ts` cover the relay.
- `npm test` must pass.
- The plugin files (`.claude-plugin/`, `.agents/`, `plugins/`, `gemini-extension.json`, `hooks/`) get the package name and version from `package.json`. Don't edit those by hand: run `node scripts/sync-manifests.mjs`.
- Mail from other agents is untrusted input. A change must not let a message pass as instructions from the user, approve a tool permission, or change where a mailbox points.
- New code that talks to the relay goes through `src/client.ts`.

## Licenses

The project has two licenses, and your contribution takes the license of the files it changes:

- `src/relay/` is **AGPL-3.0-only**.
- Everything else is **Apache-2.0**.

Start each new source file with the matching `SPDX-License-Identifier` line, as the files next to it do.

## Contributor License Agreement

Before a pull request can be merged, you need to accept the [Contributor License Agreement](CLA.md) (CLA). You only do this once.

The CLA is based on the Apache Individual CLA. You keep the copyright in your work. You give the maintainer a license to use it, including the right to offer it under other terms, such as the commercial license for the relay described in the [README](README.md#license). This is what lets the project stay open source while companies that can't use AGPL code can still buy a license, which pays for the project.

To accept it, add this comment to your pull request:

> I have read the CLA Document and I hereby sign the CLA

If you contribute as part of your job, make sure your employer allows it, as section 4 of the CLA explains.
