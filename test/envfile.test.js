const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test, after } = require("node:test");
const envfile = require("../envfile");

const { dir, file } = require("./fixture")('# note\nPASS=p#a$s=s w"x\nEMPTY=\n');
after(() => fs.rmSync(dir, { recursive: true }));

test("reads, saves encrypted and leaves no temporary files", async () => {
  const { lines, hash } = await envfile.read(file);
  assert.deepEqual(lines, ["# note", 'PASS=p#a$s=s w"x', "EMPTY="]);
  fs.chmodSync(file, 0o600);
  await envfile.write(file, [...lines, "PEM=a\\nb", "ADDED=canary"], hash);
  assert.ok(!fs.readFileSync(file, "utf8").includes("canary"));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual((await envfile.read(file)).lines, [...lines, "PEM=a\\nb", "ADDED=canary"]);
  assert.deepEqual(await envfile.readVariables(file), { PASS: 'p#a$s=s w"x', EMPTY: "", PEM: "a\nb", ADDED: "canary" });
  assert.deepEqual(fs.readdirSync(dir).sort(), [".sops.yaml", "demo.enc.env", "key.txt"]);
});

test("on failure the file is left intact and the error does not show the value", async () => {
  const original = fs.readFileSync(file);
  const { hash } = await envfile.read(file);
  for (const lines of [["A=1", "A=canary"], ["=canary"], ["canary"], ["A=1\nB=canary"], ["sops_x=canary"]]) {
    await assert.rejects(envfile.write(file, lines, hash), (e) => !e.message.includes("canary"));
  }
  await assert.rejects(envfile.write(file, ["A=1"], "other-hash"), /changed on disk/);
  await assert.rejects(envfile.write(path.join(dir, "no-rule.env"), ["A=1"]), /rules match/);
  assert.deepEqual(fs.readFileSync(file), original);
  assert.deepEqual(fs.readdirSync(dir).sort(), [".sops.yaml", "demo.enc.env", "key.txt"]);
});

test("an unencrypted file is not opened and its content is not leaked", async () => {
  const plain = path.join(dir, "plain.enc.env");
  fs.writeFileSync(plain, "A=canary\n");
  await assert.rejects(envfile.read(plain), (e) => /is not encrypted/.test(e.message) && !e.message.includes("canary"));
  fs.rmSync(plain);
});

test("the backup is encrypted and keeps invalid states", async () => {
  const backup = path.join(dir, "does", "not-exist", "backup");
  const state = { lines: ["=", "A=canary", "A=2"], hash: "h" };
  await envfile.writeBackup(file, backup, state);
  assert.ok(!fs.readFileSync(backup, "utf8").includes("canary"));
  assert.deepEqual(await envfile.readBackup(file, backup), state);
});
