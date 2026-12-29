# Paseo plugins

Before changing a contribution, the client/server split, an RPC, the manifest, or install/reload, check what the installed Paseo supports: get its version with `paseo --version` and read that tag in a checkout of getpaseo/paseo (`git fetch --tags`, then `git show v<version>:<path>`). https://paseo.sh/docs/plugins documents the latest release. If source or docs disagree with the installed implementation, target the installed behavior and say so.

[CONTRIBUTING.md](CONTRIBUTING.md) covers trying a change (`npm run dev`), pointing Paseo back afterwards, versioning, releasing, and the security review each PR carries ([THREAT-MODEL.md](THREAT-MODEL.md)).
