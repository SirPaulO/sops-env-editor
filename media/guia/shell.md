# La terminal

Se define `SOPS_AGE_KEY_CMD` en el archivo de inicio del shell que usa la terminal de VS Code:

- **zsh:** `~/.zshrc`
- **bash:** `~/.bash_profile` (o `~/.bash_login` o `~/.profile`, si ya existen)
- **fish:** `~/.config/fish/config.fish`

Con otro shell, la extensión copia el comando para que lo agregues a mano.

La variable contiene el comando para pedir la clave, no la clave. Después abrí una terminal nueva.
