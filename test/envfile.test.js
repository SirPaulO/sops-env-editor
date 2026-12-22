const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test, after } = require("node:test");
const envfile = require("../envfile");

const { dir, file } = require("./fixture")('# nota\nPASS=p#a$s=s w"x\nVACIA=\n');
after(() => fs.rmSync(dir, { recursive: true }));

test("lee, guarda encriptado y no deja temporales", async () => {
  const { lines, hash } = await envfile.read(file);
  assert.deepEqual(lines, ["# nota", 'PASS=p#a$s=s w"x', "VACIA="]);
  fs.chmodSync(file, 0o600);
  await envfile.write(file, [...lines, "PEM=a\\nb", "NUEVA=canario"], hash);
  assert.ok(!fs.readFileSync(file, "utf8").includes("canario"));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual((await envfile.read(file)).lines, [...lines, "PEM=a\\nb", "NUEVA=canario"]);
  assert.deepEqual(await envfile.readVariables(file), { PASS: 'p#a$s=s w"x', VACIA: "", PEM: "a\nb", NUEVA: "canario" });
  assert.deepEqual(fs.readdirSync(dir).sort(), [".sops.yaml", "demo.enc.env", "key.txt"]);
});

test("si algo falla, el archivo queda intacto y el error no muestra el valor", async () => {
  const original = fs.readFileSync(file);
  const { hash } = await envfile.read(file);
  for (const lines of [["A=1", "A=canario"], ["=canario"], ["canario"], ["A=1\nB=canario"], ["sops_x=canario"]]) {
    await assert.rejects(envfile.write(file, lines, hash), (e) => !e.message.includes("canario"));
  }
  await assert.rejects(envfile.write(file, ["A=1"], "otro-hash"), /cambió en disco/);
  await assert.rejects(envfile.write(path.join(dir, "sin-regla.env"), ["A=1"]), /\.sops\.yaml/);
  assert.deepEqual(fs.readFileSync(file), original);
  assert.deepEqual(fs.readdirSync(dir).sort(), [".sops.yaml", "demo.enc.env", "key.txt"]);
});

test("un archivo sin encriptar no se abre ni filtra su contenido", async () => {
  const plain = path.join(dir, "plano.enc.env");
  fs.writeFileSync(plain, "A=canario\n");
  await assert.rejects(envfile.read(plain), (e) => /no está encriptado/.test(e.message) && !e.message.includes("canario"));
  fs.rmSync(plain);
});

test("el backup va encriptado y conserva estados inválidos", async () => {
  const backup = path.join(dir, "no", "existe", "backup");
  const state = { lines: ["=", "A=canario", "A=2"], hash: "h" };
  await envfile.writeBackup(file, backup, state);
  assert.ok(!fs.readFileSync(backup, "utf8").includes("canario"));
  assert.deepEqual(await envfile.readBackup(file, backup), state);
});
