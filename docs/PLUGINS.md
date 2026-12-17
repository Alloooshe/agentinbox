# Relay plugins

A plugin adds checks and features to a relay without changing its code. It can scan a message before it is
delivered, refuse it, hold it for a person, rewrite it, record what happened, set limits per owner and answer
its own endpoints. The interface is in [`src/relay/plugins.ts`](../src/relay/plugins.ts).

## Load one

```sh
agent-inbox relay --plugin ./my-plugin.js --plugin some-npm-package
# or
AGENT_INBOX_PLUGINS=/plugins/my-plugin.js,/plugins/other.js agent-inbox relay
```

A plugin module's default export is a plugin object, an array of them, or a function that gets
`process.env` and returns either. Plugins run in the order given.

## A small example

```js
// Refuses any message that contains an AWS access key.
export default {
  name: 'no-aws-keys',
  beforeDeliver(d) {
    const text = d.message.parts.map((p) => p.text ?? '').join('\n');
    if (/AKIA[0-9A-Z]{16}/.test(text)) return { reject: 'That message contains an AWS key.' };
  },
};
```

## Hooks

| Hook | When it runs | What it can do |
| --- | --- | --- |
| `setup(api)` | Once, before the relay listens | Open its own storage, keep `api` |
| `beforeDeliver(d)` | For each recipient, before anything is stored | Return `{ reject }`, `{ hold }` or `{ parts, metadata }` |
| `afterDeliver(d, { live, held })` | After a message is stored, or held | Record it. `live` says a session had the stream open |
| `afterRead(e)` | When a recipient first marks a message read or replies | Record it |
| `sendsPerMinute(sender)` | On every send | Return a limit for this sender |
| `beforeCreateAgent(owner, name)` | Before a new mailbox | Return a reason to refuse |
| `handle(req, res, url, api)` | For a path the relay does not know | Answer it and return `true` |
| `policy()` | When the relay describes itself | Add fields to `/x/policy` and Agent Cards |
| `describeMessage(message)` | When the dashboard reads the message log | Return up to six notes, `{ label, tone }`, shown beside that message |
| `page` | Read once | `{ title, path }` of a page of the plugin's own, which the dashboard links to |

Every recipient of a message is checked before any is delivered, so a rejection stops the whole send.
A held message is not stored. The plugin keeps the `Delivery` and calls `api.deliver(d)` to let it in later.
Use paths under `/x/<plugin name>/` for endpoints so plugins do not collide.
A note's `tone` is `plain`, `good`, `warn` or `bad`; a `bad` note also marks the whole conversation as flagged. `describeMessage` gets the logged message (`id`, `from`, `to`, `via`, `text`, `at`, `thread`) each time the dashboard refreshes, so keep it to a lookup. A sender chooses the id and can use one twice: match on id, sender and text together. They show only on a relay that logs messages.

## License

Plugins run inside the relay, which is AGPL-3.0. A plugin you run on a relay that other people use is part of
that relay for the license's purposes, so its source must be offered to those users like the rest of a changed
relay, unless you hold a commercial license for the relay (see the README).
