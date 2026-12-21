// Unit and integration tests for dsh-remote-ssh-connect using strictly synthetic RFC 5737 test fixtures.

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import {
  RemoteConnectionManager,
  acquireLocalPort,
  apply as applyHostPlugin,
  buildKillRemotePortScript,
  buildRemoteBootstrapScript,
  classifyInstallSource,
  comparePluginVersions,
  hostBlockMatches,
  isConcreteHostPattern,
  listLocalPlugins,
  loadSshConfigHosts,
  makeLocalWorkspaceId,
  MinimalWsClient,
  describeToolApproval,
  NODE_TARBALL_SHA256,
  registerAgentTool,
  RemoteHostGatewayClient,
  RemoteWorkspaceBridge,
  normalizeHostConfig,
  normalizeProjectionFrame,
  normalizeRemoteDirectoryListing,
  normalizeSyncedWorkspaceRecord,
  openUrlInDefaultBrowser,
  packLocalPluginDirectory,
  parseLocalWorkspaceId,
  parseSshConfigText,
  resolveHostsFromBlocks,
  validateHostAlias,
  validateHostConfigInput,
} from '../index.js'
import { AskpassCoordinator, classifyAuthPrompt } from '../src/askpass-server.js'
import { EVENT_PREFIX } from '../src/remote-script.js'

async function waitFor(predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const val = await predicate()
    if (val) return val
    await new Promise((r) => setTimeout(r, 15))
  }
  return predicate()
}

async function runTests() {
  {
    const bridge = new RemoteWorkspaceBridge()
    const windows = new Map()
    bridge.attachHostControllers({ gateway: { remoteEventClients: windows } })
    const addWindow = (id) => {
      const window = { id, answers: true, queue: [], peer: {}, signal: new AbortController().signal }
      windows.set(id, window)
      return window
    }
    const sent = []
    let fail = false
    let issued = 0
    let socketLogin
    const remote = new RemoteHostGatewayClient({
      host: 'box', bridge, url: 'http://127.0.0.1:3080/?token=synthetic',
      createWs: (_, { headers }) => {
        socketLogin = headers.Cookie
        const socket = new EventEmitter()
        socket.readyState = 1
        socket.close = () => socket.emit('close')
        queueMicrotask(() => socket.emit('open'))
        return socket
      },
      fetchImpl: async (url, options) => {
        if (options.method === 'GET') {
          assert.equal(url, 'http://127.0.0.1:3080/connect?token=synthetic&interactions=answer')
          assert.equal(options.redirect, 'manual')
          return new Response(null, { status: 302, headers: { 'set-cookie': `dsh-auth-test=api-${++issued}; HttpOnly` } })
        }
        assert.equal(url, 'http://127.0.0.1:3080/api/$events/result')
        sent.push(JSON.parse(options.body).payload.args)
        options.signal.throwIfAborted()
        const result = fail || options.headers.cookie !== socketLogin
          ? { ok: false, error: { code: 'gateway/interactions-forbidden', message: 'Remote event result belongs to another Peer: sensitive' } }
          : { ok: true }
        return Response.json({ type: 'server-response', result })
      },
    })
    const [socket] = await Promise.all([remote._ensureWs(), remote._ensureWs()])
    assert.equal(socketLogin, 'dsh-auth-test=api-1')
    assert.equal(issued, 1)
    remote.authCookie = 'dsh-auth-test=unrelated-browser-login'
    remote.remoteEventClientId = 'upstream'
    bridge.hostClients.set('box', remote)
    const frame = { type: 'waterfall', eventId: 'review', event: 'user-questions/request', agentId: 'agent', request: {} }
    const offer = () => bridge._handleRemoteWaterfallFrame('box', 'upstream', frame)
    const approval = { kind: 'result', value: { answers: [{ id: 'review', selected: ['Approve'] }] } }
    const answer = (window, outcome = approval, peer = window.peer, signal) => bridge.interceptRpc('$events/result', {
      args: { eventId: window.queue.at(-1).eventId, clientId: window.id, outcome },
    }, signal, peer)

    const front = addWindow('front')
    const back = addWindow('back')
    offer()
    assert.equal((await answer(front, approval, {})).ok, false)
    assert.equal((await answer(back, { kind: 'next' })).ok, true)
    assert.equal(sent.length, 0)
    windows.delete('back')
    const replies = await Promise.all([answer(front), answer(front)])
    assert.ok(replies.every(r => r.ok))
    assert.deepEqual(sent, [{ clientId: 'upstream', eventId: 'review', outcome: approval }])
    assert.equal(bridge.pendingWaterfalls.size, 0)

    socket.close()
    assert.equal(remote.muxCookie, null)
    await remote._ensureWs()
    assert.equal(socketLogin, 'dsh-auth-test=api-2')
    fail = true
    offer()
    const first = front.queue.at(-1)
    const warnings = []
    const warn = console.warn
    try {
      console.warn = (...args) => warnings.push(args.join(' '))
      assert.equal((await answer(front)).ok, false)
    } finally {
      console.warn = warn
    }
    assert.deepEqual(warnings, ['[remote-ssh-connect] $events/result failed: gateway/interactions-forbidden (another Peer)'])
    assert.equal(front.queue.at(-1).type, 'waterfall')
    assert.notEqual(front.queue.at(-1).eventId, first.eventId)
    fail = false
    const request = new AbortController()
    const submitted = answer(front, approval, front.peer, request.signal)
    request.abort()
    assert.equal((await submitted).ok, true)
    assert.deepEqual(sent[2], sent[0])

    const second = addWindow('second')
    offer()
    await answer(front, { kind: 'next' })
    await answer(second, { kind: 'next' })
    assert.equal(sent.length, 4)
    assert.deepEqual(sent.at(-1).outcome, { kind: 'next' })
    offer()
    await answer(second, { kind: 'rejected', error: { name: 'Error', message: 'Dismissed' } })
    assert.equal(sent.at(-1).outcome.kind, 'rejected')
    assert.equal(front.queue.at(-1).type, 'cancel')

    windows.clear()
    offer()
    const fresh = addWindow('fresh')
    const closed = Promise.withResolvers()
    const stream = await bridge.interceptStream('$events', {}, null, fresh.peer, fresh.signal, null, null,
      async function* () {
        yield { type: 'ready', clientId: fresh.id }
        await closed.promise
      })
    const items = stream[Symbol.asyncIterator]()
    assert.equal((await items.next()).value.type, 'ready')
    assert.equal(fresh.queue.at(-1).type, 'waterfall')
    bridge._handleRemoteCancelFrame('other', frame)
    assert.equal(bridge.pendingWaterfalls.size, 1)
    remote.remoteEventClientId = null
    assert.equal((await answer(fresh)).ok, false)
    bridge._clearRemoteWaterfalls('box', 'upstream')
    assert.equal(fresh.queue.at(-1).type, 'cancel')
    assert.equal(bridge.pendingWaterfalls.size, 0)
    closed.resolve()
    assert.equal((await items.next()).done, true)
    assert.equal(await bridge.interceptRpc('$events/result', { args: { eventId: 'local' } }), undefined)
    bridge.dispose()
  }
  // 1. SSH config parsing & wildcard exclusion (VS Code Remote-SSH rules)
  {
    const sampleConfig = `
# Global defaults
ServerAliveInterval 30
User global-user

Host *
  ForwardAgent yes
  Port 2222

Host alpha-* !alpha-excluded.corp.example.test
  User corp-user
  ProxyJump jump.corp.example.test

Host alpha-dev beta-staging *.wildcard.example.test !negated-host
  HostName %h.corp.example.test
  Port 2200

Host gamma-prod
  HostName=198.51.100.42
  User="prod-admin"
  IdentityFile ~/.ssh/id_ed25519_prod

Match host 203.0.113.*
  User match-ignored-user
`
    const parsed = parseSshConfigText(sampleConfig, '/mock/.ssh/config')
    const hosts = resolveHostsFromBlocks(parsed.concreteHosts, parsed.blocks)

    assert.deepEqual(
      hosts.map((h) => h.alias),
      ['alpha-dev', 'beta-staging', 'gamma-prod'],
      'Wildcard (*, ?) and negated (!) patterns and Match blocks must be excluded from listed hosts',
    )

    const alpha = hosts.find((h) => h.alias === 'alpha-dev')
    assert.equal(alpha.hostName, 'alpha-dev.corp.example.test')
    assert.equal(alpha.port, 2222, 'First matching Host * Port 2222 wins per OpenSSH first-wins rule')
    assert.equal(alpha.user, 'global-user', 'Top-level User before Host blocks applies first')
    assert.equal(alpha.proxyJump, 'jump.corp.example.test')

    const gamma = hosts.find((h) => h.alias === 'gamma-prod')
    assert.equal(gamma.hostName, '198.51.100.42')
    assert.equal(gamma.identityFiles.length, 1)

    assert.equal(isConcreteHostPattern('my-box'), true)
    assert.equal(isConcreteHostPattern('*.example.com'), false)
    assert.equal(isConcreteHostPattern('host-?'), false)
    assert.equal(isConcreteHostPattern('!excluded'), false)
    assert.equal(hostBlockMatches(['*.example.test', '!bad.example.test'], 'good.example.test'), true)
    assert.equal(hostBlockMatches(['*.example.test', '!bad.example.test'], 'bad.example.test'), false)
  }

  // 2. SSH config Include directive expansion
  {
    const tmpRoot = await mkdtemp(join(tmpdir(), 'dsh-rc-sshcfg-test-'))
    try {
      const sshDir = join(tmpRoot, '.ssh')
      const confD = join(sshDir, 'config.d')
      await mkdir(confD, { recursive: true })

      await writeFile(
        join(confD, '10-work.conf'),
        [
          'Host work-node-1',
          '  HostName 198.51.100.11',
          '  User alice',
          '  Port 2201',
          '',
          'Host work-*',
          '  ProxyJump bastion-host',
        ].join('\n'),
        'utf8',
      )

      await writeFile(
        join(sshDir, 'config'),
        [
          'Include config.d/*.conf',
          '',
          'Host bastion-host',
          '  HostName 203.0.113.1',
          '  User jumpuser',
        ].join('\n'),
        'utf8',
      )

      const loaded = await loadSshConfigHosts({
        homeDir: tmpRoot,
        sshDir,
        configPath: join(sshDir, 'config'),
      })

      assert.equal(loaded.exists, true)
      assert.deepEqual(
        loaded.hosts.map((h) => h.alias),
        ['work-node-1', 'bastion-host'],
      )
      assert.equal(loaded.hosts[0].hostName, '198.51.100.11')
      assert.equal(loaded.hosts[0].user, 'alice')
      assert.equal(loaded.hosts[0].port, 2201)
      assert.equal(loaded.hosts[0].proxyJump, 'bastion-host')
    } finally {
      await rm(tmpRoot, { recursive: true, force: true })
    }
  }

  // 3. Host configuration validation & defaults
  {
    const def = normalizeHostConfig({})
    assert.deepEqual(def, { remotePort: 3080, localPort: 0, profile: 'web' })

    const valid = validateHostConfigInput({ remotePort: 4090, localPort: 0, profile: 'custom-team' })
    assert.deepEqual(valid, { remotePort: 4090, localPort: 0, profile: 'custom-team' })

    assert.throws(() => validateHostConfigInput({ remotePort: 0 }), /Remote port/)
    assert.throws(() => validateHostConfigInput({ localPort: -1 }), /Local port/)
    assert.throws(() => validateHostConfigInput({ profile: 'desktop' }), /reserved/)
  }

  // 4. Local port allocation & conflict detection
  {
    const port = await acquireLocalPort(0)
    assert.equal(typeof port, 'number')
    assert.equal(port > 0 && port <= 65535, true)
  }

  // 5. Remote bootstrap & kill script generation
  {
    const { script, supervisorJs, encodedScript, sshCommand } = buildRemoteBootstrapScript({
      dshVersion: '0.3.0-rc.2',
      remotePort: 3080,
      localPort: 54321,
      profile: 'custom-profile',
    })
    assert.equal(script.includes("DSH_VERSION='0.3.0-rc.2'"), true)
    assert.ok(script.includes("NODE_FALLBACK_VER='v26.15.1'"))
    assert.ok(script.includes('resolve_latest_lts_node()'))
    assert.ok(script.includes('resolve_remote_node_sha256()'))
    assert.ok(script.includes('NODE_INSTALL_CANDIDATES="$LATEST_LTS_VER $NODE_FALLBACK_VER"'))
    assert.ok(script.includes('test_node_candidate "$BASE_DIR/node/current/bin/node"'))
    assert.equal(script.includes('command -v node'), false, 'bootstrap only probes ~/.dsh-remote-ssh-connect/node/current/bin/node')
    assert.equal(script.includes('.nvm/versions/node'), false)
    assert.equal(script.includes('fnm/node-versions'), false)
    assert.equal(script.includes('.volta/bin/node'), false)
    // Exercise the actual node -e probe with simulated remote runtimes.
    const probe = new Function('process', script.match(/"\$CAND_NODE" -e "([^"]+)"/)[1])
    for (const node of ['24.14.0', '24.22.2', '25.9.0', '26.13.0', '24.22.3', '24.23.0', '26.13.1', '26.15.0', '27.0.0']) {
      let status
      probe({ versions: { node }, exit(code) { status = code } })
      assert.equal(status, ['24.14.0', '24.22.2', '25.9.0', '26.13.0'].includes(node) ? 1 : 0, node)
    }
    assert.equal(script.includes('REMOTE_PORT=3080'), true)
    assert.equal(script.includes('LOCAL_PORT=54321'), true)
    assert.equal(supervisorJs.includes('--from-default-profile'), true)
    assert.equal(supervisorJs.includes('callRemotePluginManager'), true)
    assert.equal(supervisorJs.includes('removeBundle'), true)
    assert.equal(supervisorJs.includes('installBundle'), true)
    // Plugin installs go through the live PluginManager only: no build-script auto-approval,
    // no dangerouslyAllowAllBuilds, no injected .npmrc, no plugin-environment overrides.
    assert.equal(supervisorJs.includes('approvedBuilds'), false)
    assert.equal(supervisorJs.includes('dangerouslyAllowAllBuilds'), false)
    assert.equal(supervisorJs.includes('.npmrc'), false)
    assert.equal(supervisorJs.includes('DSH_INSTALL_DIR'), false)
    assert.equal(script.includes('DSH_INSTALL_DIR'), false)
    assert.equal(supervisorJs.includes('recoverIdlePlugins'), false)
    // Version pruning only touches directories carrying this script's install marker.
    assert.match(script, /\.install-complete" \] && \[ -f "\$D\/node_modules\/@deepseek-ai\/dsh\/package\.json"/)
    assert.equal(script.includes('MAX_VERSIONS=3'), true)
    assert.equal(script.includes('bash -lic'), true)
    assert.equal(script.includes('.bashrc'), true)
    assert.equal(typeof encodedScript, 'string')
    assert.ok(encodedScript.length > 100)
    assert.equal(sshCommand.startsWith('mkdir -p ~/.dsh-remote-ssh-connect && IFS= read -r B'), true)
    assert.ok(sshCommand.length < 250, 'sshCommand must stay compact to avoid ENAMETOOLONG on Windows')

    const { Script } = await import('node:vm')
    assert.doesNotThrow(() => new Script(supervisorJs), 'supervisorJs must be valid JavaScript syntax')
    assert.ok(supervisorJs.includes("req.method === 'export_plugin'"), 'supervisor answers export_plugin')
    assert.ok(supervisorJs.includes("type: 'rpc_chunk'"), 'supervisor streams exported archives as rpc_chunk events')

    // The remote DSH's PluginManager shells out to pnpm, so pnpm must exist before the DSH child spawns
    // with its inherited PATH; installing it later in the supervisor cannot reach that already-spawned child.
    const pnpmInstallIdx = script.indexOf('"phase":"installing_pnpm"')
    assert.ok(pnpmInstallIdx > 0, 'bootstrap installs pnpm when the host has none')
    assert.ok(
      pnpmInstallIdx < script.indexOf('SUPERVISOR_FILE='),
      'pnpm is installed before the supervisor (and therefore the DSH child) starts',
    )
    assert.ok(
      script.includes('export PATH="$BASE_DIR/pnpm/bin:$PATH"'),
      'the DSH child inherits a PATH that resolves the installed pnpm',
    )
    assert.equal(supervisorJs.includes('process.env.PATH = path.join(pnpmPrefix'), false,
      'the supervisor must not mutate PATH for an already-spawned child')
    assert.ok(supervisorJs.includes('spawn pnpm'), 'a missing pnpm is reported as such, not as a generic failure')
    // Without HMR the remote PluginManager answers `stop-profile`; the supervisor must explain it.
    assert.ok(supervisorJs.includes("/^hmr \\(@deepseek-ai\\/dsh-hmr\\):/"), 'supervisor records dsh-hmr activation failures')
    assert.ok(supervisorJs.includes("code === 'stop-profile'"))
    assert.ok(supervisorJs.includes('fs.inotify.max_user_watches'))

    const killCmd = buildKillRemotePortScript(3080)
    assert.equal(killCmd.startsWith('mkdir -p ~/.dsh-remote-ssh-connect && printf %s '), true)
    const killScript = Buffer.from(killCmd.split(' ')[5], 'base64').toString('utf8')
    assert.equal(killScript.includes('.pid'), false, 'Kill script must only target the live port listener, never a stale saved PID')
  }

  // 6. Browser opener & fallback URL support
  {
    const headlessLinuxResult = await openUrlInDefaultBrowser('http://127.0.0.1:45678/?token=test', {
      platform: 'linux',
      env: {},
    })
    assert.equal(headlessLinuxResult.opened, false)
    assert.equal(headlessLinuxResult.fallbackRequired, true)
    assert.equal(headlessLinuxResult.url, 'http://127.0.0.1:45678/?token=test')

    let launchCount = 0
    const mockSuccessResult1 = await openUrlInDefaultBrowser('http://127.0.0.1:45678/?token=test', {
      platform: 'win32',
      env: { SESSIONNAME: 'Console' },
      execOpener: async () => {
        launchCount += 1
        return { ok: true }
      },
    })
    const mockSuccessResult2 = await openUrlInDefaultBrowser('http://127.0.0.1:45678/?token=test', {
      platform: 'win32',
      env: { SESSIONNAME: 'Console' },
      execOpener: async () => {
        launchCount += 1
        return { ok: true }
      },
    })
    assert.equal(mockSuccessResult1.opened, true)
    assert.equal(mockSuccessResult2.opened, true)
    assert.equal(launchCount, 2, 'Clicking Open Remote DSH repeatedly must invoke browser opener each time')
  }

  // 7. Askpass prompt classification & coordinator
  {
    assert.equal(classifyAuthPrompt("alice@example's password:"), 'password')
    assert.equal(classifyAuthPrompt('Verification code (OTP):'), 'otp')
    assert.equal(classifyAuthPrompt('Enter passphrase for key /home/alice/.ssh/id_ed25519:'), 'passphrase')
    assert.equal(classifyAuthPrompt('Are you sure you want to continue connecting (yes/no/[fingerprint])?'), 'confirm')

    const promptsSeen = []
    const coordinator = new AskpassCoordinator({
      onPromptChanged: (host, p) => promptsSeen.push({ host, p }),
    })
    await coordinator.start()
    try {
      const sessEnv = coordinator.createSessionEnv('test-host')
      assert.equal(typeof sessEnv.env.DSH_RC_ASKPASS_URL, 'string')

      // Simulate askpass HTTP request from ssh
      const askPromise = fetch(sessEnv.env.DSH_RC_ASKPASS_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: sessEnv.token, prompt: 'Password:' }),
      }).then((r) => r.json())

      // Wait for server to register prompt
      const pending = await waitFor(() => coordinator.getPendingPromptForHost('test-host'))
      assert.ok(pending)
      assert.equal(pending.prompt, 'Password:')
      assert.equal(pending.kind, 'password')

      // Submit password + OTP combined
      coordinator.submitForHost('test-host', pending.id, 'myPass123456')
      const response = await askPromise
      assert.deepEqual(response, { ok: true, value: 'myPass123456' })
      sessEnv.dispose()
    } finally {
      await coordinator.stop()
    }
  }

  // 8. Full RemoteConnectionManager lifecycle: Password + OTP auth, port conflict, kill-port, connect, open browser, disconnect
  {
    const tmpRoot = await mkdtemp(join(tmpdir(), 'dsh-rc-mgr-test-'))
    try {
      const sshConfigPath = join(tmpRoot, 'config')
      await writeFile(
        sshConfigPath,
        [
          'Host otp-node',
          '  HostName 198.51.100.99',
          '  User devops',
          '  Port 22',
        ].join('\n'),
        'utf8',
      )

      let attempt = 0
      const receivedAuthAnswers = []
      const killedPorts = []

      const mockSpawn = (_cmd, args, opts) => {
        const child = new EventEmitter()
        child.stdin = new PassThrough()
        child.stdout = new PassThrough()
        child.stderr = new PassThrough()
        child.exitCode = null
        child.killed = false
        child.kill = () => {
          child.killed = true
          child.exitCode = 0
          child.emit('close', 0)
        }

        // Check if this is killRemotePortOccupant or connectHost
        const isTunnel = args.includes('-L')
        if (!isTunnel) {
          killedPorts.push(args)
          setTimeout(() => {
            child.stdout.write(`${EVENT_PREFIX}{"type":"kill_result","ok":true}\n`)
            child.exitCode = 0
            child.emit('close', 0)
          }, 10)
          return child
        }

        attempt += 1
        const currentAttempt = attempt

        ;(async () => {
          // Simulate two-step Password + OTP prompt via Askpass HTTP endpoint
          const askUrl = opts.env.DSH_RC_ASKPASS_URL
          const askToken = opts.env.DSH_RC_ASKPASS_TOKEN

          if (currentAttempt === 1) {
            // Step 1: Password prompt
            const res1 = await fetch(askUrl, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ token: askToken, prompt: "devops@198.51.100.99's password:" }),
            }).then((r) => r.json())
            receivedAuthAnswers.push(res1.value)

            // Step 2: OTP prompt
            const res2 = await fetch(askUrl, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ token: askToken, prompt: 'One-time password (OTP):' }),
            }).then((r) => r.json())
            receivedAuthAnswers.push(res2.value)

            // Simulate remote port 3080 already in use on attempt 1
            child.stdout.write(`${EVENT_PREFIX}{"type":"port_in_use","port":3080,"pid":9876,"command":"dsh --profile web"}\n`)
            child.exitCode = 42
            child.emit('close', 42)
            return
          }

          // Attempt 2: succeeds and emits ready
          child.stdout.write(`${EVENT_PREFIX}{"type":"phase","phase":"installing_dsh","version":"0.2.2-rc.3"}\n`)
          child.stdout.write(`${EVENT_PREFIX}{"type":"dsh_ready","version":"0.2.2-rc.3","cached":false}\n`)
          child.stdout.write(`${EVENT_PREFIX}{"type":"version_pruned","version":"0.1.0"}\n`)
          child.stdout.write(`${EVENT_PREFIX}{"type":"ready","url":"http://127.0.0.1:41234/?token=abc","remotePort":3080,"localPort":41234,"profile":"custom-prof","pid":4321,"initializedFromWeb":true}\n`)

          child.stdin.on('data', (chunk) => {
            if (String(chunk).includes('SHUTDOWN')) {
              child.stdout.write(`${EVENT_PREFIX}{"type":"stopped","reason":"client_shutdown"}\n`)
              child.exitCode = 0
              child.emit('close', 0)
            }
          })
        })()

        return child
      }

      const manager = new RemoteConnectionManager({
        sshConfigPath,
        dshVersion: '0.2.2-rc.3',
        spawnProcess: mockSpawn,
        fetchImpl: async () => new Response(null, { status: 404 }),
        openBrowser: async (url) => ({ opened: false, url, fallbackRequired: true, reason: 'Headless test environment' }),
      })

      await manager.init()
      try {
        await manager.configureHost('otp-node', { remotePort: 3080, localPort: 0, profile: 'custom-prof' })

        // Start attempt 1 without blocking so we can answer both Password and OTP prompts
        await manager.connectHost('otp-node', { waitForReady: false })

        // Wait for Password prompt
        let st = await waitFor(async () => {
          const cur = await manager.getHostStatus('otp-node')
          return cur.authPrompt?.kind === 'password' ? cur : null
        })
        assert.equal(st.phase, 'awaiting_auth')
        assert.equal(st.authPrompt?.kind, 'password')
        manager.submitAuth('otp-node', { promptId: st.authPrompt.id, value: 'hunter2' })

        // Wait for OTP prompt
        st = await waitFor(async () => {
          const cur = await manager.getHostStatus('otp-node')
          return cur.authPrompt?.kind === 'otp' ? cur : null
        })
        assert.equal(st.phase, 'awaiting_auth')
        assert.equal(st.authPrompt?.kind, 'otp')
        manager.submitAuth('otp-node', { promptId: st.authPrompt.id, value: '654321' })

        // Wait for attempt 1 to settle with REMOTE_PORT_IN_USE
        st = await waitFor(async () => {
          const cur = await manager.getHostStatus('otp-node')
          return cur.status === 'error' ? cur : null
        })
        assert.deepEqual(receivedAuthAnswers, ['hunter2', '654321'])
        assert.equal(st.status, 'error')
        assert.equal(st.error?.code, 'REMOTE_PORT_IN_USE')
        assert.equal(st.error?.occupantPid, 9876)

        // Now resolve port conflict via killRemotePortOccupant + automatic reconnect (Attempt 2)
        st = await manager.killRemotePortOccupant('otp-node', { remotePort: 3080, reconnect: true, waitForReady: true })
        assert.equal(killedPorts.length, 1)
        assert.equal(st.status, 'connected')
        assert.equal(st.initializedFromWeb, true)
        assert.equal(st.remotePid, 4321)

        // Test openRemoteDsh fallback URL
        const openRes = await manager.openRemoteDsh('otp-node')
        assert.equal(openRes.fallbackRequired, true)
        assert.equal(openRes.url, 'http://127.0.0.1:41234/?token=abc')

        // Disconnect and verify state returns to disconnected
        st = await manager.disconnectHost('otp-node')
        assert.equal(st.status, 'disconnected')
        assert.equal(st.remotePid, null)
      } finally {
        await manager.dispose()
      }
    } finally {
      await rm(tmpRoot, { recursive: true, force: true })
    }
  }

  // 9. Auth cancellation immediately terminates the SSH connection
  {
    const tmpRoot = await mkdtemp(join(tmpdir(), 'dsh-rc-cancel-test-'))
    try {
      const sshConfigPath = join(tmpRoot, 'config')
      await writeFile(
        sshConfigPath,
        [
          'Host cancel-node',
          '  HostName 198.51.100.55',
          '  User admin',
        ].join('\n'),
        'utf8',
      )

      let sshKilled = false
      const mockSpawn = (_cmd, _args, opts) => {
        const child = new EventEmitter()
        child.stdin = new PassThrough()
        child.stdout = new PassThrough()
        child.stderr = new PassThrough()
        child.exitCode = null
        child.killed = false
        child.kill = () => {
          sshKilled = true
          child.killed = true
          child.exitCode = 1
          child.emit('close', 1)
        }
        child.stdin.on('end', () => {
          sshKilled = true
          child.killed = true
          child.exitCode = 0
          child.emit('close', 0)
        })

        ;(async () => {
          await fetch(opts.env.DSH_RC_ASKPASS_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ token: opts.env.DSH_RC_ASKPASS_TOKEN, prompt: 'Password:' }),
          }).catch(() => {})
        })()

        return child
      }

      const manager = new RemoteConnectionManager({
        sshConfigPath,
        dshVersion: '0.2.2-rc.3',
        spawnProcess: mockSpawn,
      })

      await manager.init()
      try {
        await manager.connectHost('cancel-node', { waitForReady: false })
        let st = await waitFor(async () => {
          const cur = await manager.getHostStatus('cancel-node')
          return cur.authPrompt ? cur : null
        })
        assert.equal(st.status, 'connecting')
        assert.equal(st.phase, 'awaiting_auth')
        assert.ok(st.authPrompt)

        // Cancel auth -> must immediately terminate SSH connection and return to disconnected
        const cancelRes = await manager.cancelAuth('cancel-node', { promptId: st.authPrompt.id })
        assert.equal(cancelRes.ok, true)
        assert.equal(cancelRes.disconnected, true)
        assert.equal(sshKilled, true)

        st = await manager.getHostStatus('cancel-node')
        assert.equal(st.status, 'disconnected')
        assert.equal(st.authPrompt, null)
      } finally {
        await manager.dispose()
      }
    } finally {
      await rm(tmpRoot, { recursive: true, force: true })
    }
  }

  // 9b. A remote DSH that never prints its URL fails with REMOTE_DSH_START_TIMEOUT and closes SSH
  {
    const tmpRoot = await mkdtemp(join(tmpdir(), 'dsh-rc-start-timeout-test-'))
    try {
      const sshConfigPath = join(tmpRoot, 'config')
      await writeFile(sshConfigPath, ['Host slow-node', '  HostName 198.51.100.56'].join('\n'), 'utf8')

      let sshKilled = false
      const mockSpawn = () => {
        const child = new EventEmitter()
        child.stdin = new PassThrough()
        child.stdout = new PassThrough()
        child.stderr = new PassThrough()
        child.exitCode = null
        child.killed = false
        child.kill = () => {
          sshKilled = true
          child.killed = true
          child.exitCode = 1
          child.emit('close', 1)
        }
        setImmediate(() => {
          child.stdout.write(`${EVENT_PREFIX}{"type":"phase","phase":"starting_dsh"}\n`)
          child.stdout.write(`${EVENT_PREFIX}{"type":"log","stream":"stderr","line":"hmr: ENOSPC watcher limit"}\n`)
        })
        return child
      }

      const manager = new RemoteConnectionManager({
        sshConfigPath,
        dshVersion: '0.2.2-rc.5',
        spawnProcess: mockSpawn,
        dshStartupTimeoutMs: 50,
      })
      await manager.init()
      try {
        const st = await manager.connectHost('slow-node', { waitForReady: true })
        assert.equal(st.status, 'error')
        assert.equal(st.error?.code, 'REMOTE_DSH_START_TIMEOUT')
        assert.match(st.error?.message ?? '', /ENOSPC watcher limit/)
        assert.equal(sshKilled, true)
      } finally {
        await manager.dispose()
      }
    } finally {
      await rm(tmpRoot, { recursive: true, force: true })
    }
  }

  // 10. Plugin source classification, SemVer comparison, local plugin discovery, and remote sync (<= vs > version confirmation)
  {
    assert.equal(comparePluginVersions('1.0.0', '1.0.0'), 0)
    assert.equal(comparePluginVersions('1.2.0', '1.1.9'), 1)
    assert.equal(comparePluginVersions('1.0.0', '1.0.1'), -1)
    assert.equal(comparePluginVersions('1.0.0', '1.0.0-rc.1'), 1)
    assert.equal(comparePluginVersions('1.0.0-rc.2', '1.0.0-rc.1'), 1)

    const npmSrc = classifyInstallSource('@scope/demo-plugin', '^1.2.3', '/tmp/profile')
    assert.equal(npmSrc.sourceKind, 'npm')

    const ghSrc = classifyInstallSource('gh-plugin', 'github:example-org/gh-plugin#main', '/tmp/profile')
    assert.equal(ghSrc.sourceKind, 'github')
    assert.equal(ghSrc.installSpec, 'github:example-org/gh-plugin#main')

    const localDirSrc = classifyInstallSource('local-dir-plugin', 'link:/tmp/my-local-plugin', '/tmp/profile')
    assert.equal(localDirSrc.sourceKind, 'local')
    assert.equal(localDirSrc.localSubkind, 'directory')

    const localTgzSrc = classifyInstallSource('local-tgz-plugin', 'file:/tmp/my-plugin-1.0.0.tgz', '/tmp/profile')
    assert.equal(localTgzSrc.sourceKind, 'local')
    assert.equal(localTgzSrc.localSubkind, 'tarball')

    // Set up a mock local profile with 3 plugins (npm, github, local) and test syncPluginToHost
    const tmpRoot = await mkdtemp(join(tmpdir(), 'dsh-rc-pluginsync-test-'))
    try {
      const sshConfigPath = join(tmpRoot, 'ssh_config')
      await writeFile(
        sshConfigPath,
        [
          'Host sync-box',
          '  HostName 198.51.100.77',
          '  User builder',
        ].join('\n'),
        'utf8',
      )

      const profileDir = join(tmpRoot, 'profile')
      const localPluginDir = join(tmpRoot, 'my-local-bundle')
      const npmPluginDir = join(profileDir, 'node_modules', 'demo-npm-bundle')
      const ghPluginDir = join(profileDir, 'node_modules', 'demo-gh-bundle')

      await mkdir(join(localPluginDir, 'locale'), { recursive: true })
      await mkdir(npmPluginDir, { recursive: true })
      await mkdir(ghPluginDir, { recursive: true })

      await writeFile(
        join(localPluginDir, 'package.json'),
        JSON.stringify({
          name: 'my-local-bundle',
          version: '1.2.0',
          dsh: { bundle: { patch: './cordis.patch.yml' } },
        }),
        'utf8',
      )
      await writeFile(join(localPluginDir, 'cordis.patch.yml'), '[]\n', 'utf8')
      await writeFile(
        join(localPluginDir, 'locale', 'zh.json'),
        JSON.stringify({ meta: { title: '本地测试插件', description: '测试描述' } }),
        'utf8',
      )

      await writeFile(
        join(npmPluginDir, 'package.json'),
        JSON.stringify({
          name: 'demo-npm-bundle',
          version: '2.0.0',
          dsh: { bundle: { patch: './cordis.patch.yml' } },
        }),
        'utf8',
      )

      await writeFile(
        join(ghPluginDir, 'package.json'),
        JSON.stringify({
          name: 'demo-gh-bundle',
          version: '1.5.0',
          dsh: { bundle: { patch: './cordis.patch.yml' } },
        }),
        'utf8',
      )

      await writeFile(
        join(profileDir, 'package.json'),
        JSON.stringify({
          name: 'dsh-profile-test',
          private: true,
          dsh: {
            profile: {
              bundles: ['@deepseek-ai/dsh-base', 'my-local-bundle', 'demo-npm-bundle', 'demo-gh-bundle'],
            },
          },
          dependencies: {
            'my-local-bundle': `link:${localPluginDir}`,
            'demo-npm-bundle': '2.0.0',
            'demo-gh-bundle': 'github:example/demo-gh-bundle#deadbeef',
          },
        }),
        'utf8',
      )

      // Also verify that packLocalPluginDirectory excludes .pnpm-store, tmp, and .tgz artifacts
      await mkdir(join(localPluginDir, '.pnpm-store', 'v11'), { recursive: true })
      await writeFile(join(localPluginDir, '.pnpm-store', 'v11', 'blob'), 'ignored', 'utf8')
      await writeFile(join(localPluginDir, 'my-local-bundle-1.0.0.tgz'), 'ignored-tgz', 'utf8')

      const discovered = await listLocalPlugins({ profileDir })
      assert.equal(discovered.plugins.length, 3)

      const packedBuf = await packLocalPluginDirectory(localPluginDir)
      assert.ok(packedBuf.length > 0)
      const { gunzipSync } = await import('node:zlib')
      const unpackedPayload = JSON.parse(gunzipSync(packedBuf).toString('utf8'))
      assert.equal(
        unpackedPayload.files.some((f) => f.path.includes('.pnpm-store') || f.path.endsWith('.tgz')),
        false,
        'packLocalPluginDirectory must exclude .pnpm-store and .tgz files',
      )

      // Simulated remote plugin state (including cross-source: my-local-bundle installed from npm on remote at older v1.0.0)
      const remotePluginsState = new Map([
        ['demo-npm-bundle', { installed: true, remoteVersion: '1.9.0', remoteSourceKind: 'npm' }], // remote <= local (auto reinstall)
        ['demo-gh-bundle', { installed: true, remoteVersion: '3.0.0', remoteSourceKind: 'npm' }],  // remote > local (confirm required)
        ['my-local-bundle', { installed: true, remoteVersion: '1.0.0', remoteSourceKind: 'npm' }], // remote has older npm version, local is local source!
      ])
      const installCalls = []
      let sshSpawnCount = 0

      // Mock remote DSH HTTP server to verify tunnel pluginManager RPC calls (removeBundle / setBundleEnabled)
      const { createServer: createHttpServer } = await import('node:http')
      const remoteRpcCalls = []
      const mockRemoteDshServer = createHttpServer((req, res) => {
        const u = new URL(req.url || '/', 'http://127.0.0.1')
        if (req.method === 'GET' && u.pathname === '/' && u.searchParams.get('token') === 't') {
          res.writeHead(303, {
            'set-cookie': 'dsh-auth-mock=v1.mock.sig; Path=/; HttpOnly',
            location: './',
          })
          res.end()
          return
        }
        if (req.method === 'POST' && u.pathname.startsWith('/api/pluginManager/')) {
          let body = ''
          req.on('data', (c) => { body += c })
          req.on('end', () => {
            const parsed = JSON.parse(body)
            remoteRpcCalls.push({
              method: parsed.method,
              args: parsed.payload?.args,
              cookie: req.headers.cookie,
            })
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({
              type: 'server-response',
              rpcId: parsed.rpcId,
              result: {
                ok: true,
                value: {
                  changed: true,
                  application: 'applied',
                  stage: parsed.method.endsWith('removeBundle') ? 'remove' : 'enable',
                  target: parsed.payload?.args?.name || '',
                },
              },
            }))
          })
          return
        }
        res.writeHead(404)
        res.end()
      })
      await new Promise((resolve) => mockRemoteDshServer.listen(0, '127.0.0.1', resolve))
      const mockDshPort = mockRemoteDshServer.address().port

      const mockSpawn = (_cmd, _args) => {
        sshSpawnCount += 1
        const child = new EventEmitter()
        child.stdin = new PassThrough()
        child.stdout = new PassThrough()
        child.stderr = new PassThrough()
        child.exitCode = null
        child.killed = false
        child.kill = () => {
          child.killed = true
          child.exitCode = 0
          child.emit('close', 0)
        }

        setTimeout(() => {
          child.stdout.write(`${EVENT_PREFIX}{"type":"ready","url":"http://127.0.0.1:${mockDshPort}/?token=t","remotePort":3080,"localPort":${mockDshPort},"profile":"web","pid":1111}\n`)
        }, 10)

        const chunksById = new Map()
        let lineBuf = ''
        child.stdin.on('data', (chunk) => {
          lineBuf += String(chunk)
          const lines = lineBuf.split('\n')
          lineBuf = lines.pop() ?? ''
          for (const rawLine of lines) {
            const cmd = rawLine.trim()
            if (cmd === 'SHUTDOWN') {
              child.exitCode = 0
              child.emit('close', 0)
              return
            }
            if (cmd.startsWith('RPC_CHUNK:')) {
              const c = JSON.parse(cmd.slice('RPC_CHUNK:'.length))
              if (!chunksById.has(c.id)) chunksById.set(c.id, [])
              chunksById.get(c.id).push(c.data)
              continue
            }
            if (cmd.startsWith('RPC:')) {
              const req = JSON.parse(cmd.slice('RPC:'.length))
              if (req.method === 'check_plugin') {
                const pkgName = req.params.packageName
                const st = remotePluginsState.get(pkgName) || { installed: false, remoteVersion: null }
                child.stdout.write(`${EVENT_PREFIX}${JSON.stringify({
                  type: 'rpc_result',
                  id: req.id,
                  ok: true,
                  value: {
                    packageName: pkgName,
                    installed: st.installed,
                    remoteVersion: st.remoteVersion,
                    remoteSourceKind: st.remoteSourceKind ?? null,
                  },
                })}\n`)
              } else if (req.method === 'list_plugins') {
                child.stdout.write(`${EVENT_PREFIX}${JSON.stringify({
                  type: 'rpc_result',
                  id: req.id,
                  ok: true,
                  value: {
                    plugins: [
                      { name: 'remote-npm-only', version: '4.0.0', title: { zh: 'r', en: 'r' }, sourceKind: 'npm' },
                      { name: 'remote-local-only', version: '0.3.0', title: { zh: 'l', en: 'l' }, sourceKind: 'local' },
                      { name: 'demo-npm-bundle', version: '2.5.0', title: { zh: 'd', en: 'd' }, sourceKind: 'npm' },
                    ],
                  },
                })}\n`)
              } else if (req.method === 'export_plugin') {
                const pkgName = req.params.packageName
                const send = (value) => child.stdout.write(`${EVENT_PREFIX}${JSON.stringify({ type: 'rpc_result', id: req.id, ok: true, value })}\n`)
                if (pkgName === 'remote-local-only') {
                  void (async () => {
                    const { gzipSync } = await import('node:zlib')
                    const archive = gzipSync(Buffer.from(JSON.stringify({
                      version: 1,
                      files: [
                        { path: 'package.json', mode: 0o644, data: Buffer.from(JSON.stringify({ name: 'remote-local-only', version: '0.3.0', dsh: { bundle: { patch: './cordis.patch.yml' } } })).toString('base64') },
                        { path: '../escape.txt', mode: 0o644, data: Buffer.from('x').toString('base64') },
                      ],
                    }))).toString('base64')
                    const half = Math.ceil(archive.length / 2)
                    for (const part of [archive.slice(0, half), archive.slice(half)]) {
                      child.stdout.write(`${EVENT_PREFIX}${JSON.stringify({ type: 'rpc_chunk', id: req.id, data: part })}\n`)
                    }
                    send({ packageName: pkgName, version: '0.3.0', sourceKind: 'local', localLinkPrefix: 'link', payloadChunks: 2 })
                  })()
                } else {
                  const st = { 'remote-npm-only': '4.0.0', 'demo-npm-bundle': '2.5.0' }[pkgName]
                  send({ packageName: pkgName, version: st, sourceKind: 'npm', installSpec: `${pkgName}@${st}` })
                }
              } else if (req.method === 'install_plugin') {
                const rawB64 = (chunksById.get(req.id) || []).join('')
                chunksById.delete(req.id)
                installCalls.push({
                  pkgName: req.params.packageName,
                  sourceKind: req.params.sourceKind,
                  localLinkPrefix: req.params.localLinkPrefix,
                  reinstall: req.params.reinstall,
                  payloadLen: rawB64.length,
                })
                child.stdout.write(`${EVENT_PREFIX}${JSON.stringify({
                  type: 'rpc_result',
                  id: req.id,
                  ok: true,
                  value: {
                    packageName: req.params.packageName,
                    installedVersion: 'synced-ver',
                    sourceKind: req.params.sourceKind,
                    reinstalled: req.params.reinstall,
                  },
                })}\n`)
              }
            }
          }
        })

        return child
      }

      const manager = new RemoteConnectionManager({
        sshConfigPath,
        homeDir: tmpRoot,
        localProfileDir: profileDir,
        dshVersion: '0.2.2-rc.3',
        spawnProcess: mockSpawn,
      })

      await manager.init()
      try {
        await manager.connectHost('sync-box', { waitForReady: true })
        assert.equal(sshSpawnCount, 1, 'Only 1 SSH connection should be opened')

        // Case A: Installed on remote from npm (v1.0.0) while local is local directory source (v1.2.0) ->
        // any version difference asks first; after confirmation the local archive is streamed and reinstalled
        const resLocalAsk = await manager.syncPluginToHost('sync-box', { pluginName: 'my-local-bundle' })
        assert.equal(resLocalAsk.status, 'confirm_required')
        assert.equal(resLocalAsk.direction, 'push')
        assert.equal(resLocalAsk.remoteNewer, false)
        assert.equal(installCalls.length, 0, 'Must not install before user confirms a version change')
        const resLocal = await manager.syncPluginToHost('sync-box', { pluginName: 'my-local-bundle', force: true })
        assert.equal(resLocal.status, 'synced')
        assert.equal(resLocal.sourceKind, 'local')
        assert.equal(resLocal.reinstalled, true)
        assert.equal(resLocal.previousRemoteVersion, '1.0.0')
        assert.ok(installCalls.at(-1).payloadLen > 0)
        assert.equal(installCalls.at(-1).localLinkPrefix, 'link', 'Local link: plugins must be installed on the remote with link:')
        assert.equal(remoteRpcCalls.length, 0, 'The local host must not call the remote PluginManager directly')

        // Case B: Installed on remote with version 1.9.0 != local 2.0.0 -> confirmation, then reinstall
        const resNpmAsk = await manager.syncPluginToHost('sync-box', { pluginName: 'demo-npm-bundle' })
        assert.equal(resNpmAsk.status, 'confirm_required')
        const resNpm = await manager.syncPluginToHost('sync-box', { pluginName: 'demo-npm-bundle', force: true })
        assert.equal(resNpm.status, 'synced')
        assert.equal(resNpm.sourceKind, 'npm')
        assert.equal(resNpm.reinstalled, true)
        assert.equal(resNpm.previousRemoteVersion, '1.9.0')

        // Case C: Installed on remote with version 3.0.0 > local 1.5.0 -> returns confirm_required first!
        const resGhAsk = await manager.syncPluginToHost('sync-box', { pluginName: 'demo-gh-bundle', force: false })
        assert.equal(resGhAsk.status, 'confirm_required')
        assert.equal(resGhAsk.remoteVersion, '3.0.0')
        assert.equal(resGhAsk.localVersion, '1.5.0')
        assert.equal(installCalls.some((c) => c.pkgName === 'demo-gh-bundle'), false, 'Must not install before user confirms')

        // Now user confirms (force: true) -> deletes remote and reinstalls!
        const resGhForce = await manager.syncPluginToHost('sync-box', { pluginName: 'demo-gh-bundle', force: true })
        assert.equal(resGhForce.status, 'synced')
        assert.equal(resGhForce.reinstalled, true)
        assert.equal(resGhForce.previousRemoteVersion, '3.0.0')
        assert.equal(installCalls.some((c) => c.pkgName === 'demo-gh-bundle' && c.reinstall === true), true)

        // Pull direction: remote plugins are installed locally through the local PluginManager service
        const localPmCalls = []
        await assert.rejects(
          manager.syncPluginFromHost('sync-box', { pluginName: 'remote-npm-only' }),
          /PluginManager service is not available/,
        )
        manager.localPluginManager = {
          async removeBundle(name) {
            localPmCalls.push({ method: 'removeBundle', name })
            return { changed: true, application: 'applied' }
          },
          async installBundle(spec, options) {
            localPmCalls.push({ method: 'installBundle', spec, options })
            return { changed: true, application: 'applied' }
          },
        }

        // Not installed locally -> installs directly with an exact npm spec
        const pullNpm = await manager.syncPluginFromHost('sync-box', { pluginName: 'remote-npm-only' })
        assert.equal(pullNpm.status, 'synced')
        assert.equal(pullNpm.direction, 'pull')
        assert.equal(pullNpm.reinstalled, false)
        assert.deepEqual(localPmCalls, [
          { method: 'installBundle', spec: 'remote-npm-only@4.0.0', options: { enabled: true, saveExact: true } },
        ])

        // Local-source remote plugin -> archive streamed back in chunks and unpacked under homeDir
        localPmCalls.length = 0
        const pullLocal = await manager.syncPluginFromHost('sync-box', { pluginName: 'remote-local-only' })
        assert.equal(pullLocal.status, 'synced')
        assert.equal(pullLocal.sourceKind, 'local')
        const pulledSpec = localPmCalls.at(-1).spec
        assert.match(pulledSpec, /^link:.*pulled-plugins[\\/]remote-local-only$/)
        const pulledDir = pulledSpec.slice('link:'.length)
        assert.equal(JSON.parse(await readFile(join(pulledDir, 'package.json'), 'utf8')).version, '0.3.0')
        assert.equal(existsSync(join(pulledDir, '..', 'escape.txt')), false, 'Archive entries must not escape the destination')

        // Same name, different version (local 2.0.0 vs remote 2.5.0) -> confirmation first, nothing installed
        localPmCalls.length = 0
        const pullAsk = await manager.syncPluginFromHost('sync-box', { pluginName: 'demo-npm-bundle' })
        assert.equal(pullAsk.status, 'confirm_required')
        assert.equal(pullAsk.direction, 'pull')
        assert.equal(pullAsk.localVersion, '2.0.0')
        assert.equal(pullAsk.remoteVersion, '2.5.0')
        assert.equal(pullAsk.remoteNewer, true)
        assert.equal(localPmCalls.length, 0)
        const pullForce = await manager.syncPluginFromHost('sync-box', { pluginName: 'demo-npm-bundle', force: true })
        assert.equal(pullForce.status, 'synced')
        assert.equal(pullForce.reinstalled, true)
        assert.deepEqual(localPmCalls.map((c) => c.method), ['removeBundle', 'installBundle'])

        // Local PluginManager failures surface as errors
        manager.localPluginManager = {
          async removeBundle() { return { application: 'applied' } },
          async installBundle() { return { application: 'failed', pendingBuilds: ['esbuild'] } },
        }
        await assert.rejects(
          manager.syncPluginFromHost('sync-box', { pluginName: 'remote-npm-only' }),
          /Pending build scripts need approval.*esbuild/,
        )
        await assert.rejects(
          manager.syncPluginFromHost('sync-box', { pluginName: 'not-on-remote' }),
          /not installed on host/,
        )

        assert.equal(sshSpawnCount, 1, 'Syncing plugins must reuse existing SSH session and never spawn extra SSH processes')

        // Also verify cancelAuth on an already-connected host never disconnects it
        const cancelOnConnected = await manager.cancelAuth('sync-box', {})
        assert.equal(cancelOnConnected.disconnected, false)
        assert.equal((await manager.getHostStatus('sync-box')).status, 'connected')

        await manager.disconnectHost('sync-box')
      } finally {
        await manager.dispose()
        await new Promise((resolve) => mockRemoteDshServer.close(resolve))
      }
    } finally {
      await rm(tmpRoot, { recursive: true, force: true })
    }
  }

  // 11. Cordis strict Proxy context startup test (must never access uninjected properties like storageDomain directly)
  {
    const cleanups = []
    const injectedCallbacks = []
    const baseCtx = {
      effect(fn) {
        const cleanup = fn()
        if (typeof cleanup === 'function') cleanups.push(cleanup)
      },
      inject(deps, fn) {
        injectedCallbacks.push({ deps, fn })
      },
      get() {
        return undefined
      },
    }
    const strictCtx = new Proxy(baseCtx, {
      get(target, prop, receiver) {
        if (prop in target || typeof prop === 'symbol') {
          return Reflect.get(target, prop, receiver)
        }
        throw new Error(`cannot get property "${String(prop)}" without inject`)
      },
    })

    const mgr = applyHostPlugin(strictCtx, {})
    assert.ok(mgr)
    assert.equal(injectedCallbacks.some((c) => c.deps.includes('storageDomain')), true)
    assert.equal(injectedCallbacks.some((c) => c.deps.includes('connection')), true)
    assert.equal(injectedCallbacks.some((c) => c.deps.includes('tools')), true)
    assert.equal(injectedCallbacks.some((c) => c.deps.includes('typertGateway')), true)

    // Verify Cordis Service proxy unwrapping when target has Symbol.for('cordis.tracker') own symbol
    // and Proxy exposes the raw service via Symbol.for('cordis.original')
    const rawGateway = {
      [Symbol.for('cordis.tracker')]: { associate: 'typertGateway', property: 'ctx' },
      dispatchRpc: async () => ({ ok: true, value: 'original-rpc' }),
      openWireStream: async () => 'original-stream',
    }
    const proxiedGateway = new Proxy(rawGateway, {
      get(target, prop, receiver) {
        if (prop === Symbol.for('cordis.original')) return target
        return Reflect.get(target, prop, receiver)
      },
    })
    const gwInjectEntry = injectedCallbacks.find((c) => c.deps.includes('typertGateway'))
    assert.ok(gwInjectEntry)
    gwInjectEntry.fn({
      typertGateway: proxiedGateway,
      get() { return undefined },
      effect(fn) {
        const cleanup = fn()
        if (typeof cleanup === 'function') cleanups.push(cleanup)
      },
    })
    assert.equal(mgr.workspaceBridge.attachedGateway, rawGateway, 'Must unwrap Cordis Service proxy via Symbol.for("cordis.original"), not Symbol.for("cordis.tracker")')

    // Wait briefly for async init, then run all effect disposers
    await new Promise((r) => setTimeout(r, 30))
    for (const cleanup of cleanups) {
      await cleanup()
    }
  }

  // 12. Remote Workspace synchronization, session federation (connected vs disconnected), remote deletion detection, and plugin diffing
  {
    assert.equal(makeLocalWorkspaceId('prod-box', 'ws-123'), 'remote:prod-box:ws-123')
    assert.deepEqual(parseLocalWorkspaceId('remote:prod-box:ws-123'), {
      host: 'prod-box',
      remoteWorkspaceId: 'ws-123',
    })
    assert.equal(parseLocalWorkspaceId('local-uuid-1234'), null)

    const normRec = normalizeSyncedWorkspaceRecord({
      host: 'prod-box',
      remoteWorkspaceId: 'ws-123',
      remotePath: '/home/ubuntu/backend',
      title: 'backend (prod-box) (prod-box)',
    })
    assert.equal(normRec.localWorkspaceId, 'remote:prod-box:ws-123')
    assert.equal(normRec.title, 'backend (prod-box) (prod-box)', 'Stored titles must be preserved verbatim')
    assert.equal(normRec.invalidated, false)

    const cfgWithCollapsed = normalizeHostConfig({ remotePort: 3080, localPort: 0, profile: 'web', pluginDiffCollapsed: true })
    assert.equal(cfgWithCollapsed.pluginDiffCollapsed, true)
    assert.deepEqual(validateHostConfigInput({ pluginDiffCollapsed: true }), { pluginDiffCollapsed: true })

    const tmpRoot = await mkdtemp(join(tmpdir(), 'dsh-rc-wsbridge-test-'))
    try {
      const sshConfigPath = join(tmpRoot, 'ssh_config')
      await writeFile(
        sshConfigPath,
        [
          'Host ws-box',
          '  HostName 198.51.100.88',
          '  User ubuntu',
        ].join('\n'),
        'utf8',
      )

      const profileDir = join(tmpRoot, 'profile')
      const localPluginDir = join(profileDir, 'node_modules', 'local-only-plugin')
      await mkdir(localPluginDir, { recursive: true })
      await writeFile(
        join(localPluginDir, 'package.json'),
        JSON.stringify({
          name: 'local-only-plugin',
          version: '1.0.0',
          dsh: { bundle: { patch: './cordis.patch.yml' } },
        }),
        'utf8',
      )
      await writeFile(
        join(profileDir, 'package.json'),
        JSON.stringify({
          name: 'dsh-profile-ws',
          private: true,
          dsh: { profile: { bundles: ['local-only-plugin', 'dsh-remote-ssh-connect'] } },
          dependencies: {
            'local-only-plugin': '1.0.0',
            'dsh-remote-ssh-connect': '1.0.0',
          },
        }),
        'utf8',
      )

      // Simulated remote workspaces & sessions state
      let remoteWorkspacesList = [
        {
          workspaceId: 'rws-alpha',
          path: '/home/ubuntu/alpha-service',
          title: 'alpha-service',
          sessionIds: ['session-remote-1', 'session-remote-2'],
          createdAt: '2026-11-18T10:00:00.000Z',
          updatedAt: '2026-11-18T12:00:00.000Z',
        },
        {
          workspaceId: 'rws-beta',
          path: '/home/ubuntu/beta-worker',
          title: 'beta-worker',
          sessionIds: ['session-remote-unwatched'],
          createdAt: '2026-11-18T09:00:00.000Z',
          updatedAt: '2026-11-18T11:00:00.000Z',
        },
      ]

      const remoteSessionsMap = new Map([
        ['session-remote-1', {
          sessionId: 'session-remote-1',
          title: 'Fix memory leak',
          cwd: '/home/ubuntu/alpha-service',
          running: false,
          blank: false,
          updatedAt: 1700000002000,
        }],
        ['session-remote-2', {
          sessionId: 'session-remote-2',
          title: 'Add metrics endpoint',
          cwd: '/home/ubuntu/alpha-service',
          running: true,
          blank: false,
          updatedAt: 1700000005000,
        }],
        ['session-remote-unwatched', {
          sessionId: 'session-remote-unwatched',
          title: 'Unwatched beta session',
          cwd: '/home/ubuntu/beta-worker',
          running: false,
          blank: false,
          updatedAt: 1700000009000,
        }],
      ])

      const remotePromptsReceived = []

      // Mock WebSocket factory for RemoteHostGatewayClient so we test the full stream + RPC federation deterministically
      class MockWs extends EventEmitter {
        constructor() {
          super()
          this.readyState = 0
          setTimeout(() => {
            this.readyState = 1
            this.emit('open')
          }, 5)
        }

        send(raw) {
          const msg = JSON.parse(raw)
          if (msg.type === 'open') {
            if (msg.endpoint === 'workspace/follow') {
              setTimeout(() => {
                this.emit('message', {
                  data: JSON.stringify({
                    type: 'item',
                    streamId: msg.streamId,
                    value: {
                      type: 'baseline',
                      value: {
                        items: remoteWorkspacesList,
                        archivedSessionIds: [],
                        pinnedSessionIds: ['session-remote-2'],
                      },
                    },
                  }),
                })
              }, 5)
            } else if (msg.endpoint === 'session/control') {
              setTimeout(() => {
                this.emit('message', {
                  data: JSON.stringify({
                    type: 'item',
                    streamId: msg.streamId,
                    value: {
                      type: 'baseline',
                      value: {
                        projections: {
                          'session-remote-1': { asOfSeq: 4, values: { title: 'Fix memory leak' } },
                        },
                      },
                    },
                  }),
                })
                // A live 0.2.2 projection frame: `changes` is an array of `{ key, val }` entries.
                this.emit('message', {
                  data: JSON.stringify({
                    type: 'item',
                    streamId: msg.streamId,
                    value: {
                      type: 'projection',
                      sessionId: 'session-remote-1',
                      seq: 7,
                      changes: [
                        { key: 'title', val: 'Fix memory leak v2' },
                        { key: 'running', val: true },
                      ],
                    },
                  }),
                })
              }, 5)
            } else if (msg.endpoint === '$events') {
              setTimeout(() => {
                this.emit('message', {
                  data: JSON.stringify({
                    type: 'item',
                    streamId: msg.streamId,
                    value: {
                      type: 'ready',
                      clientId: 'remote-client-1',
                      host: { home: '/home/ubuntu' },
                    },
                  }),
                })
              }, 5)
            } else if (msg.endpoint === 'session/follow') {
              const sid = msg.payload?.args?.address?.sessionId || msg.payload?.args?.sessionId
              setTimeout(() => {
                this.emit('message', {
                  data: JSON.stringify({
                    type: 'item',
                    streamId: msg.streamId,
                    value: {
                      type: 'snapshot',
                      sessionId: sid,
                      events: [{ seq: 0, type: 'user/message', text: 'Hello remote session' }],
                    },
                  }),
                })
                this.emit('message', {
                  data: JSON.stringify({
                    type: 'end',
                    streamId: msg.streamId,
                  }),
                })
              }, 5)
            }
          }
        }

        close() {
          this.readyState = 3
          this.emit('close', 1000, '')
        }
      }

      const mockFetch = async (urlStr, init = {}) => {
        const u = new URL(urlStr)
        if (init.method === 'GET' && u.pathname === '/connect') {
          return new Response(null, { status: 302, headers: { 'set-cookie': 'dsh-auth-ws=v2.api.mock; HttpOnly' } })
        }
        if (init.method === 'GET' && u.pathname === '/') {
          return new Response(null, {
            status: 303,
            headers: { 'set-cookie': 'dsh-auth-ws=v1.mock.sig; Path=/; HttpOnly' },
          })
        }
        if (init.method === 'POST' && u.pathname.startsWith('/api/')) {
          const body = JSON.parse(init.body)
          const endpoint = body.method
          const args = body.payload?.args ?? {}

          let value = null
          if (endpoint === 'session/list') {
            value = { items: [...remoteSessionsMap.values()] }
          } else if (endpoint === 'session/create') {
            const req = args.request ?? args
            const newId = 'session-remote-created-3'
            const newSummary = {
              sessionId: newId,
              title: 'New remote session',
              cwd: '/home/ubuntu/alpha-service',
              running: false,
              blank: true,
              updatedAt: Date.now(),
            }
            remoteSessionsMap.set(newId, newSummary)
            const ws = remoteWorkspacesList.find((w) => w.workspaceId === req.workspaceId)
            if (ws) ws.sessionIds = [newId, ...ws.sessionIds]
            value = { sessionId: newId }
          } else if (endpoint === 'session/prompt') {
            const req = args.request ?? args
            remotePromptsReceived.push(req)
            value = { accepted: true }
          } else if (endpoint === 'directoryPicker/list') {
            const reqPath = args.path ?? '/home/ubuntu'
            const crumbs = [
              { name: '/', path: '/', hidden: false },
              { name: 'home', path: '/home', hidden: false },
              { name: 'ubuntu', path: '/home/ubuntu', hidden: false },
            ]
            if (reqPath === '/home/ubuntu') {
              value = {
                path: '/home/ubuntu',
                home: '/home/ubuntu',
                crumbs,
                entries: [
                  { name: 'alpha-service', path: '/home/ubuntu/alpha-service', hidden: false },
                  { name: 'beta-worker', path: '/home/ubuntu/beta-worker', hidden: false },
                  { name: '.config', path: '/home/ubuntu/.config', hidden: true },
                ],
                truncated: false,
              }
            } else {
              value = {
                path: reqPath,
                home: '/home/ubuntu',
                crumbs: [...crumbs, { name: 'alpha-service', path: reqPath, hidden: false }],
                entries: [{ name: 'src', path: `${reqPath}/src`, hidden: false }],
                truncated: false,
              }
            }
          } else if (endpoint === 'directoryPicker/createDirectory') {
            value = `${String(args.path).replace(/\/+$/, '')}/${args.name}`
          } else if (endpoint === 'models/catalog') {
            value = {
              default: { provider: 'remote-provider', model: 'remote-model-v1' },
              routableProviders: ['remote-provider'],
              groups: [
                {
                  id: 'remote-provider',
                  name: 'Remote Provider',
                  models: [{ id: 'remote-model-v1', name: 'Remote Model v1' }],
                },
              ],
              failures: [],
            }
          } else if (endpoint === 'customLocalOnly/someAction') {
            return Response.json({
              type: 'server-response',
              rpcId: body.rpcId,
              result: {
                ok: false,
                error: {
                  code: 'gateway/invocation-unavailable',
                  message: 'no active Remote method exports this endpoint',
                  details: {},
                },
              },
            })
          } else if (endpoint === 'customLocalOnly/list') {
            return Response.json({
              type: 'server-response',
              rpcId: body.rpcId,
              result: {
                ok: false,
                error: {
                  code: 'gateway/invocation-unavailable',
                  message: 'no active Remote method exports this endpoint',
                  details: {},
                },
              },
            })
          }

          return Response.json({
            type: 'server-response',
            rpcId: body.rpcId,
            result: { ok: true, value },
          })
        }
        return new Response('not found', { status: 404 })
      }

      const mockSpawn = () => {
        const child = new EventEmitter()
        child.stdin = new PassThrough()
        child.stdout = new PassThrough()
        child.stderr = new PassThrough()
        child.exitCode = null
        child.killed = false
        child.kill = () => {
          child.killed = true
          child.exitCode = 0
          child.emit('close', 0)
        }

        setTimeout(() => {
          child.stdout.write(`${EVENT_PREFIX}{"type":"ready","url":"http://127.0.0.1:43210/?token=wstok","remotePort":3080,"localPort":43210,"profile":"web","pid":2222}\n`)
        }, 10)

        let lineBuf = ''
        child.stdin.on('data', (chunk) => {
          lineBuf += String(chunk)
          const lines = lineBuf.split('\n')
          lineBuf = lines.pop() ?? ''
          for (const rawLine of lines) {
            const cmd = rawLine.trim()
            if (cmd === 'SHUTDOWN') {
              child.exitCode = 0
              child.emit('close', 0)
              return
            }
            if (cmd.startsWith('RPC:')) {
              const req = JSON.parse(cmd.slice('RPC:'.length))
              if (req.method === 'list_plugins') {
                child.stdout.write(`${EVENT_PREFIX}${JSON.stringify({
                  type: 'rpc_result',
                  id: req.id,
                  ok: true,
                  value: {
                    plugins: [
                      {
                        name: 'remote-only-plugin',
                        version: '2.1.0',
                        title: { zh: '远端专属插件', en: 'Remote Only Plugin' },
                        enabled: true,
                        hasClientUi: true,
                        sourceKind: 'npm',
                      },
                    ],
                  },
                })}\n`)
              }
            }
          }
        })

        return child
      }

      const savedWorkspacesInStorage = new Map()
      let savedWorkspaceOrder = null
      const manager = new RemoteConnectionManager({
        sshConfigPath,
        localProfileDir: profileDir,
        dshVersion: '0.2.2-rc.3',
        spawnProcess: mockSpawn,
        fetchImpl: mockFetch,
        createWs: () => new MockWs(),
        onSaveWorkspace: async (id, rec) => {
          if (rec === null) savedWorkspacesInStorage.delete(id)
          else savedWorkspacesInStorage.set(id, rec)
        },
        onSaveWorkspaceOrder: async (order) => {
          savedWorkspaceOrder = [...order]
        },
      })

      await manager.init()
      try {
        // Connect to ws-box
        await manager.connectHost('ws-box', { waitForReady: true })

        // 1. List remote workspaces & verify plugin diffing (local-only-plugin vs remote-only-plugin, dsh-remote-ssh-connect excluded)
        const remoteWsRes = await manager.listRemoteWorkspaces('ws-box')
        assert.equal(remoteWsRes.workspaces.length, 2)
        assert.equal(remoteWsRes.workspaces[0].remoteWorkspaceId, 'rws-alpha')
        assert.equal(remoteWsRes.workspaces[0].synced, false)
        assert.deepEqual(
          remoteWsRes.pluginDiff.missingOnRemote.map((p) => p.name),
          ['local-only-plugin'],
        )
        assert.deepEqual(
          remoteWsRes.pluginDiff.missingOnLocal.map((p) => p.name),
          ['remote-only-plugin'],
        )

        // 2. Sync remote workspace `rws-alpha` to local
        const syncRes = await manager.syncRemoteWorkspace('ws-box', { remoteWorkspaceId: 'rws-alpha' })
        assert.equal(syncRes.synced, true)
        assert.equal(syncRes.workspace.localWorkspaceId, 'remote:ws-box:rws-alpha')
        assert.equal(savedWorkspacesInStorage.has('remote:ws-box:rws-alpha'), true)

        // Connected state: projected WorkspaceView must expose the remote workspace's sessionIds
        assert.deepEqual(syncRes.view.sessionIds, ['session-remote-1', 'session-remote-2'])

        // 3. Browse remote directories through the remote DSH's browse directory-picker primitives
        const homeListing = await manager.listRemoteDirectory('ws-box')
        assert.equal(homeListing.path, '/home/ubuntu')
        assert.equal(homeListing.home, '/home/ubuntu')
        assert.deepEqual(
          homeListing.entries.map((entry) => entry.name),
          ['alpha-service', 'beta-worker', '.config'],
        )
        assert.equal(homeListing.entries.find((entry) => entry.name === '.config').hidden, true)
        assert.deepEqual(homeListing.crumbs.map((crumb) => crumb.path), ['/', '/home', '/home/ubuntu'])
        assert.equal(homeListing.truncated, false)

        const nestedListing = await manager.listRemoteDirectory('ws-box', '/home/ubuntu/alpha-service')
        assert.deepEqual(nestedListing.entries.map((entry) => entry.path), ['/home/ubuntu/alpha-service/src'])

        const createdDir = await manager.createRemoteDirectory('ws-box', '/home/ubuntu', 'gamma-app')
        assert.equal(createdDir.path, '/home/ubuntu/gamma-app')
        assert.equal(createdDir.parent, '/home/ubuntu')

        // Native BrowseDirectoryPicker & dsh-workspace preserve leading/trailing whitespace in directory names verbatim
        const spacedDir = await manager.createRemoteDirectory('ws-box', '/home/ubuntu', ' trailing-space ')
        assert.equal(spacedDir.path, '/home/ubuntu/ trailing-space ')
        const spacedListing = await manager.listRemoteDirectory('ws-box', '/home/ubuntu/ trailing-space ')
        assert.equal(spacedListing.path, '/home/ubuntu/ trailing-space ')
        assert.deepEqual(
          normalizeRemoteDirectoryListing({
            path: '/home/ubuntu/ trailing-space ',
            home: '/home/ubuntu',
            entries: [{ name: ' child ', path: '/home/ubuntu/ trailing-space / child ', hidden: false }],
          }),
          {
            path: '/home/ubuntu/ trailing-space ',
            home: '/home/ubuntu',
            crumbs: [{ name: '/home/ubuntu/ trailing-space ', path: '/home/ubuntu/ trailing-space ', hidden: false }],
            entries: [{ name: ' child ', path: '/home/ubuntu/ trailing-space / child ', hidden: false }],
            truncated: false,
          },
        )
        assert.equal(
          normalizeSyncedWorkspaceRecord({
            host: 'ws-box',
            remoteWorkspaceId: 'ws-spaced',
            remotePath: '/home/ubuntu/ trailing-space ',
            title: ' trailing-space ',
          }).remotePath,
          '/home/ubuntu/ trailing-space ',
        )

        // A folder name stays one path segment, and an unconnected host is refused
        await assert.rejects(
          () => manager.createRemoteDirectory('ws-box', '/home/ubuntu', 'nested/name'),
          /single non-blank path segment/,
        )
        await assert.rejects(
          () => manager.listRemoteDirectory('ws-offline'),
          /must be connected before browsing remote directories/,
        )

        // Legacy argument envelope and malformed payloads degrade gracefully
        assert.deepEqual(
          normalizeRemoteDirectoryListing({ entries: [{ path: '/srv/app' }, null, { name: 'no-path' }], truncated: 'yes' }),
          {
            path: '',
            home: '',
            crumbs: [],
            entries: [{ name: 'app', path: '/srv/app', hidden: false }],
            truncated: true,
          },
        )

        // Live `session/control` projection frames carry `changes` as `{ key, val }[]` and must be applied by key
        {
          const deadline = Date.now() + 2000
          let proj
          while (Date.now() < deadline) {
            proj = manager.workspaceBridge.hostClients.get('ws-box')?.remoteProjections.get('session-remote-1')
            if (proj?.asOfSeq === 7) break
            await new Promise((r) => setTimeout(r, 10))
          }
          assert.equal(proj?.asOfSeq, 7)
          assert.deepEqual(proj.values, { title: 'Fix memory leak v2', running: true })
          assert.equal(Object.hasOwn(proj.values, '0'), false, 'Array indices must never leak into projection values')
          const combined = manager.workspaceBridge.getCombinedProjections({})
          assert.deepEqual(combined['session-remote-1'].values, { title: 'Fix memory leak v2', running: true })
        }
        assert.deepEqual(
          normalizeProjectionFrame({ sessionId: 's', seq: 3, changes: [{ key: 'b', val: 2 }, null, { val: 9 }] }),
          { type: 'projection', sessionId: 's', seq: 3, changes: [{ key: 'b', val: 2 }] },
        )
        assert.deepEqual(
          normalizeProjectionFrame({ sessionId: 's', seq: 1, key: 'title', value: 'x' }),
          { type: 'projection', sessionId: 's', seq: 1, changes: [{ key: 'title', val: 'x' }] },
          'Pre-0.2.2 single-key frames are converted to the array shape',
        )
        assert.equal(normalizeProjectionFrame({ sessionId: 's', changes: { title: 'x' } }), null)

        // Verify session/list RPC interception merges only sessions belonging to the synced workspace (not unwatched rws-beta)
        const listRpcRes = await manager.workspaceBridge.interceptRpc(
          'session/list',
          { args: {} },
          undefined,
          {},
          async () => ({
            ok: true,
            value: {
              items: [{ sessionId: 'local-session-1', title: 'Local task', updatedAt: 1700000001000 }],
            },
          }),
        )
        assert.equal(listRpcRes.ok, true)
        assert.deepEqual(
          listRpcRes.value.items.map((i) => i.sessionId),
          ['session-remote-2', 'session-remote-1', 'local-session-1'],
          'Only sessions from synced remote workspaces + local sessions should appear in session/list',
        )

        // Verify creating a new session in the synced remote workspace executes on the remote host
        const createRpcRes = await manager.workspaceBridge.interceptRpc(
          'session/create',
          { args: { request: { workspaceId: 'remote:ws-box:rws-alpha' } } },
          undefined,
          {},
          async () => { throw new Error('Should not call local session/create for remote workspace') },
        )
        assert.equal(createRpcRes.ok, true)
        assert.equal(createRpcRes.value.sessionId, 'session-remote-created-3')

        // Verify prompting the remote session forwards to the remote host
        const promptRpcRes = await manager.workspaceBridge.interceptRpc(
          'session/prompt',
          {
            args: {
              request: {
                sessionId: 'session-remote-created-3',
                content: [{ type: 'text', text: 'Run remote build' }],
                mode: 'queue',
              },
            },
          },
          undefined,
          {},
          async () => { throw new Error('Should not call local session/prompt for remote session') },
        )
        assert.equal(promptRpcRes.ok, true)
        assert.equal(remotePromptsReceived.length, 1)
        assert.equal(remotePromptsReceived[0].sessionId, 'session-remote-created-3')

        // Verify streaming session/follow for a remote session bridges from the remote WebSocket
        const streamIterable = await manager.workspaceBridge.interceptStream(
          'session/follow',
          { args: { address: { kind: 'session', sessionId: 'session-remote-1' } } },
          undefined,
          {},
          undefined,
          new AbortController(),
          undefined,
          async () => { throw new Error('Should not open local session/follow for remote session') },
        )
        const streamFrames = []
        for await (const frame of streamIterable) {
          streamFrames.push(frame)
        }
        assert.equal(streamFrames.length, 1)
        assert.equal(streamFrames[0].type, 'snapshot')
        assert.equal(streamFrames[0].sessionId, 'session-remote-1')

        // Verify graceful fallback when a local-only plugin calls a non-existent remote `/list` endpoint
        const fallbackListRes = await manager.workspaceBridge.interceptRpc(
          'customLocalOnly/list',
          { args: { sessionId: 'session-remote-1' } },
          undefined,
          {},
          async () => ({ ok: false }),
        )
        assert.deepEqual(fallbackListRes, { ok: true, value: [] })

        // Verify remote model catalog resolution for remote host & remote session while keeping local modelCatalog purely local
        const localCatalogIntercept = await manager.workspaceBridge.interceptRpc(
          'models/catalog',
          { args: {} },
          undefined,
          {},
          async () => ({ ok: true, value: 'local-catalog' }),
        )
        assert.equal(localCatalogIntercept, undefined, 'Local models/catalog must delegate to local Host without merging remote models')
        const targeted = await manager.workspaceBridge.interceptRpc('models/catalog', { args: { host: 'ws-box' } })
        assert.equal(targeted.value.default.model, 'remote-model-v1')

        const remoteSessionHost = manager.getSessionHost('session-remote-1')
        assert.equal(remoteSessionHost.host, 'ws-box')

        const remoteCatalogBySession = await manager.getRemoteModelCatalog({ sessionId: 'session-remote-1' })
        assert.equal(remoteCatalogBySession.host, 'ws-box')
        assert.equal(remoteCatalogBySession.catalog.default.model, 'remote-model-v1')
        assert.deepEqual(
          remoteCatalogBySession.catalog.groups.map((g) => g.id),
          ['remote-provider'],
        )

        // Verify interleaved drag-and-drop reordering between local and remote workspaces via workspace/insertBefore
        manager.workspaceBridge.localWorkspaceBaseline.items = [
          { workspaceId: 'local-ws-1', path: '/local/1', title: 'Local 1', sessionIds: [], createdAt: '', updatedAt: '' },
          { workspaceId: 'local-ws-2', path: '/local/2', title: 'Local 2', sessionIds: [], createdAt: '', updatedAt: '' },
        ]
        manager.workspaceBridge.loadInitialWorkspaceOrder(['local-ws-1', 'local-ws-2', 'remote:ws-box:rws-alpha'])

        const reorderRes = await manager.workspaceBridge.interceptRpc(
          'workspace/insertBefore',
          {
            args: {
              request: {
                workspaceId: 'remote:ws-box:rws-alpha',
                beforeWorkspaceId: 'local-ws-2',
              },
            },
          },
          undefined,
          {},
          async () => ({ ok: true, value: { workspaceIds: ['local-ws-1', 'local-ws-2'] } }),
        )
        assert.equal(reorderRes.ok, true)
        assert.deepEqual(
          reorderRes.value.workspaceIds,
          ['local-ws-1', 'remote:ws-box:rws-alpha', 'local-ws-2'],
          'Remote and local workspaces must support free interleaved drag-and-drop ordering',
        )
        assert.deepEqual(
          savedWorkspaceOrder,
          ['local-ws-1', 'remote:ws-box:rws-alpha', 'local-ws-2'],
        )

        // 3. Disconnect host -> remote workspace stays in Workspaces list, but its sessionIds become [] (sessions hidden)
        await manager.disconnectHost('ws-box')
        const viewsWhileDisconnected = manager.workspaceBridge.getProjectedWorkspaceViews()
        assert.equal(viewsWhileDisconnected.length, 1)
        assert.equal(viewsWhileDisconnected[0].workspaceId, 'remote:ws-box:rws-alpha')
        assert.deepEqual(
          viewsWhileDisconnected[0].sessionIds,
          [],
          'When remote host is disconnected, sessions under the remote workspace must not be viewable',
        )

        // 4. Simulate remote workspace `rws-alpha` being deleted on the remote host, then reconnect
        remoteWorkspacesList = [
          {
            workspaceId: 'rws-beta',
            path: '/home/ubuntu/beta-worker',
            title: 'beta-worker',
            sessionIds: [],
            createdAt: '2026-11-18T09:00:00.000Z',
            updatedAt: '2026-11-18T11:00:00.000Z',
          },
        ]
        await manager.connectHost('ws-box', { waitForReady: true })
        await new Promise((r) => setTimeout(r, 30))

        const hostListAfterDelete = await manager.listHosts()
        assert.equal(
          hostListAfterDelete.invalidatedWorkspaces.length,
          1,
          'Deleted remote workspace must be flagged in invalidatedWorkspaces to notify the user',
        )
        assert.equal(hostListAfterDelete.invalidatedWorkspaces[0].localWorkspaceId, 'remote:ws-box:rws-alpha')
        assert.equal(hostListAfterDelete.invalidatedWorkspaces[0].invalidationReason, 'deleted_on_remote')

        // User confirms removal of invalidated remote workspace
        const rmRes = await manager.removeSyncedWorkspace('remote:ws-box:rws-alpha')
        assert.equal(rmRes.removed, true)
        assert.equal(savedWorkspacesInStorage.has('remote:ws-box:rws-alpha'), false)
        assert.equal(manager.workspaceBridge.getProjectedWorkspaceViews().length, 0)

        await manager.disconnectHost('ws-box')
      } finally {
        await manager.dispose()
      }
    } finally {
      await rm(tmpRoot, { recursive: true, force: true })
    }
  }

  // 12b. Review hardening: approval gate, Node checksum pinning, upload method guard, follower fallback
  {
    for (const action of ['list_hosts', 'get_status', 'list_local_plugins', 'list_remote_workspaces', 'list_synced_workspaces']) {
      assert.equal(describeToolApproval({ action }), null, `${action} is read-only`)
    }
    for (const action of ['kill_remote_port', 'sync_plugin', 'pull_plugin', 'configure_host', 'connect', 'disconnect', 'open_browser', 'sync_workspace', 'remove_workspace', 'unknown_future_action']) {
      const approval = describeToolApproval({ action, host: 'box' })
      assert.ok(approval && approval.reason && approval.displayReason.en && approval.displayReason.zh, `${action} requires approval`)
    }
    assert.match(describeToolApproval({ action: 'sync_plugin', host: 'box', pluginName: 'p', force: true }).displayReason.en, /replacing/)
    assert.match(describeToolApproval({ action: 'pull_plugin', host: 'box', pluginName: 'p', force: true }).displayReason.en, /local profile, replacing/)

    // The tools/pre-execute listener returns `ask` for side-effecting calls and delegates otherwise.
    const listeners = []
    let registeredTool = null
    const fakeCtx = {
      inject(deps, cb) {
        if (deps.length === 1 && deps[0] === 'tools') {
          cb({
            effect: (fn) => fn(),
            on: (name, fn) => { if (name === 'tools/pre-execute') listeners.push(fn); return () => {} },
            tools: { register: (def) => { registeredTool = def; return () => {} } },
          })
        }
      },
    }
    registerAgentTool(fakeCtx, {})
    assert.equal(listeners.length, 1)

    // Every declared action is classified on purpose: reads run freely, every write has its own approval text.
    const readOnlyActions = new Set(['list_hosts', 'get_status', 'list_local_plugins', 'list_remote_workspaces', 'list_synced_workspaces'])
    const genericReason = describeToolApproval({ action: '__unclassified__' }).displayReason.en
    for (const action of registeredTool.parameters.properties.action.enum) {
      const approval = describeToolApproval({ action, host: 'box', pluginName: 'p' })
      if (readOnlyActions.has(action)) {
        assert.equal(approval, null, `${action} must run without approval`)
      } else {
        assert.ok(approval, `${action} writes state and must ask for approval`)
        assert.notEqual(approval.displayReason.en.replace(action, '__unclassified__'), genericReason, `${action} needs a dedicated approval description`)
      }
    }
    const allow = { kind: 'allow' }
    assert.equal(await listeners[0]({ name: 'remote_ssh_connect', arguments: { action: 'list_hosts' } }, async () => allow), allow)
    assert.equal(await listeners[0]({ name: 'other_tool', arguments: { action: 'kill_remote_port' } }, async () => allow), allow)
    const ask = await listeners[0]({ name: 'remote_ssh_connect', arguments: { action: 'kill_remote_port', host: 'box' } }, async () => allow)
    assert.equal(ask.kind, 'ask')

    const { script } = buildRemoteBootstrapScript({ dshVersion: '0.2.2-rc.5', remotePort: 3080, localPort: 54321 })
    assert.ok(script.includes(`NODE_SHA256_X64='${NODE_TARBALL_SHA256['v26.15.1'].x64}'`))
    assert.ok(script.includes(`NODE_SHA256_ARM64='${NODE_TARBALL_SHA256['v26.15.1'].arm64}'`))
    assert.ok(script.includes('ACTUAL_SHA256'))
    const unpinned = buildRemoteBootstrapScript({ dshVersion: '0.2.2-rc.5', remotePort: 3080, localPort: 54321, nodeFallbackVersion: 'v99.0.0' }).script
    assert.ok(unpinned.includes("NODE_SHA256_X64=''"), 'Unpinned Node versions carry no digest and are refused at install time')
    assert.throws(() => buildRemoteBootstrapScript({ dshVersion: '0.2.2-rc.5', remotePort: 3080, localPort: 54321, nodeFallbackVersion: "v1'; rm -rf ~" }))

    const bridge = new RemoteWorkspaceBridge({})
    assert.equal(await bridge.tryProxyRawHttpRequest({ url: '/api/session/uploadFileBinary?sessionId=x', method: 'GET', headers: {} }, {}), false)

    // Feed-follower fallback only applies while no merged follower stream is open (no echo duplicates).
    const pushed = []
    const localFollower = { push: (f) => pushed.push(f) }
    bridge.attachedWorkspaceFeed = { followers: new Set([localFollower]) }
    bridge._broadcastWorkspaceFrame({ type: 'upsert' })
    assert.equal(pushed.length, 1, 'Pre-existing follower receives remote frames while no merged stream exists')
    const merged = []
    bridge.workspaceFollowers.add({ push: (f) => merged.push(f), end: () => {} })
    bridge._broadcastWorkspaceFrame({ type: 'upsert' })
    assert.equal(pushed.length, 1, 'Local feed followers are skipped once a merged stream exists')
    assert.equal(merged.length, 1)
    bridge.dispose()
    assert.equal(bridge.attachedWorkspaceFeed, null)
  }

  // 13. MinimalWsClient real loopback RFC 6455 handshake & frame exchange test
  {
    const { createServer: createHttpServer } = await import('node:http')
    const { createHash } = await import('node:crypto')

    const receivedServerMessages = []
    let receivedCookieHeader = null

    const wsSockets = new Set()
    const wsServer = createHttpServer()
    wsServer.on('upgrade', (req, socket) => {
      wsSockets.add(socket)
      socket.on('close', () => wsSockets.delete(socket))
      receivedCookieHeader = req.headers.cookie
      const key = req.headers['sec-websocket-key']
      const accept = createHash('sha1')
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64')
      socket.write([
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '',
        '',
      ].join('\r\n'))

      // Send an unmasked server-to-client text frame right after handshake
      const greeting = Buffer.from(JSON.stringify({ hello: 'from-server' }), 'utf8')
      const outFrame = Buffer.allocUnsafe(2 + greeting.length)
      outFrame[0] = 0x81
      outFrame[1] = greeting.length
      greeting.copy(outFrame, 2)
      socket.write(outFrame)

      socket.on('data', (buf) => {
        if (buf.length < 6) return
        const opcode = buf[0] & 0x0f
        if (opcode === 0x01) {
          const len = buf[1] & 0x7f
          const mask = buf.subarray(2, 6)
          const payload = Buffer.allocUnsafe(len)
          for (let i = 0; i < len; i += 1) {
            payload[i] = buf[6 + i] ^ mask[i & 3]
          }
          receivedServerMessages.push(payload.toString('utf8'))
        }
      })
    })

    await new Promise((resolve) => wsServer.listen(0, '127.0.0.1', resolve))
    const port = wsServer.address().port
    try {
      const clientMessages = []
      const wsClient = new MinimalWsClient(`ws://127.0.0.1:${port}/api/remote.mux`, {
        headers: { Cookie: 'dsh-auth-test=123' },
      })

      await new Promise((resolve, reject) => {
        wsClient.once('open', resolve)
        wsClient.once('error', reject)
      })
      wsClient.on('message', (ev) => clientMessages.push(ev.data))
      wsClient.send(JSON.stringify({ type: 'open', streamId: 's1' }))

      await new Promise((r) => setTimeout(r, 40))
      assert.equal(receivedCookieHeader, 'dsh-auth-test=123')
      assert.equal(clientMessages.length, 1)
      assert.deepEqual(JSON.parse(clientMessages[0]), { hello: 'from-server' })
      assert.equal(receivedServerMessages.length, 1)
      assert.deepEqual(JSON.parse(receivedServerMessages[0]), { type: 'open', streamId: 's1' })
      wsClient.close()
    } finally {
      for (const s of wsSockets) s.destroy()
      await new Promise((resolve) => wsServer.close(resolve))
    }
  }

  // 14. Client bundle (`client.js`) registration and slot mounting verification
  {
    const clientCode = await readFile(join(process.cwd(), 'client.js'), 'utf8')
    let registeredModule = null
    const prevWindow = globalThis.window
    globalThis.window = {
      __ModuleLoader__: {
        load(def) {
          registeredModule = def
        },
      },
    }
    try {
      const fn = new Function(clientCode)
      fn()
      assert.ok(registeredModule, 'client.js must register with window.__ModuleLoader__.load')
      assert.equal(registeredModule.id, 'dsh-remote-ssh-connect')
      assert.equal(typeof registeredModule.factory, 'function')

      const mockReact = {
        Fragment: Symbol('Fragment'),
        createElement: (type, props, ...children) => ({ type, props, children }),
        useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
        useEffect: () => {},
        useCallback: (cb) => cb,
        useRef: (init) => ({ current: init }),
      }
      const stubComp = () => null
      const mockUiPrimitives = {
        Button: stubComp,
        Modal: stubComp,
        Tooltip: stubComp,
        IconCheckOutlineRegular: stubComp,
        IconChevronDownOutlineRegular: stubComp,
        IconChevronRightOutlineRegular: stubComp,
        IconEditOutlineRegular: stubComp,
        IconEyeOffOutlineRegular: stubComp,
        IconEyeOutlineRegular: stubComp,
        IconFolderCloseRegular: stubComp,
        IconFolderOpenRegular: stubComp,
        IconLinkOutlineRegular: stubComp,
        IconPlusOutlineRegular: stubComp,
        IconRefreshOutlineRegular: stubComp,
        IconRightUpOutlineRegular: stubComp,
      }
      const pluginExport = registeredModule.factory((spec) => {
        if (spec === 'react') return mockReact
        if (spec === 'react-dom') return { createPortal: (el) => el }
        if (spec === '@deepseek-ai/dsh-client-ui-primitives') return mockUiPrimitives
        throw new Error(`Unexpected require: ${spec}`)
      })
      assert.ok(pluginExport)
      assert.equal(typeof pluginExport.apply, 'function')

      const registeredSlots = []
      let registeredDicts = null
      const mockClientCtx = {
        effect: (cb) => cb(),
        locale: {
          register: (_ns, dicts) => {
            registeredDicts = dicts
            return () => {}
          },
          bind: () => (k) => k,
        },
        slots: {
          inject: (_slot, cb) => {
            const res = cb()
            if (res && typeof res[Symbol.iterator] === 'function') {
              for (const _ of res) { /* drain generator */ }
            }
            return () => {}
          },
          register: (spec, comp) => {
            registeredSlots.push({ spec, comp })
            return () => {}
          },
        },
        get: () => undefined,
      }
      pluginExport.apply(mockClientCtx)
      assert.deepEqual(
        registeredSlots.map((s) => s.spec.name),
        [
          'contextMenu.icon',
          'contextMenu.icon',
          'contextMenu.icon',
          'shell.overlay',
          'conversation.session.header.actions',
          'main',
          'sidebar.panellist',
        ],
      )
      assert.equal(registeredDicts?.en?.syncWorkspaceLabel, 'Remote workspace')
      assert.equal(registeredDicts?.zh?.syncWorkspaceLabel, '远程工作区')
      assert.equal(registeredDicts?.en?.btnCollapseDiff, 'Collapse')
      assert.equal(registeredDicts?.en?.btnExpandDiff, 'Expand')
      assert.equal(registeredDicts?.zh?.btnCollapseDiff, '收起')
      assert.equal(registeredDicts?.zh?.btnExpandDiff, '展开')
      assert.equal(registeredDicts?.en?.btnNewWorkspace, 'Add workspace')
      assert.equal(registeredDicts?.zh?.btnNewWorkspace, '添加工作区')
      assert.equal(registeredDicts?.en?.dirPickerTitle, 'Select Workspace Directory')
      assert.equal(registeredDicts?.zh?.dirPickerTitle, '选择工作区目录')
      assert.equal(registeredDicts?.zh?.dirPickerCreateIn, '在"{name}"中新建文件夹')
      assert.equal(registeredDicts?.en?.dirPickerCreateIn, 'New folder in "{name}"')
      assert.equal(registeredDicts?.zh?.dirPickerTruncated, '文件夹过多，仅显示开头部分。')
      assert.equal(registeredDicts?.en?.dirPickerTruncated, 'Too many folders to list; only the beginning is shown.')
      assert.equal(registeredDicts?.zh?.folderErrorTitle, '无法打开文件夹')
      assert.equal(registeredDicts?.en?.folderErrorTitle, 'Couldn’t open folder')
      assert.equal(registeredDicts?.zh?.folderErrorRetry, '重新选择')
      assert.equal(registeredDicts?.en?.folderErrorRetry, 'Choose again')
      assert.equal(registeredDicts?.zh?.wsSyncedNotice.includes('Workspaces'), false)
      assert.equal(registeredDicts?.zh?.pluginDiffVersionMismatch, '两端版本不同')
      assert.equal(registeredDicts?.en?.pluginDiffVersionMismatch, 'Different versions installed')
      assert.equal(registeredDicts?.zh?.btnSyncDiffPlugin, undefined)
      assert.equal(registeredDicts?.en?.btnSyncDiffPlugin, undefined)
      assert.equal(registeredDicts?.zh?.btnPushToRemote, undefined)
      assert.equal(registeredDicts?.en?.btnPushToRemote, undefined)
      assert.equal(
        clientCode.includes("callHost('remote-directories'"),
        true,
        'The remote directory dialog must list levels through the Host route',
      )
      assert.equal(
        clientCode.includes("callHost('create-remote-directory'"),
        true,
        'The remote directory dialog must create folders through the Host route',
      )
      assert.equal(
        clientCode.includes('dsh-rc-dir-dialog'),
        true,
        'The remote directory dialog must ship the built-in browser geometry',
      )
      assert.equal(clientCode.includes('dsh-rc-eye-btn'), true, 'AuthModal must use an inline eye icon button')
      assert.equal(
        clientCode.includes('onClose: () => {}'),
        false,
        'Modals must not bind a no-op onClose handler to a visible close button',
      )
      assert.equal(
        clientCode.includes('[data-row-key^="workspace:remote:"] > span:first-child::after'),
        true,
        'Remote workspaces in Workspaces list must render the VS Code-style remote corner badge',
      )

      // Verify that confirming PluginOverwriteModal immediately closes the modal and reflects
      // synchronization progress on the outer HostCard while the force sync RPC is still in flight.
      {
        const stateCells = []
        const refCells = []
        let cursor = 0
        let refCursor = 0
        const prevDoc = globalThis.document
        const prevFetch = globalThis.fetch
        globalThis.document = { baseURI: 'http://127.0.0.1:3080/' }
        const effectCleanups = []

        let resolveForceSync = null
        const fetchCalls = []
        globalThis.fetch = async (url, init) => {
          const body = init?.body ? JSON.parse(init.body) : {}
          fetchCalls.push({ url: String(url), body })
          if (String(url).endsWith('/list') || String(url).endsWith('/model-catalog')) {
            return {
              status: 200,
              async json() {
                return {
                  ok: true,
                  value: {
                    configExists: true,
                    dshVersion: '0.3.0-rc.2',
                    localPlugins: [{ name: 'demo-plugin', version: '2.0.0', sourceKind: 'npm', title: { en: 'Demo Plugin', zh: '演示插件' } }],
                    hosts: [{
                      alias: 'gpu-box',
                      hostName: '10.0.0.1',
                      user: 'ubuntu',
                      sshPort: 22,
                      status: 'connected',
                      activeLocalPort: 41000,
                      activeRemotePort: 3080,
                      activeProfile: 'web',
                      config: { remotePort: 3080, localPort: 0, profile: 'web' },
                    }],
                  },
                }
              },
            }
          }
          if (String(url).endsWith('/remote-workspaces')) {
            return {
              status: 200,
              async json() {
                return {
                  ok: true,
                  value: {
                    workspaces: [],
                    pluginDiff: {
                      missingOnRemote: [],
                      missingOnLocal: [],
                      versionMismatches: [{
                        name: 'demo-plugin',
                        localVersion: '2.0.0',
                        remoteVersion: '1.0.0',
                        sourceKind: 'npm',
                        title: { en: 'Demo Plugin', zh: '演示插件' },
                      }],
                    },
                  },
                }
              },
            }
          }
          if (String(url).endsWith('/sync-plugin')) {
            if (!body.force) {
              return {
                status: 200,
                async json() {
                  return {
                    ok: true,
                    value: {
                      status: 'confirm_required',
                      direction: 'push',
                      host: 'gpu-box',
                      profile: 'web',
                      pluginName: 'demo-plugin',
                      sourceKind: 'npm',
                      localVersion: '2.0.0',
                      remoteVersion: '1.0.0',
                    },
                  }
                },
              }
            }
            return new Promise((resolve) => {
              resolveForceSync = () => resolve({
                status: 200,
                async json() {
                  return {
                    ok: true,
                    value: {
                      status: 'synced',
                      direction: 'push',
                      host: 'gpu-box',
                      profile: 'web',
                      pluginName: 'demo-plugin',
                      sourceKind: 'npm',
                      localVersion: '2.0.0',
                      installedVersion: '2.0.0',
                      reinstalled: true,
                    },
                  }
                },
              })
            })
          }
          throw new Error(`Unexpected fetch URL in test: ${url}`)
        }

        try {
          const pendingEffects = []
          const effectDeps = []
          let effectCursor = 0
          const statefulReact = {
            Fragment: Symbol('Fragment'),
            createElement: (type, props, ...children) => ({
              type,
              props: props || {},
              children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false),
            }),
            useState: (init) => {
              const idx = cursor++
              if (!(idx in stateCells)) {
                stateCells[idx] = typeof init === 'function' ? init() : init
              }
              const setState = (next) => {
                stateCells[idx] = typeof next === 'function' ? next(stateCells[idx]) : next
              }
              return [stateCells[idx], setState]
            },
            useEffect: (cb, deps) => {
              const idx = effectCursor++
              const prev = effectDeps[idx]
              const changed = !prev || !deps || deps.length !== prev.length || deps.some((d, i) => d !== prev[i])
              if (changed) {
                effectDeps[idx] = deps
                pendingEffects.push(cb)
              }
            },
            useCallback: (cb) => cb,
            useRef: (init) => {
              const idx = refCursor++
              if (!(idx in refCells)) {
                refCells[idx] = { current: init }
              }
              return refCells[idx]
            },
          }
          const statefulPlugin = registeredModule.factory((spec) => {
            if (spec === 'react') return statefulReact
            if (spec === 'react-dom') return { createPortal: (el) => el }
            if (spec === '@deepseek-ai/dsh-client-ui-primitives') {
              return {
                ...mockUiPrimitives,
                Tooltip: 'Tooltip',
                Modal: 'Modal',
                Button: 'Button',
              }
            }
            throw new Error(`Unexpected require: ${spec}`)
          })
          const slots = []
          statefulPlugin.apply({
            effect: (cb) => cb(),
            locale: { register: () => () => {}, bind: () => (k) => k },
            slots: {
              inject: (_slot, cb) => {
                const res = cb()
                if (res && typeof res[Symbol.iterator] === 'function') {
                  for (const _ of res) { /* drain */ }
                }
                return () => {}
              },
              register: (spec, comp) => {
                slots.push({ spec, comp })
                return () => {}
              },
            },
            get: () => undefined,
          })
          const mainSlot = slots.find((s) => s.spec.name === 'main')
          assert.ok(mainSlot, 'main slot must be registered')

          const expandTree = (node) => {
            if (!node || typeof node !== 'object') return node
            if (typeof node.type === 'function') {
              const rendered = node.type({ ...node.props, children: node.children })
              return expandTree(rendered)
            }
            return {
              ...node,
              props: {
                ...node.props,
                footer: node.props?.footer ? expandTree(node.props.footer) : node.props?.footer,
              },
              children: (node.children || []).map(expandTree).flat(Infinity).filter(Boolean),
            }
          }
          const renderPanel = () => {
            cursor = 0
            refCursor = 0
            effectCursor = 0
            return expandTree(mainSlot.comp())
          }
          const flushEffects = async () => {
            while (pendingEffects.length > 0) {
              const fn = pendingEffects.shift()
              const cleanup = fn()
              if (typeof cleanup === 'function') effectCleanups.push(cleanup)
            }
            await new Promise((r) => setTimeout(r, 20))
          }
          const findNodes = (node, pred, acc = []) => {
            if (!node || typeof node !== 'object') return acc
            if (pred(node)) acc.push(node)
            if (node.props?.footer) findNodes(node.props.footer, pred, acc)
            for (const child of node.children || []) findNodes(child, pred, acc)
            return acc
          }

          // Initial render + effect pass loads /hosts, second render + effect pass loads /remote-workspaces
          renderPanel()
          await flushEffects()
          renderPanel()
          await flushEffects()
          let tree = renderPanel()
          const pushBtns = findNodes(
            tree,
            (n) => n.type === 'button' && n.props?.['data-sync-direction'] === 'push' && n.props?.className?.includes('dsh-rc-icon-btn'),
          )
          assert.equal(pushBtns.length, 1, 'versionMismatches must render the push direction icon button')

          // Step 1: Click push button -> calls sync-plugin with force: false -> opens PluginOverwriteModal
          await pushBtns[0].props.onClick()
          tree = renderPanel()
          const overwriteModals = findNodes(
            tree,
            (n) => n.props?.title === 'overwriteModalTitle' && n.props?.open === true,
          )
          assert.equal(overwriteModals.length, 1, 'PluginOverwriteModal must open on confirm_required')

          // Find the confirm button inside the modal footer
          const confirmBtns = findNodes(
            overwriteModals[0],
            (n) => n.props?.className === 'dsh-rc-danger-outline' && typeof n.props?.onClick === 'function',
          )
          assert.equal(confirmBtns.length, 1, 'PluginOverwriteModal must render the confirm button')

          // Step 2: Click confirm -> modal must close IMMEDIATELY while force: true sync is still pending!
          confirmBtns[0].props.onClick()
          tree = renderPanel()
          const modalsDuringSync = findNodes(
            tree,
            (n) => n.props?.title === 'overwriteModalTitle' && n.props?.open === true,
          )
          assert.equal(
            modalsDuringSync.length,
            0,
            'PluginOverwriteModal must close immediately upon clicking confirm without waiting for sync completion',
          )
          assert.equal(typeof resolveForceSync, 'function', 'force: true sync request must be in flight')

          // Outer HostCard must reflect synchronization progress while force: true request is in flight
          const busyPushBtns = findNodes(
            tree,
            (n) => n.type === 'button' && n.props?.['data-sync-direction'] === 'push' && n.props?.['data-busy'] === 'true',
          )
          assert.equal(busyPushBtns.length, 1, 'Outer direction button must show data-busy="true" while syncing')
          const diffSyncStatuses = findNodes(
            tree,
            (n) => n.props?.className === 'dsh-rc-diff-sync-status',
          )
          assert.equal(diffSyncStatuses.length, 1, 'Outer version-mismatch row must display syncing status text')

          // Step 3: Complete the force: true sync -> busy state clears and notice appears on HostCard
          resolveForceSync()
          await new Promise((r) => setTimeout(r, 20))
          tree = renderPanel()
          const busyAfterDone = findNodes(
            tree,
            (n) => n.type === 'button' && n.props?.['data-busy'] === 'true',
          )
          assert.equal(busyAfterDone.length, 0, 'Busy state must clear after force sync completes')
          const notices = findNodes(
            tree,
            (n) => n.props?.className === 'dsh-rc-notice',
          )
          assert.equal(notices.length, 1, 'Success notice must render on the outer HostCard after force sync')
        } finally {
          while (effectCleanups.length > 0) {
            const cleanup = effectCleanups.pop()
            try { cleanup() } catch {}
          }
          if (prevDoc === undefined) delete globalThis.document
          else globalThis.document = prevDoc
          if (prevFetch === undefined) delete globalThis.fetch
          else globalThis.fetch = prevFetch
        }
      }

      assert.equal(validateHostAlias('prod-gpu'), 'prod-gpu')
      assert.throws(() => validateHostAlias('-oProxyCommand=evil'), /cannot start with "-"/)
      assert.throws(() => validateHostAlias('bad:host'), /forbidden characters/)
      assert.throws(() => validateHostAlias('bad host'), /forbidden characters/)
    } finally {
      if (prevWindow === undefined) delete globalThis.window
      else globalThis.window = prevWindow
    }
  }

  console.log('All unit and integration assertions passed!')
}

await runTests()
