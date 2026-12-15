// Generates the remote POSIX shell + Node.js supervisor scripts executed over SSH
// on the remote Linux host.

import { gzipSync } from 'node:zlib'

export const EVENT_PREFIX = 'DSH_RC_EVENT:'
export const DEFAULT_NODE_FALLBACK_VERSION = 'v26.15.0'
/**
 * SHA-256 of the official Node.js Linux tarballs installed by the bootstrap script, copied from
 * https://nodejs.org/dist/<version>/SHASUMS256.txt. The digest travels with the plugin (over SSH),
 * so a tampered mirror download cannot pass verification.
 * Update `DEFAULT_NODE_FALLBACK_VERSION` and its digests here to the latest Node.js LTS release
 * whenever the plugin version is bumped.
 */
export const NODE_TARBALL_SHA256 = Object.freeze({
  'v26.15.0': Object.freeze({
    x64: 'a531f5c08156828506cb0db029ef0ed4c4411482a2961763bcb1408ff2dbc0c0',
    arm64: '7fee839b2ac4e5f1ed4cf56c2e484b317e9ca8e06b7829fa10ba465a98251e67',
  }),
  'v24.22.3': Object.freeze({
    x64: '061ec3e3062115705b56b51fa9cc330ab50d34b6969387d4e4b1a50c6809acc2',
    arm64: '261af2af250dfd7e9f25cf151d1b2713a0adf8f10a9ad116c4947f68627affe8',
  }),
})
export const SHIPPED_PROFILES = new Set(['web', 'acp', 'headless', 'sdk', 'sdk-minimal', 'desktop'])

/**
 * Shell preamble that re-executes the script inside a login + interactive bash environment
 * (`bash -lic`) while preserving the original stdin/stdout/stderr descriptors on fd 3/4/5,
 * so `/etc/profile`, `~/.bash_profile` / `~/.profile`, and `~/.bashrc` (including guards
 * checking `case $- in *i*)` or `$PS1`) execute exactly like a normal interactive SSH login
 * without polluting stdout or consuming stdin.
 */
export const LOGIN_ENV_PREAMBLE = `
if [ "$DSH_RC_ENV_LOADED" != "1" ]; then
  export DSH_RC_ENV_LOADED=1
  if command -v bash >/dev/null 2>&1; then
    exec 3<&0 4>&1 5>&2
    exec bash -lic '
      if [ -f "$HOME/.bashrc" ]; then
        PROFILE_FILE=""
        if [ -f "$HOME/.bash_profile" ]; then PROFILE_FILE="$HOME/.bash_profile"
        elif [ -f "$HOME/.bash_login" ]; then PROFILE_FILE="$HOME/.bash_login"
        elif [ -f "$HOME/.profile" ]; then PROFILE_FILE="$HOME/.profile"
        fi
        if [ -z "$PROFILE_FILE" ] || ! grep -q "bashrc" "$PROFILE_FILE" 2>/dev/null; then
          . "$HOME/.bashrc" >/dev/null 2>&1 || true
        fi
      fi
      exec 0<&3 1>&4 2>&5 3<&- 4<&- 5<&-
      exec bash "$0" "$@"
    ' "$0" "$@" </dev/null >/dev/null 2>&1
  else
    if [ -f /etc/profile ]; then . /etc/profile </dev/null >/dev/null 2>&1 || true; fi
    if [ -f "$HOME/.profile" ]; then . "$HOME/.profile" </dev/null >/dev/null 2>&1 || true; fi
  fi
fi
rm -f "$0" 2>/dev/null || true
`.trim()

/**
 * Build the remote shell command that terminates a process occupying a specific TCP port.
 * Only kills a process owned by the current remote user listening on `port`.
 * @param {number} port
 * @returns {string}
 */
export function buildKillRemotePortScript(port) {
  const safePort = Number(port)
  if (!Number.isInteger(safePort) || safePort < 1 || safePort > 65535) {
    throw new Error(`Invalid remote port: ${String(port)}`)
  }
  const script = `
${LOGIN_ENV_PREAMBLE}
set -e
PORT=${safePort}
PIDS=""
if command -v ss >/dev/null 2>&1; then
  PIDS=$(ss -tlnp "sport = :$PORT" 2>/dev/null | sed -n 's/.*pid=\\([0-9][0-9]*\\).*/\\1/p' | sort -u)
fi
if [ -z "$PIDS" ] && command -v lsof >/dev/null 2>&1; then
  PIDS=$(lsof -t -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null | sort -u)
fi
if [ -z "$PIDS" ] && command -v fuser >/dev/null 2>&1; then
  PIDS=$(fuser "$PORT/tcp" 2>/dev/null | tr ' ' '\\n' | grep -E '^[0-9]+$' | sort -u || true)
fi
if [ -z "$PIDS" ]; then
  printf '%s\\n' '${EVENT_PREFIX}{"type":"kill_result","ok":false,"reason":"no_occupant_found"}'
  exit 0
fi
KILLED=""
for PID in $PIDS; do
  kill -TERM "$PID" 2>/dev/null || true
  KILLED="$KILLED $PID"
done
sleep 1
for PID in $PIDS; do
  if kill -0 "$PID" 2>/dev/null; then
    kill -KILL "$PID" 2>/dev/null || true
  fi
done
printf '%s\\n' '${EVENT_PREFIX}{"type":"kill_result","ok":true}'
`
  const normalized = script.replace(/\r\n/g, '\n')
  const encoded = Buffer.from(normalized, 'utf8').toString('base64')
  return `mkdir -p ~/.dsh-remote-ssh-connect && printf %s ${encoded} | base64 -d > ~/.dsh-remote-ssh-connect/.kill-$$.sh && exec sh ~/.dsh-remote-ssh-connect/.kill-$$.sh`
}

/**
 * Build the remote shell script that provisions Node.js and DSH under ~/.dsh-remote-ssh-connect,
 * prunes old versions (> 3), checks port availability, initializes custom profiles if needed,
 * and supervises the remote DSH process tied to the SSH connection's stdin lifecycle.
 *
 * @param {object} options
 * @param {string} options.dshVersion - Exact DSH version to install/run (e.g. "0.2.2-rc.3").
 * @param {number} options.remotePort - Remote port for DSH web server (default 3080).
 * @param {number} options.localPort - Local forwarded port mapped to remotePort.
 * @param {string} options.profile - DSH profile name (default "web").
 * @param {number} [options.maxVersions] - Max installed DSH versions to keep (default 3).
 * @param {string} [options.nodeFallbackVersion] - Node version to install if none suitable exists.
 * @param {{ x64?: string, arm64?: string }} [options.nodeTarballSha256] - SHA-256 of the Linux tarballs for
 *   `nodeFallbackVersion`; required for versions not listed in `NODE_TARBALL_SHA256` (installation is refused otherwise).
 * @param {boolean} [options.forceInstallNode] - Force installing Node into ~/.dsh-remote-ssh-connect/node.
 * @param {string} [options.customDshTarballUrl] - Optional tarball/package spec override for testing.
 * @returns {{ script: string, sshCommand: string }}
 */
export function buildRemoteBootstrapScript(options) {
  const dshVersion = String(options.dshVersion || '').trim()
  if (!dshVersion || !/^[A-Za-z0-9._+-]+$/.test(dshVersion)) {
    throw new Error(`Invalid dshVersion: ${JSON.stringify(dshVersion)}`)
  }
  const remotePort = Number(options.remotePort ?? 3080)
  if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
    throw new Error(`Invalid remotePort: ${String(options.remotePort)}`)
  }
  const localPort = Number(options.localPort)
  if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) {
    throw new Error(`Invalid localPort: ${String(options.localPort)}`)
  }
  const profile = String(options.profile ?? 'web').trim() || 'web'
  if (profile.includes('/') || profile.includes('\\') || profile === '.' || profile === '..' || profile === 'node_modules') {
    throw new Error(`Invalid profile name: ${JSON.stringify(profile)}`)
  }
  if (profile.toLowerCase() === 'desktop') {
    throw new Error('Profile "desktop" is reserved for the Electron desktop application; choose "web" or a custom profile name.')
  }

  const maxVersions = Number(options.maxVersions ?? 3)
  const nodeFallbackVersion = String(options.nodeFallbackVersion || DEFAULT_NODE_FALLBACK_VERSION)
  if (!/^v\d+\.\d+\.\d+$/.test(nodeFallbackVersion)) {
    throw new Error(`Invalid nodeFallbackVersion: ${JSON.stringify(nodeFallbackVersion)}`)
  }
  const nodeSha256 = { ...(NODE_TARBALL_SHA256[nodeFallbackVersion] ?? {}), ...(options.nodeTarballSha256 ?? {}) }
  for (const [arch, digest] of Object.entries(nodeSha256)) {
    if (!/^[0-9a-f]{64}$/.test(String(digest))) {
      throw new Error(`Invalid SHA-256 for Node.js ${nodeFallbackVersion} ${arch}: ${JSON.stringify(digest)}`)
    }
  }
  const nodeShaX64 = nodeSha256.x64 ?? ''
  const nodeShaArm64 = nodeSha256.arm64 ?? ''
  const forceInstallNode = options.forceInstallNode === true ? '1' : '0'
  const dshPackageSpec = options.customDshTarballUrl
    ? String(options.customDshTarballUrl)
    : `@deepseek-ai/dsh@${dshVersion}`

  // Supervisor script run by Node on the remote host once Node & DSH are ready.
  const supervisorJs = `
const { spawn, execSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const readline = require('node:readline');
const zlib = require('node:zlib');

try { fs.unlinkSync(__filename); } catch {}
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

const PREFIX = ${JSON.stringify(EVENT_PREFIX)};
const dshBin = process.env.DSH_RC_BIN;
const dshVersion = process.env.DSH_RC_VERSION;
const profile = process.env.DSH_RC_PROFILE;
const remotePort = Number(process.env.DSH_RC_REMOTE_PORT);
const localPort = Number(process.env.DSH_RC_LOCAL_PORT);
const shippedProfiles = new Set(['web', 'acp', 'headless', 'sdk', 'sdk-minimal', 'desktop']);

function emit(obj) {
  try {
    if (process.stdout.writable && !process.stdout.destroyed) {
      process.stdout.write(PREFIX + JSON.stringify(obj) + '\\n');
    }
  } catch {}
}

function canBindPort(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', (err) => {
      if (err && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) {
        resolve(false);
      } else {
        resolve(true);
      }
    });
    srv.listen(port, '127.0.0.1', () => {
      srv.close(() => resolve(true));
    });
  });
}

function canConnectPort(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(false);
    }, 600);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

async function checkPortInUse(port) {
  const bindable = await canBindPort(port);
  if (!bindable) return true;
  return await canConnectPort(port);
}

function detectPortOccupant(port) {
  let pid = null;
  let command = null;
  try {
    const ssOut = execSync('ss -tlnp 2>/dev/null || true', { encoding: 'utf8', timeout: 3000 });
    for (const line of ssOut.split(/\\r?\\n/)) {
      if (new RegExp(':' + String(port) + '(?:\\\\b|\\\\s|$)').test(line)) {
        const m = /pid=(\\d+)/.exec(line);
        if (m) {
          pid = Number(m[1]);
          break;
        }
      }
    }
  } catch {}
  if (!pid) {
    try {
      const lsofOut = execSync('lsof -nP -t -iTCP:' + String(port) + ' -sTCP:LISTEN 2>/dev/null || true', { encoding: 'utf8', timeout: 3000 }).trim();
      const first = lsofOut.split(/\\s+/)[0];
      if (/^\\d+$/.test(first)) pid = Number(first);
    } catch {}
  }
  if (pid) {
    try {
      const rawCmd = fs.readFileSync('/proc/' + String(pid) + '/cmdline', 'utf8');
      command = rawCmd.replace(/[\\x00\\r\\n]+/g, ' ').trim().slice(0, 200) || null;
    } catch {}
  }
  return { pid, command };
}

(async () => {
  const inUse = await checkPortInUse(remotePort);
  if (inUse) {
    const occ = detectPortOccupant(remotePort);
    emit({
      type: 'port_in_use',
      port: remotePort,
      ...(occ.pid ? { pid: occ.pid } : {}),
      ...(occ.command ? { command: occ.command } : {}),
    });
    process.exit(42);
  }

  const dshHome = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME.trim()
    : path.join(process.env.HOME || '', '.dsh');
  const profileManifest = path.join(dshHome, 'profiles', profile, 'package.json');
  const isShipped = shippedProfiles.has(profile.toLowerCase());
  const profileExists = fs.existsSync(profileManifest);
  const needsInit = !isShipped && !profileExists;

  const baseArgs = [
    dshBin,
    '--profile',
    profile,
    '--host',
    '127.0.0.1',
    '--port',
    String(remotePort),
    '--public-url',
    'http://127.0.0.1:' + String(localPort) + '/',
    '--no-open',
  ];

  emit({
    type: 'phase',
    phase: 'starting_dsh',
    profile,
    initializedFromWeb: needsInit,
    remotePort,
    localPort,
    version: dshVersion,
  });

  let child = null;
  let shuttingDown = false;
  let remoteLaunchToken = null;
  let remoteAuthCookie = null;
  let rpcCallSeq = 0;
  // First diagnostic line of a failed dsh-hmr entry; without HMR the PluginManager cannot replace running bundles.
  let hmrFailure = null;
  let lastPingAt = Date.now();
  const initialPpid = process.ppid;

  function forceKillChildSync() {
    if (child && child.pid && child.exitCode === null) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch {}
      try { child.kill('SIGKILL'); } catch {}
    }
  }

  process.on('exit', () => {
    forceKillChildSync();
  });

  function terminateChild(reason) {
    if (shuttingDown) return;
    shuttingDown = true;
    if (child && child.pid && child.exitCode === null) {
      try { process.kill(-child.pid, 'SIGTERM'); } catch {}
      try { child.kill('SIGTERM'); } catch {}
      emit({ type: 'stopping', reason });
      setTimeout(() => {
        forceKillChildSync();
        emit({ type: 'stopped', reason });
        process.exit(0);
      }, 800);
    } else {
      emit({ type: 'stopped', reason });
      process.exit(0);
    }
  }

  const watchdogTimer = setInterval(() => {
    if (
      process.ppid === 1 ||
      (initialPpid > 1 && process.ppid !== initialPpid) ||
      process.stdin.destroyed ||
      process.stdin.readableEnded ||
      Date.now() - lastPingAt > 45_000
    ) {
      clearInterval(watchdogTimer);
      terminateChild('ssh_connection_lost');
    }
  }, 2000);
  watchdogTimer.unref();

  function spawnDshChild(withInitFlag) {
    const launchArgs = withInitFlag
      ? [dshBin, '--profile', profile, '--from-default-profile', 'web', ...baseArgs.slice(3)]
      : baseArgs;

    const proc = spawn(process.execPath, launchArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
      env: {
        ...process.env,
        NO_COLOR: '1',
      },
    });
    child = proc;

    function onLine(line, streamName) {
      const trimmed = line.trim();
      if (!trimmed) return;
      const urlMatch = /^dsh web:\\s*(https?:\\/\\/\\S+)/i.exec(trimmed);
      if (urlMatch) {
        let finalUrl = urlMatch[1];
        try {
          const parsed = new URL(finalUrl);
          const tok = parsed.searchParams.get('token');
          if (tok) {
            remoteLaunchToken = tok;
            remoteAuthCookie = null;
          }
          parsed.protocol = 'http:';
          parsed.hostname = '127.0.0.1';
          parsed.port = String(localPort);
          finalUrl = parsed.href;
        } catch {}
        emit({
          type: 'ready',
          url: finalUrl,
          remotePort,
          localPort,
          profile,
          version: dshVersion,
          pid: proc.pid,
          initializedFromWeb: needsInit,
        });
        return;
      }
      if (/^hmr \\(@deepseek-ai\\/dsh-hmr\\):/.test(trimmed)) {
        hmrFailure = trimmed;
      }
      if (/EADDRINUSE|address already in use/i.test(trimmed)) {
        const occ = detectPortOccupant(remotePort);
        const occPid = (occ.pid && occ.pid !== proc.pid) ? occ.pid : null;
        emit({
          type: 'port_in_use',
          port: remotePort,
          ...(occPid ? { pid: occPid } : {}),
          ...(occPid && occ.command ? { command: occ.command } : {}),
          detail: trimmed,
        });
        forceKillChildSync();
        process.exit(42);
      }
      emit({ type: 'log', stream: streamName, line: trimmed });
    }

    readline.createInterface({ input: proc.stdout }).on('line', (l) => onLine(l, 'stdout'));
    readline.createInterface({ input: proc.stderr }).on('line', (l) => onLine(l, 'stderr'));

    proc.on('exit', (code, signal) => {
      if (!shuttingDown) {
        emit({ type: 'dsh_exit', code, signal });
        process.exit(code ?? 1);
      }
      emit({ type: 'stopped', reason: 'child_exit' });
      process.exit(0);
    });
  }

  spawnDshChild(needsInit);

  const homeDir = process.env.HOME || '';
  const baseDir = path.join(homeDir, '.dsh-remote-ssh-connect');
  const profileDir = path.join(dshHome, 'profiles', profile);
  const rpcChunks = new Map();

  async function ensureRemoteAuthCookie() {
    if (remoteAuthCookie) return remoteAuthCookie;
    if (!remoteLaunchToken || typeof fetch !== 'function') return null;
    try {
      const authRes = await fetch('http://127.0.0.1:' + String(remotePort) + '/?token=' + encodeURIComponent(remoteLaunchToken), {
        method: 'GET',
        redirect: 'manual',
        headers: { host: '127.0.0.1:' + String(remotePort) },
        signal: AbortSignal.timeout(10_000),
      });
      const setCookies = typeof authRes.headers?.getSetCookie === 'function'
        ? authRes.headers.getSetCookie()
        : (authRes.headers?.get?.('set-cookie') ? [authRes.headers.get('set-cookie')] : []);
      for (const rawCookie of setCookies) {
        const pair = String(rawCookie).split(';')[0].trim();
        if (pair.startsWith('dsh-auth-')) {
          remoteAuthCookie = pair;
          return remoteAuthCookie;
        }
      }
    } catch {}
    return null;
  }

  async function callRemotePluginManager(method, args = {}, timeoutMs = 300_000) {
    if (!remoteLaunchToken || shuttingDown || typeof fetch !== 'function') return null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const cookie = await ensureRemoteAuthCookie();
      if (!cookie) return null;
      try {
        const rpcId = 'rc-' + String(++rpcCallSeq);
        const res = await fetch('http://127.0.0.1:' + String(remotePort) + '/api/pluginManager/' + method, {
          method: 'POST',
          headers: {
            host: '127.0.0.1:' + String(remotePort),
            'content-type': 'application/json',
            cookie,
          },
          body: JSON.stringify({
            type: 'client-request',
            rpcId,
            method: 'pluginManager/' + method,
            payload: { args },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.status === 401 || res.status === 403) {
          remoteAuthCookie = null;
          continue;
        }
        if (!res.ok) return null;
        const data = await res.json();
        if (data && data.result && data.result.ok === true) {
          return { ok: true, value: data.result.value };
        }
        if (data && data.result && data.result.ok === false) {
          return { ok: false, error: data.result.error };
        }
        return null;
      } catch {
        return null;
      }
    }
    return null;
  }

  function runCommandAsync(cmd, cmdArgs, timeoutMs = 300_000) {
    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let settled = false;
      const proc = spawn(cmd, cmdArgs, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: process.env,
      });
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { proc.kill('SIGKILL'); } catch {}
          resolve({ status: 1, stdout, stderr: stderr + '\\nOperation timed out' });
        }
      }, timeoutMs);
      proc.stdout.setEncoding('utf8');
      proc.stderr.setEncoding('utf8');
      proc.stdout.on('data', (c) => { stdout += c; });
      proc.stderr.on('data', (c) => { stderr += c; });
      proc.once('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ status: 1, stdout, stderr: String(err && err.message ? err.message : err) });
        }
      });
      proc.once('close', (code) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ status: code ?? 1, stdout, stderr });
        }
      });
    });
  }

  // The remote DSH child resolved its PATH when it was spawned, so installing pnpm here cannot help it.
  // The bootstrap script installs pnpm before that spawn; this is only a diagnostic for older sessions.
  async function requireRemotePnpm() {
    const check = await runCommandAsync('sh', ['-c', 'command -v pnpm'], 10_000);
    if (check.status === 0 && check.stdout.trim()) return;
    throw new Error(
      'pnpm was not found on the remote host, so its PluginManager cannot install or remove plugins.'
      + ' Disconnect and reconnect the host to let the bootstrap script install pnpm into '
      + path.join(baseDir, 'pnpm') + ', or install pnpm (>= 9) on the remote PATH yourself.',
    );
  }

  function classifyRecordedSpec(spec) {
    if (!spec || typeof spec !== 'string') return null;
    const s = spec.trim();
    if (/^(?:file|link):/i.test(s) || s.startsWith('/') || /^\\.{1,2}(?:[\\\\/]|$)/.test(s)) return 'local';
    if (/^(?:github|gitlab|bitbucket|gist):/i.test(s) || /^git(?:\\+[a-z]+)?:\\/\\/|^git@[^:]+:/i.test(s) || /^https?:\\/\\/[^/]+\\/[^/]+\\/[^/#]+(?:\\.git)?(?:#.*)?$/i.test(s)) return 'github';
    return 'npm';
  }

  function handleCheckPlugin(params) {
    const pkgName = String(params && params.packageName ? params.packageName : '');
    const profileManifestPath = path.join(profileDir, 'package.json');
    let installed = false;
    let remoteVersion = null;
    let recordedSpec = null;
    let remoteSourceKind = null;

    if (fs.existsSync(profileManifestPath)) {
      try {
        const pm = JSON.parse(fs.readFileSync(profileManifestPath, 'utf8'));
        const deps = pm.dependencies || {};
        const bundles = (pm.dsh && pm.dsh.profile && pm.dsh.profile.bundles) || [];
        if (Object.prototype.hasOwnProperty.call(deps, pkgName) || bundles.includes(pkgName)) {
          installed = true;
          recordedSpec = deps[pkgName] || null;
          remoteSourceKind = classifyRecordedSpec(recordedSpec);
        }
      } catch {}
    }

    const pkgManifestPath = path.join(profileDir, 'node_modules', ...pkgName.split('/'), 'package.json');
    if (fs.existsSync(pkgManifestPath)) {
      try {
        const pkgM = JSON.parse(fs.readFileSync(pkgManifestPath, 'utf8'));
        installed = true;
        if (typeof pkgM.version === 'string') {
          remoteVersion = pkgM.version.trim();
        }
      } catch {}
    }

    return {
      packageName: pkgName,
      installed,
      remoteVersion,
      recordedSpec,
      remoteSourceKind,
    };
  }

  function handleListPlugins() {
    const profileManifestPath = path.join(profileDir, 'package.json');
    const builtinBundles = new Set([
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-web-app',
      '@deepseek-ai/dsh-headless',
      '@deepseek-ai/dsh-acp-app',
      '@deepseek-ai/dsh-sdk-app',
      '@deepseek-ai/dsh-sdk-minimal',
    ]);
    if (!fs.existsSync(profileManifestPath)) {
      return { plugins: [] };
    }
    let pm;
    try {
      pm = JSON.parse(fs.readFileSync(profileManifestPath, 'utf8'));
    } catch {
      return { plugins: [] };
    }
    const deps = pm.dependencies || {};
    const enabledSet = new Set((pm.dsh && pm.dsh.profile && pm.dsh.profile.bundles) || []);
    const plugins = [];
    for (const [pkgName, recordedSpec] of Object.entries(deps)) {
      if (builtinBundles.has(pkgName)) continue;
      const pkgManifestPath = path.join(profileDir, 'node_modules', ...pkgName.split('/'), 'package.json');
      let pkgM = null;
      if (fs.existsSync(pkgManifestPath)) {
        try {
          pkgM = JSON.parse(fs.readFileSync(pkgManifestPath, 'utf8'));
        } catch {}
      }
      if (pkgM && (!pkgM.dsh || !pkgM.dsh.bundle)) continue;
      const pkgDir = path.dirname(pkgManifestPath);
      let zhTitle = pkgName;
      let enTitle = pkgName;
      try {
        const zhJson = JSON.parse(fs.readFileSync(path.join(pkgDir, 'locale', 'zh.json'), 'utf8'));
        if (zhJson && zhJson.meta && zhJson.meta.title) zhTitle = zhJson.meta.title;
      } catch {}
      try {
        const enJson = JSON.parse(fs.readFileSync(path.join(pkgDir, 'locale', 'en.json'), 'utf8'));
        if (enJson && enJson.meta && enJson.meta.title) enTitle = enJson.meta.title;
      } catch {}
      plugins.push({
        name: pkgName,
        version: (pkgM && pkgM.version) ? String(pkgM.version).trim() : '0.0.0',
        title: { zh: zhTitle, en: enTitle },
        enabled: enabledSet.has(pkgName),
        hasClientUi: Boolean(pkgM && pkgM.dsh && pkgM.dsh.client),
        sourceKind: classifyRecordedSpec(recordedSpec) || 'npm',
      });
    }
    return { plugins };
  }

  function packPluginDirectory(rootDir) {
    const skipDirs = new Set(['.git', '.git-backup', 'node_modules', '.pnpm-store', '.npm-cache', '.tmp', 'tmp', '.dev', '.plugin-manager', 'coverage']);
    const files = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!skipDirs.has(entry.name)) walk(full);
          continue;
        }
        if (!entry.isFile()) continue;
        const n = entry.name;
        if (n === '.DS_Store' || n === 'Thumbs.db' || n.endsWith('.log') || n.endsWith('.tgz') || n.endsWith('.tar.gz')) continue;
        const st = fs.statSync(full);
        files.push({
          path: path.relative(rootDir, full).split(path.sep).join('/'),
          mode: st.mode & 0o777,
          data: fs.readFileSync(full).toString('base64'),
        });
      }
    };
    walk(rootDir);
    return zlib.gzipSync(Buffer.from(JSON.stringify({ version: 1, files }), 'utf8'));
  }

  // Describe how a remote plugin can be reinstalled elsewhere. Read-only: local-source plugins are
  // packed from their installed directory and streamed back as rpc_chunk events before the result.
  function handleExportPlugin(reqId, params) {
    const pkgName = String(params && params.packageName ? params.packageName : '');
    const info = handleCheckPlugin({ packageName: pkgName });
    if (!info.installed) {
      throw new Error('Plugin ' + pkgName + ' is not installed on the remote profile.');
    }
    const spec = String(info.recordedSpec || '').trim();
    const sourceKind = info.remoteSourceKind || 'npm';
    const version = info.remoteVersion || null;
    const base = { packageName: pkgName, version, sourceKind };
    if (sourceKind === 'github') {
      return { ...base, installSpec: spec.replace(/^((?:git\\+)?https?:\\/\\/)[^/]*@/i, '$1') };
    }
    if (sourceKind === 'local') {
      const installedDir = path.join(profileDir, 'node_modules', ...pkgName.split('/'));
      if (!fs.existsSync(path.join(installedDir, 'package.json'))) {
        throw new Error('Installed files of remote plugin ' + pkgName + ' were not found.');
      }
      const b64 = packPluginDirectory(fs.realpathSync(installedDir)).toString('base64');
      const CHUNK = 32768;
      let payloadChunks = 0;
      for (let offset = 0; offset < b64.length; offset += CHUNK) {
        emit({ type: 'rpc_chunk', id: reqId, data: b64.slice(offset, offset + CHUNK) });
        payloadChunks += 1;
      }
      return {
        ...base,
        localLinkPrefix: /^link:/i.test(spec) ? 'link' : 'file',
        payloadChunks,
      };
    }
    const npmRange = spec.replace(/^npm:/i, '');
    return {
      ...base,
      installSpec: version ? pkgName + '@' + version : (npmRange ? pkgName + '@' + npmRange : pkgName),
    };
  }

  async function handleInstallPlugin(reqId, params) {
    const pkgName = String(params.packageName || '');
    const sourceKind = String(params.sourceKind || 'npm');
    const localSubkind = String(params.localSubkind || 'directory');
    const localLinkPrefix = String(params.localLinkPrefix || 'link');
    const installSpec = String(params.installSpec || '');
    const tarballFilename = String(params.tarballFilename || 'plugin.tgz');
    const reinstall = Boolean(params.reinstall);
    const safeSlug = pkgName.replace(/[^A-Za-z0-9._-]/g, '_');

    const rawBase64 = (rpcChunks.get(reqId) || []).join('');
    rpcChunks.delete(reqId);

    if (!remoteLaunchToken) {
      throw new Error('Remote DSH is not ready; cannot reach its PluginManager.');
    }

    const profileManifestPath = path.join(profileDir, 'package.json');
    const nodeModulesPkgDir = path.join(profileDir, 'node_modules', ...pkgName.split('/'));

    function isPluginInProfile() {
      if (fs.existsSync(path.join(nodeModulesPkgDir, 'package.json'))) return true;
      if (!fs.existsSync(profileManifestPath)) return false;
      try {
        const pm = JSON.parse(fs.readFileSync(profileManifestPath, 'utf8'));
        const deps = pm.dependencies || {};
        return Object.prototype.hasOwnProperty.call(deps, pkgName);
      } catch {
        return false;
      }
    }

    function expectPluginManagerResult(res, method) {
      if (!res) throw new Error('Remote PluginManager ' + method + ' request failed.');
      const code = !res.ok
        ? (res.error && res.error.code)
        : (res.value && res.value.application === 'failed' && res.value.error && res.value.error.code);
      // Every remote PluginManager package operation shells out to pnpm; without it nothing installs.
      const rawDetail = !res.ok
        ? String((res.error && (res.error.message || res.error.code)) || '')
        : String((res.value && (
          (res.value.packageResult && res.value.packageResult.output)
          || (res.value.error && (res.value.error.diagnostic || res.value.error.message || res.value.error.code))
        )) || '');
      if (/\\bENOENT\\b.*\\bpnpm\\b|spawn pnpm/i.test(rawDetail)) {
        throw new Error(
          'pnpm was not found on the remote host, so its PluginManager cannot run ' + method + ' for ' + pkgName + '.'
          + ' Disconnect and reconnect the host so the bootstrap script installs pnpm into '
          + path.join(baseDir, 'pnpm') + ', or put pnpm on the remote PATH yourself. Original error: '
          + rawDetail.trim().slice(0, 300),
        );
      }
      if (code === 'stop-profile') {
        // The PluginManager replaces a running bundle only through HMR; without it the bundle stays loaded.
        throw new Error(
          'Remote DSH runs without hot reload (HMR), so its PluginManager cannot replace the running bundle ' + pkgName + '.'
          + (hmrFailure
            ? ' HMR failed to start: ' + hmrFailure.slice(0, 300) + '.'
            : '')
          + (hmrFailure && /ENOSPC/.test(hmrFailure)
            ? ' Raise the inotify watcher limit on the remote host (for example: sudo sysctl fs.inotify.max_user_watches=524288), then disconnect and reconnect.'
            : ' Make sure the remote profile loads @deepseek-ai/dsh-hmr, then disconnect and reconnect.'),
        );
      }
      if (!res.ok) {
        const e = res.error || {};
        throw new Error('Remote PluginManager ' + method + ' failed: ' + String(e.message || e.code || 'unknown error'));
      }
      const v = res.value || {};
      if (v.application === 'failed') {
        const pending = Array.isArray(v.pendingBuilds) && v.pendingBuilds.length > 0
          ? ' Pending build scripts need approval on the remote host: ' + v.pendingBuilds.join(', ') + '.'
          : '';
        const detail = (v.packageResult && v.packageResult.output) || (v.error && (v.error.diagnostic || v.error.code)) || '';
        throw new Error('Remote PluginManager ' + method + ' failed.' + pending + (detail ? ' ' + String(detail).trim().slice(0, 600) : ''));
      }
      return v;
    }

    // 1. Materialize local plugin files first (before removing existing copy)
    let targetSpec = installSpec;
    if (sourceKind === 'local') {
      if (!rawBase64) {
        throw new Error('Empty payload received for local plugin sync');
      }
      const stdinBuf = Buffer.from(rawBase64, 'base64');
      const localPluginsRoot = path.join(baseDir, 'local-plugins');
      fs.mkdirSync(localPluginsRoot, { recursive: true });

      if (localSubkind === 'tarball') {
        const baseName = path.basename(tarballFilename).replace(/[^A-Za-z0-9._-]/g, '_');
        const destTarball = path.join(localPluginsRoot, baseName.startsWith(safeSlug) ? baseName : (safeSlug + '-' + baseName));
        fs.writeFileSync(destTarball, stdinBuf);
        targetSpec = 'file:' + destTarball;
      } else {
        const destDir = path.join(localPluginsRoot, safeSlug);
        const resolvedDest = path.resolve(destDir);
        fs.rmSync(destDir, { recursive: true, force: true });
        fs.mkdirSync(destDir, { recursive: true });
        const unpacked = JSON.parse(zlib.gunzipSync(stdinBuf).toString('utf8'));
        for (const fileEntry of unpacked.files || []) {
          const rel = String(fileEntry.path || '').replace(/^\\/+/, '');
          if (!rel || rel.includes('..')) continue;
          const fullPath = path.resolve(destDir, ...rel.split('/'));
          if (fullPath !== resolvedDest && !fullPath.startsWith(resolvedDest + path.sep)) continue;
          fs.mkdirSync(path.dirname(fullPath), { recursive: true });
          fs.writeFileSync(fullPath, Buffer.from(fileEntry.data, 'base64'), {
            mode: fileEntry.mode || 0o644,
          });
        }
        const destPkgPath = path.join(destDir, 'package.json');
        if (fs.existsSync(destPkgPath)) {
          try {
            const destPkg = JSON.parse(fs.readFileSync(destPkgPath, 'utf8'));
            const hasDeps = (destPkg.dependencies && Object.keys(destPkg.dependencies).length > 0) ||
              (destPkg.optionalDependencies && Object.keys(destPkg.optionalDependencies).length > 0);
            if (hasDeps && localLinkPrefix !== 'file') {
              // link: does not install a linked directory's own dependencies, so install them in place.
              await requireRemotePnpm();
              for (const reg of [null, 'https://registry.npmmirror.com/', 'https://registry.npmjs.org/']) {
                const depRes = await runCommandAsync('pnpm', [
                  '--dir',
                  destDir,
                  'install',
                  '--prod',
                  '--ignore-scripts',
                  '--no-frozen-lockfile',
                  '--config.auto-install-peers=false',
                  '--config.fetch-timeout=15000',
                  '--config.fetch-retries=1',
                  ...(reg ? ['--registry=' + reg] : []),
                ], 60_000);
                if (depRes.status === 0) break;
              }
            }
          } catch {}
        }
        targetSpec = (localLinkPrefix === 'file' ? 'file:' : 'link:') + destDir;
      }
    }

    // 2. If already installed on remote, unload and remove it through the live PluginManager
    let restartRequired = false;
    if (reinstall || isPluginInProfile()) {
      const removed = expectPluginManagerResult(
        await callRemotePluginManager('removeBundle', { name: pkgName }),
        'removeBundle',
      );
      if (removed.application === 'restart-required') restartRequired = true;
    }

    // 3. Install through the live PluginManager (it applies its own registry fallbacks)
    const installed = expectPluginManagerResult(
      await callRemotePluginManager('installBundle', {
        spec: targetSpec,
        options: {
          enabled: true,
          ...(sourceKind === 'npm' ? { saveExact: true } : {}),
        },
      }),
      'installBundle',
    );
    if (installed.application === 'restart-required') restartRequired = true;

    let installedVersion = null;
    const pkgManifestPath = path.join(nodeModulesPkgDir, 'package.json');
    if (fs.existsSync(pkgManifestPath)) {
      try {
        const pkgM = JSON.parse(fs.readFileSync(pkgManifestPath, 'utf8'));
        installedVersion = pkgM.version || null;
      } catch {}
    }

    return {
      packageName: pkgName,
      installedVersion,
      sourceKind,
      reinstalled: reinstall,
      restartRequired,
    };
  }

  process.stdin.setEncoding('utf8');
  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    const cmd = line.trim();
    if (!cmd) return;
    if (cmd === 'SHUTDOWN') {
      terminateChild('client_shutdown');
      return;
    }
    if (cmd === 'PING') {
      lastPingAt = Date.now();
      emit({ type: 'pong', ts: lastPingAt });
      return;
    }
    if (cmd.startsWith('RPC_CHUNK:')) {
      try {
        const chunkObj = JSON.parse(cmd.slice('RPC_CHUNK:'.length));
        if (chunkObj && chunkObj.id && typeof chunkObj.data === 'string') {
          if (!rpcChunks.has(chunkObj.id)) rpcChunks.set(chunkObj.id, []);
          rpcChunks.get(chunkObj.id).push(chunkObj.data);
        }
      } catch {}
      return;
    }
    if (cmd.startsWith('RPC:')) {
      let req;
      try {
        req = JSON.parse(cmd.slice('RPC:'.length));
      } catch {
        return;
      }
      if (!req || !req.id) return;
      Promise.resolve().then(async () => {
        if (req.method === 'check_plugin') {
          return handleCheckPlugin(req.params || {});
        }
        if (req.method === 'list_plugins') {
          return handleListPlugins();
        }
        if (req.method === 'install_plugin') {
          return await handleInstallPlugin(req.id, req.params || {});
        }
        if (req.method === 'export_plugin') {
          return handleExportPlugin(req.id, req.params || {});
        }
        throw new Error('Unknown RPC method: ' + String(req.method));
      }).then(
        (value) => emit({ type: 'rpc_result', id: req.id, ok: true, value }),
        (err) => {
          rpcChunks.delete(req.id);
          emit({ type: 'rpc_result', id: req.id, ok: false, error: String(err && err.message ? err.message : err) });
        },
      );
    }
  });
  process.stdin.on('end', () => terminateChild('stdin_eof'));
  process.stdin.on('close', () => terminateChild('stdin_close'));
  process.stdin.resume();

  process.on('SIGTERM', () => terminateChild('SIGTERM'));
  process.on('SIGINT', () => terminateChild('SIGINT'));
  process.on('SIGHUP', () => terminateChild('SIGHUP'));
})().catch((err) => {
  emit({ type: 'error', message: String(err && err.message ? err.message : err) });
  process.exit(1);
});
`.trim()

  const script = `
${LOGIN_ENV_PREAMBLE}
set -e

PREFIX='${EVENT_PREFIX}'
BASE_DIR="$HOME/.dsh-remote-ssh-connect"
DSH_VERSION='${dshVersion}'
VERSION_DIR="$BASE_DIR/$DSH_VERSION"
REMOTE_PORT=${remotePort}
LOCAL_PORT=${localPort}
PROFILE_NAME=${JSON.stringify(profile)}
MAX_VERSIONS=${maxVersions}
NODE_RANGE='^24.22.3 || >=26.13.1'
NODE_FALLBACK_VER='${nodeFallbackVersion}'
NODE_SHA256_X64='${nodeShaX64}'
NODE_SHA256_ARM64='${nodeShaArm64}'
FORCE_INSTALL_NODE=${forceInstallNode}
DSH_PACKAGE_SPEC=${JSON.stringify(dshPackageSpec)}

emit_json() {
  printf '%s%s\\n' "$PREFIX" "$1"
}

check_port_conflict() {
  OCCUPANT_PID=""
  OCCUPANT_CMD=""
  SS_OUT=""
  if command -v ss >/dev/null 2>&1; then
    SS_PROC=$(ss -tlnp 2>/dev/null | grep -E ":$REMOTE_PORT[[:space:]]" || true)
    if [ -n "$SS_PROC" ]; then
      SS_OUT="listening"
      OCCUPANT_PID=$(printf '%s\\n' "$SS_PROC" | sed -n 's/.*pid=\\([0-9][0-9]*\\).*/\\1/p' | head -n 1)
    fi
  fi
  if [ -z "$SS_OUT" ] && command -v lsof >/dev/null 2>&1; then
    OCCUPANT_PID=$(lsof -t -iTCP:"$REMOTE_PORT" -sTCP:LISTEN 2>/dev/null | head -n 1 || true)
    if [ -n "$OCCUPANT_PID" ]; then
      SS_OUT="listening"
    fi
  fi
  if [ -z "$SS_OUT" ] && command -v fuser >/dev/null 2>&1; then
    OCCUPANT_PID=$(fuser "$REMOTE_PORT/tcp" 2>/dev/null | tr ' ' '\\n' | grep -E '^[0-9]+$' | head -n 1 || true)
    if [ -n "$OCCUPANT_PID" ]; then
      SS_OUT="listening"
    fi
  fi

  if [ -n "$SS_OUT" ]; then
    if [ -n "$OCCUPANT_PID" ] && [ -r "/proc/$OCCUPANT_PID/cmdline" ]; then
      OCCUPANT_CMD=$(tr '\\0\\n\\r\\\\"' '     ' < "/proc/$OCCUPANT_PID/cmdline" | tr -cd '\\40-\\176' | cut -c1-200 | sed 's/[[:space:]]*$//' || true)
    fi
    if [ -n "$OCCUPANT_PID" ]; then
      emit_json "{\\"type\\":\\"port_in_use\\",\\"port\\":$REMOTE_PORT,\\"pid\\":$OCCUPANT_PID,\\"command\\":\\"$OCCUPANT_CMD\\"}"
    else
      emit_json "{\\"type\\":\\"port_in_use\\",\\"port\\":$REMOTE_PORT}"
    fi
    exit 42
  fi
}

emit_json '{"type":"phase","phase":"checking_port"}'
check_port_conflict

mkdir -p "$BASE_DIR" "$BASE_DIR/run" "$BASE_DIR/logs"

emit_json '{"type":"phase","phase":"checking_node"}'

test_node_candidate() {
  CAND_NODE="$1"
  if [ ! -x "$CAND_NODE" ]; then
    return 1
  fi
  CAND_DIR=$(dirname "$CAND_NODE")
  if [ ! -x "$CAND_DIR/npm" ] && ! command -v npm >/dev/null 2>&1; then
    return 1
  fi
  "$CAND_NODE" -e "const [maj,min,patch]=process.versions.node.split('.').map(Number);const atLeast=(m,p)=>min>m||(min===m&&patch>=p);process.exit((maj===24&&atLeast(22,3))||(maj===26&&atLeast(13,1))||maj>26?0:1)" >/dev/null 2>&1
}

SELECTED_NODE=""
if [ "$FORCE_INSTALL_NODE" != "1" ]; then
  for CAND in \\
    "$(command -v node 2>/dev/null || true)" \\
    "$BASE_DIR/node/current/bin/node" \\
    "$HOME/.volta/bin/node" \\
    "$HOME/.local/bin/node" \\
    "/usr/local/bin/node" \\
    "/usr/bin/node"
  do
    if [ -n "$CAND" ] && test_node_candidate "$CAND"; then
      SELECTED_NODE="$CAND"
      break
    fi
  done

  if [ -z "$SELECTED_NODE" ] && [ -d "$HOME/.nvm/versions/node" ]; then
    for CAND in $(ls -1d "$HOME/.nvm/versions/node"/*/bin/node 2>/dev/null | sort -V -r); do
      if test_node_candidate "$CAND"; then
        SELECTED_NODE="$CAND"
        break
      fi
    done
  fi

  if [ -z "$SELECTED_NODE" ] && [ -d "$HOME/.local/share/fnm/node-versions" ]; then
    for CAND in $(ls -1d "$HOME/.local/share/fnm/node-versions"/*/installation/bin/node 2>/dev/null | sort -V -r); do
      if test_node_candidate "$CAND"; then
        SELECTED_NODE="$CAND"
        break
      fi
    done
  fi
fi

if [ -z "$SELECTED_NODE" ]; then
  emit_json '{"type":"phase","phase":"installing_node"}'
  RAW_ARCH=$(uname -m)
  case "$RAW_ARCH" in
    x86_64|amd64) NODE_ARCH="x64"; NODE_EXPECTED_SHA256="$NODE_SHA256_X64" ;;
    aarch64|arm64) NODE_ARCH="arm64"; NODE_EXPECTED_SHA256="$NODE_SHA256_ARM64" ;;
    *)
      emit_json "{\\"type\\":\\"error\\",\\"message\\":\\"Unsupported Linux architecture: $RAW_ARCH\\"}"
      exit 1
      ;;
  esac

  if [ -z "$NODE_EXPECTED_SHA256" ]; then
    emit_json "{\\"type\\":\\"error\\",\\"message\\":\\"No pinned SHA-256 for Node.js $NODE_FALLBACK_VER linux-$NODE_ARCH; refusing to install an unverified Node.js. Install Node.js $NODE_RANGE on the remote host manually.\\"}"
    exit 1
  fi
  if command -v sha256sum >/dev/null 2>&1; then
    SHA256_CMD="sha256sum"
  elif command -v shasum >/dev/null 2>&1; then
    SHA256_CMD="shasum -a 256"
  else
    emit_json "{\\"type\\":\\"error\\",\\"message\\":\\"Neither sha256sum nor shasum is available to verify the Node.js download. Install Node.js $NODE_RANGE on the remote host manually.\\"}"
    exit 1
  fi

  fetch_url_stdout() {
    if command -v curl >/dev/null 2>&1; then
      curl -fsSL --connect-timeout 10 --max-time 30 "$1" 2>/dev/null
    elif command -v wget >/dev/null 2>&1; then
      wget -q -T 20 -O - "$1" 2>/dev/null
    else
      return 1
    fi
  }

  version_at_least() {
    V1="\${1#v}"; V2="\${2#v}"
    IFS=. read -r M1 N1 P1 <<EOF
$V1
EOF
    IFS=. read -r M2 N2 P2 <<EOF
$V2
EOF
    if [ "$M1" -gt "$M2" ] 2>/dev/null; then return 0; fi
    if [ "$M1" -lt "$M2" ] 2>/dev/null; then return 1; fi
    if [ "$N1" -gt "$N2" ] 2>/dev/null; then return 0; fi
    if [ "$N1" -lt "$N2" ] 2>/dev/null; then return 1; fi
    [ "$P1" -ge "$P2" ] 2>/dev/null
  }

  resolve_latest_lts_node() {
    for MIRROR_BASE in "https://nodejs.org/dist" "https://npmmirror.com/mirrors/node"; do
      LTS_VER=$(fetch_url_stdout "$MIRROR_BASE/index.tab" | awk -F '\\t' 'NR > 1 && $10 != "-" && $10 != "" && $1 ~ /^v[0-9]+\\.[0-9]+\\.[0-9]+$/ { print $1; exit }' 2>/dev/null || true)
      if [ -n "$LTS_VER" ] && version_at_least "$LTS_VER" "$NODE_FALLBACK_VER"; then
        printf '%s\\n' "$LTS_VER"
        return 0
      fi
    done
    return 1
  }

  resolve_remote_node_sha256() {
    TARGET_VER="$1"
    TARGET_TARBALL="$2"
    if [ "$TARGET_VER" = "$NODE_FALLBACK_VER" ]; then
      printf '%s\\n' "$NODE_EXPECTED_SHA256"
      return 0
    fi
    for SHA_BASE in "https://nodejs.org/dist" "https://npmmirror.com/mirrors/node"; do
      DIGEST=$(fetch_url_stdout "$SHA_BASE/$TARGET_VER/SHASUMS256.txt" | awk -v f="$TARGET_TARBALL" '$2 == f || $2 == ("*" f) { print $1; exit }' 2>/dev/null || true)
      if printf '%s\\n' "$DIGEST" | grep -Eq '^[0-9a-f]{64}$'; then
        printf '%s\\n' "$DIGEST"
        return 0
      fi
    done
    return 1
  }

  mkdir -p "$BASE_DIR/node"
  NODE_STAGE="$BASE_DIR/node/.staging-$$"
  rm -rf "$NODE_STAGE"
  mkdir -p "$NODE_STAGE"

  NODE_INSTALL_CANDIDATES="$NODE_FALLBACK_VER"
  LATEST_LTS_VER=$(resolve_latest_lts_node || true)
  if [ -n "$LATEST_LTS_VER" ] && [ "$LATEST_LTS_VER" != "$NODE_FALLBACK_VER" ]; then
    NODE_INSTALL_CANDIDATES="$LATEST_LTS_VER $NODE_FALLBACK_VER"
  fi

  DOWNLOADED=0
  INSTALLED_NODE_VER=""
  for CAND_VER in $NODE_INSTALL_CANDIDATES; do
    TARBALL_NAME="node-$CAND_VER-linux-$NODE_ARCH.tar.gz"
    CAND_SHA256=$(resolve_remote_node_sha256 "$CAND_VER" "$TARBALL_NAME" || true)
    if [ -z "$CAND_SHA256" ]; then
      continue
    fi
    for MIRROR_BASE in "https://npmmirror.com/mirrors/node" "https://nodejs.org/dist"; do
      URL="$MIRROR_BASE/$CAND_VER/$TARBALL_NAME"
      rm -f "$NODE_STAGE/node.tar.gz"
      FETCHED=0
      if command -v curl >/dev/null 2>&1; then
        if curl -fsSL --connect-timeout 15 --max-time 300 "$URL" -o "$NODE_STAGE/node.tar.gz" 2>/dev/null; then
          FETCHED=1
        fi
      elif command -v wget >/dev/null 2>&1; then
        if wget -q -T 30 -O "$NODE_STAGE/node.tar.gz" "$URL" 2>/dev/null; then
          FETCHED=1
        fi
      fi
      if [ "$FETCHED" = "1" ]; then
        ACTUAL_SHA256=$($SHA256_CMD "$NODE_STAGE/node.tar.gz" 2>/dev/null | cut -d ' ' -f 1)
        if [ "$ACTUAL_SHA256" = "$CAND_SHA256" ]; then
          DOWNLOADED=1
          INSTALLED_NODE_VER="$CAND_VER"
          break
        fi
        printf '%s\\n' "Node.js download from $MIRROR_BASE failed SHA-256 verification; trying the next source" >&2
      fi
    done
    if [ "$DOWNLOADED" = "1" ]; then
      break
    fi
  done

  if [ "$DOWNLOADED" != "1" ] || [ -z "$INSTALLED_NODE_VER" ]; then
    rm -rf "$NODE_STAGE"
    emit_json '{"type":"error","message":"Failed to download a Node.js distribution with a matching SHA-256 for the remote host"}'
    exit 1
  fi

  tar -xzf "$NODE_STAGE/node.tar.gz" -C "$NODE_STAGE"
  EXTRACTED_DIR="$NODE_STAGE/node-$INSTALLED_NODE_VER-linux-$NODE_ARCH"
  TARGET_NODE_DIR="$BASE_DIR/node/$INSTALLED_NODE_VER-linux-$NODE_ARCH"
  rm -rf "$TARGET_NODE_DIR"
  mv "$EXTRACTED_DIR" "$TARGET_NODE_DIR"
  ln -sfn "$TARGET_NODE_DIR" "$BASE_DIR/node/current"
  rm -rf "$NODE_STAGE"
  SELECTED_NODE="$BASE_DIR/node/current/bin/node"
  if ! test_node_candidate "$SELECTED_NODE"; then
    emit_json "{\\"type\\":\\"error\\",\\"message\\":\\"Installed Node.js cannot run with npm. Install Node.js $NODE_RANGE on the remote host manually.\\"}"
    exit 1
  fi
fi

NODE_BIN_DIR=$(dirname "$SELECTED_NODE")
export PATH="$NODE_BIN_DIR:$BASE_DIR/pnpm/bin:$HOME/.local/bin:$PATH"

# The remote DSH's PluginManager runs \`pnpm\` for every plugin operation, and the DSH child inherits
# this PATH. Install pnpm once into $BASE_DIR/pnpm when the host has none, so that child resolves it.
# The directory persists across reconnects and is never touched by prune_old_versions.
if ! command -v pnpm >/dev/null 2>&1; then
  emit_json '{"type":"phase","phase":"installing_pnpm"}'
  mkdir -p "$BASE_DIR/pnpm"
  PNPM_OK=0
  for REG in "https://registry.npmmirror.com/" "https://registry.npmjs.org/" ""; do
    if [ -n "$REG" ]; then
      npm install --prefix "$BASE_DIR/pnpm" -g pnpm --registry "$REG" --no-audit --no-fund >/dev/null 2>"$BASE_DIR/logs/pnpm-install.err" || true
    else
      npm install --prefix "$BASE_DIR/pnpm" -g pnpm --no-audit --no-fund >/dev/null 2>"$BASE_DIR/logs/pnpm-install.err" || true
    fi
    if [ -x "$BASE_DIR/pnpm/bin/pnpm" ]; then
      PNPM_OK=1
      break
    fi
  done
  if [ "$PNPM_OK" = "1" ]; then
    export PATH="$BASE_DIR/pnpm/bin:$PATH"
  else
    PNPM_ERR_TAIL=$(tail -n 3 "$BASE_DIR/logs/pnpm-install.err" 2>/dev/null | tr '\\n\\r\\\\"' '     ' | tr -cd '\\40-\\176' | cut -c1-200 || true)
    emit_json "{\\"type\\":\\"log\\",\\"stream\\":\\"stderr\\",\\"line\\":\\"Warning: pnpm is not available on the remote host and could not be installed. $PNPM_ERR_TAIL Installing or removing plugins through the remote PluginManager will fail until pnpm is on PATH.\\"}"
  fi
fi

prune_old_versions() {
  # Keep at most $MAX_VERSIONS DSH version directories in $BASE_DIR, deleting oldest first.
  # Only directories carrying the .install-complete marker written by this script are DSH versions;
  # everything else (node, pnpm, local-plugins, run, logs, ...) is never touched.
  Candidates=""
  for D in "$BASE_DIR"/*/; do
    D="\${D%/}"
    if [ -f "$D/.install-complete" ] && [ -f "$D/node_modules/@deepseek-ai/dsh/package.json" ]; then
      Candidates="$Candidates
$D"
    fi
  done
  if [ -z "$Candidates" ]; then
    return 0
  fi
  COUNT=$(printf '%s\\n' "$Candidates" | sed '/^$/d' | wc -l | tr -d ' ')
  if [ "$COUNT" -le "$MAX_VERSIONS" ]; then
    return 0
  fi
  TO_DELETE=$((COUNT - MAX_VERSIONS))
  # Sort by mtime ascending, breaking ties by version sort ascending; exclude active VERSION_DIR from deletion
  SORTED_OLDEST=$(
    for D in $Candidates; do
      if [ "$D" = "$VERSION_DIR" ]; then
        continue
      fi
      MTIME=$(stat -c '%Y' "$D" 2>/dev/null || echo 0)
      BNAME=$(basename "$D")
      printf '%012d\\t%s\\t%s\\n' "$MTIME" "$BNAME" "$D"
    done | sort -k1,1n -k2,2V | head -n "$TO_DELETE" | cut -f3
  )
  for OLD_DIR in $SORTED_OLDEST; do
    if [ -n "$OLD_DIR" ] && [ -d "$OLD_DIR" ] && [ "$OLD_DIR" != "$VERSION_DIR" ]; then
      rm -rf "$OLD_DIR"
      OLD_VER=$(basename "$OLD_DIR")
      emit_json "{\\"type\\":\\"version_pruned\\",\\"version\\":\\"$OLD_VER\\"}"
    fi
  done
}

emit_json "{\\"type\\":\\"phase\\",\\"phase\\":\\"checking_dsh\\",\\"version\\":\\"$DSH_VERSION\\"}"

DSH_BIN="$VERSION_DIR/node_modules/@deepseek-ai/dsh/lib/bin.js"
if [ -f "$VERSION_DIR/.install-complete" ] && [ -f "$DSH_BIN" ]; then
  emit_json "{\\"type\\":\\"dsh_ready\\",\\"version\\":\\"$DSH_VERSION\\",\\"cached\\":true}"
else
  emit_json "{\\"type\\":\\"phase\\",\\"phase\\":\\"installing_dsh\\",\\"version\\":\\"$DSH_VERSION\\"}"
  STAGE_DIR="$BASE_DIR/.staging-$DSH_VERSION-$$"
  rm -rf "$STAGE_DIR"
  mkdir -p "$STAGE_DIR"
  cat > "$STAGE_DIR/package.json" <<EOF
{
  "name": "dsh-remote-ssh-connect-runtime",
  "private": true,
  "version": "1.0.0"
}
EOF

  INSTALLED_OK=0
  for REG in "" "https://registry.npmmirror.com/" "https://registry.npmjs.org/"; do
    if [ -n "$REG" ]; then
      if npm install --prefix "$STAGE_DIR" --registry "$REG" --no-audit --no-fund "$DSH_PACKAGE_SPEC" >/dev/null 2>"$BASE_DIR/logs/npm-install.err"; then
        INSTALLED_OK=1
        break
      fi
    else
      if npm install --prefix "$STAGE_DIR" --no-audit --no-fund "$DSH_PACKAGE_SPEC" >/dev/null 2>"$BASE_DIR/logs/npm-install.err"; then
        INSTALLED_OK=1
        break
      fi
    fi
  done

  if [ "$INSTALLED_OK" != "1" ] || [ ! -f "$STAGE_DIR/node_modules/@deepseek-ai/dsh/lib/bin.js" ]; then
    ERR_TAIL=$(tail -n 5 "$BASE_DIR/logs/npm-install.err" 2>/dev/null | tr '\\n\\r\\\\"' '    ' | tr -cd '\\40-\\176' | cut -c1-300 || echo "npm install failed")
    rm -rf "$STAGE_DIR"
    emit_json "{\\"type\\":\\"error\\",\\"message\\":\\"Failed to install @deepseek-ai/dsh@$DSH_VERSION on remote host: $ERR_TAIL\\"}"
    exit 1
  fi

  mkdir -p "$STAGE_DIR/bin"
  cat > "$STAGE_DIR/bin/dsh" <<EOF
#!/bin/sh
export PATH="$NODE_BIN_DIR:\\$PATH"
exec "$SELECTED_NODE" "$VERSION_DIR/node_modules/@deepseek-ai/dsh/lib/bin.js" "\\$@"
EOF
  chmod +x "$STAGE_DIR/bin/dsh"
  date +%s > "$STAGE_DIR/.install-complete"

  rm -rf "$VERSION_DIR"
  mv "$STAGE_DIR" "$VERSION_DIR"
  emit_json "{\\"type\\":\\"dsh_ready\\",\\"version\\":\\"$DSH_VERSION\\",\\"cached\\":false}"
fi

prune_old_versions

export DSH_RC_BIN="$DSH_BIN"
export DSH_RC_VERSION="$DSH_VERSION"
export DSH_RC_PROFILE="$PROFILE_NAME"
export DSH_RC_REMOTE_PORT="$REMOTE_PORT"
export DSH_RC_LOCAL_PORT="$LOCAL_PORT"

SUPERVISOR_FILE="$BASE_DIR/run/.sup-$$.cjs"
cat > "$SUPERVISOR_FILE" << 'DSH_RC_SUPERVISOR_EOF'
${supervisorJs}
DSH_RC_SUPERVISOR_EOF
exec "$SELECTED_NODE" "$SUPERVISOR_FILE"
`.trim()

  const normalizedSupervisor = supervisorJs.replace(/\r\n/g, '\n')
  const normalizedScript = script.replace(/\r\n/g, '\n')
  const encodedScript = gzipSync(Buffer.from(normalizedScript, 'utf8')).toString('base64')
  const sshCommand = 'mkdir -p ~/.dsh-remote-ssh-connect && IFS= read -r B && printf %s "$B" | base64 -d | gzip -d > ~/.dsh-remote-ssh-connect/.boot-$$.sh && exec sh ~/.dsh-remote-ssh-connect/.boot-$$.sh'
  return { script: normalizedScript, supervisorJs: normalizedSupervisor, encodedScript, sshCommand }
}
