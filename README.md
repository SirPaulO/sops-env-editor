# SOPS Dotenv Editor

Extensión de VS Code para trabajar con archivos `.env` encriptados con [SOPS](https://getsops.io) y [age](https://age-encryption.org), sin guardar los secretos en texto plano.

- **Editar:** abrís un `*.enc.env`, lo editás en una tabla con los valores ocultos y `Cmd+S` lo guarda encriptado.
- **Correr y debuggear:** al dar F5, las variables se desencriptan en memoria y se pasan al proceso. Funciona con Python y JavaScript/TypeScript.
- **Configurar:** una guía instala y prepara todo lo necesario, y avisa si falta algo.

## Requisitos

- macOS con [Homebrew](https://brew.sh)
- VS Code 1.95 o superior
- `sops` 3.12 o superior y `age` (la guía los instala)

En Linux y Windows no está probada. El editor debería funcionar si `sops` ya encuentra tu clave (`SOPS_AGE_KEY_CMD`, `SOPS_AGE_KEY_FILE` o `keys.txt`), pero la clave y la terminal se configuran a mano.

## Instalar

1. Instalala desde el [Marketplace de VS Code](https://marketplace.visualstudio.com/items?itemName=SirPaulO.sops-dotenv-editor). También podés descargar el `.vsix` de la [última versión](https://github.com/SirPaulO/sops-env-editor/releases/latest) y elegirlo en **Extensiones** → menú **…** → **Install from VSIX**.
2. En la paleta de comandos (`Cmd+Shift+P`), ejecutá **SOPS Env: Abrir guía de configuración**.
3. Seguí los pasos. Cada uno se marca cuando queda listo.

Cuando macOS pida autorización para usar tu clave, elegí **Permitir**. Con **Permitir siempre**, otros programas podrían leerla sin avisarte.

## Uso

### Encriptar un `.env`

Ejecutá **SOPS Env: Encriptar un .env** y elegí el archivo. El resultado queda en `~/.secrets/NOMBRE.enc.env`.

Se quitan las comillas y los comentarios al final de cada línea, porque SOPS los tomaría como parte del valor. Las referencias como `${OTRA}` no se resuelven: escribí el valor final.

### Editar

Abrí el archivo `*.enc.env` desde VS Code. Si pegás un valor de varias líneas, los saltos se guardan como `\n`.

### Correr y debuggear

**Agregarla a un proyecto:** hacé clic derecho sobre su carpeta en el explorador → **Agregar a launch.json**. También está en la paleta de comandos: usa la carpeta abierta si es un proyecto o te pide que elijas una.

Podés copiar una configuración que ya tengas o crear una para FastAPI, Django, un archivo de Python o un script de `package.json`. Si la ventana tiene varios proyectos adentro, te pregunta desde dónde la vas a usar, porque VS Code solo lee el `launch.json` de la carpeta abierta.

**Copiarla a mano:** ejecutá **SOPS Env: Mostrar configuración**. Abre una pestaña con el comando de terminal y ejemplos para Python y Node.

Después elegila en **Run and Debug** y dale F5.

En `launch.json` queda la ruta del archivo, nunca los valores:

```json
"env": { "SOPS_ENV_FILE": "${userHome}/.secrets/NOMBRE.enc.env" }
```

### Desde una terminal

```bash
sops exec-env ~/.secrets/NOMBRE.enc.env 'COMANDO'
```

### Compartir un archivo

Cada persona usa su propia clave.

1. La otra persona ejecuta **SOPS Env: Copiar mi clave pública** y te la pasa.
2. La agregás en `age`, dentro de `~/.secrets/.sops.yaml`, separada por coma.
3. Desde esa carpeta, ejecutás `sops updatekeys NOMBRE.enc.env` y le pasás el archivo.

Sacar a alguien de la lista no le quita lo que ya pudo ver: además hay que rotar las credenciales.

## Qué modifica en tu Mac

Cada cambio se hace cuando apretás el botón correspondiente, salvo los datos internos de VS Code.

| Qué | Dónde | Cuándo |
|---|---|---|
| Instala o actualiza `sops` y `age` | Homebrew | Instalar sops y age |
| Guarda tu clave privada | Keychain, elemento `sops-age` | Crear clave |
| Copia tu clave privada, solo si lo pedís, y la borra a los 60 segundos si VS Code sigue abierto | Portapapeles | Crear clave |
| Agrega `SOPS_AGE_KEY_CMD`: el comando para pedir la clave, no la clave | `~/.zshrc`, `~/.bash_profile` (o `~/.bash_login` o `~/.profile`, si ya existen) o `~/.config/fish/config.fish`, según tu shell | Configurar terminal |
| Crea la carpeta y las reglas de encriptación | `~/.secrets/.sops.yaml` | Crear reglas |
| Crea los archivos encriptados | `~/.secrets/*.enc.env` | Encriptar un .env |
| Borra el original en texto plano, si lo confirmás. No pasa por la papelera | El archivo que elegiste | Encriptar un .env |
| Agrega una configuración | `.vscode/launch.json` del proyecto o de la carpeta abierta | Agregar a launch.json |
| Guarda backups **encriptados** de los cambios sin guardar | Datos de VS Code | Al editar |

No reemplaza una clave, un `.sops.yaml` ni un archivo encriptado existentes. La extensión no hace conexiones de red propias: solo Homebrew, al instalar.

### Deshacer todo

**Antes de borrar la clave**, asegurate de tener una copia o de no necesitar más los archivos: sin ella no se pueden desencriptar.

```bash
security delete-generic-password -s sops-age   # clave
brew uninstall sops age                        # programas
```

Después borrá la línea `SOPS_AGE_KEY_CMD` del archivo de inicio de tu shell, los archivos `.sops.yaml` y `*.enc.env` de `~/.secrets`, las configuraciones de `launch.json` y la extensión.

## Restaurar la clave en otra Mac

Pegala cuando la pida (dos veces):

```bash
security add-generic-password -a "$USER" -s sops-age -T "" -w
```

## Seguridad

- El texto plano viaja entre la extensión y `sops` por memoria, nunca por archivos temporales.
- Al debuggear, la salida va a **Debug Console**. En la terminal, VS Code escribiría los secretos en la línea de comandos.
- Si no puede desencriptar, el debug no arranca.
- Si el archivo cambió en disco desde que lo abriste, no lo pisa.

**Límites:**

- No protege contra el portapapeles, la lectura de memoria del proceso ni una extensión maliciosa.
- Las demás extensiones pueden ver las variables de una sesión de debug.
- Las variables encriptadas le ganan al `.env` local, pero las que falten pueden salir de ese `.env`. Renombralo si apuntás a producción.
- Si editaste el original en VS Code, puede quedar una copia en Local History. Se borra con **Local History: Delete All**.
- Un build de frontend puede escribir valores en su salida, por ejemplo `NEXT_PUBLIC_*` en `.next`.
- SOPS deja en texto plano las claves terminadas en `_unencrypted`.

## Problemas comunes

| Problema | Solución |
|---|---|
| Algo no funciona y no sabés qué | Ejecutá **SOPS Env: Verificar configuración** |
| Al abrir el archivo se ve el texto encriptado | Cerralo y volvé a abrirlo: VS Code lo abrió antes de cargar la extensión |
| La configuración no aparece en **Run and Debug** | VS Code solo lee el `launch.json` de la carpeta abierta. Al agregarla, elegí **Usarla desde esta ventana** |
| Python no usa el entorno correcto | Agregá `"python"` a la configuración con la ruta del intérprete |
| Querés usar otros nombres de archivo | Agregá el patrón a `workbench.editorAssociations` con el valor `sopsEnv.editor` y una regla en `.sops.yaml` |

## Desarrollo

```bash
npm run package      # genera el .vsix
npm test             # tests unitarios; requieren sops y age
npm run test:vscode  # macOS: recorridos en VS Code, con HOME y Keychain falsos
```

No tiene dependencias en runtime.

## Licencia

[MIT](LICENSE)
