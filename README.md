# dsh-remote-ssh-connect

Connect DeepSeek Harness (DSH) to remote Linux hosts over SSH. Manage connections from the sidebar, provision matching DSH runtimes automatically on remote machines, sync plugins in both directions, and work with remote workspaces and sessions directly from your local DSH interface.

Version 1.4.5 targets DSH `^0.3.0-rc.2`. For DSH 0.2.x, use plugin version 1.3.0. The remote bootstrap manages its own Node.js runtime under `~/.dsh-remote-ssh-connect/node`: if a copy is already installed there and satisfies DSH's Node.js requirement (`^24.22.3 || >=26.13.1`), it is reused without upgrading on every LTS point release; otherwise the bootstrap installs the latest Node.js LTS release (falling back to a verified copy of 26.15.1).

## Features

- **SSH Host Discovery**: Reads concrete host entries from `~/.ssh/config` (including `Include` directives).
- **Automatic Remote Provisioning**: Installs a matching DSH version and compatible Node.js runtime under `~/.dsh-remote-ssh-connect` on the remote Linux host when needed, retaining up to three versions.
- **Remote Workspaces & Sessions**: Syncs remote workspaces into your local sidebar so you can create or open workspaces, run remote sessions with the remote host's configured models, and reorder local and remote workspaces freely.
- **Two-Way Plugin Sync**: Pushes local plugins (npm, GitHub, or local sources) to connected remote hosts and pulls remote plugins into your local profile.
- **Port Forwarding & Profiles**: Forwards a local port to the remote DSH service and launches the configured remote profile (default `web`).

## Usage

1. Add your remote Linux hosts to `~/.ssh/config`.
2. Open **SSH connect** from the left sidebar in DSH.
3. Optional: click **Settings** on a host card to change the remote port (`3080`), local port (`0` for automatic assignment), or remote profile (`web`).
4. Click **Connect** and complete authentication if prompted.
5. Once connected:
   - Sync plugins from **Local plugin** or click entries under **Plugin differences**.
   - Sync existing remote workspaces or click **Add workspace** to select a remote directory and add it to **Workspaces**.
   - Click the local URL to open the remote DSH web interface in a browser.

## License

[MIT](./LICENSE)
