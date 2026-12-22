// Lectura y escritura de dotenv encriptados. El texto plano solo viaja por stdin/stdout de sops.
const { execFile } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { toolEnv } = require("./setup");

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function sops(command, format, filename, input) {
  const env = await toolEnv();
  const args = [command, "--input-type", format[0], "--output-type", format[1], "--filename-override", filename];
  return new Promise((resolve, reject) => {
    const child = execFile("sops", args, { cwd: path.dirname(filename), env, encoding: "buffer" }, (error, stdout) => {
      if (!error) return resolve(stdout);
      // El stderr de sops puede incluir la línea con el secreto: no se muestra.
      reject(new Error(error.code === "ENOENT"
        ? "No se encontró sops."
        : command === "decrypt"
          ? "SOPS no pudo desencriptar. Puede faltar tu clave, la autorización del Keychain o que tu clave pública esté entre los destinatarios del archivo."
          : "SOPS no pudo encriptar. Revisá que una regla de .sops.yaml aplique a este archivo."));
    });
    child.stdin.on("error", () => {}); // sops puede salir antes de leer todo; el callback informa la falla
    child.stdin.end(input);
  });
}

function validate(lines) {
  const seen = new Set();
  lines.forEach((line, i) => {
    if (/[\r\n]/.test(line)) throw new Error(`La línea ${i + 1} tiene un salto de línea.`);
    if (line === "" || line.startsWith("#")) return;
    const key = line.slice(0, Math.max(line.indexOf("="), 0));
    if (!key || /\s/.test(key)) throw new Error(`La línea ${i + 1} no tiene un nombre de variable válido.`);
    if (key.startsWith("sops_")) throw new Error(`"${key}": el prefijo sops_ está reservado.`);
    if (seen.has(key)) throw new Error(`"${key}" está repetida.`);
    seen.add(key);
  });
}

async function read(filename) {
  const ciphertext = await fs.readFile(filename);
  if (!/^sops_mac=/m.test(ciphertext)) throw new Error("El archivo no está encriptado. Usá el comando \"SOPS Env: Encriptar un .env\".");
  const text = (await sops("decrypt", ["dotenv", "dotenv"], filename, ciphertext)).toString();
  return { lines: text.replace(/\n$/, "").split("\n"), hash: sha256(ciphertext) };
}

// Como objeto, con los \n ya convertidos en saltos de línea, igual que sops exec-env.
async function readVariables(filename) {
  return JSON.parse(await sops("decrypt", ["dotenv", "json"], filename, await fs.readFile(filename)));
}

// expectedHash: el contenido que se leyó. Si el archivo cambió desde entonces, no se pisa.
async function write(filename, lines, expectedHash) {
  validate(lines);
  const ciphertext = await sops("encrypt", ["dotenv", "dotenv"], filename, lines.join("\n") + "\n");
  if (!/^sops_mac=ENC\[/m.test(ciphertext)) throw new Error("SOPS no devolvió un archivo encriptado.");

  const target = expectedHash ? await fs.realpath(filename) : filename;
  const mode = expectedHash ? (await fs.stat(target)).mode & 0o777 : 0o600;
  const staging = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(staging, ciphertext, { mode, flag: "wx", flush: true });
    if (expectedHash && sha256(await fs.readFile(target)) !== expectedHash) {
      throw new Error("El archivo cambió en disco desde que lo abriste. Usá \"File: Revert File\" y repetí el cambio.");
    }
    await fs.rename(staging, target);
  } finally {
    await fs.rm(staging, { force: true });
  }
  return sha256(ciphertext);
}

// El backup va como binario para poder guardar también estados a medio editar.
async function writeBackup(filename, destination, state) {
  const ciphertext = await sops("encrypt", ["binary", "json"], filename, JSON.stringify(state));
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.writeFile(destination, ciphertext, { mode: 0o600 });
}

async function readBackup(filename, source) {
  return JSON.parse(await sops("decrypt", ["json", "binary"], filename, await fs.readFile(source)));
}

// Ida y vuelta con un valor ficticio, sin escribir nada en disco.
async function selfTest(filename) {
  const ciphertext = await sops("encrypt", ["dotenv", "dotenv"], filename, "PRUEBA=ok\n");
  const text = await sops("decrypt", ["dotenv", "dotenv"], filename, ciphertext);
  if (text.toString().trim() !== "PRUEBA=ok") throw new Error("SOPS no devolvió el valor original.");
}

module.exports = { read, readVariables, write, writeBackup, readBackup, selfTest };
