# Run and debug

- **Add to launch.json:** uses the open folder or asks for the project's. You can also right-click the folder in the Explorer. It copies a configuration you already have or creates one for FastAPI, Django, a Python file or a `package.json` script.
- **Show Configuration:** opens a tab with the terminal command and examples to copy wherever you want.

When you press F5, the variables are decrypted (on macOS, with your fingerprint or password) and passed to the process in memory. Only the file path is stored in `launch.json`:

```
"env": { "SOPS_ENV_FILE": "${userHome}/PATH/NAME.enc.env" }
```

Output goes to the **Debug Console**, not the terminal: VS Code would write the secrets on the command line.

## From a terminal

```
sops exec-env ~/PATH/NAME.enc.env 'COMMAND'
```

## Be careful with production

- If the project has a local `.env`, the app may take from it any variables missing in the encrypted file. Rename it in the meantime.
- Use read-only credentials whenever you can.
- A frontend build may leave values in its output (for example, `NEXT_PUBLIC_*` in `.next`).
