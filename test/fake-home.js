const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Temporary HOME and a fake `security`, to avoid touching the real Keychain and ~/.zshrc.
module.exports = function fakeHome() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sops-env-")));
  const bin = path.join(home, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "security"), `#!/bin/sh
item="${home}/fake-keychain"
echo "$1" >> "${home}/security.log"
if [ "$1" = "-i" ]; then
  [ -e "$item" ] && exit 45
  sed -E 's/.*-s sops-age -T "" -w "([^"]*)".*/\\1/' > "$item"
elif [ "$1 $2 $3" = "find-generic-password -s sops-age" ]; then
  [ -e "$item" ] || exit 44
  [ "$4" = "-w" ] && cat "$item" || true
else
  exit 1
fi
`, { mode: 0o755 });
  // Real Secure Enclave key, but without the fingerprint prompt.
  const plugin = process.env.PATH.split(":").map((folder) => path.join(folder, "age-plugin-se")).find(fs.existsSync);
  if (plugin) {
    fs.writeFileSync(path.join(bin, "age-plugin-se"),
      `#!/bin/sh\n[ "$1" = keygen ] && exec "${plugin}" keygen --pq --access-control none\nexec "${plugin}" "$@"\n`, { mode: 0o755 });
  }
  const env = { ...process.env, HOME: home, SHELL: "/bin/zsh", PATH: `${bin}:${process.env.PATH}` };
  for (const key of Object.keys(env)) if (key.startsWith("SOPS_") || key === "XDG_CONFIG_HOME") delete env[key];
  return { home, env, hasTouchId: Boolean(plugin) };
};
