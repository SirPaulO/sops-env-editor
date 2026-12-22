const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test, after } = require("node:test");

const { home, env } = require("./fake-home")();
for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
Object.assign(process.env, env);
after(() => fs.rmSync(home, { recursive: true }));

const setup = require("../setup");
const envfile = require("../envfile");
const pending = async () => Object.entries(await setup.diagnose("/bin/zsh")).filter(([, { ok }]) => !ok).map(([name]) => name);

test("configura una máquina desde cero", { skip: process.platform !== "darwin" }, async () => {
  assert.deepEqual(await pending(), ["key", "shell", "config"]);

  const key = await setup.createKey();
  assert.match(key, /^AGE-SECRET-KEY-/);
  assert.deepEqual(await pending(), ["shell", "config"]);
  await assert.rejects(setup.createKey(), /Ya hay una clave/);

  fs.writeFileSync(path.join(home, ".zshrc"), "alias x=y");
  await setup.configureShell("/bin/zsh");
  await setup.configureShell("/bin/zsh");
  const profile = fs.readFileSync(path.join(home, ".zshrc"), "utf8");
  assert.ok(profile.startsWith("alias x=y\n"));
  assert.equal(profile.split(`export SOPS_AGE_KEY_CMD="${setup.KEYCHAIN_CMD}"`).length, 2);

  const recipient = await setup.publicKey();
  assert.equal(await setup.createConfig(recipient), true);
  assert.equal(await setup.createConfig(recipient), true);
  assert.equal(await setup.createConfig("age1otra"), false);
  assert.deepEqual(await pending(), []);
  await envfile.selfTest(path.join(setup.secretsDir(), "prueba.enc.env"));

  const written = fs.readdirSync(home, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .filter((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8").includes(key));
  assert.deepEqual(written.map((entry) => entry.name), ["keychain-falso"]);
});

test("detecta sops ausente o viejo", async () => {
  const fake = path.join(home, "bin", "sops");
  fs.writeFileSync(fake, "#!/bin/sh\necho 'sops 3.9.4'\n", { mode: 0o755 });
  assert.match((await setup.diagnose("")).tools.detail, /3\.9\.4 es viejo/);
  fs.writeFileSync(fake, "#!/bin/sh\nexit 1\n");
  assert.match((await setup.diagnose("")).tools.detail, /No se encontró sops/);
  fs.rmSync(fake);
});

test("elige el archivo de inicio según el shell", async () => {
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

test("normaliza un dotenv como lo leería python-dotenv", () => {
  assert.deepEqual(
    setup.normalizeDotenv(`\uFEFF# nota\r\n\r\nexport A = "x y" # c\nB='p#a"s'\nC=v # c\nD=#abc\nE=a#b\nF=\nG="di\\"jo"\nH=a=b\n`),
    ["# nota", "", "A=x y", `B=p#a"s`, "C=v", "D=#abc", "E=a#b", "F=", 'G=di"jo', "H=a=b"],
  );
  assert.throws(() => setup.normalizeDotenv('PEM="secreto\nfin"'), (e) => /PEM/.test(e.message) && !/secreto/.test(e.message));
});
