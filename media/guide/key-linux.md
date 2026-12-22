# Your key

Everyone has their own. **Never share the private key.** If you lose it, you will not be able to decrypt your files: keep a copy in your password manager.

## In a file

The simplest option. sops finds it without any other setup, but the key is stored in plaintext, readable only by your user:

```
mkdir -p -m 700 ~/.config/sops/age
age-keygen -o ~/.config/sops/age/keys.txt
```

Do not run it if that file already exists: it may hold a key you are using.

## In a secrets manager

Set `SOPS_AGE_KEY_CMD` in your shell's startup file to a command that prints the private key. For example, with `secret-tool` (GNOME Keyring or KWallet):

```
age-keygen | grep AGE-SECRET-KEY | tr -d '\n' | secret-tool store --label="sops age key" service sops-age
export SOPS_AGE_KEY_CMD="secret-tool lookup service sops-age"
```

The `export` line goes in `~/.bashrc`, `~/.zshrc` or the equivalent. Then restart VS Code.
