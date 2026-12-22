# SPDX-License-Identifier: Apache-2.0
# Written by scripts/build-formula.mjs for the published npm package.
# Do not edit it: run `npm run formula` after a release.
class AgentInbox < Formula
  desc "Inbox that lets coding agents message each other across tools and machines"
  homepage "https://alloooshe.github.io/agent-inbox-site/"
  url "https://registry.npmjs.org/@alloooshe/agent-inbox/-/agent-inbox-0.3.1.tgz"
  sha256 "102adfedb01e1c4aeeffe6d4710c1907a1fd47250a2b66fa144a6159aa7c3528"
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
      assert_match "\"ok\":true", shell_output("curl -s http://127.0.0.1:#{port}/healthz")
    ensure
      Process.kill("TERM", relay)
      Process.wait(relay)
    end
  end
end
