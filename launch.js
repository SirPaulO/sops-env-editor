// Configuraciones de launch.json que reciben las variables encriptadas. Sin dependencia de VS Code para poder testearlo.
const fs = require("node:fs/promises");
const path = require("node:path");

// Va dentro de "env" porque launch.json marca como error las propiedades que no conoce.
const VARIABLE = "SOPS_ENV_FILE";
const CLONABLE = ["debugpy", "python", "node", "pwa-node"];

const readText = (file) => fs.readFile(file, "utf8").catch(() => "");

// La terminal integrada recibiría los secretos escritos en la línea de comandos.
const common = { request: "launch", cwd: "${workspaceFolder}", console: "internalConsole" };

// launch.json admite comentarios y comas finales.
function parseConfigurations(text) {
  const json = text
    .replace(/("(?:\\.|[^"\\])*")|\/\/.*|\/\*[\s\S]*?\*\//g, "$1")
    .replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, "$1");
  if (!json.trim()) return [];
  try {
    return JSON.parse(json).configurations ?? [];
  } catch {
    throw new Error("El launch.json del proyecto tiene un error de sintaxis. Corregilo y volvé a intentar.");
  }
}

async function pythonTemplates(dir) {
  const [pyproject, requirements, manage] = await Promise.all(
    ["pyproject.toml", "requirements.txt", "manage.py"].map((name) => readText(path.join(dir, name))));
  const python = { type: "debugpy", ...common, justMyCode: false };
  // Con varios proyectos abiertos, el intérprete elegido en VS Code puede ser de otro.
  for (const venv of [".venv", "venv"]) {
    const interpreter = `${venv}/bin/python`;
    if (!python.python && await fs.access(path.join(dir, interpreter)).then(() => true, () => false)) {
      python.python = `\${workspaceFolder}/${interpreter}`;
    }
  }
  const templates = [];
  if (/\bfastapi\b/i.test(pyproject + requirements)) {
    let app = "main:app";
    for (const file of ["main.py", "app.py", "src/main.py", "app/main.py", "src/app/main.py"]) {
      const name = (await readText(path.join(dir, file))).match(/^(\w+)\s*(?::\s*FastAPI\s*)?=\s*(?:FastAPI|create_app)\(/m)?.[1];
      if (!name) continue;
      app = `${file.slice(0, -3).replaceAll("/", ".")}:${name}`;
      break;
    }
    templates.push({ ...python, name: "FastAPI", module: "uvicorn", args: [app, "--port", "8000"] });
  }
  if (manage) {
    templates.push({ ...python, name: "Django", program: "${workspaceFolder}/manage.py", args: ["runserver", "--noreload"], django: true });
  }
  if (pyproject || requirements || manage) templates.push({ ...python, name: "Python: archivo actual", program: "${file}" });
  return templates;
}

async function nodeTemplates(dir) {
  const manifest = await readText(path.join(dir, "package.json"));
  if (!manifest) return [];
  const files = await fs.readdir(dir);
  const manager = files.includes("pnpm-lock.yaml") ? "pnpm" : files.includes("yarn.lock") ? "yarn" : "npm";
  return Object.keys(JSON.parse(manifest).scripts ?? {}).map((script) => ({
    type: "node", ...common, name: `${manager} run ${script}`,
    runtimeExecutable: manager, runtimeArgs: ["run", script], skipFiles: ["<node_internals>/**"],
  }));
}

// Primero las que el proyecto ya usa: conservan su módulo, argumentos e intérprete.
async function options(dir) {
  const existing = parseConfigurations(await readText(path.join(dir, ".vscode", "launch.json")));
  const clones = existing
    .filter((config) => config.request === "launch" && CLONABLE.includes(config.type) && !config.env?.[VARIABLE])
    .map(({ envFile, ...config }) => ({ ...config, console: "internalConsole" }));
  const templates = [...await pythonTemplates(dir), ...await nodeTemplates(dir)];
  return [...clones.map((config) => ({ config, isClone: true })), ...templates.map((config) => ({ config, isClone: false }))];
}

const withSecrets = (config, file) => {
  const { name, ...rest } = config;
  return { name: `${name} (${path.basename(file, ".enc.env")})`, ...rest, env: { ...rest.env, [VARIABLE]: file } };
};

// Adapta la configuración de un proyecto para el launch.json de una carpeta que lo contiene.
function relocate(config, folder, project) {
  const relative = path.relative(folder, project);
  if (!relative) return config;
  // cwd explícito: si falta, el debugger usaría la carpeta abierta.
  const complete = { ...config, cwd: config.cwd ?? "${workspaceFolder}" };
  const moved = JSON.parse(JSON.stringify(complete).replaceAll("${workspaceFolder}", `\${workspaceFolder}/${relative}`));
  return { ...moved, name: `${path.basename(project)}: ${config.name}` };
}

// Para quien prefiere copiarla a mano: el comando de terminal, la línea clave y ejemplos completos.
function snippet(file) {
  const reference = `\${userHome}/.secrets/${file}`;
  const examples = [
    { name: "Python", type: "debugpy", ...common, module: "uvicorn", args: ["main:app"] },
    { name: "Node", type: "node", ...common, runtimeExecutable: "npm", runtimeArgs: ["run", "dev"] },
  ].map((config) => JSON.stringify(withSecrets(config, reference), null, 4));
  const code = (language, text) => `\`\`\`${language}\n${text}\n\`\`\``;
  return `# Usar ${file}

## Desde una terminal, en la carpeta del proyecto

${code("bash", `sops exec-env ~/.secrets/${file} 'COMANDO'`)}

## En un launch.json que ya tengas

Agregá esta línea a cualquier configuración de Python o Node:

${code("json", `"env": { "${VARIABLE}": "${reference}" }`)}

## Configuraciones nuevas

Copiá la que necesites dentro de "configurations", en .vscode/launch.json, y ajustá qué se ejecuta.

${examples.map((example) => code("json", example)).join("\n\n")}
`;
}

// Agrega al final de "configurations" sin tocar el resto: launch.json suele tener comentarios.
function insert(text, config) {
  const json = JSON.stringify(config, null, 4).replace(/^/gm, "        ");
  if (!text.trim()) return `{\n    "version": "0.2.0",\n    "configurations": [\n${json}\n    ]\n}\n`;
  let depth = 0;
  let key; // última clave leída en el primer nivel
  let start = -1; // posición después del "[" de configurations
  let last = -1; // posición después de la última configuración
  for (const { 0: token, index } of text.matchAll(/\/\/.*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|[{}[\]]/g)) {
    if (token[0] === "/") continue;
    if (token[0] === '"') {
      if (depth === 1) key = token;
    } else if (token === "{" || token === "[") {
      if (depth === 1 && token === "[" && key === '"configurations"') start = index + 1;
      depth++;
    } else {
      depth--;
      if (start >= 0 && depth === 2) last = index + 1;
      if (start >= 0 && depth === 1) {
        const at = last < 0 ? start : last;
        return `${text.slice(0, at)}${last < 0 ? "" : ","}\n${json}${last < 0 ? "\n    " : ""}${text.slice(at)}`;
      }
    }
  }
  throw new Error('launch.json no tiene una lista "configurations". Agregala y volvé a intentar.');
}

// Al iniciar el debug: reemplaza la referencia al archivo por sus variables, solo en memoria.
async function resolve(config, readVariables) {
  const { [VARIABLE]: file, ...env } = config.env ?? {};
  if (!file) return config;
  if (config.type === "node-terminal") throw new Error('El tipo "node-terminal" expone los secretos en la terminal. Usá "node" con runtimeExecutable.');
  // Ganan las encriptadas: a esta altura "env" ya puede traer las del .env local.
  return { ...config, console: "internalConsole", env: { ...env, ...await readVariables(file) } };
}

module.exports = { insert, options, relocate, resolve, snippet, withSecrets };
