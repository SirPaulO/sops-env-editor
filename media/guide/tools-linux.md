# sops and age

- **age** encrypts with a key pair: the public key encrypts and the private key decrypts.
- **sops** encrypts the values in the file and leaves the names visible.

How to install them depends on your distribution, and packaged versions may be old. **sops 3.12 or later** is required. If yours is older, use the binaries from the release pages and put them in a folder in your `PATH`, such as `/usr/local/bin`.

Check them from a terminal:

```
sops --version
age-keygen --version
```

If VS Code still does not find them, restart it.
