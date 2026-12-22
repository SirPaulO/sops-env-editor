// Walks through the guide like someone who just installed the extension, with a fake HOME and Keychain.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { COMMAND, filesWith, finish, sleep, until, withVSCode } = require("./driver");

const isMac = process.platform === "darwin";
const { home, env, hasTouchId } = require("./fake-home")();
const keyFile = isMac ? path.join(home, "fake-keychain") : path.join(home, ".config", "sops", "age", "keys.txt");
const plain = path.join(home, ".env.demo.prod");
fs.writeFileSync(plain, 'HOST="db.example.local" # note\nPASS=GUIDE_CANARY\n');
const plainYaml = path.join(home, "service.yaml");
fs.writeFileSync(plainYaml, "db:\n  pass: GUIDE_CANARY\n");

async function scenario({ page, webview, screenshot }) {
  const ROOT = ".monaco-workbench";
  // Clicks the visible element with matching text.
  const click = (selector, text) => until(() => page.evaluate(`(() => {
    const element = [...document.querySelectorAll(${JSON.stringify(selector)})]
      .find((e) => e.offsetParent && e.textContent.trim() === ${JSON.stringify(text)});
    element?.click();
    return Boolean(element);
  })()`, ROOT), `click on "${text}"`);
  const sees = (text) => until(() => page.evaluate(
    `document.body.innerText.replaceAll("\\u00a0", " ").includes(${JSON.stringify(text)})`, ROOT), `see "${text}"`);
  const BUTTON = ".monaco-button, .monaco-text-button";
  const step = async (title, button) => {
    const open = await page.evaluate(`[...document.querySelectorAll("${BUTTON}")].some((e) => e.offsetParent && e.textContent.trim() === ${JSON.stringify(button)})`, ROOT);
    if (!open) await click(".step-title", title);
    await click(BUTTON, button);
  };
  const enter = () => page.press("Enter");
  const focusInput = () => page.evaluate(
    `(() => { const i = document.querySelector(".quick-input-widget input[type=text]"); i.focus(); i.select(); return true; })()`, ROOT);

  // Safety: do not continue unless the fake Keychain is in use.
  if (isMac) await until(() => fs.existsSync(path.join(home, "security.log")), "use of the fake Keychain");

  await sees("SOPS Env: The age key is missing.");
  await click(BUTTON, "Set Up");
  await sees("Install sops and age");
  await screenshot("guide");

  if (!isMac) {
    // On Linux the user creates the key, with the command shown in the guide.
    await click(".step-title", "Create Your Key");
    await screenshot("guide-linux");
    fs.mkdirSync(path.dirname(keyFile), { recursive: true });
    execFileSync("age-keygen", ["-o", keyFile], { stdio: "ignore" });
  } else {
    await step("Create Your Backup Key", "Create Key");
    await sees("Save a copy in your password manager.");
    await sleep(300);
    await screenshot("key");
    await click(BUTTON, "Cancel"); // not copied: it would use the real clipboard
  }
  await step("Choose Who Can Decrypt", "Create Rules");
  await until(() => fs.existsSync(path.join(home, ".config", "sops", "config.yaml")), "rules");
  if (!isMac) {
    // There is no terminal step: sops finds the key by itself.
  } else if (hasTouchId) {
    await step("Enable Touch ID", "Use Touch ID");
    await sees("Touch ID enabled.");
    await screenshot("touch-id");
    assert.ok(!fs.existsSync(path.join(home, ".zshrc")));
  } else {
    console.log("WARNING: no age-plugin-se, testing with the password");
    await step("Enable Touch ID", "Use Password");
    await until(() => fs.existsSync(path.join(home, ".zshrc")), ".zshrc");
  }
  await step("Check Everything", "Check");
  await sees("Encryption and decryption work");
  await screenshot("checked");
  await click(BUTTON, "OK");
  const done = `new Set([...document.querySelectorAll("[data-done-step-id].complete")].map((e) => e.dataset.doneStepId)).size`;
  await until(async () => await page.evaluate(done, ROOT) === (isMac ? 5 : 4), "steps ticked");

  await step("Encrypt Your First File", "Choose File");
  await sees("Choose the plaintext file (.env, YAML or JSON)");
  await focusInput();
  await page.type(plain);
  await sleep(1000);
  await screenshot("dialog");
  await enter();
  await sees("Save the encrypted file");
  await sleep(500);
  await focusInput();
  await enter();
  await sees("Encrypted and verified: demo.prod.enc.env");
  assert.ok(fs.existsSync(path.join(home, "demo.prod.enc.env")));
  await screenshot("encrypted");
  assert.ok(fs.existsSync(plain));
  await click(BUTTON, "Delete Original");
  await until(() => !fs.existsSync(plain), "original deleted");

  const view = await webview();
  const values = await until(() => view.evaluate(`JSON.stringify([...document.querySelectorAll("#rows input")].map((i) => i.value))`), "editor");
  assert.deepEqual(JSON.parse(values), ["HOST", "db.example.local", "PASS", "GUIDE_CANARY"]);

  await page.press("p", COMMAND);
  await sleep(500);
  await focusInput();
  await page.type(">SOPS Env: Encrypt a File");
  await sleep(1000);
  await enter();
  await sees("Choose the plaintext file");
  await focusInput();
  await page.type(plainYaml);
  await sleep(1000);
  await enter();
  await sees("Save the encrypted file");
  await sleep(500);
  // Another folder, and without the suffix: it is added.
  await focusInput();
  await page.type(path.join(home, "service"));
  await sleep(1000);
  await enter();
  await sees("Encrypted: service.enc.yaml");
  await sees("SOPS may change the YAML formatting.");
  await screenshot("encrypted-yaml");
  await click(BUTTON, "Delete Original");
  await until(() => !fs.existsSync(plainYaml), "original YAML deleted");
  assert.match(fs.readFileSync(path.join(home, "service.enc.yaml"), "utf8"), /pass: ENC\[/);

  const theirs = execFileSync("age-keygen", ["-y"], { input: execFileSync("age-keygen", { stdio: ["ignore", "pipe", "ignore"] }) }).toString().trim();
  await page.press("p", COMMAND);
  await sleep(500);
  await focusInput();
  await page.type(">SOPS Env: Share a File");
  await sleep(1000);
  await enter();
  await sees("Choose the encrypted file to share");
  await focusInput();
  await page.type(path.join(home, "service.enc.yaml"));
  await sleep(1000);
  await enter();
  await sees("Public key of the person you are sharing with");
  await focusInput();
  await page.type("AGE-SECRET-KEY-1ABC");
  await sees("This is a private key.");
  await focusInput();
  await page.type(theirs);
  await sleep(500);
  await screenshot("share");
  await enter();
  await sees("Save the shared copy");
  await sleep(500);
  await focusInput();
  await enter();
  await sees("Encrypted for both of you:");
  assert.ok(fs.readFileSync(path.join(home, "service.shared.enc.yaml"), "utf8").includes(theirs));

  // The only path that writes plaintext, and only after confirming.
  const decrypted = path.join(home, "service.yaml");
  await page.press("p", COMMAND);
  await sleep(500);
  await focusInput();
  await page.type(">SOPS Env: Decrypt a File");
  await sleep(1000);
  await enter();
  await sees("Choose the encrypted file");
  await focusInput();
  await page.type(path.join(home, "service.enc.yaml"));
  await sleep(1000);
  await enter();
  await sees("Save the secrets in plaintext?");
  await sleep(300);
  await screenshot("decrypt");
  await click(BUTTON, "Decrypt");
  await sees("Save the decrypted file");
  assert.ok(!fs.existsSync(decrypted));
  await sleep(500);
  await focusInput();
  await enter();
  await sees("Saved in plaintext:");
  assert.equal(fs.readFileSync(decrypted, "utf8"), "db:\n    pass: GUIDE_CANARY\n");
  assert.equal(fs.statSync(decrypted).mode & 0o777, 0o600);
  fs.rmSync(decrypted); // any other copy makes the final check fail

  if (hasTouchId) {
    await page.press("p", COMMAND);
    await sleep(500);
    await focusInput();
    await page.type(">SOPS Env: Use Touch ID for a File");
    await sleep(1000);
    await enter();
    await sees("Choose the encrypted file");
    await focusInput();
    await page.type(path.join(home, "service.enc.yaml"));
    await sleep(1000);
    await enter();
    await sees("service.enc.yaml now opens with Touch ID.");
  }
}

finish(withVSCode(home, env, scenario).then(() => {
  assert.deepEqual(filesWith(home, "GUIDE_CANARY"), []);
  const key = fs.readFileSync(keyFile, "utf8").match(/AGE-SECRET-KEY-\S+/)[0];
  assert.deepEqual(filesWith(home, key), [keyFile]);
  console.log("OK: guide completed, no secrets or key on disk");
}), home);
