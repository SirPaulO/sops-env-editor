// Checks and setup for sops + age. No VS Code dependency, so it can be tested.
const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const MIN_SOPS = "3.12.0"; // first version that supports the post-quantum keys age-keygen generates
const PATH_REGEX = String.raw`\.enc\.(env|ya?ml|json)$`;
const KEYCHAIN_ITEM = "sops-age";
const KEYCHAIN_CMD = `security find-generic-password -s ${KEYCHAIN_ITEM} -w`;
// Post-quantum, like the backup key: a file is only as strong as its weakest key.
const TOUCH_ID_RECIPIENT = /^# public key \(post-quantum\): (age1tagpq1\S+)$/m;
const PROFILE_COMMENT = "# age key for sops";
const isMac = process.platform === "darwin";

const configFile = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "sops", "config.yaml");
const defaultKeyFile = () => isMac && !process.env.XDG_CONFIG_HOME
  ? path.join(os.homedir(), "Library", "Application Support", "sops", "age", "keys.txt")
  : path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "sops", "age", "keys.txt");

const exists = (file) => fs.access(file).then(() => true, () => false);

// Startup file and line to add for each shell. undefined if the shell is unknown.
async function shellProfile(shell) {
  const home = os.homedir();
  const line = `export SOPS_AGE_KEY_CMD="${KEYCHAIN_CMD}"`;
  switch (path.basename(shell)) {
    case "zsh":
      return { file: path.join(process.env.ZDOTDIR || home, ".zshrc"), line };
    case "bash": {
      // macOS terminals start bash as a login shell, which only reads the first one that exists.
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
    child.stdin.on("error", () => {}); // it may exit before reading everything; the callback reports the failure
    child.stdin.end(input);
  });
}

// Touch ID public key, if enabled. The private key stays in the Secure Enclave: keys.txt only holds a reference.
const touchIdRecipient = async () =>
  (await fs.readFile(defaultKeyFile(), "utf8").catch(() => "")).match(TOUCH_ID_RECIPIENT)?.[1];

// Environment for sops and age. When opened from the Dock, VS Code may not have Homebrew in PATH,
// and it only sees ~/.zshrc changes after a restart.
// Given `ciphertext`, picks Touch ID or the Keychain depending on who it is encrypted for.
async function toolEnv(ciphertext) {
  const env = { ...process.env };
  if (isMac) env.PATH = `${env.PATH}:/opt/homebrew/bin:/usr/local/bin`;
  const configured = env.SOPS_AGE_KEY || env.SOPS_AGE_KEY_FILE || env.SOPS_AGE_KEY_CMD || await exists(defaultKeyFile());
  if (isMac && !configured) env.SOPS_AGE_KEY_CMD = KEYCHAIN_CMD;
  const touchId = await touchIdRecipient();
  if (touchId && (env.SOPS_AGE_KEY_CMD ?? KEYCHAIN_CMD) === KEYCHAIN_CMD) {
    // sops loads every key it finds: with both set it would also ask for the password.
    delete env.SOPS_AGE_KEY_CMD;
    if (ciphertext && !ciphertext.includes(touchId)) env.SOPS_AGE_KEY_CMD = KEYCHAIN_CMD;
  }
  return env;
}

// Does not read the key, so it does not trigger the authorization prompt.
const keychainHasKey = () =>
  run("security", ["find-generic-password", "-s", KEYCHAIN_ITEM]).then(() => true, () => false);

const hasTouchIdPlugin = async (env) =>
  run("age-plugin-se", ["--version"], { env: env ?? await toolEnv() }).then(() => true, () => false);

async function checkTools(env) {
  const install = isMac ? "Install them with: brew install sops age" : "Install sops and age.";
  let version;
  try {
    version = (await run("sops", ["--version"], { env })).match(/\d+\.\d+\.\d+/)?.[0];
  } catch {
    return { ok: false, detail: `sops not found. ${install}` };
  }
  if (!version || version.localeCompare(MIN_SOPS, undefined, { numeric: true }) < 0) {
    return { ok: false, detail: `sops ${version ?? "(unknown version)"} is too old: ${MIN_SOPS} or later is required.` };
  }
  try {
    await run("age-keygen", ["--version"], { env });
  } catch {
    return { ok: false, detail: `age not found. ${install}` };
  }
  if (await touchIdRecipient() && !await hasTouchIdPlugin(env)) {
    return { ok: false, detail: "age-plugin-se is missing and Touch ID needs it. Install it with: brew install age-plugin-se" };
  }
  return { ok: true, detail: `sops ${version} and age installed` };
}

async function checkKey(env) {
  if (env.SOPS_AGE_KEY) return { ok: true, detail: "Key in SOPS_AGE_KEY" };
  if (env.SOPS_AGE_KEY_FILE) {
    return await exists(env.SOPS_AGE_KEY_FILE)
      ? { ok: true, detail: "Key in SOPS_AGE_KEY_FILE" }
      : { ok: false, detail: "SOPS_AGE_KEY_FILE points to a file that does not exist." };
  }
  if (env.SOPS_AGE_KEY_CMD && env.SOPS_AGE_KEY_CMD !== KEYCHAIN_CMD) return { ok: true, detail: "Key from SOPS_AGE_KEY_CMD" };
  if (env.SOPS_AGE_KEY_CMD && await keychainHasKey()) return { ok: true, detail: "Key in the Keychain" };
  if (await touchIdRecipient()) return { ok: true, detail: "Key with Touch ID" };
  if (await exists(defaultKeyFile())) return { ok: true, detail: `Key in ${defaultKeyFile()}` };
  return { ok: false, detail: "The age key is missing." };
}

// The terminal needs this (sops exec-env); the editor finds the Keychain key by itself.
async function checkShell(shell) {
  if (process.env.SOPS_AGE_KEY || process.env.SOPS_AGE_KEY_FILE || process.env.SOPS_AGE_KEY_CMD || await exists(defaultKeyFile())) {
    return { ok: true, detail: "The terminal can find the key" };
  }
  const profile = await shellProfile(shell);
  const content = profile ? await fs.readFile(profile.file, "utf8").catch(() => "") : "";
  return /^\s*(export|set\s+-\S+)\s+SOPS_AGE_KEY(_CMD|_FILE)?[=\s]/m.test(content)
    ? { ok: true, detail: `Key configured in ${profile.file}` }
    : {
      ok: false,
      detail: isMac
        ? "Touch ID is not enabled. If your Mac does not have it, set up the terminal to use the password."
        : `The terminal cannot find the key. Save it in ${defaultKeyFile()} or set SOPS_AGE_KEY_CMD.`,
    };
}

// Same order as sops: SOPS_CONFIG, the closest .sops.yaml going up from the file, and last the rules in ~/.config. undefined if there are none.
async function rulesFor(file) {
  if (process.env.SOPS_CONFIG) return process.env.SOPS_CONFIG;
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    const rules = path.join(dir, ".sops.yaml");
    if (await exists(rules)) return rules;
    if (dir === path.dirname(dir)) return await exists(configFile()) ? configFile() : undefined;
  }
}

// toolEnv() plus the rules for `file`, which sops would not find in ~/.config by itself.
async function sopsEnv(file, ciphertext) {
  const [env, rules] = await Promise.all([toolEnv(ciphertext), rulesFor(file)]);
  return rules ? { ...env, SOPS_CONFIG: rules } : env;
}

// Encrypts a dummy value as if it were `file`. Fails if no rule matches; does not need the key.
const probeRules = async (file, rules) => run("sops",
  ["encrypt", "--input-type", "dotenv", "--output-type", "dotenv", "--filename-override", file],
  { env: { ...await toolEnv(), SOPS_CONFIG: rules }, input: "TEST=ok\n" });

async function checkConfig() {
  return await exists(configFile())
    ? { ok: true, detail: `Rules in ${configFile()}` }
    : { ok: false, detail: `${configFile()} is missing` };
}

async function diagnose(shellPath) {
  const env = await toolEnv();
  const [tools, key, shell, config] = await Promise.all([checkTools(env), checkKey(env), checkShell(shellPath), checkConfig()]);
  return { tools, key, shell, config };
}

async function createKey() {
  if (await keychainHasKey()) throw new Error("There is already a key in the Keychain. It will not be replaced: you would lose access to anything encrypted with it.");
  const output = await run("age-keygen", [], { env: await toolEnv() });
  const key = output.match(/^AGE-SECRET-KEY-\S+$/m)?.[0];
  if (!key) throw new Error("age-keygen did not return a key.");
  // Through stdin so the key does not show up in the process list. -T "": macOS asks for authorization on every use.
  await run("security", ["-i"], {
    input: `add-generic-password -a "${os.userInfo().username}" -s ${KEYCHAIN_ITEM} -T "" -w "${key}"\n`,
  }).catch(() => {}); // the execFile error adds nothing; it is verified below
  if (!await keychainHasKey()) throw new Error("Could not save the key to the Keychain.");
  return key;
}

// Returns the modified file, or undefined if the shell is unknown.
async function configureShell(shell) {
  const profile = await shellProfile(shell);
  if (!profile) return;
  if (!(await checkShell(shell)).ok) {
    await fs.mkdir(path.dirname(profile.file), { recursive: true });
    await fs.appendFile(profile.file, `\n${PROFILE_COMMENT}\n${profile.line}\n`);
  }
  return profile.file;
}

// With Touch ID there are two, comma-separated: the backup key and the Touch ID key.
async function publicKey() {
  const touchId = await touchIdRecipient();
  const backup = touchId && (await fs.readFile(defaultKeyFile(), "utf8")).match(/^# backup: (\S+)$/m)?.[1];
  if (backup) return `${backup},${touchId}`;
  const env = await toolEnv();
  let secret = env.SOPS_AGE_KEY;
  try {
    if (!secret && env.SOPS_AGE_KEY_FILE) secret = await fs.readFile(env.SOPS_AGE_KEY_FILE, "utf8");
    if (!secret && env.SOPS_AGE_KEY_CMD) secret = await run("/bin/sh", ["-c", env.SOPS_AGE_KEY_CMD], { env });
    if (!secret) secret = await fs.readFile(defaultKeyFile(), "utf8");
    return (await run("age-keygen", ["-y"], { env, input: secret })).trim().split("\n")[0];
  } catch {
    // The original error may include the key.
    throw new Error("Could not read the age key. If macOS asked for authorization, you need to allow it.");
  }
}

// Returns false if it already existed without this key: it may be shared, so it is not changed automatically.
async function createConfig(recipient) {
  await fs.mkdir(path.dirname(configFile()), { recursive: true });
  try {
    await fs.writeFile(configFile(), `creation_rules:\n  - path_regex: ${PATH_REGEX}\n    age: ${recipient}\n`, { flag: "wx" });
    return true;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const text = await fs.readFile(configFile(), "utf8");
    return recipient.split(",").every((key) => text.includes(key));
  }
}

async function readBackupKey() {
  return run("security", ["find-generic-password", "-s", KEYCHAIN_ITEM, "-w"]).then((text) => text.trim(), () => {
    throw new Error("The Keychain key is required, as it is kept as the backup. Create it or allow its use.");
  });
}

// Adds `recipient` next to `backup` in a rules file, and restores it if `probe` can no longer be encrypted.
async function addRecipient(rules, backup, recipient, probe) {
  const before = await fs.readFile(rules, "utf8");
  if (before.includes(recipient)) return;
  if (!before.includes(backup)) throw new Error(`${rules} does not include your public key. Add it before enabling Touch ID.`);
  await fs.writeFile(rules, before.replaceAll(backup, `${backup},${recipient}`));
  try {
    if (!(await probeRules(probe, rules)).includes(recipient)) throw new Error();
  } catch {
    await fs.writeFile(rules, before);
    throw new Error(`Could not add the Touch ID key to ${rules}. It was left unchanged.`);
  }
}

// Adds a Touch ID key to the rules. The Keychain key stays as a backup. Files encrypted before keep using it.
async function enableTouchId(shell) {
  if (!await exists(configFile())) throw new Error("Create the encryption rules first.");
  if (!await touchIdRecipient()) {
    const env = await toolEnv();
    const backup = (await run("age-keygen", ["-y"], { env, input: await readBackupKey() })).trim();
    const identity = await run("age-plugin-se", ["keygen", "--pq", "--access-control", "any-biometry-or-passcode"], { env }).catch(() => {
      throw new Error("age-plugin-se could not create the key. Post-quantum keys may need a newer macOS: use the password instead.");
    });
    const touchId = identity.match(TOUCH_ID_RECIPIENT)?.[1];
    if (!touchId) throw new Error("age-plugin-se did not return a key.");
    await addRecipient(configFile(), backup, touchId, path.join(os.homedir(), "test.enc.env"));
    await fs.mkdir(path.dirname(defaultKeyFile()), { recursive: true, mode: 0o700 });
    await fs.appendFile(defaultKeyFile(), `\n# backup: ${backup}\n${identity.trim()}\n`, { mode: 0o600 });
  }

  // If left in place, sops would also ask for the password in the terminal.
  const profile = await shellProfile(shell);
  const content = profile && await fs.readFile(profile.file, "utf8").catch(() => "");
  if (content?.includes(profile.line)) {
    const rest = content.replace(`\n${PROFILE_COMMENT}\n${profile.line}\n`, "").split("\n").filter((line) => line !== profile.line);
    await fs.writeFile(profile.file, rest.join("\n"));
  }
}

// SOPS does not interpret quotes or trailing comments: it would treat them as part of the value.
function normalizeDotenv(text) {
  return text.replace(/^\uFEFF/, "").trimEnd().split(/\r?\n/).map((line) => {
    if (line.trim() === "") return "";
    if (line.trimStart().startsWith("#")) return line.trimStart();
    const match = line.match(/^\s*(?:export\s+)?([^=\s]+)\s*=\s*(.*)$/);
    if (!match) return line; // validateDotenv() reports it
    const [, key, raw] = match;
    const quoted = raw.match(/^(["'])(.*?)\1\s*(?:#.*)?$/);
    if (!quoted) {
      if (/^["']/.test(raw)) throw new Error(`"${key}" has an unclosed quote or a multi-line value. Put it on a single line using \\n.`);
      return `${key}=${raw.replace(/\s+#.*$/, "").trimEnd()}`;
    }
    return `${key}=${quoted[1] === '"' ? quoted[2].replaceAll('\\"', '"') : quoted[2]}`;
  });
}

// Inverse of normalizeDotenv: quotes the values that a dotenv reader would otherwise change.
const quoteDotenv = (lines) => lines.map((line) => {
  const at = line.indexOf("=");
  const value = line.slice(at + 1);
  if (line === "" || line.startsWith("#") || /^[^\s#'"`$\\]*$/.test(value)) return line;
  // \n only becomes a line break inside double quotes.
  const isLiteral = !value.includes("'") && !value.includes("\\n");
  return `${line.slice(0, at)}=${isLiteral ? `'${value}'` : `"${value.replaceAll('"', '\\"')}"`}`;
});

module.exports = {
  KEYCHAIN_CMD, PATH_REGEX, configFile, configureShell, createConfig, createKey, diagnose, enableTouchId, exists,
  hasTouchIdPlugin, normalizeDotenv, publicKey, quoteDotenv, sopsEnv, touchIdRecipient,
};
