# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Ali (https://github.com/Alloooshe)
"""agent-inbox, installed with pip.

The program is the JavaScript of the npm package, carried in this package under app/. This module finds a Node.js
to run it with and hands the process over: a harness talks to the MCP server on its standard input and output, so
on macOS and Linux Node.js takes this process's place instead of running under it.
"""

import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
# Checks that the Node.js is new enough, then starts app/dist/src/cli/index.js.
BOOT = os.path.join(HERE, "boot.cjs")
WINDOWS = os.name == "nt"
SCRIPT = "agent-inbox.exe" if WINDOWS else "agent-inbox"


def _stop(message):
    sys.stderr.write("agent-inbox: " + message + "\n")
    raise SystemExit(1)


def _bundled_node():
    """The Node.js of the nodejs-wheel-binaries package, found without running any of its code."""
    try:
        from importlib.util import find_spec

        spec = find_spec("nodejs_wheel")
    except Exception:
        return None
    for root in (spec.submodule_search_locations or []) if spec else []:
        path = os.path.join(root, "node.exe") if WINDOWS else os.path.join(root, "bin", "node")
        if os.path.isfile(path):
            return path
    return None


def find_node():
    """AGENT_INBOX_NODE when it is set, then the Node.js that came with this package, then the one on the PATH."""
    named = os.environ.get("AGENT_INBOX_NODE")
    if named:
        if not os.path.isfile(named):
            _stop("AGENT_INBOX_NODE is set to " + named + ", and there is no such file.")
        return named
    bundled = _bundled_node()
    if bundled:
        return bundled
    from shutil import which

    found = which("node")
    if not found:
        _stop(
            "found no Node.js to run with. Install nodejs-wheel-binaries next to this package, "
            "install Node.js 22.13 or later, or set AGENT_INBOX_NODE to a node binary."
        )
    return found


def console_script():
    """The agent-inbox script that pip made for this install, as an absolute path. None when it cannot be found.

    `init` writes it into each agent tool's config, so the tool starts this install and no other. A script reached
    through a link (pipx, uv tool) is named by the link, which stays where it is when the package is upgraded.
    """
    started = os.path.abspath(sys.argv[0]) if sys.argv and sys.argv[0] else ""
    name = os.path.basename(started).lower()
    if name == SCRIPT and os.path.isfile(started):
        return started
    if WINDOWS and name == "agent-inbox" and os.path.isfile(started + ".exe"):
        return started + ".exe"
    # Started as `python -m alloooshe_agent_inbox`: the script is next to that Python.
    beside = os.path.join(os.path.dirname(sys.executable or ""), SCRIPT)
    if os.path.isfile(beside):
        return beside
    from shutil import which

    return which("agent-inbox")


def main():
    node = find_node()
    script = console_script()
    if script:
        os.environ["AGENT_INBOX_LAUNCHER"] = script
    else:
        # One from a session that started us belongs to another install.
        os.environ.pop("AGENT_INBOX_LAUNCHER", None)
    command = [node, BOOT] + sys.argv[1:]
    if not WINDOWS:
        os.execv(node, command)
    # Windows has no exec that keeps the console and the exit code: run it and pass both on.
    import subprocess

    child = subprocess.Popen(command)
    while True:
        try:
            raise SystemExit(child.wait())
        except KeyboardInterrupt:
            # Ctrl+C reaches Node.js as well. Wait for it to finish what it does on the way out.
            continue
