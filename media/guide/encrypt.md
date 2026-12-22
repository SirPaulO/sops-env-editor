# Encrypt a file

- Save it wherever you want. By default, next to the original.
- In `.env` files, quotes and trailing comments are removed, because sops would treat them as part of the value.
- References such as `${OTHER}` are not resolved: write the final value.
- In YAML and JSON, SOPS may change the formatting. Known cases that would lose data are not saved.
- Before offering to delete the original, it checks that the encrypted file can be read.

If you edited the original in VS Code, a copy may remain in **Local History**. To delete it, run *Local History: Delete All* from the Command Palette.
