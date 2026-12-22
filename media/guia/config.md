# Quién puede desencriptar

`.sops.yaml` lista las claves públicas que pueden abrir los archivos `*.enc.env` de su carpeta.

## Para compartir un archivo

1. La otra persona copia su **clave pública** y te la pasa.
2. La agregás en `age`, separada por coma.
3. En una terminal, desde esa carpeta: `sops updatekeys archivo.enc.env`

Sacar a alguien de la lista no le quita lo que ya pudo ver: además hay que rotar las credenciales.
