# Touch ID

Creates another post-quantum key in the **Secure Enclave**, your Mac's security chip. It cannot leave the chip, and macOS uses it with your fingerprint. If your fingerprint is not available, you can type your password.

- It uses `age-plugin-se`. If it is missing, it is installed with Homebrew: when that finishes, click **Use Touch ID** again.
- The key is added to your encryption rules. macOS asks for your password one last time to do this.
- Files you encrypted before keep asking for the password. To change that, right-click them in the Explorer → **Use Touch ID for a File**.
- If your shell had `SOPS_AGE_KEY_CMD`, it is removed: it is no longer needed.
- The Keychain key stays as a **backup**: it is the one that works if your Mac breaks or you replace it.

Anyone who encrypts files for you will need a recent version of `age`, such as the one in Homebrew.

## Without Touch ID

**Use Password** adds `SOPS_AGE_KEY_CMD` to your shell's startup file (zsh, bash or fish). It holds the command that asks the Keychain for the key, not the key itself.
