const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test, after } = require("node:test");
const envfile = require("../envfile");

const { dir, file: yaml } = require("./fixture")("db:\n    host: initial\n", "yaml");
const json = path.join(dir, "demo.enc.json");
after(() => fs.rmSync(dir, { recursive: true }));

test("YAML and JSON: saves encrypted and reads the same content back", async () => {
  const { lines, hash } = await envfile.read(yaml);
  assert.deepEqual(lines, ["db:", "    host: initial"]);
  const edited = [
    "# note", "db:", "    host: canary", "    port: 5432", '    zip: "0123"', "    id: 9223372036854775807",
    "    pem: |", "        a: 0123", "        b: !x", "    end: true", "list:", "    - 1.5", '    - "2"',
  ];
  await envfile.write(yaml, edited, hash);
  assert.ok(!fs.readFileSync(yaml, "utf8").includes("canary"));
  assert.deepEqual((await envfile.read(yaml)).lines, edited);

  const data = { a: { b: "canary", n: 1.5, nil: null }, l: [1, "12345678901234567890"] };
  await envfile.write(json, JSON.stringify(data, null, 2).split("\n"));
  assert.ok(!fs.readFileSync(json, "utf8").includes("canary"));
  assert.deepEqual(JSON.parse((await envfile.read(json)).lines.join("\n")), data);
  assert.deepEqual(fs.readdirSync(dir).sort(), [".sops.yaml", "demo.enc.json", "demo.enc.yaml", "key.txt"]);
});

test("rejects what SOPS would silently change, without touching the file or showing the value", async () => {
  const cases = [
    [yaml, "a: 1\nb: !canary x", /Line 2.*tag/],
    [yaml, "- !canary x", /Line 1.*tag/],
    [yaml, "a: 1234567890123456789012 # canary", /Line 1.*quotes/],
    [yaml, "a: 0123", /Line 1.*quotes/],
    [yaml, "a: 0.1234567890123456789", /Line 1.*quotes/],
    [yaml, 'a: "canary', /valid YAML.*line/],
    [yaml, "- canary", /root is not an object/],
    [yaml, "1: canary", /must be quoted/],
    [yaml, "sops: canary", /reserved/],
    [json, '{"a": 1,\n"b": 1234567890123456789012}', /Line 2.*quotes/],
    [json, '{"a": canary}', /valid JSON/],
    [json, '{"a": "canary"} x', /valid JSON/],
    [json, '["canary"]', /root is not an object/],
  ];
  for (const [file, text, expected] of cases) {
    const original = fs.readFileSync(file);
    await assert.rejects(envfile.write(file, text.split("\n")), (e) => expected.test(e.message) && !e.message.includes("canary"), text);
    assert.deepEqual(fs.readFileSync(file), original);
  }
  // Already rounded: saving other changes to the same file must keep working.
  await envfile.write(yaml, ["a: 1.2345678901234568e+29", "b: -0.5", "c: 2024-01-02", "d: 10.0.0.1"]);
});

test("an unencrypted YAML or JSON is not opened", async () => {
  for (const [name, text] of [["plain.enc.yaml", "a: canary\n"], ["plain.enc.json", '{"a": "canary"}']]) {
    fs.writeFileSync(path.join(dir, name), text);
    await assert.rejects(envfile.read(path.join(dir, name)), (e) => /is not encrypted/.test(e.message));
  }
});

test("detects old rules that do not cover YAML and JSON", async () => {
  assert.equal(await envfile.coversText(dir), true);
  const config = path.join(dir, ".sops.yaml");
  fs.writeFileSync(config, fs.readFileSync(config, "utf8").replace(/path_regex: .*/, "path_regex: \\.enc\\.env$$"));
  assert.equal(await envfile.coversText(dir), false);
  await assert.rejects(envfile.write(yaml, ["a: 1"]), /path_regex can be/);
});
