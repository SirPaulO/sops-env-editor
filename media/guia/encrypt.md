# Encriptar un .env

- El resultado queda en `~/.secrets`, fuera de los repos.
- Se quitan las comillas y los comentarios al final de cada línea, porque sops los tomaría como parte del valor.
- Las referencias como `${OTRA}` no se resuelven: escribí el valor final.
- Antes de ofrecerte borrar el original, comprueba que el archivo encriptado se pueda leer.

Si editaste el original en VS Code, puede quedar una copia en **Local History**. Para borrarla: *Local History: Delete All* en la paleta de comandos.
