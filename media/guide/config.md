# Who can decrypt

`~/.config/sops/config.yaml` lists the public keys that can open the files you encrypt, in any folder. If a file has a `.sops.yaml` in its folder or in one above it, such as the one in a repository, that one is used instead.

## Sharing a file

1. The other person runs **SOPS Env: Copy My Public Key** and sends you the result.
2. Run **SOPS Env: Share a File** and paste it. It creates a copy encrypted for both of you.

Do not add other people to these rules: they would be able to open everything you encrypt from then on.

Removing someone does not undo what they may have already seen: you also need to rotate the credentials.
