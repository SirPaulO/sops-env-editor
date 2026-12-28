// launch.json configurations that receive the encrypted variables. No VS Code dependency, so it can be tested.
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

// Lives inside "env" because launch.json flags unknown properties as errors.
const VARIABLE = "SOPS_ENV_FILE";
const CLONABLE = ["debugpy", "python", "node", "pwa-node"];

const readText = (file) => fs.readFile(file, "utf8").catch(() => "");

// The integrated terminal would get the secrets typed into the command line.
const common = { request: "launch", cwd: "${workspaceFolder}", console: "internalConsole" };

// launch.json allows comments and trailing commas.
function parseConfigurations(text) {
  const json = text
    .replace(/("(?:\\.|[^"\\])*")|\/\/.*|\/\*[\s\S]*?\*\//g, "$1")
    .replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, "$1");
  if (!json.trim()) return [];
  try {
    return JSON.parse(json).configurations ?? [];
  } catch {
    throw new Error("The project's launch.json has a syntax error. Fix it and try again.");
  }
}

async function pythonTemplates(dir) {
  const [pyproject, requirements, manage] = await Promise.all(
    ["pyproject.toml", "requirements.txt", "manage.py"].map((name) => readText(path.join(dir, name))));
  const python = { type: "debugpy", ...common, justMyCode: false };
  // With several projects open, the interpreter selected in VS Code may belong to another one.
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
  if (pyproject || requirements || manage) templates.push({ ...python, name: "Python: current file", program: "${file}" });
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

// The ones the project already uses come first: they keep their module, arguments and interpreter.
async function options(dir) {
  const existing = parseConfigurations(await readText(path.join(dir, ".vscode", "launch.json")));
  const clones = existing
    .filter((config) => config.request === "launch" && CLONABLE.includes(config.type) && !config.env?.[VARIABLE])
    .map(({ envFile, ...config }) => ({
      ...config,
      // Emptied, not removed: without it, debugpy loads the file in the python.envFile setting.
      ...(envFile && /python|debugpy/.test(config.type) && { envFile: "" }),
      console: "internalConsole",
    }));
  const templates = [...await pythonTemplates(dir), ...await nodeTemplates(dir)];
  return [...clones.map((config) => ({ config, isClone: true })), ...templates.map((config) => ({ config, isClone: false }))];
}

const withSecrets = (config, file) => {
  const { name, ...rest } = config;
  return { name: `${name} (${path.basename(file, ".enc.env")})`, ...rest, env: { ...rest.env, [VARIABLE]: file } };
};

// Adapts a project's configuration for the launch.json of a folder that contains it.
function relocate(config, folder, project) {
  const relative = path.relative(folder, project);
  if (!relative) return config;
  // Explicit cwd: without it, the debugger would use the open folder.
  const complete = { ...config, cwd: config.cwd ?? "${workspaceFolder}" };
  const moved = JSON.parse(JSON.stringify(complete).replaceAll("${workspaceFolder}", `\${workspaceFolder}/${relative}`));
  return { ...moved, name: `${path.basename(project)}: ${config.name}` };
}

// Path for launch.json, without the user name when the file is in the home folder.
function reference(file) {
  const relative = path.relative(os.homedir(), file);
  return relative.startsWith("..") ? file : `\${userHome}/${relative}`;
}

const terminalPath = (file) => {
  const short = reference(file).replace("${userHome}", "~");
  return /^[\w~/.@%+=:,-]+$/.test(short) ? short : `'${file.replaceAll("'", `'\\''`)}'`;
};

// For copying by hand: the terminal command, the key line and full examples.
function snippet(file) {
  const examples = [
    { name: "Python", type: "debugpy", ...common, module: "uvicorn", args: ["main:app"] },
    { name: "Node", type: "node", ...common, runtimeExecutable: "npm", runtimeArgs: ["run", "dev"] },
  ].map((config) => JSON.stringify(withSecrets(config, reference(file)), null, 4));
  const code = (language, text) => `\`\`\`${language}\n${text}\n\`\`\``;
  return `# Using ${path.basename(file)}

## From a terminal, in the project folder

${code("bash", `sops exec-env ${terminalPath(file)} 'COMMAND'`)}

## In an existing launch.json

Add this line to any Python or Node configuration:

${code("json", `"env": { "${VARIABLE}": "${reference(file)}" }`)}

## New configurations

Copy the one you need into "configurations" in .vscode/launch.json, and adjust what it runs.

${examples.map((example) => code("json", example)).join("\n\n")}
`;
}

// Appends to "configurations" without touching the rest: launch.json often has comments.
function insert(text, config) {
  const json = JSON.stringify(config, null, 4).replace(/^/gm, "        ");
  if (!text.trim()) return `{\n    "version": "0.2.0",\n    "configurations": [\n${json}\n    ]\n}\n`;
  let depth = 0;
  let key; // last key read at the top level
  let start = -1; // position after the "[" of configurations
  let last = -1; // position after the last configuration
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
  throw new Error('launch.json has no "configurations" list. Add one and try again.');
}

// When debugging starts: replaces the file reference with its variables, in memory only.
async function resolve(config, readVariables) {
  const { [VARIABLE]: file, ...env } = config.env ?? {};
  if (!file) return config;
  if (config.type === "node-terminal") throw new Error('The "node-terminal" type exposes the secrets in the terminal. Use "node" with runtimeExecutable.');
  // Encrypted values win: by now "env" may already include the ones from the local .env.
  return { ...config, console: "internalConsole", env: { ...env, ...await readVariables(file) } };
}

module.exports = { insert, options, reference, relocate, resolve, snippet, withSecrets };
