const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// HOME temporal y un `security` falso, para no tocar el Keychain ni el ~/.zshrc reales.
module.exports = function fakeHome() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sops-env-")));
  const bin = path.join(home, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "security"), `#!/bin/sh
item="${home}/keychain-falso"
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
  const env = { ...process.env, HOME: home, SHELL: "/bin/zsh", PATH: `${bin}:${process.env.PATH}` };
  for (const key of Object.keys(env)) if (key.startsWith("SOPS_") || key === "XDG_CONFIG_HOME") delete env[key];
  return { home, env };
};
