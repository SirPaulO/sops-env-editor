# sops and age

- **age** encrypts with a key pair: the public key encrypts and the private key decrypts.
- **sops** encrypts the values in the file and leaves the names visible.
- **age-plugin-se** adds Touch ID support.

sops 3.12 or later is required. On macOS they are installed with Homebrew:

```
brew install sops age age-plugin-se
```

If you do not have Homebrew, get it from [brew.sh](https://brew.sh).
