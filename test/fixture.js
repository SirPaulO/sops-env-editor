const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PATH_REGEX } = require("../setup");

// Throwaway key and an encrypted demo.enc.<extension>, with dummy data.
module.exports = function fixture(content, extension = "env") {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sops-env-")));
  const keyFile = path.join(dir, "key.txt");
  execFileSync("age-keygen", ["-o", keyFile], { stdio: "ignore" });
  process.env.SOPS_AGE_KEY_CMD = `cat ${keyFile}`;
  const recipient = execFileSync("age-keygen", ["-y", keyFile]).toString().trim();
  fs.writeFileSync(path.join(dir, ".sops.yaml"), `creation_rules:\n  - path_regex: ${PATH_REGEX}\n    age: ${recipient}\n`);
  const file = path.join(dir, `demo.enc.${extension}`);
  fs.writeFileSync(file, execFileSync("sops",
    ["encrypt", "--filename-override", file], { input: content, cwd: dir }));
  return { dir, file };
};
