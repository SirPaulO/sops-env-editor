const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { test, after } = require("node:test");

const { home, env, hasTouchId } = require("./fake-home")();
for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
Object.assign(process.env, env);
after(() => fs.rmSync(home, { recursive: true }));

const setup = require("../setup");
const envfile = require("../envfile");
const pending = async () => Object.entries(await setup.diagnose("/bin/zsh")).filter(([, { ok }]) => !ok).map(([name]) => name);

test("sets up a machine from scratch", { skip: process.platform !== "darwin" }, async () => {
  assert.deepEqual(await pending(), ["key", "shell", "config"]);

  const key = await setup.createKey();
  assert.match(key, /^AGE-SECRET-KEY-/);
  assert.deepEqual(await pending(), ["shell", "config"]);
  await assert.rejects(setup.createKey(), /already a key/);

  fs.writeFileSync(path.join(home, ".zshrc"), "alias x=y");
  await setup.configureShell("/bin/zsh");
  await setup.configureShell("/bin/zsh");
  const profile = fs.readFileSync(path.join(home, ".zshrc"), "utf8");
  assert.ok(profile.startsWith("alias x=y\n"));
  assert.equal(profile.split(`export SOPS_AGE_KEY_CMD="${setup.KEYCHAIN_CMD}"`).length, 2);

  const recipient = await setup.publicKey();
  assert.equal(await setup.createConfig(recipient), true);
  assert.equal(await setup.createConfig(recipient), true);
  assert.equal(await setup.createConfig("age1other"), false);
  assert.deepEqual(await pending(), []);
  assert.equal(setup.configFile(), path.join(home, ".config", "sops", "config.yaml"));
  await envfile.selfTest(path.join(home, "test.enc.env"));

  const written = fs.readdirSync(home, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .filter((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8").includes(key));
  assert.deepEqual(written.map((entry) => entry.name), ["fake-keychain"]);
});

test("on Linux only the rules are missing once the key exists", { skip: process.platform !== "linux" }, async () => {
  assert.deepEqual(await pending(), ["key", "shell", "config"]);
  const identities = path.join(home, ".config", "sops", "age", "keys.txt");
  fs.mkdirSync(path.dirname(identities), { recursive: true });
  execFileSync("age-keygen", ["-o", identities], { stdio: "ignore" });
  assert.deepEqual(await pending(), ["config"]);
  assert.equal(await setup.createConfig(await setup.publicKey()), true);
  assert.deepEqual(await pending(), []);
  await envfile.selfTest(path.join(home, "test.enc.env"));
  fs.rmSync(path.join(home, ".config"), { recursive: true });
});

test("Touch ID replaces the password and keeps the Keychain key as a backup", { skip: !hasTouchId && "age-plugin-se is missing" }, async () => {
  const log = path.join(home, "security.log");
  const keychainReads = async (action) => {
    fs.writeFileSync(log, "");
    await action();
    return fs.readFileSync(log, "utf8").split("\n").filter(Boolean).length;
  };
  const at = (...parts) => path.join(home, ...parts);
  const backup = await setup.publicKey();
  await envfile.write(at("old.enc.env"), ["A=1"]);
  process.env.SOPS_AGE_KEY_CMD = setup.KEYCHAIN_CMD; // as if VS Code had been opened before the change

  // If the rules cannot be used, they are restored.
  const config = setup.configFile();
  const rules = fs.readFileSync(config, "utf8");
  fs.writeFileSync(config, rules.replace(/path_regex: .*/, "path_regex: nothing"));
  await assert.rejects(setup.enableTouchId("/bin/zsh"), /left unchanged/);
  assert.match(fs.readFileSync(config, "utf8"), new RegExp(`age: ${backup}\\n`));
  assert.equal(await setup.touchIdRecipient(), undefined);
  fs.writeFileSync(config, rules);

  await setup.enableTouchId("/bin/zsh");
  assert.equal(fs.readFileSync(path.join(home, ".zshrc"), "utf8"), "alias x=y");
  assert.equal(await setup.publicKey(), `${backup},${await setup.touchIdRecipient()}`);
  assert.equal(await setup.createConfig(await setup.publicKey()), true);
  assert.deepEqual(await pending(), []);
  const identities = path.join(home, "Library", "Application Support", "sops", "age", "keys.txt");
  assert.equal(fs.statSync(identities).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(identities, "utf8").includes("AGE-SECRET-KEY"));

  assert.equal(await keychainReads(async () => {
    await envfile.write(at("new.enc.yaml"), ["a: 2"]);
    assert.deepEqual((await envfile.read(at("new.enc.yaml"))).lines, ["a: 2"]);
  }), 0);

  // A file from before opens with the Keychain until it is updated.
  assert.ok(await keychainReads(() => envfile.read(at("old.enc.env"))) > 0);
  await envfile.addRecipients(at("old.enc.env"), [await setup.touchIdRecipient()]);
  assert.equal(await keychainReads(async () => assert.deepEqual((await envfile.read(at("old.enc.env"))).lines, ["A=1"])), 0);

  // A .sops.yaml of its own takes precedence.
  const repo = path.join(home, "repo", "deploy");
  fs.mkdirSync(repo, { recursive: true });
  const repoRules = path.join(home, "repo", ".sops.yaml");
  fs.writeFileSync(repoRules, `creation_rules:\n  - age: ${backup}\n`);
  const inRepo = path.join(repo, "app.enc.yaml");
  await envfile.write(inRepo, ["a: 3"]);
  assert.ok(!fs.readFileSync(inRepo, "utf8").includes("age1tagpq1"));
  await envfile.addRecipients(inRepo, [await setup.touchIdRecipient()]);
  assert.equal(await keychainReads(async () => assert.deepEqual((await envfile.read(inRepo)).lines, ["a: 3"])), 0);

  // Running it again does not create another key.
  const before = await setup.touchIdRecipient();
  await setup.enableTouchId("/bin/zsh");
  assert.equal(await setup.touchIdRecipient(), before);

  // If the Secure Enclave is lost, deleting the reference is enough: the backup opens everything.
  fs.rmSync(identities);
  assert.deepEqual((await envfile.read(at("new.enc.yaml"))).lines, ["a: 2"]);
  delete process.env.SOPS_AGE_KEY_CMD;
});

test("detects missing or old sops", async () => {
  const fake = path.join(home, "bin", "sops");
  fs.writeFileSync(fake, "#!/bin/sh\necho 'sops 3.9.4'\n", { mode: 0o755 });
  assert.match((await setup.diagnose("")).tools.detail, /3\.9\.4 is too old/);
  fs.writeFileSync(fake, "#!/bin/sh\nexit 1\n");
  assert.match((await setup.diagnose("")).tools.detail, /sops not found/);
  fs.rmSync(fake);
});

test("picks the startup file for each shell", async () => {
  const at = (...parts) => path.join(home, ...parts);
  assert.equal(await setup.configureShell("/bin/bash"), at(".bash_profile"));
  fs.rmSync(at(".bash_profile"));
  fs.writeFileSync(at(".profile"), "");
  assert.equal(await setup.configureShell("/opt/homebrew/bin/bash"), at(".profile"));
  assert.match(fs.readFileSync(at(".profile"), "utf8"), /^export SOPS_AGE_KEY_CMD="security /m);

  assert.equal(await setup.configureShell("/opt/homebrew/bin/fish"), at(".config", "fish", "config.fish"));
  await setup.configureShell("/opt/homebrew/bin/fish");
  assert.equal(fs.readFileSync(at(".config", "fish", "config.fish"), "utf8").match(/^set -gx SOPS_AGE_KEY_CMD "security /gm).length, 1);
  assert.equal((await setup.diagnose("/opt/homebrew/bin/fish")).shell.ok, true);

  assert.equal(await setup.configureShell("/usr/local/bin/nu"), undefined);
});

test("a decrypted dotenv reads back the same values", () => {
  const lines = ["# note", "", "A=x", "B=x y # z", `C=it's`, 'D=say "hi"', `E='"`, "F=a\\nb", "G=$x", "H=", "I=a=b", "J= x ", "K=c:\\dir"];
  const quoted = setup.quoteDotenv(lines);
  assert.deepEqual(setup.normalizeDotenv(quoted.join("\n")), lines);
  assert.deepEqual([quoted[2], quoted[3], quoted[7]], ["A=x", "B='x y # z'", 'F="a\\nb"']);
});

test("normalizes a dotenv the way python-dotenv reads it", () => {
  assert.deepEqual(
    setup.normalizeDotenv(`\uFEFF# note\r\n\r\nexport A = "x y" # c\nB='p#a"s'\nC=v # c\nD=#abc\nE=a#b\nF=\nG="di\\"jo"\nH=a=b\n`),
    ["# note", "", "A=x y", `B=p#a"s`, "C=v", "D=#abc", "E=a#b", "F=", 'G=di"jo', "H=a=b"],
  );
  assert.throws(() => setup.normalizeDotenv('PEM="secret\nend"'), (e) => /PEM/.test(e.message) && !/secret/.test(e.message));
});
