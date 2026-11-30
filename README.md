# solidgo



## Working on it

In a LunarHUE workspace this repo is checked out at `~/repos/solidgo` and runs
in its own pod.

- **Shell in the pod:** `ssh solidgo.<workspace>.repos` from your machine, or
  `ws attach solidgo` in the workspace.
- **Long-running commands** (dev servers, watchers):
  `ws run solidgo --name dev --wait-port <port> -- <command>`, then
  `ws ps`, `ws logs solidgo dev` and `ws stop solidgo dev`.
- **Dev environment:** `flake.nix` defines it. The pod enters its default
  devShell for every command. Add tools to `packages` there and commit
  `flake.lock`.
- **One-off commands from the parent:**
  `ws-route solidgo <dir> -- <command>` runs a command in the pod at
  `/workspace/<dir>` (`.` for the root), with the dev environment loaded.
- **Outside Coder:** `.devcontainer/devcontainer.json` opens the repo in the
  same image the pod uses. Run `docker login ghcr.io` first; the image is
  private.
