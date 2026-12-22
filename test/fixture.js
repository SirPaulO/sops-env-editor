const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// Clave descartable y un demo.enc.env encriptado, con datos ficticios.
module.exports = function fixture(content) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sops-env-")));
  const keyFile = path.join(dir, "key.txt");
  execFileSync("age-keygen", ["-o", keyFile], { stdio: "ignore" });
  process.env.SOPS_AGE_KEY_CMD = `cat ${keyFile}`;
  const recipient = execFileSync("age-keygen", ["-y", keyFile]).toString().trim();
  fs.writeFileSync(path.join(dir, ".sops.yaml"), `creation_rules:\n  - path_regex: \\.enc\\.env$\n    age: ${recipient}\n`);
  const file = path.join(dir, "demo.enc.env");
  fs.writeFileSync(file, execFileSync("sops",
    ["encrypt", "--input-type", "dotenv", "--output-type", "dotenv", "--filename-override", file], { input: content, cwd: dir }));
  return { dir, file };
};
