# SOPS Dotenv Editor

VS Code extension for working with `.env`, YAML and JSON files encrypted with [SOPS](https://getsops.io) and [age](https://age-encryption.org), without storing secrets in plaintext.

- **Edit:** open a `*.enc.env`, `*.enc.yaml`, `*.enc.yml` or `*.enc.json` file, edit it with its values hidden, and `Cmd+S` or `Ctrl+S` saves it encrypted.
- **Run and debug:** when you press F5, the variables in the `.env` are decrypted in memory and passed to the process. Works with Python and JavaScript/TypeScript.
- **Share:** create a copy encrypted for someone else, without sharing private keys.
- **Touch ID (macOS):** decrypt with your fingerprint. The Keychain key stays as a backup.
- **Setup:** a guide walks you through it and warns you if something is missing. On macOS, it also installs and configures everything.

## Requirements

- VS Code 1.95 or later
- `sops` 3.12 or later and `age`

| | macOS | Linux |
|---|---|---|
| Edit, encrypt, decrypt, share, run and debug | Yes | Yes |
| Install `sops` and `age` | From the guide, with [Homebrew](https://brew.sh) | By hand |
| Create and store the key | From the guide, in the Keychain | By hand, in a file or your secrets manager |
| Touch ID | Yes, with [`age-plugin-se`](https://github.com/remko/age-plugin-se) (Homebrew requires macOS 26 or later) | No |

Windows is not supported.

## Install

1. Install it from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=SirPaulO.sops-dotenv-editor). You can also download the `.vsix` for your system from the [latest release](https://github.com/SirPaulO/sops-env-editor/releases/latest) (`darwin` is macOS; `arm64` includes Apple silicon) and select it in **Extensions** → **…** menu → **Install from VSIX**.
2. In the Command Palette (`Cmd+Shift+P` or `Ctrl+Shift+P`), run **SOPS Env: Open Setup Guide**.
3. Follow the steps. Each one is ticked when it is done.

On Linux, install `sops` and `age` and create your key with the commands shown in the guide. The extension finds the key in `~/.config/sops/age/keys.txt` or through `SOPS_AGE_KEY_CMD`.

When macOS asks for your password to use the Keychain key, choose **Allow**. With **Always Allow**, other programs could read it without you noticing.

## Touch ID (macOS)

**SOPS Env: Enable Touch ID** creates a post-quantum key in the Secure Enclave, your Mac's security chip, and adds it to your encryption rules. macOS asks for your password one last time to do this. From then on your fingerprint is used, in the terminal too, without `SOPS_AGE_KEY_CMD`: if it was in your shell, it is removed.

- **Backup:** the Touch ID key cannot be copied or moved to another Mac. The Keychain key still opens every file, so keep a copy of it.
- **Files you already had:** they keep asking for the password. Right-click them in the Explorer → **Use Touch ID for a File**. New files use your fingerprint from the start, unless they have their own `.sops.yaml` without your Touch ID key.
- **Shared files:** anyone who encrypts something for your Touch ID key needs a recent version of `age`, such as the one in Homebrew. They do not need `age-plugin-se`.
- **Without Touch ID:** run **SOPS Env: Set Up the Terminal Without Touch ID** and the password is used.

## Usage

### Encrypt a file

Run **SOPS Env: Encrypt a File** and choose a `.env`, YAML or JSON file. Save the result wherever you want, as `NAME.enc.env` (or `.enc.yaml`, `.enc.yml`, `.enc.json`). By default, it goes next to the original.

The rules in `~/.config/sops/config.yaml` are used, unless there is a `.sops.yaml` in the folder of the file or in one above it.

In `.env` files, quotes and trailing comments are removed, because SOPS would treat them as part of the value. References such as `${OTHER}` are not resolved: write the final value.

### Decrypt a file

Right-click it in the Explorer → **Decrypt a File**, or run **SOPS Env: Decrypt a File**. It asks for confirmation and saves a **plaintext** copy where you choose, readable only by your user. The encrypted file does not change.

You do not need this to edit, run or debug. If you use it, do not commit the copy, and delete it when you are done. In `.env` files, values with spaces or special characters are saved in quotes.

### Edit

Open the encrypted file in VS Code.

- **`.env`:** a table with one row per variable. If you paste a multi-line value, its line breaks are saved as `\n`.
- **YAML and JSON:** the full text, masked until you click **Show**. `Tab` inserts two spaces and `Shift+Tab` leaves the field.

### What SOPS changes in YAML and JSON

SOPS rewrites the file, so it may look different when you open it again:

- It changes indentation and quotes, and moves trailing comments to the line above.
- It replaces YAML anchors (`&x` and `*x`) with copies of the content.
- It writes unquoted values in their simplest form: `1.10` becomes `1.1` and `2024-01-02` becomes `2024-01-02T00:00:00Z`. Quote them if they must stay as text.

The extension refuses to save cases that would lose data: numbers SOPS would round, YAML numbers with leading zeros, and custom YAML tags such as `!Ref`. It **does not detect them** inside inline `{ }` or `[ ]` in YAML.

The root must be an object, not a list.

### Run and debug

Only works with `*.enc.env`, in any folder.

**Add it to a project:** right-click its folder in the Explorer → **Add to launch.json**. It is also in the Command Palette: it uses the open folder if it is a project, or asks you to choose one.

You can copy a configuration you already have or create one for FastAPI, Django, a Python file or a `package.json` script. If the window contains several projects, it asks where you will use it from, because VS Code only reads the `launch.json` of the open folder.

**Copy it by hand:** run **SOPS Env: Show Configuration**. It opens a tab with the terminal command and examples for Python and Node.

Then select it in **Run and Debug** and press F5.

`launch.json` stores the file path, never the values:

```json
"env": { "SOPS_ENV_FILE": "${userHome}/PATH/NAME.enc.env" }
```

### From a terminal

```bash
sops exec-env ~/PATH/NAME.enc.env 'COMMAND'
```

Decrypting does not need the rules. To encrypt or run `updatekeys` by hand on a file without its own `.sops.yaml`, tell sops where they are:

```bash
SOPS_CONFIG=~/.config/sops/config.yaml sops updatekeys FILE
```

Do not export that variable in your shell: it would override the rules of your repositories.

### Share a file

Everyone uses their own key, so no private key is ever shared.

1. The other person runs **SOPS Env: Copy My Public Key** and sends you the result.
2. Right-click the encrypted file → **Share a File**, and paste it.
3. Send them the copy it creates. It is encrypted for them and for everyone who could already open the original, which does not change.

Whoever edits the copy, it stays readable for everyone: saving keeps the people a file is encrypted for.

If you share often, create a folder with its own `.sops.yaml` that lists everyone's keys in `age`, separated by commas. New files saved there are encrypted for all of them. After changing the list, run `sops updatekeys FILE` on the existing ones. Do not add other people to `~/.config/sops/config.yaml`: they would be able to open everything you encrypt from then on.

Removing someone does not undo what they may have already seen: you also need to rotate the credentials.

## What it changes on your computer

Each change happens when you click the corresponding button, except for VS Code's internal data. The changes to Homebrew, the Keychain, the shell, the clipboard and Touch ID only happen on macOS.

| What | Where | When |
|---|---|---|
| Installs or updates `sops`, `age` and `age-plugin-se` | Homebrew | Install sops and age, Enable Touch ID |
| Stores your private key | Keychain, `sops-age` item | Create Key |
| Copies your private key, only if you ask, and clears it after 60 seconds if VS Code is still open | Clipboard | Create Key |
| Stores the reference to the Touch ID key. It only works on this Mac | `~/Library/Application Support/sops/age/keys.txt` | Enable Touch ID |
| Adds the Touch ID key to the encryption rules | `~/.config/sops/config.yaml` | Enable Touch ID |
| Adds the Touch ID key to one file | The file you chose | Use Touch ID for a File |
| Creates an encrypted copy for someone else | The folder you choose | Share a File |
| Removes `SOPS_AGE_KEY_CMD`, if it is the one the extension added | Your shell's startup file | Enable Touch ID |
| Adds `SOPS_AGE_KEY_CMD`: the command that asks for the key, not the key | `~/.zshrc`, `~/.bash_profile` (or `~/.bash_login` or `~/.profile`, if they exist) or `~/.config/fish/config.fish`, depending on your shell | Only without Touch ID |
| Creates the encryption rules | `~/.config/sops/config.yaml` | Create Rules |
| Creates the encrypted file | The folder you choose | Encrypt a File |
| Creates a **plaintext** copy, if you confirm | The folder you choose | Decrypt a File |
| Deletes the plaintext original, if you confirm. It does not go to the Trash | The file you chose | Encrypt a File |
| Adds a configuration | `.vscode/launch.json` in the project or the open folder | Add to launch.json |
| Stores **encrypted** backups of unsaved changes | VS Code data | While editing |

It never replaces existing keys or encrypted files with new ones. The extension makes no network connections of its own: only Homebrew does, when installing.

### Undo everything

**Before deleting the key**, make sure you have a copy or no longer need the files: they cannot be decrypted without it.

On macOS:

```bash
security delete-generic-password -s sops-age          # key
rm ~/Library/Application\ Support/sops/age/keys.txt   # Touch ID reference, if you had no other keys there
brew uninstall sops age age-plugin-se                 # programs
```

Then delete the `SOPS_AGE_KEY_CMD` line from your shell's startup file, `~/.config/sops/config.yaml`, your encrypted files, the `launch.json` configurations and the extension.

On Linux, delete the key and uninstall the programs the same way you added them.

## Restore the key on another Mac

Paste it when prompted (twice):

```bash
security add-generic-password -a "$USER" -s sops-age -T "" -w
```

If you migrated your files from the previous Mac, delete `~/Library/Application Support/sops/age/keys.txt`: that Touch ID key does not work on the new one. Then enable Touch ID again and remove the old key (`age1tagpq1...`) from `~/.config/sops/config.yaml`.

## Security

- Plaintext travels between the extension and `sops` in memory, never through temporary files. It is only written to disk if you run **Decrypt a File**.
- When debugging, output goes to the **Debug Console**. In the terminal, VS Code would write the secrets on the command line.
- If decryption fails, debugging does not start.
- If the file changed on disk since you opened it, it is not overwritten.

**Limits:**

- It does not protect against the clipboard, reads of the process memory or a malicious extension.
- Other extensions can see the variables of a debug session.
- Encrypted variables take precedence over the local `.env`, but missing ones may come from it. Rename it if you are pointing at production.
- If you edited the original in VS Code, a copy may remain in Local History. Delete it with **Local History: Delete All**.
- A frontend build may write values to its output, for example `NEXT_PUBLIC_*` in `.next`.
- SOPS leaves keys ending in `_unencrypted` in plaintext, as well as the names of all keys.

## Troubleshooting

| Problem | Solution |
|---|---|
| It still asks for the password after enabling Touch ID | Restart VS Code and open new terminals. If it is a single file, run **Use Touch ID for a File** |
| Something does not work and you do not know what | Run **SOPS Env: Check Setup** |
| The file opens as encrypted text | Close it and open it again: VS Code opened it before loading the extension |
| The configuration does not show up in **Run and Debug** | VS Code only reads the `launch.json` of the open folder. When adding it, choose **Use it from this window** |
| Python does not use the right environment | Add `"python"` to the configuration with the interpreter path |
| You want to use other file names | Add the pattern to `workbench.editorAssociations` with the value `sopsEnv.editor`, and a rule in `~/.config/sops/config.yaml` |

## Development

```bash
npm run package      # builds a .vsix for each platform
npm test             # unit tests; require sops and age
npm run test:vscode  # end-to-end runs in VS Code, with a fake HOME and Keychain
```

No runtime dependencies.

## License

[MIT](LICENSE)
