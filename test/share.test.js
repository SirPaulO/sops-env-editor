const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { test, after } = require("node:test");
const envfile = require("../envfile");

const { dir, file } = require("./fixture")("A=canary\n");
after(() => fs.rmSync(dir, { recursive: true }));
const mine = process.env.SOPS_AGE_KEY_CMD;
const theirKey = path.join(dir, "their-key.txt");
execFileSync("age-keygen", ["-o", theirKey], { stdio: "ignore" });
const theirs = execFileSync("age-keygen", ["-y", theirKey]).toString().trim();
const as = async (command, action) => {
  process.env.SOPS_AGE_KEY_CMD = command;
  try { return await action(); } finally { process.env.SOPS_AGE_KEY_CMD = mine; }
};

test("shares a copy that both can open and edit without locking the other out", async () => {
  const original = fs.readFileSync(file);
  for (const [extension, first, second] of [["env", "A=1", "A=2"], ["yaml", "a: 1", "a: 2"], ["json", '{"a": 1}', '{"a": 2}']]) {
    const source = path.join(dir, `source.enc.${extension}`);
    const copy = path.join(dir, `copy.enc.${extension}`);
    await envfile.write(source, [first]);
    await envfile.addRecipients(source, [theirs], copy);
    await as(`cat ${theirKey}`, async () => {
      await assert.rejects(envfile.read(source), /could not decrypt/);
      const { hash } = await envfile.read(copy);
      await envfile.write(copy, [second], hash); // the rules only list my key
      await envfile.read(copy);
    });
    assert.equal((await envfile.read(copy)).lines.join("").replace(/\s/g, ""), second.replace(/\s/g, ""));
  }
  assert.deepEqual(fs.readFileSync(file), original);
});

test("does not write a copy if a key is not valid or the file uses other kinds of keys", async () => {
  const copy = path.join(dir, "bad.enc.env");
  await assert.rejects(envfile.addRecipients(file, ["age1zzzz"], copy), /not valid/);
  const kms = path.join(dir, "kms.enc.env");
  fs.writeFileSync(kms, `${fs.readFileSync(file, "utf8")}sops_kms__list_0__map_enc=x\n`);
  await assert.rejects(envfile.addRecipients(kms, [theirs], copy), /age keys alone/);
  assert.ok(!fs.existsSync(copy));
});
