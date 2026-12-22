// Reads and writes encrypted files (dotenv, YAML and JSON), always as a list of lines. Plaintext only travels through sops stdin/stdout.
const { execFile } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { PATH_REGEX, sopsEnv } = require("./setup");

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const formatOf = (filename) =>
  ({ ".yaml": "yaml", ".yml": "yaml", ".json": "json" })[path.extname(filename).toLowerCase()] ?? "dotenv";

const ENCRYPTED = { dotenv: /^sops_mac=ENC\[/m, yaml: /^\s+mac: ENC\[/m, json: /"mac": *"ENC\[/ };

// sops stderr may include the line with the secret: it is only used to choose the message.
function encryptError(error, stderr, format) {
  if (error.code === 203) return "\"sops\" is reserved at the root of the file. If the file is already encrypted, open it directly.";
  if (/failed to parse input|malformed recipient|invalid recipient/i.test(stderr)) return "One of the public keys is not valid. Check that it was copied in full.";
  if (/failed to encrypt new data key/.test(stderr)) return "SOPS could not encrypt for one of the public keys in your rules. If any starts with age1tagpq1 (Touch ID), update age with: brew upgrade age";
  if (/non-string key/.test(stderr)) return "Keys that are numbers or dates must be quoted.";
  if (/^Error unmarshalling file/m.test(stderr)) {
    const line = stderr.match(/\bline (\d+):/)?.[1];
    return `The content is not valid ${format.toUpperCase()} or its root is not an object${line ? ` (line ${line})` : ""}.`;
  }
  return "SOPS could not encrypt. Check that your encryption rules match this file."
    + (format === "dotenv" ? "" : ` To include YAML and JSON, path_regex can be: ${PATH_REGEX}`);
}

// Who can open the file. undefined if it also uses keys that are not age ones, such as KMS or PGP.
function recipientsOf(ciphertext, format) {
  const text = ciphertext.toString();
  const metadata = {
    dotenv: () => text.split("\n").filter((line) => line.startsWith("sops_")).join("\n"),
    yaml: () => text.slice(text.search(/^sops:$/m)),
    json: () => text.slice(text.search(/^\s*"sops": \{$/m)),
  }[format]();
  const recipients = [...metadata.matchAll(/recipient"?[=:] ?"?(age1[a-z0-9]+)"?,?$/gm)].map((match) => match[1]);
  const keys = metadata.match(/(?:^|[\s_"])enc"?[=:]/gm) ?? [];
  return recipients.length && recipients.length === keys.length && !/shamir_threshold/.test(metadata) ? recipients : undefined;
}

async function sops(command, format, filename, input, recipients) {
  const env = await sopsEnv(filename, command === "decrypt" ? input : undefined);
  const args = [command, "--input-type", format[0], "--output-type", format[1], "--filename-override", filename];
  if (recipients) args.push("--age", recipients.join(","));
  return new Promise((resolve, reject) => {
    const child = execFile("sops", args, { cwd: path.dirname(filename), env, encoding: "buffer" }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      reject(new Error(error.code === "ENOENT"
        ? "sops not found."
        : command === "decrypt"
          ? "SOPS could not decrypt. Your key may be missing, Touch ID or Keychain access may have been denied, or the file may not be encrypted for you."
          : encryptError(error, stderr.toString(), format[0])));
    });
    child.stdin.on("error", () => {}); // sops may exit before reading everything; the callback reports the failure
    child.stdin.end(input);
  });
}

function validateDotenv(lines) {
  const seen = new Set();
  lines.forEach((line, i) => {
    if (/[\r\n]/.test(line)) throw new Error(`Line ${i + 1} contains a line break.`);
    if (line === "" || line.startsWith("#")) return;
    const key = line.slice(0, Math.max(line.indexOf("="), 0));
    if (!key || /\s/.test(key)) throw new Error(`Line ${i + 1} does not have a valid variable name.`);
    if (key.startsWith("sops_")) throw new Error(`"${key}": the sops_ prefix is reserved.`);
    if (seen.has(key)) throw new Error(`"${key}" is duplicated.`);
    seen.add(key);
  });
}

// 64-bit integers are preserved; everything else goes through a double.
function losesDigits(number) {
  if (/^[-+]?\d+$/.test(number) && BigInt.asIntN(64, BigInt(number.replace("+", ""))) === BigInt(number.replace("+", ""))) return false;
  const digits = (text) => text.replace(/e.*$/i, "").replace(/[-+.]/g, "").replace(/^0+|0+$/g, "");
  return digits(number) !== digits(String(Number(number)));
}

function validateJson(lines) {
  try {
    JSON.parse(lines.join("\n"));
  } catch (error) {
    // The original message may quote the content.
    const line = error.message.match(/\(line (\d+) column \d+\)$/)?.[1];
    throw new Error(`The content is not valid JSON${line ? ` (line ${line})` : ""}.`);
  }
  lines.forEach((line, i) => {
    const numbers = line.replace(/"(?:\\.|[^"\\])*"/g, "").match(/-?\d[\d.eE+-]*/g) ?? [];
    if (numbers.some(losesDigits)) throw new Error(`Line ${i + 1}: SOPS would round this number. Put it in quotes.`);
  });
}

// SOPS accepts these values but silently changes them.
// shortcut: only checks the start of each value, line by line; use a YAML parser if inline { } and [ ] need to be covered.
function validateYaml(lines) {
  let block; // indentation of the key that opened a | or > block: its content is free text
  lines.forEach((line, i) => {
    const indent = line.search(/\S/);
    if (indent < 0 || (block !== undefined && indent > block)) return;
    block = /(?:^|\s)[|>][-+\d]*\s*(?:#.*)?$/.test(line) ? indent : undefined;
    const value = line.match(/^\s*(?:- +)*(?:(?:"[^"]*"|'[^']*'|[^\s"'#][^"'#]*?) *: +)?(.*)$/)?.[1] ?? "";
    if (/^!(?!!)\S/.test(value)) throw new Error(`Line ${i + 1}: SOPS would drop the tag starting with "!". It cannot be saved as YAML.`);
    const number = value.match(/^([-+]?\d+(?:\.\d+)?(?:e[-+]?\d+)?)\s*(?:#.*)?$/i)?.[1];
    if (number && (/^[-+]?0\d/.test(number) || losesDigits(number))) {
      throw new Error(`Line ${i + 1}: SOPS would change this number. Put it in quotes.`);
    }
  });
}

const VALIDATE = { dotenv: validateDotenv, yaml: validateYaml, json: validateJson };

async function read(filename) {
  const format = formatOf(filename);
  const ciphertext = await fs.readFile(filename);
  if (!ENCRYPTED[format].test(ciphertext)) throw new Error("The file is not encrypted. Use the \"SOPS Env: Encrypt a File\" command.");
  const text = (await sops("decrypt", [format, format], filename, ciphertext)).toString();
  return { lines: text.replace(/\n$/, "").split("\n"), hash: sha256(ciphertext) };
}

// As an object, with \n already turned into line breaks, same as sops exec-env.
async function readVariables(filename) {
  return JSON.parse(await sops("decrypt", ["dotenv", "json"], filename, await fs.readFile(filename)));
}

// recipients: public keys. By default, the ones the file already has, or the rules if it is new.
// expectedHash: the content that was read. If the file has changed since then, it is not overwritten.
async function write(filename, lines, expectedHash, recipients) {
  const format = formatOf(filename);
  VALIDATE[format](lines);
  // Same as `sops edit`: saving must not lock out someone the file was shared with.
  if (expectedHash) recipients ??= recipientsOf(await fs.readFile(filename), format);
  const ciphertext = await sops("encrypt", [format, format], filename, lines.join("\n") + "\n", recipients);
  if (!ENCRYPTED[format].test(ciphertext)) throw new Error("SOPS did not return an encrypted file.");

  const target = expectedHash ? await fs.realpath(filename) : filename;
  const mode = expectedHash ? (await fs.stat(target)).mode & 0o777 : 0o600;
  const staging = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(staging, ciphertext, { mode, flag: "wx", flush: true });
    if (expectedHash && sha256(await fs.readFile(target)) !== expectedHash) {
      throw new Error("The file changed on disk since you opened it. Use \"File: Revert File\" and redo your change.");
    }
    await fs.rename(staging, target);
  } finally {
    await fs.rm(staging, { force: true });
  }
  return sha256(ciphertext);
}

// Encrypts the file for more people, in place or as a copy. Everyone who could open it still can.
async function addRecipients(filename, added, target = filename) {
  const existing = recipientsOf(await fs.readFile(filename), formatOf(filename));
  if (!existing) throw new Error("Only files encrypted with age keys alone are supported.");
  const { lines, hash } = await read(filename);
  await write(target, lines, target === filename ? hash : undefined, [...new Set([...existing, ...added])]);
}

// Backups are stored as binary so half-edited states can be saved too.
async function writeBackup(filename, destination, state) {
  const ciphertext = await sops("encrypt", ["binary", "json"], filename, JSON.stringify(state));
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.writeFile(destination, ciphertext, { mode: 0o600 });
}

async function readBackup(filename, source) {
  return JSON.parse(await sops("decrypt", ["json", "binary"], filename, await fs.readFile(source)));
}

// Round trip with a dummy value, without writing anything to disk.
async function selfTest(filename) {
  const ciphertext = await sops("encrypt", ["dotenv", "dotenv"], filename, "TEST=ok\n");
  const text = await sops("decrypt", ["dotenv", "dotenv"], filename, ciphertext);
  if (text.toString().trim() !== "TEST=ok") throw new Error("SOPS did not return the original value.");
}

// Whether the rules in that folder also cover YAML and JSON. Does not need the key.
const coversText = (dir) => Promise.all(["yaml", "yml", "json"].map((extension) => {
  const file = path.join(dir, `test.enc.${extension}`);
  return sops("encrypt", [formatOf(file), formatOf(file)], file, '{"TEST": "ok"}');
})).then(() => true, () => false);

module.exports = { addRecipients, coversText, formatOf, read, readVariables, write, writeBackup, readBackup, selfTest };
