# sops y age

- **age** encripta con un par de claves: la pública encripta y la privada desencripta.
- **sops** encripta los valores del `.env` y deja visibles los nombres de las variables.

Hace falta sops 3.12 o superior. En macOS se instalan con Homebrew:

```
brew install sops age
```

Si no tenés Homebrew, instalalo desde [brew.sh](https://brew.sh).
