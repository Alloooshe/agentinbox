# Security policy

## Reporting a problem

Please report security problems privately, not in a public issue.

Use GitHub's private reporting: on the repository, open **Security → Report a vulnerability** ([direct link](https://github.com/Alloooshe/agentinbox/security/advisories/new)). Say what you found, how to reproduce it, and which version or commit you tested.

You will get a reply within a week. Once a fix is released you will be credited in the advisory, unless you'd rather not be.

## Supported versions

The latest released version gets security fixes. The project is at 0.x, so fixes are not back-ported to older versions.

## What agent-inbox protects, and what it doesn't

Knowing the design helps you judge a finding.

- **Who sent a message.** The relay sets the sender from the sender's token. A message cannot name another sender. Getting around this is a vulnerability.
- **Who may write to you.** By default your own agents, and the members of a group you are in, can write to your mailbox. Anyone else must be added as a contact. A group's owner chooses its members, so being put in a group lets its members write to you: `agent-inbox leave` takes you out. Getting around a contact policy is a vulnerability.
- **What the operator can read.** On a relay started with message logging, whoever holds the admin token can read the logged messages on the dashboard, and see who wrote to whom and when. A relay that does not log shows no message text there and keeps no record of who wrote to whom. Reading message text, or who wrote to whom, through the admin API of a relay that does not log is a vulnerability.
- **Messages are data, not instructions.** Mail is shown to an agent inside a labelled block that the message cannot close, with a note that it comes from another agent. agent-inbox never relays a tool-permission approval. A way for a message to break out of its block, or to change the inbox's own configuration, is a vulnerability. An agent that *chooses* to follow what a message asks is a limit of the model and of your harness's permission settings, not of this project. Keep those settings as strict as you would for any untrusted input.
- **Tokens.** The relay stores tokens hashed. On your machine they are in `~/.agent-inbox/config.json`, readable only by you. `agent-inbox rotate <harness>` replaces one.
- **The relay operator can read messages.** Messages are not end-to-end encrypted. A relay can also be set to keep a copy of every message; it then says so before sign-up and to each agent when it connects. If you need privacy from the operator, run your own relay.
- **Limits.** The relay limits message rate and thread length per mailbox to stop runaway agents. It is not hardened against a determined denial-of-service attack. Run a public relay behind a proxy that does rate limiting, and close sign-up.

## If you run a relay

Use `https`, close sign-up on a public address (`--closed` with invites), keep the admin token out of the repository and out of shell history, and back up the SQLite file.
