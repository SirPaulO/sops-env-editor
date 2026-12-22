const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const launch = require("../launch");

const project = (t, files) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sops-env-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
};
// Alcanza para leer el JSONC de estas pruebas.
const parse = (text) => JSON.parse(text.replace(/^\s*\/\/.*$|\/\/ fin$/gm, "").replace(/,(\s*[}\]])/g, "$1"));

test("detecta proyectos de Python y JavaScript/TypeScript", async (t) => {
  const python = project(t, { "pyproject.toml": 'dependencies = ["fastapi>=0.1"]', "src/main.py": "import x\napi = FastAPI(\n)\n", "manage.py": "x" });
  const names = (choices) => choices.map(({ config }) => config.name);
  const found = await launch.options(python);
  assert.deepEqual(names(found), ["FastAPI", "Django", "Python: archivo actual"]);
  assert.deepEqual(found[0].config.args, ["src.main:api", "--port", "8000"]);

  const node = project(t, { "package.json": '{"scripts":{"dev":"next dev","start":"next start"}}', "pnpm-lock.yaml": "" });
  assert.deepEqual(names(await launch.options(node)), ["pnpm run dev", "pnpm run start"]);
  assert.deepEqual(await launch.options(project(t, {})), []);
});

test("adapta la configuración para la carpeta que contiene al proyecto", async (t) => {
  const root = project(t, { "back/api/requirements.txt": "fastapi", "back/api/.venv/bin/python": "" });
  const [{ config }] = await launch.options(path.join(root, "back/api"));
  const moved = launch.relocate(config, root, path.join(root, "back/api"));
  assert.equal(moved.name, "api: FastAPI");
  assert.equal(moved.cwd, "${workspaceFolder}/back/api");
  assert.equal(moved.python, "${workspaceFolder}/back/api/.venv/bin/python");
  assert.equal(launch.relocate({ name: "sin cwd" }, root, path.join(root, "back/api")).cwd, "${workspaceFolder}/back/api");
  assert.equal(launch.relocate(config, root, root), config);
});

test("copia configuraciones existentes sin la terminal ni el envFile", async (t) => {
  const choices = await launch.options(project(t, { ".vscode/launch.json": `{ // nota
  "configurations": ${JSON.stringify([
    { name: "API", type: "debugpy", request: "launch", module: "uvicorn", envFile: "x", env: { A: "1" }, console: "integratedTerminal" },
    { name: "Attach", type: "debugpy", request: "attach" },
    { name: "Ya está", type: "node", request: "launch", env: { SOPS_ENV_FILE: "x" } },
    { name: "Chrome // no es comentario,]", type: "chrome", request: "launch" },
  ])}, /* fin */
}` }));
  assert.deepEqual(choices.map(({ config }) => launch.withSecrets(config, "/s/demo.enc.env")), [{
    name: "API (demo)", type: "debugpy", request: "launch", module: "uvicorn", console: "internalConsole",
    env: { A: "1", SOPS_ENV_FILE: "/s/demo.enc.env" },
  }]);
});

test("agrega al final de launch.json y conserva comentarios", () => {
  const added = { name: "nueva" };
  const cases = [
    ["", ["nueva"]],
    ['{ "configurations": [] }', ["nueva"]],
    ['{\n  "configurations": [\n    // "configurations": [ }\n    { "name": "a]", "env": {"X": "[1]"} }, // fin\n  ]\n}', ["a]", "nueva"]],
    ['{ "compounds": [{ "configurations": ["a"] }], "configurations": [{ "name": "a", "args": [{}] }, { "name": "b" }], "inputs": [] }', ["a", "b", "nueva"]],
  ];
  for (const [text, names] of cases) {
    const result = launch.insert(text, added);
    assert.deepEqual(parse(result).configurations.map(({ name }) => name), names, result);
    for (const comment of text.match(/\/\/.*/g) ?? []) assert.ok(result.includes(comment));
  }
  assert.throws(() => launch.insert("{}", added), /configurations/);
});

test("al iniciar reemplaza la referencia por las variables", async () => {
  const read = async (file) => ({ PASS: "encriptada", FILE: file });
  assert.deepEqual(
    await launch.resolve({ type: "debugpy", console: "integratedTerminal", env: { SOPS_ENV_FILE: "/x", PASS: "local", OTRA: "1" } }, read),
    { type: "debugpy", console: "internalConsole", env: { PASS: "encriptada", FILE: "/x", OTRA: "1" } },
  );
  const untouched = { type: "node", console: "integratedTerminal" };
  assert.equal(await launch.resolve(untouched, read), untouched);
  await assert.rejects(launch.resolve({ type: "node-terminal", env: { SOPS_ENV_FILE: "/x" } }, read), /node-terminal/);
});

test("los ejemplos para copiar son válidos dentro de configurations", () => {
  const text = launch.snippet("demo.enc.env");
  assert.match(text, /sops exec-env ~\/\.secrets\/demo\.enc\.env/);
  const examples = [...text.matchAll(/^```json\n(\{[\s\S]*?)\n```$/gm)].map((match) => JSON.parse(match[1]));
  assert.deepEqual(examples.map(({ env }) => env.SOPS_ENV_FILE), Array(2).fill("${userHome}/.secrets/demo.enc.env"));
});
