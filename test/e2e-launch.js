// Agrega configuraciones a launch.json y las corre con los debuggers reales de Node y Python.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { COMMAND, filesWith, finish, sleep, until, withVSCode } = require("./driver");

const realExtensions = path.join(os.homedir(), ".vscode", "extensions");
const { home, env } = require("./fake-home")();
const SECRET = "CANARIO_DEBUG";
const secrets = path.join(home, ".secrets");
const root = path.join(home, "repos"); // carpeta abierta, que contiene al proyecto
const project = path.join(root, "back", "api");
const write = (name, content) => {
  fs.mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
  fs.writeFileSync(path.join(project, name), content);
};

// Los programas escriben solo el hash de lo que recibieron, para no dejar el secreto en disco.
write("package.json", '{"scripts":{"dev":"node app.js"}}');
write("app.js", `const h = require("crypto").createHash("sha256").update(process.env.PASS ?? "").digest("hex");
require("fs").writeFileSync("node.out", h + " " + ("SOPS_ENV_FILE" in process.env));`);
write("app.py", `import hashlib, os
open("python.out", "w").write(hashlib.sha256(os.environ.get("PASS", "").encode()).hexdigest() + " " + str("SOPS_ENV_FILE" in os.environ).lower())`);
write(".env", "PASS=local\n"); // la extensión de Python lo carga sola: tiene que ganar el encriptado
write(".vscode/launch.json", `{
    "configurations": [
        // comentario del proyecto
        { "name": "App", "type": "debugpy", "request": "launch", "program": "\${workspaceFolder}/app.py", "envFile": "\${workspaceFolder}/.env", "console": "integratedTerminal" }
    ]
}
`);

fs.mkdirSync(path.join(root, ".vscode"));
fs.writeFileSync(path.join(root, ".vscode", "launch.json"), JSON.stringify({
  configurations: [{ name: "Rota", type: "node", request: "launch", program: "${workspaceFolder}/back/api/app.js", env: { SOPS_ENV_FILE: "/no/existe.enc.env" } }],
}));

// Clave, reglas y archivo encriptado listos: ese camino lo prueba e2e-guide.js.
const tool = (command, args, input) => execFileSync(command, args, { env, input, cwd: home }).toString();
const key = tool("age-keygen", []).match(/^AGE-SECRET-KEY-\S+$/m)[0];
fs.writeFileSync(path.join(home, "keychain-falso"), `${key}\n`);
fs.mkdirSync(secrets);
fs.writeFileSync(path.join(secrets, "demo.enc.env"), tool("sops",
  ["encrypt", "--age", tool("age-keygen", ["-y"], key).trim(), "--input-type", "dotenv", "--output-type", "dotenv", "--filename-override", "demo.enc.env"], `PASS=${SECRET}\n`));

const python = fs.readdirSync(realExtensions).filter((name) => /^ms-python\.(python|debugpy|vscode-python-envs)-/.test(name));
fs.mkdirSync(path.join(home, "extensions"));
for (const name of python) fs.cpSync(path.join(realExtensions, name), path.join(home, "extensions", name), { recursive: true });
if (!python.length) console.log("AVISO: sin extensión de Python, solo se prueba Node");

async function scenario({ page, screenshot }) {
  const ROOT = ".monaco-workbench";
  const input = `document.querySelector(".quick-input-widget input[type=text]")`;
  const visible = `[...document.querySelectorAll(".quick-input-list .monaco-list-row")].map((e) => e.innerText.replaceAll("\\u00a0", " ")).join("\\n")`;
  // Escribe en el selector abierto, espera la opción y la acepta.
  const choose = async (text, option) => {
    await until(() => page.evaluate(`(() => { const i = ${input}; if (!i?.offsetParent) return false; i.focus(); i.select(); return true; })()`, ROOT), "selector");
    await page.type(text);
    await until(async () => (await page.evaluate(visible, ROOT))?.includes(option), `opción "${option}"`);
    await sleep(300);
    await page.press("Enter");
    await sleep(700);
  };
  const command = async (title) => {
    await page.press("p", COMMAND);
    await choose(`>SOPS Env: ${title}`, title);
  };
  // La carpeta abierta no es un proyecto: tiene que pedir cuál usar.
  const add = async (option, destination) => {
    await command("Agregar a launch.json");
    await until(() => page.evaluate(`document.body.innerText.includes("Elegí la carpeta del proyecto")`, ROOT), "pedido de carpeta");
    await page.evaluate(`(() => { const i = ${input}; i.focus(); i.select(); return true; })()`, ROOT);
    await page.type(project);
    await sleep(1000);
    await page.press("Enter");
    await sleep(700);
    await choose("demo", "demo.enc.env");
    await choose(option, option);
    await choose(destination, destination);
  };
  const debug = async (name) => {
    await page.press("p", COMMAND);
    await choose(`debug ${name}`, name);
  };
  const expected = `${createHash("sha256").update(SECRET).digest("hex")} false`;
  const output = (file) => until(() => {
    const target = path.join(project, file);
    return fs.existsSync(target) && fs.readFileSync(target, "utf8");
  }, file);

  const launchFile = (folder) => path.join(folder, ".vscode", "launch.json");
  const saved = (folder, name) => until(
    () => fs.existsSync(launchFile(folder)) && fs.readFileSync(launchFile(folder), "utf8").includes(name), `"${name}" en ${folder}`);

  await add("npm run dev", "Usarla desde esta ventana");
  await saved(root, "api: npm run dev (demo)");
  await screenshot("launch");
  await debug("api: npm run dev (demo)");
  assert.equal(await output("node.out"), expected);

  if (python.length) {
    await add("App", "Usarla desde esta ventana");
    await saved(root, "api: App (demo)");
    await debug("api: App (demo)");
    assert.equal(await output("python.out"), expected);
  }
  await add("npm run dev", "Usarla al abrir el proyecto solo");
  await saved(project, "npm run dev (demo)");
  assert.ok(fs.readFileSync(launchFile(project), "utf8").includes("// comentario del proyecto"));

  await command("Mostrar configuración");
  await choose("demo", "demo.enc.env");
  await until(() => page.evaluate(`document.querySelector(".tab.active")?.innerText.includes("Configuración.md")`, ROOT), "pestaña con la configuración");
  await screenshot("mostrar");

  fs.rmSync(path.join(project, "node.out"));
  await debug("Rota");
  await until(() => page.evaluate(`document.body.innerText.replaceAll("\\u00a0", " ").includes('No se inició "Rota"')`, ROOT), "aviso de error");
  assert.ok(!fs.existsSync(path.join(project, "node.out")));
  await screenshot("debug");
}

finish(withVSCode(home, env, scenario, root).then(() => {
  assert.deepEqual(filesWith(home, SECRET), []);
  console.log(`OK: debug con secretos en memoria (Node${python.length ? " y Python" : ""})`);
}), home);
