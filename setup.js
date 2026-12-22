// Diagnóstico y configuración de sops + age. Sin dependencia de VS Code para poder testearlo.
const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const MIN_SOPS = "3.12.0"; // primera versión que soporta las claves post-cuánticas que genera age-keygen
const KEYCHAIN_ITEM = "sops-age";
const KEYCHAIN_CMD = `security find-generic-password -s ${KEYCHAIN_ITEM} -w`;
const isMac = process.platform === "darwin";

const secretsDir = () => path.join(os.homedir(), ".secrets");
const configFile = () => path.join(secretsDir(), ".sops.yaml");
const defaultKeyFile = () => isMac && !process.env.XDG_CONFIG_HOME
  ? path.join(os.homedir(), "Library", "Application Support", "sops", "age", "keys.txt")
  : path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "sops", "age", "keys.txt");

const exists = (file) => fs.access(file).then(() => true, () => false);

// Archivo de inicio y línea a agregar según el shell. undefined si no lo conocemos.
async function shellProfile(shell) {
  const home = os.homedir();
  const line = `export SOPS_AGE_KEY_CMD="${KEYCHAIN_CMD}"`;
  switch (path.basename(shell)) {
    case "zsh":
      return { file: path.join(process.env.ZDOTDIR || home, ".zshrc"), line };
    case "bash": {
      // En macOS las terminales abren bash como login shell, que lee solo el primero que exista.
      const files = [".bash_profile", ".bash_login", ".profile"].map((name) => path.join(home, name));
      for (const file of files) if (await exists(file)) return { file, line };
      return { file: files[0], line };
    }
    case "fish":
      return {
        file: path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "fish", "config.fish"),
        line: `set -gx SOPS_AGE_KEY_CMD "${KEYCHAIN_CMD}"`,
      };
  }
}

function run(command, args, { input, ...options } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, options, (error, stdout) => (error ? reject(error) : resolve(stdout)));
    child.stdin.on("error", () => {}); // puede salir antes de leer todo; el callback informa la falla
    child.stdin.end(input);
  });
}

// Entorno para sops y age. Abierto desde el Dock, VS Code puede no tener Homebrew en el PATH,
// y recién ve los cambios de ~/.zshrc después de reiniciarse.
async function toolEnv() {
  const env = { ...process.env };
  if (isMac) env.PATH = `${env.PATH}:/opt/homebrew/bin:/usr/local/bin`;
  const configured = env.SOPS_AGE_KEY || env.SOPS_AGE_KEY_FILE || env.SOPS_AGE_KEY_CMD || await exists(defaultKeyFile());
  if (isMac && !configured) env.SOPS_AGE_KEY_CMD = KEYCHAIN_CMD;
  return env;
}

// No lee la clave, así que no dispara el pedido de autorización.
const keychainHasKey = () =>
  run("security", ["find-generic-password", "-s", KEYCHAIN_ITEM]).then(() => true, () => false);

async function checkTools(env) {
  const install = isMac ? "Instalalos con: brew install sops age" : "Instalá sops y age.";
  let version;
  try {
    version = (await run("sops", ["--version"], { env })).match(/\d+\.\d+\.\d+/)?.[0];
  } catch {
    return { ok: false, detail: `No se encontró sops. ${install}` };
  }
  if (!version || version.localeCompare(MIN_SOPS, undefined, { numeric: true }) < 0) {
    return { ok: false, detail: `sops ${version ?? "desconocido"} es viejo: hace falta ${MIN_SOPS} o superior.` };
  }
  try {
    await run("age-keygen", ["--version"], { env });
  } catch {
    return { ok: false, detail: `No se encontró age. ${install}` };
  }
  return { ok: true, detail: `sops ${version} y age instalados` };
}

async function checkKey(env) {
  if (env.SOPS_AGE_KEY) return { ok: true, detail: "Clave en SOPS_AGE_KEY" };
  if (env.SOPS_AGE_KEY_FILE) {
    return await exists(env.SOPS_AGE_KEY_FILE)
      ? { ok: true, detail: "Clave en SOPS_AGE_KEY_FILE" }
      : { ok: false, detail: "SOPS_AGE_KEY_FILE apunta a un archivo que no existe." };
  }
  if (env.SOPS_AGE_KEY_CMD && env.SOPS_AGE_KEY_CMD !== KEYCHAIN_CMD) return { ok: true, detail: "Clave por SOPS_AGE_KEY_CMD" };
  if (env.SOPS_AGE_KEY_CMD && await keychainHasKey()) return { ok: true, detail: "Clave en el Keychain" };
  if (await exists(defaultKeyFile())) return { ok: true, detail: `Clave en ${defaultKeyFile()}` };
  return { ok: false, detail: "Falta la clave de age." };
}

// Lo necesita la terminal (sops exec-env); el editor resuelve el Keychain por su cuenta.
async function checkShell(shell) {
  if (process.env.SOPS_AGE_KEY || process.env.SOPS_AGE_KEY_FILE || process.env.SOPS_AGE_KEY_CMD || await exists(defaultKeyFile())) {
    return { ok: true, detail: "La terminal encuentra la clave" };
  }
  const profile = await shellProfile(shell);
  const content = profile ? await fs.readFile(profile.file, "utf8").catch(() => "") : "";
  return /^\s*(export|set\s+-\S+)\s+SOPS_AGE_KEY(_CMD|_FILE)?[=\s]/m.test(content)
    ? { ok: true, detail: `Clave configurada en ${profile.file}` }
    : { ok: false, detail: "Falta SOPS_AGE_KEY_CMD para usar sops en la terminal." };
}

async function checkConfig() {
  return await exists(configFile())
    ? { ok: true, detail: `Reglas en ${configFile()}` }
    : { ok: false, detail: `Falta ${configFile()}` };
}

async function diagnose(shellPath) {
  const env = await toolEnv();
  const [tools, key, shell, config] = await Promise.all([checkTools(env), checkKey(env), checkShell(shellPath), checkConfig()]);
  return { tools, key, shell, config };
}

async function createKey() {
  if (await keychainHasKey()) throw new Error("Ya hay una clave en el Keychain. No se reemplaza: perderías acceso a lo encriptado con ella.");
  const output = await run("age-keygen", [], { env: await toolEnv() });
  const key = output.match(/^AGE-SECRET-KEY-\S+$/m)?.[0];
  if (!key) throw new Error("age-keygen no devolvió una clave.");
  // Por stdin para que la clave no aparezca en la lista de procesos. -T "": macOS pide autorización en cada uso.
  await run("security", ["-i"], {
    input: `add-generic-password -a "${os.userInfo().username}" -s ${KEYCHAIN_ITEM} -T "" -w "${key}"\n`,
  }).catch(() => {}); // el error de execFile no aporta; se verifica abajo
  if (!await keychainHasKey()) throw new Error("No se pudo guardar la clave en el Keychain.");
  return key;
}

// Devuelve el archivo modificado, o undefined si no conoce el shell.
async function configureShell(shell) {
  const profile = await shellProfile(shell);
  if (!profile) return;
  if (!(await checkShell(shell)).ok) {
    await fs.mkdir(path.dirname(profile.file), { recursive: true });
    await fs.appendFile(profile.file, `\n# Clave de age para sops\n${profile.line}\n`);
  }
  return profile.file;
}

async function publicKey() {
  const env = await toolEnv();
  let secret = env.SOPS_AGE_KEY;
  try {
    if (!secret && env.SOPS_AGE_KEY_FILE) secret = await fs.readFile(env.SOPS_AGE_KEY_FILE, "utf8");
    if (!secret && env.SOPS_AGE_KEY_CMD) secret = await run("/bin/sh", ["-c", env.SOPS_AGE_KEY_CMD], { env });
    if (!secret) secret = await fs.readFile(defaultKeyFile(), "utf8");
    return (await run("age-keygen", ["-y"], { env, input: secret })).trim().split("\n")[0];
  } catch {
    // El error original puede incluir la clave.
    throw new Error("No se pudo leer la clave de age. Si macOS pidió autorización, hay que permitirla.");
  }
}

// Devuelve false si ya existía y no incluye esta clave: puede ser compartido, no se modifica solo.
async function createConfig(recipient) {
  await fs.mkdir(secretsDir(), { recursive: true, mode: 0o700 });
  try {
    await fs.writeFile(configFile(), `creation_rules:\n  - path_regex: \\.enc\\.env$\n    age: ${recipient}\n`, { flag: "wx" });
    return true;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    return (await fs.readFile(configFile(), "utf8")).includes(recipient);
  }
}

// SOPS no interpreta comillas ni comentarios al final de la línea: los tomaría como parte del valor.
function normalizeDotenv(text) {
  return text.replace(/^\uFEFF/, "").trimEnd().split(/\r?\n/).map((line) => {
    if (line.trim() === "") return "";
    if (line.trimStart().startsWith("#")) return line.trimStart();
    const match = line.match(/^\s*(?:export\s+)?([^=\s]+)\s*=\s*(.*)$/);
    if (!match) return line; // validate() lo informa
    const [, key, raw] = match;
    const quoted = raw.match(/^(["'])(.*?)\1\s*(?:#.*)?$/);
    if (!quoted) {
      if (/^["']/.test(raw)) throw new Error(`"${key}" tiene comillas sin cerrar o un valor de varias líneas. Pasalo a una sola línea con \\n.`);
      return `${key}=${raw.replace(/\s+#.*$/, "").trimEnd()}`;
    }
    return `${key}=${quoted[1] === '"' ? quoted[2].replaceAll('\\"', '"') : quoted[2]}`;
  });
}

module.exports = {
  KEYCHAIN_CMD, configFile, configureShell, createConfig, createKey, diagnose, exists, normalizeDotenv, publicKey, secretsDir, toolEnv,
};
