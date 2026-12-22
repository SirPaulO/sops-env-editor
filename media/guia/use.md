# Correr y debuggear

- **Agregar a launch.json:** usa la carpeta abierta o te pide la del proyecto. También podés hacer clic derecho sobre la carpeta en el explorador. Copia una configuración que ya tengas o crea una para FastAPI, Django, un archivo de Python o un script de `package.json`.
- **Mostrar configuración:** abre una pestaña con el comando de terminal y ejemplos para copiar donde quieras.

Al dar F5, macOS te pide autorización y las variables se pasan al proceso en memoria. En `launch.json` queda solo la ruta del archivo:

```
"env": { "SOPS_ENV_FILE": "${userHome}/.secrets/NOMBRE.enc.env" }
```

La salida va a **Debug Console**, no a la terminal: VS Code escribiría los secretos en la línea de comandos.

## Desde una terminal

```
sops exec-env ~/.secrets/NOMBRE.enc.env 'COMANDO'
```

## Cuidado con producción

- Si el proyecto tiene un `.env` local, la aplicación puede tomar de ahí las variables que falten en el encriptado. Renombralo mientras tanto.
- Usá credenciales de solo lectura siempre que puedas.
- Un build de frontend puede dejar valores escritos en su salida (por ejemplo, `NEXT_PUBLIC_*` en `.next`).
