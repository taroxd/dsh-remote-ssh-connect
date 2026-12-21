// Client half of dsh-remote-ssh-connect:
// 1. Registers "SSH connect" in the left navigation sidebar and renders the SSH Management Panel.
// 2. Supports listing and synchronizing remote workspaces directly into the built-in DSH Workspaces list,
//    allowing free drag-and-drop mixed ordering of local and remote workspaces and rendering a VS Code-style
//    remote corner badge on remote workspace folder icons.
// 3. Synchronizes each remote workspace's selectable model catalog from its connected remote host.
// 4. Provides collapsible Local & remote plugin difference hints with long-term persisted collapse/expand state,
//    and an inline eye icon toggle on the SSH password/secret authentication input.
// Uses official --dsw-alias-* theme tokens and the platform-seeded @deepseek-ai/dsh-client-ui-primitives module.

window.__ModuleLoader__.load({
  id: 'dsh-remote-ssh-connect',
  factory(require) {
    const React = require('react')
    const {
      Button,
      Modal,
      Tooltip,
      IconCheckOutlineRegular,
      IconChevronDownOutlineRegular,
      IconChevronRightOutlineRegular,
      IconEditOutlineRegular,
      IconEyeOffOutlineRegular,
      IconEyeOutlineRegular,
      IconFolderCloseRegular,
      IconFolderOpenRegular,
      IconLinkOutlineRegular,
      IconPlusOutlineRegular,
      IconRefreshOutlineRegular,
      IconRightUpOutlineRegular,
    } = require('@deepseek-ai/dsh-client-ui-primitives')
    const h = React.createElement

    const NS = 'dshRemoteSshConnect'
    const PANEL_ID = 'remote-ssh-connect'
    const REMOTE_WS_PREFIX = 'remote:'
    const CORDIS_ORIGINAL = Symbol.for('cordis.original')
    const COLLAPSED_DIFF_STORAGE_KEY = 'dsh.remoteSshConnect.collapsedPluginDiffs.v1'

    function unwrapCordisService(svc) {
      if (!svc || typeof svc !== 'object') return svc
      try {
        const orig = svc[CORDIS_ORIGINAL]
        if (orig && typeof orig === 'object' && orig !== svc) return orig
      } catch {}
      return svc
    }

    function parseLocalWorkspaceId(workspaceId) {
      if (typeof workspaceId !== 'string' || !workspaceId.startsWith(REMOTE_WS_PREFIX)) {
        return null
      }
      const rest = workspaceId.slice(REMOTE_WS_PREFIX.length)
      const idx = rest.indexOf(':')
      if (idx <= 0 || idx === rest.length - 1) return null
      return {
        host: rest.slice(0, idx),
        remoteWorkspaceId: rest.slice(idx + 1),
      }
    }

    function loadPersistedCollapsedDiffs() {
      const map = new Map()
      try {
        const raw = typeof localStorage !== 'undefined'
          ? localStorage.getItem(COLLAPSED_DIFF_STORAGE_KEY)
          : null
        if (raw) {
          const parsed = JSON.parse(raw)
          if (parsed && typeof parsed === 'object') {
            for (const [k, v] of Object.entries(parsed)) {
              if (typeof v === 'boolean') map.set(k, v)
            }
          }
        }
      } catch {}
      return map
    }

    function savePersistedCollapsedDiffs(map) {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(COLLAPSED_DIFF_STORAGE_KEY, JSON.stringify(Object.fromEntries(map)))
        }
      } catch {}
    }

    const zh = {
      _lang: 'zh',
      panel: 'SSH 连接',
      title: 'SSH 远端连接',
      subtitle: '连接 ~/.ssh/config 中的 Linux 主机，同步插件与远程工作区',
      refresh: '刷新',
      dshVersionBadge: 'DSH {version}',
      summaryCounts: '共 {total} 台主机 · {connected} 台已连接',
      loading: '正在读取主机列表…',
      loadError: '读取主机列表失败：{message}',
      retry: '重试',
      emptyNoConfig: '未找到 ~/.ssh/config，请先在其中添加要连接的 Linux 主机',
      emptyNoHosts: '~/.ssh/config 中没有可连接的主机',

      statusConnected: '已连接',
      statusConnecting: '连接中',
      statusDisconnecting: '断开中',
      statusDisconnected: '未连接',
      statusError: '连接异常',

      phase_connecting_ssh: '正在连接 SSH…',
      phase_awaiting_auth: '等待身份认证…',
      phase_checking_port: '正在检查远端端口…',
      phase_checking_node: '正在检查远端 Node.js 环境…',
      phase_installing_node: '正在远端安装 Node.js…',
      phase_installing_pnpm: '正在远端安装 pnpm…',
      phase_checking_dsh: '正在检查远端 DSH {version}…',
      phase_installing_dsh: '正在远端安装 DSH {version}…',
      phase_starting_dsh: '正在启动远端 DSH…',
      phase_ready: '远端 DSH 运行中',

      btnConnect: '连接',
      btnDisconnect: '断开',
      btnCancelConnect: '取消',
      btnSettings: '设置',
      btnHideSettings: '收起设置',
      btnSaveConfig: '保存',
      btnSavingConfig: '保存中…',
      configSavedNotice: '已保存',
      btnEnterAuth: '身份认证',
      close: '关闭',

      fieldRemotePort: '远端端口',
      fieldRemotePortHint: '默认 3080',
      fieldLocalPort: '本地端口',
      fieldLocalPortHint: '0 表示自动分配',
      fieldProfile: '远端 Profile',
      fieldProfileHint: '默认 web，不存在时自动创建',

      tunnelLabel: '端口映射',
      tunnelValue: '本地 {localPort} → 远端 {remotePort}',
      activeProfileLabel: 'Profile',
      activeProfileInitTag: '已初始化',
      remoteUrlLabel: '访问地址',
      btnCopyUrl: '复制',
      urlCopied: '已复制',
      nextConfigNotice: '新设置将在下次连接时生效（远端 {remotePort} · 本地 {localPort} · {profile}）',

      syncPluginLabel: '本地插件',
      syncPluginNoLocal: '暂无可同步的本地插件',
      sourceKind_npm: 'npm',
      sourceKind_github: 'GitHub',
      sourceKind_local: '本地目录',
      btnSyncPlugin: '同步到远端',
      btnSyncingPlugin: '同步中…',
      syncSuccessFresh: '已将 {name} (v{version}) 同步到远端',
      syncSuccessReinstalled: '已在远端覆盖安装 {name} (v{version})',
      syncRestartRequired: '请重新连接主机使更改生效',

      syncWorkspaceLabel: '远程工作区',
      syncWorkspaceLoading: '正在加载工作区…',
      syncWorkspaceEmpty: '暂无远程工作区',
      syncWorkspaceOptionFmt: '{title} ({path} · {sessions}{syncedTag})',
      sessionsCountOne: '{count} 个会话',
      sessionsCountOther: '{count} 个会话',
      syncWorkspaceSyncedTag: ' · 已同步',
      btnSyncWorkspace: '同步到本地',
      btnSyncingWorkspace: '同步中…',
      btnRefreshWorkspaces: '刷新',
      btnNewWorkspace: '添加工作区',
      wsSyncedNotice: '已将远程工作区“{title}”添加至工作区列表',
      newWorkspaceNotice: '已添加远程工作区“{title}”',
      folderErrorTitle: '无法打开文件夹',
      folderErrorRetry: '重新选择',

      dirPickerTitle: '选择工作区目录',
      dirPickerHome: '主目录',
      dirPickerEditPath: '编辑路径',
      dirPickerNewFolder: '新建文件夹',
      dirPickerFolderName: '文件夹名称',
      dirPickerCreateIn: '在"{name}"中新建文件夹',
      dirPickerUntitledFolder: '未命名文件夹',
      dirPickerCreate: '创建',
      dirPickerCancel: '取消',
      dirPickerOpen: '打开',
      dirPickerLoading: '加载中…',
      dirPickerTruncated: '文件夹过多，仅显示开头部分。',
      dirPickerShowHidden: '显示隐藏文件',

      pluginDiffTitle: '插件差异',
      pluginDiffMissingOnRemote: '远端未安装（点击同步到远端）',
      pluginDiffMissingOnLocal: '本地未安装（点击同步到本地）',
      pluginDiffVersionMismatch: '两端版本不同',
      diffVersionPair: '{name}：本地 v{localVersion} · 远端 v{remoteVersion}',
      diffPushTitle: '同步 {name} 到远端 {host}',
      diffPullTitle: '从远端 {host} 同步 {name} 到本地',
      pullSuccessFresh: '已将 {name} (v{version}) 同步到本地',
      pullSuccessReinstalled: '已在本地覆盖安装 {name} (v{version})',
      pullRestartRequired: '请重启 DSH 使更改生效',
      errHostRouteMissing: '插件已更新，请重启本地 DSH 后重试',
      btnCollapseDiff: '收起',
      btnExpandDiff: '展开',

      sidebarConnectHost: '连接主机',
      sidebarConnectingHost: '连接中…',
      menuConnectHost: '连接远程主机 ({host})',
      menuDisconnectHost: '断开远程主机 ({host})',
      menuOpenRemoteNative: '在浏览器中打开远端 DSH ({host})',
      headerRemoteBadge: '远端: {host}',
      headerOpenRemoteNative: '在浏览器打开',

      invalidWsModalTitle: '远程工作区不存在',
      invalidWsModalDesc: '远端已不存在工作区“{title}”，确认后将从工作区列表中移除。',
      invalidWsHostLabel: '远程主机',
      invalidWsPathLabel: '远端路径',
      btnConfirmRemoveInvalidWs: '删除工作区',
      btnRemovingInvalidWs: '正在删除工作区…',

      overwriteModalTitle: '确认覆盖远端插件？',
      overwriteModalDesc: '远端 {host} 已安装不同版本的 {name}，继续将卸载远端当前版本并安装本地版本。',
      pullOverwriteModalTitle: '确认覆盖本地插件？',
      pullOverwriteModalDesc: '本地已安装不同版本的 {name}，继续将卸载本地当前版本并安装远端 {host} 上的版本。',
      overwriteDirectionLabel: '同步方向',
      directionPush: '本地 → 远端 {host}',
      directionPull: '远端 {host} → 本地',
      overwriteLocalInstalledLabel: '当前本地版本',
      overwriteRemoteSourceVerLabel: '待安装远端版本',
      overwriteRemoteVerLabel: '当前远端版本',
      overwriteLocalVerLabel: '待安装本地版本',
      overwriteSourceLabel: '来源',
      btnConfirmOverwrite: '覆盖安装',
      btnConfirmingOverwrite: '安装中…',
      btnCancelOverwrite: '取消',

      portConflictTitle: '远端端口 {port} 已被占用',
      portConflictDescWithProcess: '占用进程：PID {pid}{cmd}。可终止该进程，或改用其他远端端口。',
      portConflictDescGeneric: '可终止占用该端口的进程，或改用其他远端端口。',
      btnKillOccupantAndReconnect: '终止进程并重连',
      btnKillingOccupant: '终止中…',
      quickPortLabel: '新端口',
      btnChangePortAndReconnect: '更换并重连',
      btnChangePortOnly: '仅保存',

      localPortConflictTitle: '本地端口 {port} 已被占用',
      localPortConflictDesc: '请改为自动分配端口，或在设置中更换其他本地端口。',
      btnAutoLocalPortAndReconnect: '自动分配端口并重连',

      authModalTitle: 'SSH 身份认证 — {host}',
      authInputPlaceholderPassword: '请输入密码',
      authInputPlaceholderOtp: '请输入动态口令 / 验证码',
      authInputPlaceholderPassphrase: '请输入私钥口令',
      authInputPlaceholderConfirm: '请输入 yes 或 no',
      authInputPlaceholderGeneric: '请输入认证信息',
      authShowSecret: '显示密钥',
      authHideSecret: '隐藏密钥',
      btnAuthSubmit: '提交',
      btnAuthSubmitting: '正在提交…',
      btnAuthCancel: '取消',
    }

    const en = {
      _lang: 'en',
      panel: 'SSH connect',
      title: 'Remote SSH connections',
      subtitle: 'Connect to Linux hosts from ~/.ssh/config and sync plugins and workspaces',
      refresh: 'Refresh',
      dshVersionBadge: 'DSH {version}',
      summaryCounts: '{total} hosts · {connected} connected',
      loading: 'Loading hosts…',
      loadError: 'Failed to load hosts: {message}',
      retry: 'Retry',
      emptyNoConfig: '~/.ssh/config not found. Add your Linux hosts there to get started.',
      emptyNoHosts: 'No hosts found in ~/.ssh/config.',

      statusConnected: 'Connected',
      statusConnecting: 'Connecting',
      statusDisconnecting: 'Disconnecting',
      statusDisconnected: 'Disconnected',
      statusError: 'Error',

      phase_connecting_ssh: 'Connecting over SSH…',
      phase_awaiting_auth: 'Waiting for authentication…',
      phase_checking_port: 'Checking remote port…',
      phase_checking_node: 'Checking remote Node.js…',
      phase_installing_node: 'Installing Node.js on remote…',
      phase_installing_pnpm: 'Installing pnpm on remote…',
      phase_checking_dsh: 'Checking remote DSH {version}…',
      phase_installing_dsh: 'Installing DSH {version} on remote…',
      phase_starting_dsh: 'Starting remote DSH…',
      phase_ready: 'Remote DSH running',

      btnConnect: 'Connect',
      btnDisconnect: 'Disconnect',
      btnCancelConnect: 'Cancel',
      btnSettings: 'Settings',
      btnHideSettings: 'Hide settings',
      btnSaveConfig: 'Save',
      btnSavingConfig: 'Saving…',
      configSavedNotice: 'Saved',
      btnEnterAuth: 'Authenticate',
      close: 'Close',

      fieldRemotePort: 'Remote port',
      fieldRemotePortHint: 'Default 3080',
      fieldLocalPort: 'Local port',
      fieldLocalPortHint: '0 to assign automatically',
      fieldProfile: 'Remote profile',
      fieldProfileHint: 'Default web; created automatically if missing',

      tunnelLabel: 'Port forwarding',
      tunnelValue: 'Local {localPort} → remote {remotePort}',
      activeProfileLabel: 'Profile',
      activeProfileInitTag: 'Initialized',
      remoteUrlLabel: 'Local URL',
      btnCopyUrl: 'Copy',
      urlCopied: 'Copied',
      nextConfigNotice: 'New settings apply on reconnect (remote {remotePort} · local {localPort} · {profile})',

      syncPluginLabel: 'Local plugin',
      syncPluginNoLocal: 'No local plugins to sync',
      sourceKind_npm: 'npm',
      sourceKind_github: 'GitHub',
      sourceKind_local: 'local directory',
      btnSyncPlugin: 'Sync to remote',
      btnSyncingPlugin: 'Syncing…',
      syncSuccessFresh: 'Synced {name} (v{version}) to remote',
      syncSuccessReinstalled: 'Reinstalled {name} (v{version}) on remote',
      syncRestartRequired: 'Reconnect the host to apply the change.',

      syncWorkspaceLabel: 'Remote workspace',
      syncWorkspaceLoading: 'Loading workspaces…',
      syncWorkspaceEmpty: 'No remote workspaces',
      syncWorkspaceOptionFmt: '{title} ({path} · {sessions}{syncedTag})',
      sessionsCountOne: '{count} session',
      sessionsCountOther: '{count} sessions',
      syncWorkspaceSyncedTag: ' · synced',
      btnSyncWorkspace: 'Sync to local',
      btnSyncingWorkspace: 'Syncing…',
      btnRefreshWorkspaces: 'Refresh',
      wsSyncedNotice: 'Added remote workspace “{title}” to the workspace list',
      btnNewWorkspace: 'Add workspace',
      newWorkspaceNotice: 'Added remote workspace “{title}”',
      folderErrorTitle: 'Couldn’t open folder',
      folderErrorRetry: 'Choose again',

      dirPickerTitle: 'Select Workspace Directory',
      dirPickerHome: 'Home',
      dirPickerEditPath: 'Edit path',
      dirPickerNewFolder: 'New folder',
      dirPickerFolderName: 'Folder name',
      dirPickerCreateIn: 'New folder in "{name}"',
      dirPickerUntitledFolder: 'Untitled folder',
      dirPickerCreate: 'Create',
      dirPickerCancel: 'Cancel',
      dirPickerOpen: 'Open',
      dirPickerLoading: 'Loading…',
      dirPickerTruncated: 'Too many folders to list; only the beginning is shown.',
      dirPickerShowHidden: 'Show hidden files',

      pluginDiffTitle: 'Plugin differences',
      pluginDiffMissingOnRemote: 'Not installed on remote (click to sync)',
      pluginDiffMissingOnLocal: 'Not installed locally (click to sync)',
      pluginDiffVersionMismatch: 'Different versions installed',
      diffVersionPair: '{name}: local v{localVersion} · remote v{remoteVersion}',
      diffPushTitle: 'Sync {name} to {host}',
      diffPullTitle: 'Sync {name} from {host} to local',
      pullSuccessFresh: 'Synced {name} (v{version}) to local',
      pullSuccessReinstalled: 'Reinstalled {name} (v{version}) locally',
      pullRestartRequired: 'Restart DSH to apply the change.',
      errHostRouteMissing: 'Plugin updated — restart DSH and try again',
      btnCollapseDiff: 'Collapse',
      btnExpandDiff: 'Expand',

      sidebarConnectHost: 'Connect host',
      sidebarConnectingHost: 'Connecting…',
      menuConnectHost: 'Connect remote host ({host})',
      menuDisconnectHost: 'Disconnect remote host ({host})',
      menuOpenRemoteNative: 'Open remote DSH in browser ({host})',
      headerRemoteBadge: 'Remote: {host}',
      headerOpenRemoteNative: 'Open in browser',

      invalidWsModalTitle: 'Remote workspace not found',
      invalidWsModalDesc: 'Workspace “{title}” no longer exists on the remote host. Confirm to remove it from the workspace list.',
      invalidWsHostLabel: 'Remote host',
      invalidWsPathLabel: 'Remote path',
      btnConfirmRemoveInvalidWs: 'Delete workspace',
      btnRemovingInvalidWs: 'Deleting workspace…',

      overwriteModalTitle: 'Replace plugin on remote?',
      overwriteModalDesc: '{host} already has a different version of {name}. Continuing replaces it with your local copy.',
      pullOverwriteModalTitle: 'Replace local plugin?',
      pullOverwriteModalDesc: '{name} is already installed locally at a different version. Continuing replaces it with the copy from {host}.',
      overwriteDirectionLabel: 'Direction',
      directionPush: 'Local → remote {host}',
      directionPull: 'Remote {host} → local',
      overwriteLocalInstalledLabel: 'Current local version',
      overwriteRemoteSourceVerLabel: 'Remote version to install',
      overwriteRemoteVerLabel: 'Current remote version',
      overwriteLocalVerLabel: 'Local version to install',
      overwriteSourceLabel: 'Source',
      btnConfirmOverwrite: 'Replace',
      btnConfirmingOverwrite: 'Replacing…',
      btnCancelOverwrite: 'Cancel',

      portConflictTitle: 'Remote port {port} is in use',
      portConflictDescWithProcess: 'Occupied by PID {pid}{cmd}. Terminate the process or switch to another port.',
      portConflictDescGeneric: 'Terminate the occupying process or switch to another remote port.',
      btnKillOccupantAndReconnect: 'Terminate & reconnect',
      btnKillingOccupant: 'Terminating…',
      quickPortLabel: 'New port',
      btnChangePortAndReconnect: 'Switch & reconnect',
      btnChangePortOnly: 'Save only',

      localPortConflictTitle: 'Local port {port} is in use',
      localPortConflictDesc: 'Switch to automatic port assignment or choose another local port in Settings.',
      btnAutoLocalPortAndReconnect: 'Assign port automatically & reconnect',

      authModalTitle: 'SSH authentication — {host}',
      authInputPlaceholderPassword: 'Enter password',
      authInputPlaceholderOtp: 'Enter verification code',
      authInputPlaceholderPassphrase: 'Enter key passphrase',
      authInputPlaceholderConfirm: 'Enter yes or no',
      authInputPlaceholderGeneric: 'Enter response',
      authShowSecret: 'Show secret',
      authHideSecret: 'Hide secret',
      btnAuthSubmit: 'Submit',
      btnAuthSubmitting: 'Submitting…',
      btnAuthCancel: 'Cancel',
    }

    const GLOBAL_SIDEBAR_CSS = `
/* VS Code remote-explorer style circular corner badge on remote workspace folder icons */
[data-row-key^="workspace:remote:"] > span:first-child {
  position: relative;
}
[data-row-key^="workspace:remote:"] > span:first-child::before {
  content: "";
  position: absolute;
  right: -2px;
  bottom: 0.5px;
  width: 9.5px;
  height: 9.5px;
  border-radius: 50%;
  background-color: var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-base));
  pointer-events: none;
  z-index: 1;
}
[data-row-key^="workspace:remote:"]:hover > span:first-child::before {
  background-color: var(--dsw-alias-interactive-bg-hover);
}
[data-row-key^="workspace:remote:"] > span:first-child::after {
  content: "";
  position: absolute;
  right: -1.5px;
  bottom: 1px;
  width: 8.5px;
  height: 8.5px;
  background-color: currentColor;
  -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none'%3E%3Ccircle cx='8' cy='8' r='6.75' stroke='black' stroke-width='1.45'/%3E%3Cpath d='M4.7 7.1L7.2 9.5L4.7 11.9' stroke='black' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3Cpath d='M11.3 4.1L8.8 6.5L11.3 8.9' stroke='black' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none'%3E%3Ccircle cx='8' cy='8' r='6.75' stroke='black' stroke-width='1.45'/%3E%3Cpath d='M4.7 7.1L7.2 9.5L4.7 11.9' stroke='black' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3Cpath d='M11.3 4.1L8.8 6.5L11.3 8.9' stroke='black' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  -webkit-mask-size: 8.5px 8.5px;
  mask-size: 8.5px 8.5px;
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
  -webkit-mask-position: center;
  mask-position: center;
  pointer-events: none;
  z-index: 2;
}

/* Display the remote host alias as a visual suffix on the sidebar row without polluting the underlying workspace title */
[data-row-key^="workspace:remote:"] [data-rc-host-label]::after {
  content: " (" attr(data-rc-host-label) ")";
}

/* When a remote workspace's host is disconnected, keep the folder icon visible on hover (no sessions to expand) */
[data-row-key^="workspace:remote:"][data-rc-status="disconnected"]:hover > span:first-child,
[data-row-key^="workspace:remote:"][data-rc-status="connecting"]:hover > span:first-child,
[data-row-key^="workspace:remote:"][data-rc-status="error"]:hover > span:first-child {
  display: inline-flex !important;
}
[data-row-key^="workspace:remote:"][data-rc-status="disconnected"]:hover > span:nth-child(2),
[data-row-key^="workspace:remote:"][data-rc-status="connecting"]:hover > span:nth-child(2),
[data-row-key^="workspace:remote:"][data-rc-status="error"]:hover > span:nth-child(2) {
  display: none !important;
}

/* Hide the built-in New Session button on disconnected remote workspaces and show the Connect Host button instead */
[data-row-key^="workspace:remote:"]:not([data-rc-status="connected"]) > span:last-child > *:not(:first-child):not(.dsh-rc-inline-connect-btn) {
  display: none !important;
}
/* Mirrors the built-in sidebar row icon button: no hover background, icon color only. */
.dsh-rc-inline-connect-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  margin: -4px;
  padding: 0;
  border: none;
  border-radius: var(--dsw-radius-xs, 4px);
  background: none;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}
.dsh-rc-inline-connect-btn:focus-visible {
  outline-offset: -2px;
}
.dsh-rc-inline-connect-btn:hover:not(:disabled) {
  background: none;
  color: var(--dsw-alias-label-primary);
}
.dsh-rc-inline-connect-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.dsh-rc-header-pill,
.dsh-rc-btn,
.dsh-rc-icon-btn,
.dsh-rc-diff-toggle-btn,
.dsh-rc-diff-sync-btn,
.dsh-rc-input,
.dsh-rc-select {
  font-family: inherit;
}
.dsh-rc-header-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  font-size: 11.5px;
  font-weight: 500;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  text-decoration: none;
  cursor: pointer;
}
.dsh-rc-header-pill:hover {
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
}
`

    const PAGE_CSS = `
.dsh-rc-page {
  --rc-inset: clamp(20px, 4vw, 44px);
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  height: 100%;
  width: 100%;
  padding: 0 var(--rc-inset);
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  overflow-y: auto;
}
.dsh-rc-container {
  width: 100%;
  max-width: 860px;
  margin: 0 auto;
  padding: 28px 0 48px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.dsh-rc-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.dsh-rc-heading {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.dsh-rc-title {
  margin: 0;
  font-size: 20px;
  font-weight: 500;
  line-height: 1.35;
  color: var(--dsw-alias-label-primary);
}
.dsh-rc-subtitle {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}
.dsh-rc-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.dsh-rc-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary);
}
.dsh-rc-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border-radius: 8px;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: opacity 0.15s ease, background 0.15s ease, border-color 0.15s ease;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  text-decoration: none;
  box-sizing: border-box;
  white-space: nowrap;
}
.dsh-rc-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-2);
}
.dsh-rc-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.dsh-rc-btn-primary {
  background: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-bg-base);
}
.dsh-rc-btn-primary:hover:not(:disabled) {
  background: var(--dsw-alias-brand-primary);
  opacity: 0.9;
}
.dsh-rc-btn-danger {
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
  background: transparent;
}
.dsh-rc-btn-danger:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-2);
}
.dsh-rc-btn-sm {
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
  border-radius: 6px;
}
.dsh-rc-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  list-style: none;
  margin: 0;
  padding: 0;
}
.dsh-rc-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 18px;
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
}
.dsh-rc-card[data-status="connected"] {
  border-color: var(--dsw-alias-state-success-primary);
}
.dsh-rc-card[data-status="error"] {
  border-color: var(--dsw-alias-state-error-primary);
}
.dsh-rc-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.dsh-rc-host-info {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.dsh-rc-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex: none;
  background: var(--dsw-alias-state-idle-primary);
}
.dsh-rc-dot[data-status="connected"] {
  background: var(--dsw-alias-state-success-primary);
}
.dsh-rc-dot[data-status="connecting"],
.dsh-rc-dot[data-status="disconnecting"] {
  background: var(--dsw-alias-state-warn-primary);
}
.dsh-rc-dot[data-status="error"] {
  background: var(--dsw-alias-state-error-primary);
}
.dsh-rc-host-text {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.dsh-rc-host-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.dsh-rc-host-alias {
  font-size: 15px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.dsh-rc-status-pill {
  font-size: 11px;
  font-weight: 500;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
}
.dsh-rc-status-pill[data-status="connected"] {
  color: var(--dsw-alias-state-success-primary);
  border-color: var(--dsw-alias-state-success-primary);
}
.dsh-rc-status-pill[data-status="connecting"] {
  color: var(--dsw-alias-state-warn-primary);
  border-color: var(--dsw-alias-state-warn-primary);
}
.dsh-rc-status-pill[data-status="error"] {
  color: var(--dsw-alias-state-error-primary);
  border-color: var(--dsw-alias-state-error-primary);
}
.dsh-rc-host-target {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-rc-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.dsh-rc-connected-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  font-size: 12.5px;
}
.dsh-rc-kv-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.dsh-rc-kv-label {
  color: var(--dsw-alias-label-secondary);
}
.dsh-rc-kv-val {
  color: var(--dsw-alias-label-primary);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  word-break: break-all;
}
.dsh-rc-sync-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.dsh-rc-sync-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: nowrap;
  flex: 1;
  min-width: 0;
  justify-content: flex-end;
}
.dsh-rc-sync-row .dsh-rc-select {
  min-width: 0;
  flex: 1 1 160px;
  height: 28px;
}
.dsh-rc-icon-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: none;
}
.dsh-rc-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  flex: none;
  padding: 0;
  box-sizing: border-box;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  transition: opacity 0.15s ease, background 0.15s ease, border-color 0.15s ease;
}
.dsh-rc-icon-btn-sm {
  width: 24px;
  height: 24px;
  border-radius: 5px;
}
.dsh-rc-icon-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-2);
}
.dsh-rc-icon-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
@keyframes dsh-rc-spin {
  to {
    transform: rotate(360deg);
  }
}
.dsh-rc-spinner {
  flex: none;
  animation: dsh-rc-spin 0.8s linear infinite;
}
.dsh-rc-icon-btn[data-busy="true"]:disabled,
.dsh-rc-diff-sync-btn[data-busy="true"]:disabled {
  opacity: 0.85;
  color: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary);
}
.dsh-rc-icon-btn-primary,
.dsh-rc-icon-btn-primary:hover:not(:disabled) {
  background: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-bg-base);
}
.dsh-rc-select {
  height: 32px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-size: 12.5px;
  min-width: 220px;
  max-width: 100%;
  box-sizing: border-box;
}
.dsh-rc-select:focus {
  outline: 1.5px solid var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary);
}
.dsh-rc-diff-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l2);
  font-size: 12px;
}
.dsh-rc-diff-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.dsh-rc-diff-header-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  cursor: pointer;
  user-select: none;
}
.dsh-rc-diff-count {
  font-size: 11px;
  font-weight: 500;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary);
}
.dsh-rc-diff-toggle-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.dsh-rc-diff-chevron {
  transition: transform 0.15s ease;
}
.dsh-rc-diff-chevron[data-collapsed="true"] {
  transform: rotate(-90deg);
}
.dsh-rc-diff-section {
  display: flex;
  flex-direction: column;
  gap: 5px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-rc-diff-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.dsh-rc-diff-sync-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.dsh-rc-diff-sync-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-rc-diff-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.dsh-rc-diff-row-name {
  color: var(--dsw-alias-label-primary);
  word-break: break-all;
}
.dsh-rc-url-link {
  color: var(--dsw-alias-brand-primary);
  text-decoration: underline;
  word-break: break-all;
}
.dsh-rc-progress-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 14px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  font-size: 12.5px;
  color: var(--dsw-alias-label-primary);
}
.dsh-rc-log-line {
  font-size: 11.5px;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dsh-rc-conflict-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-label-primary);
}
.dsh-rc-conflict-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 500;
  color: var(--dsw-alias-state-error-primary);
}
.dsh-rc-conflict-desc {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}
.dsh-rc-conflict-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding-top: 4px;
}
.dsh-rc-quick-port-group {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.dsh-rc-settings-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
}
.dsh-rc-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 12px;
}
.dsh-rc-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.dsh-rc-field-label {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.dsh-rc-field-hint {
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--dsw-alias-label-secondary);
}
.dsh-rc-input {
  height: 32px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  box-sizing: border-box;
}
.dsh-rc-input:focus {
  outline: 1.5px solid var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary);
}
.dsh-rc-input-wrap {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
}
.dsh-rc-input-wrap .dsh-rc-input {
  width: 100%;
}
.dsh-rc-input-wrap[data-has-toggle="true"] .dsh-rc-input {
  padding-right: 34px;
}
.dsh-rc-eye-btn {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.dsh-rc-eye-btn:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}
.dsh-rc-settings-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.dsh-rc-notice {
  font-size: 12px;
  color: var(--dsw-alias-state-success-primary);
}
.dsh-rc-error-inline {
  font-size: 12px;
  color: var(--dsw-alias-state-error-primary);
}
.dsh-rc-empty {
  padding: 36px 24px;
  text-align: center;
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px dashed var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-secondary);
  font-size: 13.5px;
  line-height: 1.6;
}
.dsh-rc-prompt-box {
  padding: 8px 12px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  font-size: 12.5px;
  word-break: break-word;
}

/* ---------------------------------------------------------------------------
 * Remote "Select Workspace Directory" dialog.
 * Styles match @deepseek-ai/dsh-client-ui-directory-picker-browse/DirectoryBrowser.module.css
 * and @deepseek-ai/dsh-client-ui-workspace/WorkspacePicker.module.css 1:1.
 * ------------------------------------------------------------------------- */
.dsh-rc-dir-dialog.dsh-rc-dir-dialog {
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
  gap: 0;
  width: min(680px, 100%);
  height: min(500px, calc(100dvh - 32px));
  padding: 0;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  overflow: hidden;
}
.dsh-rc-dir-editor-scope {
  display: contents;
}
.dsh-rc-dir-header {
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
  flex-direction: column;
  flex: none;
  gap: 8px;
  padding: 16px 14px 8px 24px;
  display: flex;
}
.dsh-rc-dir-title {
  min-height: 28px;
  color: var(--dsw-alias-label-primary);
  align-items: flex-end;
  margin: 0;
  font-size: 16px;
  font-weight: 510;
  line-height: 24px;
  display: flex;
}
.dsh-rc-dir-crumbar {
  box-sizing: border-box;
  border: 1px solid transparent;
  border-radius: var(--dsw-radius-sm, 6px);
  align-items: center;
  gap: 4px;
  min-height: 24px;
  margin-left: -9px;
  padding: 0 8px;
  display: flex;
}
.dsh-rc-dir-crumbar:has(.dsh-rc-dir-edit-zone:enabled:hover),
.dsh-rc-dir-crumbar:has(.dsh-rc-dir-edit-zone:focus-visible),
.dsh-rc-dir-crumbar:has(.dsh-rc-dir-path-input) {
  border-color: var(--dsw-alias-border-l2);
}
.dsh-rc-dir-crumb-trail {
  scrollbar-width: none;
  flex: 0 1 auto;
  align-items: center;
  gap: 4px;
  min-width: 0;
  display: flex;
  overflow-x: auto;
}
.dsh-rc-dir-crumb-trail::-webkit-scrollbar {
  display: none;
}
.dsh-rc-dir-crumb-seat {
  flex: none;
  align-items: center;
  gap: 4px;
  min-width: 0;
  display: inline-flex;
}
.dsh-rc-dir-crumb-chevron {
  color: var(--dsw-alias-label-tertiary);
  flex: none;
}
.dsh-rc-dir-crumb {
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 160px;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
  background: transparent;
  border: none;
  padding: 0;
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  overflow: hidden;
}
.dsh-rc-dir-crumb:focus-visible {
  outline: var(--dsw-focus-ring-width, 1.5px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -2px;
}
.dsh-rc-dir-crumb:hover {
  color: var(--dsw-alias-label-primary);
}
.dsh-rc-dir-edit-zone {
  cursor: text;
  background: transparent;
  border: none;
  outline: none;
  flex: 1 0 34px;
  justify-content: flex-end;
  align-items: center;
  min-width: 34px;
  height: 22px;
  padding: 0;
  display: flex;
}
.dsh-rc-dir-edit-glyph {
  color: var(--dsw-alias-label-tertiary);
  flex: none;
}
.dsh-rc-dir-edit-zone:enabled:hover .dsh-rc-dir-edit-glyph,
.dsh-rc-dir-edit-zone:focus-visible .dsh-rc-dir-edit-glyph {
  color: var(--dsw-alias-label-primary);
}
.dsh-rc-dir-edit-zone:disabled {
  cursor: default;
}
.dsh-rc-dir-edit-zone:disabled .dsh-rc-dir-edit-glyph {
  color: var(--dsw-alias-label-caption);
}
.dsh-rc-dir-path-input {
  box-sizing: border-box;
  min-width: 0;
  height: 22px;
  color: var(--dsw-alias-label-primary);
  background: transparent;
  border: none;
  outline: none;
  flex: 1 1 0;
  padding: 0;
  font-family: inherit;
  font-size: 13px;
  line-height: 20px;
}
.dsh-rc-dir-content {
  flex-direction: column;
  flex: 1 1 0;
  min-height: 0;
  padding: 16px 16px 16px 24px;
  display: flex;
  position: relative;
}
.dsh-rc-dir-miller {
  scrollbar-width: none;
  flex: 1 1 0;
  align-items: stretch;
  gap: 12px;
  min-height: 0;
  display: flex;
  overflow-x: auto;
}
.dsh-rc-dir-miller::-webkit-scrollbar {
  display: none;
}
.dsh-rc-dir-column {
  flex-direction: column;
  flex: 1 1 0;
  gap: 2px;
  min-width: 256px;
  padding-right: 8px;
  display: flex;
  overflow-y: auto;
}
.dsh-rc-dir-divider {
  background: var(--dsw-alias-border-l3);
  flex: none;
  width: 0.5px;
}
.dsh-rc-dir-row-seat {
  flex: none;
  display: flex;
}
.dsh-rc-dir-row {
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: none;
  border-radius: var(--dsw-radius-sm, 6px);
  flex: none;
  align-items: center;
  gap: 4px;
  width: 100%;
  height: 28px;
  padding: 4px;
  display: flex;
  font-family: inherit;
}
.dsh-rc-dir-row:focus-visible {
  outline: var(--dsw-focus-ring-width, 1.5px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -2px;
}
.dsh-rc-dir-row:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.dsh-rc-dir-row-selected,
.dsh-rc-dir-row-selected:hover {
  background: var(--dsw-alias-interactive-bg-active, var(--dsw-alias-interactive-bg-hover));
}
.dsh-rc-dir-row-icon {
  color: var(--dsw-alias-label-secondary);
  flex: none;
}
.dsh-rc-dir-row-icon-selected {
  color: var(--dsw-alias-button-info-fill);
  flex: none;
}
.dsh-rc-dir-row-name {
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  flex: 1 1 0;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  overflow: hidden;
}
.dsh-rc-dir-row-chevron {
  color: var(--dsw-alias-label-tertiary);
  flex: none;
}
.dsh-rc-dir-status,
.dsh-rc-dir-error {
  padding: 4px 120px 4px 4px;
  font-size: 12px;
  line-height: 18px;
}
.dsh-rc-dir-status {
  color: var(--dsw-alias-label-secondary);
}
.dsh-rc-dir-error {
  color: var(--dsw-alias-state-error-primary);
  word-break: break-word;
}
.dsh-rc-dir-loading-float {
  background: var(--dsw-alias-bg-layer-2);
  padding: 2px 8px;
  position: absolute;
  bottom: 8px;
  right: 16px;
}
.dsh-rc-dir-footer {
  border-top: 0.5px solid var(--dsw-alias-border-l3);
  flex-wrap: wrap;
  flex: none;
  align-items: center;
  gap: 8px;
  padding: 16px 24px;
  display: flex;
}
.dsh-rc-dir-hidden-toggle {
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  white-space: nowrap;
  background: transparent;
  border: none;
  align-items: center;
  gap: 4px;
  padding: 0;
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  display: inline-flex;
}
.dsh-rc-dir-hidden-toggle:hover {
  color: var(--dsw-alias-label-primary);
}
.dsh-rc-dir-hidden-toggle:disabled {
  color: var(--dsw-alias-label-caption);
  cursor: default;
}
.dsh-rc-dir-hidden-toggle-active {
  color: var(--dsw-alias-label-primary);
}
.dsh-rc-dir-footer-gap {
  flex: 1 1 0;
}
.dsh-rc-dir-footer-action {
  min-width: 72px;
}
.dsh-rc-dir-create-dialog.dsh-rc-dir-create-dialog {
  gap: 0;
  width: min(380px, 100%);
  padding: 0;
}
.dsh-rc-dir-create-body {
  flex-direction: column;
  gap: 12px;
  padding: 22px 24px 20px;
  display: flex;
}
.dsh-rc-dir-create-title {
  color: var(--dsw-alias-label-primary);
  margin: 0;
  font-size: 16px;
  font-weight: 510;
  line-height: 24px;
}
.dsh-rc-dir-create-in {
  color: var(--dsw-alias-label-primary);
  margin: 0;
  font-size: 14px;
  line-height: 22px;
  word-break: break-word;
}
.dsh-rc-dir-create-input {
  box-sizing: border-box;
  border: 0.5px solid var(--dsw-alias-border-l4, var(--dsw-alias-border-l2));
  width: 100%;
  height: 44px;
  color: var(--dsw-alias-label-primary);
  background: transparent;
  border-radius: var(--dsw-radius-lg, 12px);
  outline: none;
  padding: 7px 14px;
  font-family: inherit;
  font-size: 14px;
  line-height: 22px;
}
.dsh-rc-dir-create-input::placeholder {
  color: var(--dsw-alias-label-caption);
}
.dsh-rc-dir-create-actions {
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  display: flex;
}
.dsh-rc-folder-error-msg {
  margin-top: 8px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-error-primary);
  word-break: break-word;
}
.dsh-rc-danger-outline {
  --dsh-button-outline-color: var(--dsw-alias-state-error-primary);
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}
`

    async function callHost(op, payload, signal) {
      const response = await fetch(new URL(`api/remote-ssh-connect/${op}`, document.baseURI).href, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload ?? {}),
        ...(signal ? { signal } : {}),
      })
      let json
      try {
        json = await response.json()
      } catch {
        const err = new Error(`HTTP ${response.status} (api/remote-ssh-connect/${op})`)
        err.status = response.status
        throw err
      }
      if (!json || json.ok !== true) {
        throw new Error(json?.error ?? `HTTP ${response.status}`)
      }
      return json.value
    }

    function SshPanelIcon({ size = 18 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 20 20',
        fill: 'none',
        'aria-hidden': 'true',
      },
      h('rect', {
        x: 2.2,
        y: 3,
        width: 15.6,
        height: 11,
        rx: 2.2,
        stroke: 'currentColor',
        strokeWidth: 1.5,
      }),
      h('path', {
        d: 'M5.5 6.8L8 8.5L5.5 10.2',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }),
      h('line', {
        x1: 9.2,
        y1: 10.2,
        x2: 12.8,
        y2: 10.2,
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
      }),
      h('path', {
        d: 'M6.5 17H13.5M10 14V17',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
      }))
    }

    function DisconnectIcon({ size = 16 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
      },
      h('path', {
        d: 'M5 7L3.5 8.5C2.4 9.6 2.4 11.4 3.5 12.5C4.6 13.6 6.4 13.6 7.5 12.5L9 11M11 9L12.5 7.5C13.6 6.4 13.6 4.6 12.5 3.5C11.4 2.4 9.6 2.4 8.5 3.5L7 5M2.5 2.5L13.5 13.5',
        stroke: 'currentColor',
        strokeWidth: 1.35,
        strokeLinecap: 'round',
      }))
    }

    function ArrowUpIcon({ size = 14 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 14 14',
        fill: 'none',
        'aria-hidden': 'true',
      },
      h('path', {
        d: 'M7 11.25V2.75M3.75 6L7 2.75L10.25 6',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }))
    }

    function ArrowDownIcon({ size = 14 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 14 14',
        fill: 'none',
        'aria-hidden': 'true',
      },
      h('path', {
        d: 'M7 2.75V11.25M3.75 8L7 11.25L10.25 8',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }))
    }

    function SpinnerIcon({ size = 14 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 14 14',
        fill: 'none',
        className: 'dsh-rc-spinner',
        'aria-hidden': 'true',
      },
      h('circle', {
        cx: 7,
        cy: 7,
        r: 5,
        stroke: 'currentColor',
        strokeOpacity: 0.25,
        strokeWidth: 1.5,
      }),
      h('path', {
        d: 'M12 7a5 5 0 0 0-5-5',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
      }))
    }

    function ConnectMenuIcon() {
      return h(IconLinkOutlineRegular, { size: 16 })
    }

    function OpenNativeMenuIcon() {
      return h(IconRightUpOutlineRegular, { size: 16 })
    }

    function phaseLabel(hostItem, t) {
      const p = hostItem.phase || 'connecting_ssh'
      const key = `phase_${p}`
      return t(key, { version: hostItem.dshVersion || '' })
    }

    function statusLabel(status, t) {
      switch (status) {
        case 'connected': return t('statusConnected')
        case 'connecting': return t('statusConnecting')
        case 'disconnecting': return t('statusDisconnecting')
        case 'error': return t('statusError')
        default: return t('statusDisconnected')
      }
    }

    function sourceKindText(sourceKind, t) {
      if (sourceKind === 'github') return t('sourceKind_github')
      if (sourceKind === 'local') return t('sourceKind_local')
      return t('sourceKind_npm')
    }

    /**
     * Interactive authentication dialog for Password / OTP / Passphrase / Confirmation prompts.
     */
    function AuthModal({ promptInfo, onSubmit, onCancel, t }) {
      const [value, setValue] = React.useState('')
      const [showSecret, setShowSecret] = React.useState(false)
      const [submitting, setSubmitting] = React.useState(false)
      const inputRef = React.useRef(null)

      React.useEffect(() => {
        setValue('')
        setShowSecret(false)
        setSubmitting(false)
        const timer = setTimeout(() => {
          inputRef.current?.focus?.()
        }, 30)
        return () => clearTimeout(timer)
      }, [promptInfo?.id])

      if (!promptInfo) return null

      const kind = promptInfo.kind || 'password'
      const isOtp = kind === 'otp'
      const isConfirm = kind === 'confirm'
      const alwaysPlainText = isOtp || isConfirm

      const placeholder = isOtp
        ? t('authInputPlaceholderOtp')
        : kind === 'passphrase'
          ? t('authInputPlaceholderPassphrase')
          : isConfirm
            ? t('authInputPlaceholderConfirm')
            : kind === 'password'
              ? t('authInputPlaceholderPassword')
              : t('authInputPlaceholderGeneric')

      const handleSubmit = async (e) => {
        e.preventDefault()
        if (submitting) return
        setSubmitting(true)
        try {
          await onSubmit({
            host: promptInfo.host,
            promptId: promptInfo.id,
            value,
          })
        } finally {
          setSubmitting(false)
        }
      }

      const formId = `dsh-rc-auth-form-${String(promptInfo.id || promptInfo.host)}`

      return h(Modal, {
        open: true,
        onClose: () => { if (!submitting) onCancel() },
        closeLabel: t('close'),
        title: t('authModalTitle', { host: promptInfo.host }),
        footer: h(React.Fragment, null,
          h(Button, {
            variant: 'outline',
            disabled: submitting,
            onClick: onCancel,
          }, t('btnAuthCancel')),
          h(Button, {
            variant: 'primary',
            type: 'submit',
            form: formId,
            disabled: submitting,
          }, submitting ? t('btnAuthSubmitting') : t('btnAuthSubmit'))),
      },
      h('form', {
        id: formId,
        style: { display: 'flex', flexDirection: 'column', gap: '12px' },
        onSubmit: handleSubmit,
      },
      promptInfo.prompt ? h('div', { className: 'dsh-rc-prompt-box' }, promptInfo.prompt) : null,
      h('div', { className: 'dsh-rc-field' },
        h('div', {
          className: 'dsh-rc-input-wrap',
          'data-has-toggle': !alwaysPlainText ? 'true' : 'false',
        },
        h('input', {
          ref: inputRef,
          type: alwaysPlainText || showSecret ? 'text' : 'password',
          className: 'dsh-rc-input',
          value,
          placeholder,
          autoComplete: 'off',
          disabled: submitting,
          onChange: (e) => setValue(e.target.value),
        }),
        !alwaysPlainText && h('button', {
          type: 'button',
          className: 'dsh-rc-eye-btn',
          title: showSecret ? t('authHideSecret') : t('authShowSecret'),
          'aria-label': showSecret ? t('authHideSecret') : t('authShowSecret'),
          'aria-pressed': showSecret,
          onClick: () => {
            setShowSecret((v) => !v)
            inputRef.current?.focus?.()
          },
        }, h(showSecret ? IconEyeOutlineRegular : IconEyeOffOutlineRegular, { size: 16 }))))))
    }

    /**
     * Secondary confirmation dialog when the target side already has a different version of the plugin installed.
     * Clicking confirm immediately closes the dialog and hands off progress display to the outer HostCard.
     */
    function PluginOverwriteModal({ confirmInfo, onConfirm, onCancel, t }) {
      if (!confirmInfo) return null

      const handleConfirm = () => {
        onConfirm(confirmInfo)
      }

      const isPull = confirmInfo.direction === 'pull'
      const descParams = {
        host: confirmInfo.host,
        profile: confirmInfo.profile || 'web',
        name: confirmInfo.pluginName,
        remoteVersion: confirmInfo.remoteVersion,
        localVersion: confirmInfo.localVersion,
      }
      const targetVersion = isPull ? confirmInfo.remoteVersion : confirmInfo.localVersion
      const replacedVersion = isPull ? confirmInfo.localVersion : confirmInfo.remoteVersion

      return h(Modal, {
        open: true,
        onClose: onCancel,
        closeLabel: t('close'),
        title: t(isPull ? 'pullOverwriteModalTitle' : 'overwriteModalTitle'),
        description: t(isPull ? 'pullOverwriteModalDesc' : 'overwriteModalDesc', descParams),
        footer: h(React.Fragment, null,
          h(Button, {
            variant: 'outline',
            onClick: onCancel,
          }, t('btnCancelOverwrite')),
          h(Button, {
            variant: 'outline',
            className: 'dsh-rc-danger-outline',
            onClick: handleConfirm,
          }, t('btnConfirmOverwrite'))),
      },
      h('div', { className: 'dsh-rc-connected-box', 'data-sync-direction': isPull ? 'pull' : 'push' },
        h('div', { className: 'dsh-rc-kv-row' },
          h('span', { className: 'dsh-rc-kv-label' }, t('overwriteDirectionLabel')),
          h('span', { className: 'dsh-rc-kv-val' },
            t(isPull ? 'directionPull' : 'directionPush', { host: confirmInfo.host }))),
        h('div', { className: 'dsh-rc-kv-row' },
          h('span', { className: 'dsh-rc-kv-label' },
            t(isPull ? 'overwriteLocalInstalledLabel' : 'overwriteRemoteVerLabel')),
          h('span', { className: 'dsh-rc-kv-val', style: { color: 'var(--dsw-alias-state-warn-primary)' } },
            `v${replacedVersion}`)),
        h('div', { className: 'dsh-rc-kv-row' },
          h('span', { className: 'dsh-rc-kv-label' },
            t(isPull ? 'overwriteRemoteSourceVerLabel' : 'overwriteLocalVerLabel')),
          h('span', { className: 'dsh-rc-kv-val' }, `v${targetVersion}`)),
        h('div', { className: 'dsh-rc-kv-row' },
          h('span', { className: 'dsh-rc-kv-label' }, t('overwriteSourceLabel')),
          h('span', { className: 'dsh-rc-kv-val' }, sourceKindText(confirmInfo.sourceKind, t)))))
    }

    /**
     * Notification modal when a synced remote workspace has been deleted on the remote DSH.
     * Confirming removes the invalidated workspace record; closing/canceling dismisses the prompt
     * for the current session so the record stays eligible for automatic restoration on reconnect.
     */
    function InvalidatedWorkspaceModal({ workspaceInfo, onConfirmRemove, onClose, t }) {
      const [removing, setRemoving] = React.useState(false)

      React.useEffect(() => {
        setRemoving(false)
      }, [workspaceInfo?.localWorkspaceId])

      if (!workspaceInfo) return null

      const handleConfirm = async () => {
        if (removing) return
        setRemoving(true)
        try {
          await onConfirmRemove(workspaceInfo.localWorkspaceId)
        } finally {
          setRemoving(false)
        }
      }

      const handleDismiss = () => {
        if (!removing) onClose?.(workspaceInfo.localWorkspaceId)
      }

      return h(Modal, {
        open: true,
        onClose: handleDismiss,
        closeLabel: t('close'),
        title: t('invalidWsModalTitle'),
        description: t('invalidWsModalDesc', {
          host: workspaceInfo.host,
          title: workspaceInfo.title,
          path: workspaceInfo.remotePath,
        }),
        footer: h(React.Fragment, null,
          h(Button, {
            variant: 'outline',
            disabled: removing,
            onClick: handleDismiss,
          }, t('dirPickerCancel')),
          h(Button, {
            variant: 'outline',
            className: 'dsh-rc-danger-outline',
            disabled: removing,
            onClick: handleConfirm,
          }, removing ? t('btnRemovingInvalidWs') : t('btnConfirmRemoveInvalidWs'))),
      },
      h('div', { className: 'dsh-rc-connected-box' },
        h('div', { className: 'dsh-rc-kv-row' },
          h('span', { className: 'dsh-rc-kv-label' }, t('invalidWsHostLabel')),
          h('span', { className: 'dsh-rc-kv-val' }, workspaceInfo.host)),
        h('div', { className: 'dsh-rc-kv-row' },
          h('span', { className: 'dsh-rc-kv-label' }, t('invalidWsPathLabel')),
          h('span', { className: 'dsh-rc-kv-val' }, workspaceInfo.remotePath))))
    }

    const SLOW_SCAN_DELAY_MS = 300
    const PARENT_LEG_WAIT_MS = 200
    const DRAFT_PREVIEW_DEBOUNCE_MS = 250

    /**
     * Separator the remote host uses, inferred from the home path the remote stamped
     * (never from typed text, where a backslash is a legal POSIX name character).
     */
    function remoteSeparatorOf(listing) {
      return listing && typeof listing.home === 'string' && listing.home.includes('\\') ? '\\' : '/'
    }

    function remoteLevelDirectory(listing) {
      const sep = remoteSeparatorOf(listing)
      return listing.path.endsWith(sep) ? listing.path : `${listing.path}${sep}`
    }

    function remoteDraftDirectory(listing, draft) {
      const cut = remoteSeparatorOf(listing) === '\\'
        ? Math.max(draft.lastIndexOf('\\'), draft.lastIndexOf('/'))
        : draft.lastIndexOf('/')
      return cut === -1 ? null : draft.slice(0, cut + 1)
    }

    function remoteReadDraft(listing, draft, scanned) {
      const directory = remoteDraftDirectory(listing, draft)
      if (directory === null) return { directory: null, tail: null }
      const answers = directory === remoteLevelDirectory(listing) ||
        (scanned !== null && scanned.directory === directory && scanned.landed === listing.path)
      return {
        directory,
        tail: answers ? draft.slice(directory.length) : null,
      }
    }

    function remoteVisibleEntries(entries, selectedPath, showHidden, filterPrefix) {
      const list = Array.isArray(entries) ? entries : []
      const needle = filterPrefix === null ? '' : filterPrefix.toLowerCase()
      const displayable = (entry) => showHidden || !entry.hidden || needle.startsWith('.')
      const matches = (entry) => displayable(entry) && entry.name.toLowerCase().startsWith(needle)
      const narrowing = needle !== '' && list.some(matches)
      return list.filter((entry) => {
        if (entry.path === selectedPath) return true
        if (narrowing) return matches(entry)
        return showHidden || !entry.hidden
      })
    }

    /**
     * Breadcrumb rows for display: inside the home subtree the chain starts at a
     * localized Home crumb; outside it the full ancestry shows.
     */
    function remoteDisplayCrumbs(listing, homeLabel) {
      if (!listing) return []
      const crumbs = Array.isArray(listing.crumbs) ? listing.crumbs : []
      const homeIndex = crumbs.findIndex((crumb) => crumb.path === listing.home)
      if (homeIndex === -1) {
        return crumbs.length > 0 ? crumbs : [{ name: listing.path, path: listing.path, hidden: false }]
      }
      return [{ name: homeLabel, path: listing.home, hidden: false }, ...crumbs.slice(homeIndex + 1)]
    }

    function remotePickerErrorText(err, t) {
      if (err?.status === 404) return t('errHostRouteMissing')
      return err instanceof Error ? err.message : String(err)
    }

    /** One Miller column of remote folder rows (matches DirectoryBrowser LevelColumn 1:1). */
    function RemoteDirectoryColumn({ entries, selectedPath, busy, showHidden, filterPrefix, pathEditing, onPick }) {
      const visible = remoteVisibleEntries(entries, selectedPath, showHidden, filterPrefix)

      return h('div', { className: 'dsh-rc-dir-column', role: 'list' },
        visible.map((entry) => {
          const selected = entry.path === selectedPath
          return h('span', { key: entry.path, role: 'listitem', className: 'dsh-rc-dir-row-seat' },
            h('button', {
              type: 'button',
              className: selected ? 'dsh-rc-dir-row dsh-rc-dir-row-selected' : 'dsh-rc-dir-row',
              'aria-current': selected ? 'true' : undefined,
              disabled: busy,
              onMouseDown: pathEditing ? (e) => { e.preventDefault() } : undefined,
              onClick: () => onPick(entry),
            },
            h(selected ? IconFolderOpenRegular : IconFolderCloseRegular, {
              size: 16,
              className: selected ? 'dsh-rc-dir-row-icon-selected' : 'dsh-rc-dir-row-icon',
            }),
            h('span', { className: 'dsh-rc-dir-row-name' }, entry.name),
            h(IconChevronRightOutlineRegular, { size: 12, className: 'dsh-rc-dir-row-chevron' })))
        }))
    }

    /**
     * Remote "Select Workspace Directory" dialog.
     * Reproduces @deepseek-ai/dsh-client-ui-directory-picker-browse's DirectoryBrowser 1:1
     * in layout, UI primitives, icons, copy, Miller two-pane landings, and live path filtering,
     * backed by the remote host's directoryPicker primitives over the active SSH tunnel.
     */
    function RemoteDirectoryPickerModal({
      host,
      open,
      busy = false,
      onClose,
      onOpen,
      t,
    }) {
      const [parent, setParent] = React.useState(null)
      const [selected, setSelected] = React.useState(null)
      const [child, setChild] = React.useState(null)
      const [loading, setLoading] = React.useState(false)
      const [slowScan, setSlowScan] = React.useState(false)
      const [scanWindow, setScanWindow] = React.useState(0)
      const [error, setError] = React.useState(null)
      const [pathDraft, setPathDraft] = React.useState(null)
      const [showHidden, setShowHidden] = React.useState(false)
      const [folderDraft, setFolderDraft] = React.useState(null)
      const [creating, setCreating] = React.useState(false)
      const [createError, setCreateError] = React.useState(null)
      const requestSeq = React.useRef(0)
      const scanController = React.useRef(null)
      const openGeneration = React.useRef(0)
      const composingRef = React.useRef(false)
      const previewSuspended = React.useRef(false)
      const scannedRef = React.useRef(null)
      const viewRef = React.useRef({ parent: null, child: null })
      const refocusPathInput = React.useRef(false)
      const refocusPick = React.useRef(false)
      const refocusEditZone = React.useRef(false)
      const pathInputRef = React.useRef(null)
      const editZoneRef = React.useRef(null)
      const crumbTrailRef = React.useRef(null)
      const millerRowRef = React.useRef(null)

      React.useEffect(() => () => {
        requestSeq.current += 1
        openGeneration.current += 1
        scanController.current?.abort()
      }, [])

      React.useEffect(() => {
        viewRef.current = { parent, child }
      }, [parent, child])

      const compositionGuard = {
        onCompositionStart: () => { composingRef.current = true },
        onCompositionEnd: () => { composingRef.current = false },
      }

      const supersede = React.useCallback(() => {
        scanController.current?.abort()
        scanController.current = null
        return ++requestSeq.current
      }, [])

      const restartSlowScanWindow = React.useCallback(() => {
        setSlowScan(false)
        setScanWindow((v) => v + 1)
      }, [])

      const fetchLevel = React.useCallback((levelPath) => {
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        scanController.current = controller
        restartSlowScanWindow()
        return callHost('remote-directories', levelPath !== undefined ? { host, path: levelPath } : { host }, controller?.signal)
      }, [host, restartSlowScanWindow])

      const launchListing = React.useCallback((levelPath) => ({
        seq: supersede(),
        scan: fetchLevel(levelPath),
      }), [supersede, fetchLevel])

      const land = React.useCallback((levelPath, options) => {
        const { seq, scan } = launchListing(levelPath)
        setLoading(true)
        if (options.announce) setError(null)
        const settle = () => {
          setLoading(false)
          if (options.closeEditor) {
            setPathDraft(null)
            return
          }
          setError(null)
          refocusPathInput.current = true
        }
        scan.then((target) => {
          if (seq !== requestSeq.current) return
          if (!options.closeEditor && levelPath !== undefined) {
            scannedRef.current = { directory: levelPath, landed: target.path }
          }
          let landed = false
          const landSingle = () => {
            if (landed || seq !== requestSeq.current) return
            landed = true
            setParent(target)
            setSelected(null)
            setChild(null)
            settle()
          }
          if (remoteDisplayCrumbs(target, '').length < 2) {
            landSingle()
            return
          }
          const parentCrumb = target.crumbs?.at?.(-2)
          if (parentCrumb === undefined) {
            landSingle()
            return
          }
          fetchLevel(parentCrumb.path).then((parentLevel) => {
            if (seq !== requestSeq.current) return
            const sep = remoteSeparatorOf(parentLevel)
            const fold = (v) => (sep === '\\' ? v.toLowerCase() : v)
            const match = (parentLevel.entries || []).find((entry) => fold(entry.path) === fold(target.path))
            if (match === undefined) {
              landSingle()
              return
            }
            landed = true
            setParent(parentLevel)
            setSelected(match)
            setChild(target)
            settle()
          }, () => {
            landSingle()
          })
          if (options.closeEditor) {
            setTimeout(landSingle, PARENT_LEG_WAIT_MS)
          }
        }, (err) => {
          if (seq !== requestSeq.current) return
          setLoading(false)
          if (options.announce) setError(remotePickerErrorText(err, t))
        })
      }, [launchListing, fetchLevel, t])

      const navigate = React.useCallback((targetPath) => {
        land(targetPath, { closeEditor: true, announce: true })
      }, [land])

      const selectEntry = React.useCallback((entry) => {
        const { seq, scan } = launchListing(entry.path)
        if (pathDraft !== null) refocusPick.current = true
        setPathDraft(null)
        setSelected(entry)
        setChild(null)
        setLoading(true)
        setError(null)
        scan.then((next) => {
          if (seq !== requestSeq.current) return
          setChild(next)
          setLoading(false)
        }, (err) => {
          if (seq !== requestSeq.current) return
          setLoading(false)
          setError(remotePickerErrorText(err, t))
          setSelected(null)
          refocusEditZone.current = true
        })
      }, [launchListing, pathDraft, t])

      const previewDraftLevel = React.useCallback((directory) => {
        land(directory, { closeEditor: false, announce: false })
      }, [land])

      const cancelPathEdit = React.useCallback(() => {
        supersede()
        setLoading(false)
        setPathDraft(null)
        setError(null)
        if (child === null) setSelected(null)
        if (parent === null) navigate(undefined)
      }, [supersede, child, parent, navigate])

      const advance = React.useCallback((entry) => {
        if (child === null) return
        setParent(child)
        selectEntry(entry)
      }, [child, selectEntry])

      React.useEffect(() => {
        openGeneration.current += 1
        if (open) {
          setParent(null)
          setSelected(null)
          setChild(null)
          setCreating(false)
          setShowHidden(false)
          scannedRef.current = null
          navigate(undefined)
          return undefined
        }
        supersede()
        setLoading(false)
        setError(null)
        setPathDraft(null)
        setFolderDraft(null)
        setCreateError(null)
        refocusPick.current = false
        refocusEditZone.current = false
        return undefined
      }, [open, host, navigate, supersede])

      React.useEffect(() => {
        if (!loading) {
          setSlowScan(false)
          return undefined
        }
        const timer = setTimeout(() => setSlowScan(true), SLOW_SCAN_DELAY_MS)
        return () => clearTimeout(timer)
      }, [loading, scanWindow])

      React.useEffect(() => {
        if (pathDraft === null) return undefined
        const timer = setTimeout(() => {
          if (previewSuspended.current) return
          const current = viewRef.current.child ?? viewRef.current.parent
          if (current === null) return
          const { directory, tail } = remoteReadDraft(current, pathDraft, scannedRef.current)
          if (directory === null || tail !== null) return
          previewDraftLevel(directory)
        }, DRAFT_PREVIEW_DEBOUNCE_MS)
        return () => clearTimeout(timer)
      }, [pathDraft, previewDraftLevel])

      const targetPath = selected?.path ?? parent?.path ?? null
      const targetName = selected?.name ?? (parent === null
        ? ''
        : (remoteDisplayCrumbs(parent, t('dirPickerHome')).at(-1)?.name ?? parent.path))

      const confirmCreate = () => {
        if (targetPath === null || folderDraft === null || creating) return
        const name = folderDraft
        if (name.trim() === '') return
        setCreating(true)
        setCreateError(null)
        const generation = openGeneration.current
        callHost('create-remote-directory', { host, path: targetPath, name }).then((res) => {
          if (generation !== openGeneration.current) return
          const createdPath = typeof res?.path === 'string' && res.path.trim() !== ''
            ? res.path
            : `${targetPath.replace(/[\\/]+$/, '')}/${name}`
          setCreating(false)
          setFolderDraft(null)
          const { seq, scan } = launchListing(targetPath)
          setLoading(true)
          setError(null)
          scan.then((level) => {
            if (seq !== requestSeq.current) return
            setParent(level)
            setLoading(false)
            selectEntry({ name, path: createdPath, hidden: name.startsWith('.') })
          }, (err) => {
            if (seq !== requestSeq.current) return
            setLoading(false)
            setError(remotePickerErrorText(err, t))
          })
        }, (err) => {
          if (generation !== openGeneration.current) return
          setCreating(false)
          setCreateError(remotePickerErrorText(err, t))
        })
      }

      const crumbSource = child ?? parent
      const typedPrefix = crumbSource === null || pathDraft === null
        ? null
        : remoteReadDraft(crumbSource, pathDraft, scannedRef.current).tail
      const crumbs = crumbSource === null ? [] : remoteDisplayCrumbs(crumbSource, t('dirPickerHome'))
      const crumbTail = crumbs.at(-1)?.path

      React.useEffect(() => {
        const el = crumbTrailRef.current
        if (el !== null) el.scrollLeft = el.scrollWidth
      }, [crumbTail])

      const childPath = child?.path
      React.useEffect(() => {
        const row = millerRowRef.current
        if (row !== null && childPath !== undefined) row.scrollLeft = row.scrollWidth
      }, [childPath])

      React.useEffect(() => {
        if (refocusPathInput.current) {
          refocusPathInput.current = false
          if (typeof document !== 'undefined' && document.activeElement === document.body) {
            pathInputRef.current?.focus()
          }
        }
        if (pathDraft !== null) return
        if (refocusPick.current) {
          refocusPick.current = false
          refocusEditZone.current = false
          const row = millerRowRef.current?.querySelector?.('button[aria-current="true"]')
          row?.focus?.()
          return
        }
        if (refocusEditZone.current) {
          refocusEditZone.current = false
          if (typeof document !== 'undefined' && document.activeElement === document.body) {
            editZoneRef.current?.focus()
          }
        }
      })

      if (!open) return null

      const twoPane = selected !== null
      const parentInert = busy || folderDraft !== null
      const draftPending = pathDraft !== null

      return h(Modal, {
        open,
        onClose: () => {
          if (folderDraft === null && !busy) onClose()
        },
        title: t('dirPickerTitle'),
        className: 'dsh-rc-dir-dialog',
        headless: true,
      },
      h('div', {
        className: 'dsh-rc-dir-editor-scope',
        onKeyDown: (e) => {
          if (e.key !== 'Escape' || pathDraft === null) return
          e.stopPropagation()
          if (typeof document !== 'undefined') {
            refocusEditZone.current = document.activeElement === pathInputRef.current
          }
          cancelPathEdit()
        },
        onBlur: (e) => {
          if (pathDraft === null) return
          if (typeof document !== 'undefined' && !document.hasFocus()) return
          const card = e.currentTarget.closest?.('[role="dialog"]')
          if (!card) return
          if (typeof Node !== 'undefined' && e.relatedTarget instanceof Node && card.contains(e.relatedTarget)) return
          refocusEditZone.current = false
          cancelPathEdit()
        },
      },
      h('div', { className: 'dsh-rc-dir-header' },
        h('h2', { className: 'dsh-rc-dir-title' }, t('dirPickerTitle')),
        h('div', { className: 'dsh-rc-dir-crumbar' },
          pathDraft === null
            ? h(React.Fragment, null,
              h('span', { className: 'dsh-rc-dir-crumb-trail', role: 'navigation', ref: crumbTrailRef },
                crumbs.map((crumb, index) => h('span', { key: crumb.path, className: 'dsh-rc-dir-crumb-seat' },
                  index > 0 ? h(IconChevronRightOutlineRegular, { size: 12, className: 'dsh-rc-dir-crumb-chevron' }) : null,
                  h('button', {
                    type: 'button',
                    className: 'dsh-rc-dir-crumb',
                    disabled: parentInert,
                    onClick: () => navigate(crumb.path),
                  }, crumb.name)))),
              h('button', {
                type: 'button',
                className: 'dsh-rc-dir-edit-zone',
                'aria-label': t('dirPickerEditPath'),
                title: t('dirPickerEditPath'),
                disabled: parentInert,
                ref: editZoneRef,
                onClick: () => {
                  supersede()
                  setLoading(false)
                  previewSuspended.current = false
                  if (parent === null) {
                    setPathDraft('')
                    return
                  }
                  const base = selected?.path ?? parent.path
                  const sep = remoteSeparatorOf(parent)
                  setPathDraft(base.endsWith(sep) ? base : `${base}${sep}`)
                },
              }, h(IconEditOutlineRegular, { size: 14, className: 'dsh-rc-dir-edit-glyph' })))
            : h('input', {
              ref: pathInputRef,
              className: 'dsh-rc-dir-path-input',
              value: pathDraft,
              'aria-label': t('dirPickerEditPath'),
              autoFocus: true,
              disabled: parentInert,
              onChange: (e) => {
                supersede()
                setLoading(false)
                previewSuspended.current = false
                setPathDraft(e.target.value)
              },
              ...compositionGuard,
              onKeyDown: (e) => {
                if (e.key === 'Enter' && !composingRef.current) {
                  e.preventDefault()
                  if (pathDraft.trim() !== '') {
                    refocusEditZone.current = true
                    previewSuspended.current = true
                    navigate(pathDraft)
                  }
                }
              },
            }))),
      h('div', { className: 'dsh-rc-dir-content' },
        h('div', { className: 'dsh-rc-dir-miller', ref: millerRowRef },
          parent !== null && h(RemoteDirectoryColumn, {
            entries: parent.entries,
            selectedPath: selected?.path ?? null,
            busy: parentInert,
            showHidden,
            filterPrefix: child === null ? typedPrefix : null,
            pathEditing: draftPending,
            onPick: selectEntry,
          }),
          twoPane && h('span', { className: 'dsh-rc-dir-divider' }),
          twoPane && child !== null && h(RemoteDirectoryColumn, {
            entries: child.entries,
            selectedPath: null,
            busy: parentInert,
            showHidden,
            filterPrefix: typedPrefix,
            pathEditing: draftPending,
            onPick: advance,
          })),
        loading && slowScan && h('div', {
          className: 'dsh-rc-dir-status dsh-rc-dir-loading-float',
          role: 'status',
        }, t('dirPickerLoading')),
        (parent?.truncated === true || child?.truncated === true) && h('div', {
          className: 'dsh-rc-dir-status',
          role: 'status',
        }, t('dirPickerTruncated')),
        error !== null && h('div', {
          className: 'dsh-rc-dir-error',
          role: 'alert',
        }, error)),
      h('div', { className: 'dsh-rc-dir-footer' },
        h(Button, {
          variant: 'outline',
          icon: h(IconPlusOutlineRegular, { size: 14 }),
          disabled: parent === null || loading || parentInert || draftPending,
          onClick: () => {
            setFolderDraft('')
            setCreateError(null)
          },
        }, t('dirPickerNewFolder')),
        h('button', {
          type: 'button',
          className: showHidden
            ? 'dsh-rc-dir-hidden-toggle dsh-rc-dir-hidden-toggle-active'
            : 'dsh-rc-dir-hidden-toggle',
          'aria-pressed': showHidden,
          disabled: parentInert,
          onMouseDown: draftPending ? (e) => { e.preventDefault() } : undefined,
          onClick: () => setShowHidden((prev) => !prev),
        },
        t('dirPickerShowHidden'),
        showHidden ? h(IconCheckOutlineRegular, { size: 14 }) : null),
        h('span', { className: 'dsh-rc-dir-footer-gap' }),
        h(Button, {
          variant: 'outline',
          className: 'dsh-rc-dir-footer-action',
          disabled: parentInert,
          onClick: onClose,
        }, t('dirPickerCancel')),
        h(Button, {
          variant: 'primary',
          className: 'dsh-rc-dir-footer-action',
          disabled: targetPath === null || loading || parentInert || draftPending,
          onClick: () => { if (targetPath !== null) onOpen(targetPath) },
        }, t('dirPickerOpen')))),
      h(Modal, {
        open: folderDraft !== null,
        onClose: () => { if (!creating) setFolderDraft(null) },
        title: t('dirPickerNewFolder'),
        className: 'dsh-rc-dir-create-dialog',
        headless: true,
      },
      h('div', { className: 'dsh-rc-dir-create-body' },
        h('h3', { className: 'dsh-rc-dir-create-title' }, t('dirPickerNewFolder')),
        h('p', { className: 'dsh-rc-dir-create-in' }, t('dirPickerCreateIn', { name: targetName })),
        h('input', {
          className: 'dsh-rc-dir-create-input',
          value: folderDraft ?? '',
          'aria-label': t('dirPickerFolderName'),
          placeholder: t('dirPickerUntitledFolder'),
          'data-modal-autofocus': true,
          disabled: creating,
          onChange: (e) => setFolderDraft(e.target.value),
          ...compositionGuard,
          onKeyDown: (e) => {
            if (e.key === 'Enter' && !composingRef.current) {
              e.preventDefault()
              confirmCreate()
            }
            if (e.key === 'Escape') {
              e.stopPropagation()
              if (!creating) setFolderDraft(null)
            }
          },
        }),
        createError !== null && h('div', {
          className: 'dsh-rc-dir-error',
          role: 'alert',
        }, createError),
        h('div', { className: 'dsh-rc-dir-create-actions' },
          h(Button, {
            variant: 'outline',
            disabled: creating,
            onClick: () => setFolderDraft(null),
          }, t('dirPickerCancel')),
          h(Button, {
            variant: 'primary',
            disabled: creating || folderDraft === null || folderDraft.trim() === '',
            onClick: confirmCreate,
          }, t('dirPickerCreate'))))))
    }

    /**
     * Adoption error modal matching @deepseek-ai/dsh-client-ui-workspace's WorkspacePickFlow folderError dialog.
     */
    function FolderErrorModal({ error, canRetry = true, onClose, onRetry, t }) {
      return h(Modal, {
        open: error !== null,
        onClose,
        closeLabel: t('close'),
        title: t('folderErrorTitle'),
        footer: h(React.Fragment, null,
          h(Button, {
            variant: 'outline',
            className: 'dsh-rc-dir-footer-action',
            onClick: onClose,
          }, t('dirPickerCancel')),
          h(Button, {
            variant: 'primary',
            className: 'dsh-rc-dir-footer-action',
            disabled: !canRetry,
            onClick: onRetry,
          }, t('folderErrorRetry'))),
      },
      h('div', { className: 'dsh-rc-folder-error-msg', role: 'alert' }, error))
    }

    function HostCard({
      item,
      localPlugins,
      localeId,
      sharedState,
      onConnect,
      onDisconnect,
      onSaveConfig,
      onKillPortAndReconnect,
      onSyncPlugin,
      onOpenAuthModal,
      onRefreshParent,
      t,
    }) {
      const [settingsOpen, setSettingsOpen] = React.useState(false)
      const [remotePortInput, setRemotePortInput] = React.useState(String(item.config?.remotePort ?? 3080))
      const [localPortInput, setLocalPortInput] = React.useState(String(item.config?.localPort ?? 0))
      const [profileInput, setProfileInput] = React.useState(String(item.config?.profile ?? 'web'))
      const [savingConfig, setSavingConfig] = React.useState(false)
      const [savedBanner, setSavedBanner] = React.useState(false)
      const [configErr, setConfigErr] = React.useState(null)

      const conflictPort = item.error?.remotePort ?? item.config?.remotePort ?? 3080
      const [quickPort, setQuickPort] = React.useState(String(conflictPort === 3080 ? 3081 : conflictPort + 1))
      const [killingPort, setKillingPort] = React.useState(false)
      const [changingPort, setChangingPort] = React.useState(false)
      const [copiedUrl, setCopiedUrl] = React.useState(false)

      const [selectedPlugin, setSelectedPlugin] = React.useState(() => (localPlugins?.[0]?.name ?? ''))
      const [syncingPlugin, setSyncingPlugin] = React.useState(false)
      const syncingPluginRef = React.useRef(false)
      const [syncingPluginName, setSyncingPluginName] = React.useState('')
      const [syncOrigin, setSyncOrigin] = React.useState('row')
      const [syncNotice, setSyncNotice] = React.useState(null)
      const [syncError, setSyncError] = React.useState(null)

      // Remote workspaces state for this connected host (seeded from sharedState cache)
      const [remoteWorkspaces, setRemoteWorkspaces] = React.useState(
        () => sharedState.remoteWorkspacesByHost.get(item.alias) || [],
      )
      const [loadingWorkspaces, setLoadingWorkspaces] = React.useState(false)
      const [selectedRemoteWsId, setSelectedRemoteWsId] = React.useState('')
      const [syncingWorkspace, setSyncingWorkspace] = React.useState(false)
      const [wsPickOpen, setWsPickOpen] = React.useState(false)
      const [wsPickError, setWsPickError] = React.useState(null)
      const [wsNotice, setWsNotice] = React.useState(null)
      const [wsError, setWsError] = React.useState(null)
      const [pluginDiff, setPluginDiff] = React.useState(
        () => sharedState.pluginDiffByHost.get(item.alias) || null,
      )

      const isConnected = item.status === 'connected'
      const isConnecting = item.status === 'connecting'
      const isDisconnecting = item.status === 'disconnecting'
      const isRemotePortConflict = item.error?.code === 'REMOTE_PORT_IN_USE'
      const isLocalPortConflict = item.error?.code === 'LOCAL_PORT_IN_USE'

      const loadRemoteWorkspaces = React.useCallback(async () => {
        if (!isConnected) return
        setLoadingWorkspaces(true)
        try {
          const res = await callHost('remote-workspaces', { host: item.alias })
          const list = Array.isArray(res?.workspaces) ? res.workspaces : []
          sharedState.remoteWorkspacesByHost.set(item.alias, list)
          setRemoteWorkspaces(list)
          if (res?.pluginDiff) {
            sharedState.pluginDiffByHost.set(item.alias, res.pluginDiff)
            setPluginDiff(res.pluginDiff)
          }
          if (list.length > 0) {
            setSelectedRemoteWsId((prev) => {
              if (prev && list.some((w) => w.remoteWorkspaceId === prev)) return prev
              const firstUnsynced = list.find((w) => !w.synced)
              return (firstUnsynced ?? list[0]).remoteWorkspaceId
            })
          } else {
            setSelectedRemoteWsId('')
          }
        } catch (err) {
          setWsError(err instanceof Error ? err.message : String(err))
        } finally {
          setLoadingWorkspaces(false)
        }
      }, [isConnected, item.alias, sharedState])

      React.useEffect(() => {
        if (isConnected) {
          void loadRemoteWorkspaces()
        } else {
          setRemoteWorkspaces([])
          setPluginDiff(null)
          setWsPickOpen(false)
          setWsPickError(null)
        }
      }, [isConnected, loadRemoteWorkspaces])

      React.useEffect(() => {
        if (!selectedPlugin && localPlugins?.length > 0) {
          setSelectedPlugin(localPlugins[0].name)
        } else if (selectedPlugin && localPlugins?.length > 0 && !localPlugins.some((p) => p.name === selectedPlugin)) {
          setSelectedPlugin(localPlugins[0].name)
        }
      }, [localPlugins, selectedPlugin])

      React.useEffect(() => {
        setRemotePortInput(String(item.config?.remotePort ?? 3080))
        setLocalPortInput(String(item.config?.localPort ?? 0))
        setProfileInput(String(item.config?.profile ?? 'web'))
      }, [item.config?.remotePort, item.config?.localPort, item.config?.profile])

      React.useEffect(() => {
        if (item.error?.code === 'REMOTE_PORT_IN_USE') {
          const p = Number(item.error.remotePort || item.config?.remotePort || 3080)
          setQuickPort(String(p === 65535 ? 3081 : p + 1))
        }
      }, [item.error?.code, item.error?.remotePort])

      const targetDesc = [
        item.user ? `${item.user}@${item.hostName}` : item.hostName,
        item.sshPort && item.sshPort !== 22 ? `:${item.sshPort}` : '',
        item.proxyJump ? ` (via ${item.proxyJump})` : '',
      ].join('')

      const handleSaveConfig = async (e) => {
        if (e) e.preventDefault()
        setConfigErr(null)
        setSavingConfig(true)
        try {
          await onSaveConfig(item.alias, {
            remotePort: Number(remotePortInput),
            localPort: Number(localPortInput),
            profile: profileInput.trim() || 'web',
          })
          setSavedBanner(true)
          setTimeout(() => setSavedBanner(false), 3000)
        } catch (err) {
          setConfigErr(err instanceof Error ? err.message : String(err))
        } finally {
          setSavingConfig(false)
        }
      }

      const handleConnectClick = async () => {
        setConfigErr(null)
        const rp = Number(remotePortInput)
        const lp = Number(localPortInput)
        const prof = profileInput.trim() || 'web'
        if (
          rp !== item.config?.remotePort ||
          lp !== item.config?.localPort ||
          prof !== item.config?.profile
        ) {
          try {
            await onSaveConfig(item.alias, { remotePort: rp, localPort: lp, profile: prof })
          } catch (err) {
            setConfigErr(err instanceof Error ? err.message : String(err))
            return
          }
        }
        await onConnect(item.alias)
      }

      const handleCopyUrl = async () => {
        if (!item.url) return
        try {
          await navigator.clipboard.writeText(item.url)
          setCopiedUrl(true)
          setTimeout(() => setCopiedUrl(false), 2000)
        } catch {}
      }

      const triggerSyncPlugin = async (pluginNameToSync, direction = 'push', origin = 'row', force = false) => {
        if (!pluginNameToSync || syncingPluginRef.current) return
        syncingPluginRef.current = true
        setSyncingPlugin(true)
        setSyncOrigin(origin)
        setSyncingPluginName(`${direction}:${pluginNameToSync}`)
        setSyncNotice(null)
        setSyncError(null)
        const describeSync = (r) => {
          const srcLabel = sourceKindText(r.sourceKind, t)
          if (r.direction === 'pull') {
            const version = r.installedVersion || r.remoteVersion
            const base = r.reinstalled
              ? t('pullSuccessReinstalled', { name: r.pluginName, version, source: srcLabel, host: r.host })
              : t('pullSuccessFresh', { name: r.pluginName, version, source: srcLabel, host: r.host })
            return r.restartRequired ? `${base} ${t('pullRestartRequired')}` : base
          }
          const version = r.installedVersion || r.localVersion
          const base = r.reinstalled
            ? t('syncSuccessReinstalled', { name: r.pluginName, version, source: srcLabel })
            : t('syncSuccessFresh', { name: r.pluginName, version, source: srcLabel, profile: r.profile || 'web' })
          return r.restartRequired ? `${base} ${t('syncRestartRequired')}` : base
        }
        try {
          const res = await onSyncPlugin(item.alias, pluginNameToSync, force, () => {
            void triggerSyncPlugin(pluginNameToSync, direction, origin, true)
          }, direction)
          if (res && res.status === 'synced') {
            setSyncNotice(describeSync(res))
            void loadRemoteWorkspaces()
          }
        } catch (err) {
          setSyncError(err?.status === 404
            ? t('errHostRouteMissing')
            : (err instanceof Error ? err.message : String(err)))
        } finally {
          syncingPluginRef.current = false
          setSyncingPlugin(false)
          setSyncingPluginName('')
        }
      }

      const handleSyncWorkspaceClick = async () => {
        if (syncingWorkspace || !selectedRemoteWsId) return
        setSyncingWorkspace(true)
        setWsNotice(null)
        setWsError(null)
        try {
          const res = await callHost('sync-workspace', {
            host: item.alias,
            remoteWorkspaceId: selectedRemoteWsId,
          })
          if (res?.workspace) {
            setWsNotice(t('wsSyncedNotice', { title: res.workspace.title }))
          }
          if (res?.pluginDiff) {
            sharedState.pluginDiffByHost.set(item.alias, res.pluginDiff)
            setPluginDiff(res.pluginDiff)
          }
          await loadRemoteWorkspaces()
          await onRefreshParent()
        } catch (err) {
          setWsError(err instanceof Error ? err.message : String(err))
        } finally {
          setSyncingWorkspace(false)
        }
      }

      // Pick a directory on the remote host through the native-style dialog, create the
      // remote workspace there, and sync the result into the local Workspaces list.
      // Matches WorkspacePickFlow: failures close the browser and surface in FolderErrorModal.
      const handleWsPickOpen = async (remotePath) => {
        if (syncingWorkspace) return
        setSyncingWorkspace(true)
        setWsNotice(null)
        setWsError(null)
        setWsPickError(null)
        try {
          const res = await callHost('sync-workspace', {
            host: item.alias,
            path: remotePath,
          })
          setWsPickOpen(false)
          if (res?.workspace) {
            setWsNotice(t('newWorkspaceNotice', {
              title: res.workspace.title,
            }))
          }
          if (res?.pluginDiff) {
            sharedState.pluginDiffByHost.set(item.alias, res.pluginDiff)
            setPluginDiff(res.pluginDiff)
          }
          await loadRemoteWorkspaces()
          await onRefreshParent()
        } catch (err) {
          setWsPickOpen(false)
          setWsPickError(remotePickerErrorText(err, t))
        } finally {
          setSyncingWorkspace(false)
        }
      }

      const configDiffersFromActive = isConnected && (
        item.config?.remotePort !== item.activeRemotePort ||
        (item.config?.localPort !== 0 && item.config?.localPort !== item.activeLocalPort) ||
        item.config?.profile !== item.activeProfile
      )

      const isZh = String(localeId || '').toLowerCase().startsWith('zh')
      const diffCount = (pluginDiff?.missingOnRemote?.length || 0) +
        (pluginDiff?.missingOnLocal?.length || 0) +
        (pluginDiff?.versionMismatches?.length || 0)
      const hasPluginDiff = Boolean(pluginDiff && diffCount > 0)
      const isDiffCollapsed = sharedState.isPluginDiffCollapsed(item.alias)
      const pluginLabel = (p) => (isZh ? p.title?.zh : p.title?.en) || p.name
      const diffPluginButton = ({ name, direction, label, title }) => {
        const busy = syncingPluginName === `${direction}:${name}`
        return h(Tooltip, { key: name, label: busy ? t('btnSyncingPlugin') : title, side: 'bottom', delayMs: 500 },
          h('button', {
            type: 'button',
            className: 'dsh-rc-btn dsh-rc-btn-sm dsh-rc-diff-sync-btn',
            'data-sync-direction': direction,
            'data-busy': busy ? 'true' : undefined,
            'aria-busy': busy ? 'true' : undefined,
            disabled: syncingPlugin,
            onClick: () => triggerSyncPlugin(name, direction, 'diff'),
          },
          busy && h(SpinnerIcon, { size: 12 }),
          busy ? `${label}…` : label))
      }
      const diffDirectionButton = ({ key, name, direction, title }) => {
        const busy = syncingPluginName === `${direction}:${name}`
        return h(Tooltip, { key, label: busy ? t('btnSyncingPlugin') : title, side: 'bottom', delayMs: 500 },
          h('button', {
            type: 'button',
            className: 'dsh-rc-icon-btn dsh-rc-icon-btn-sm',
            'data-sync-direction': direction,
            'data-busy': busy ? 'true' : undefined,
            'aria-busy': busy ? 'true' : undefined,
            disabled: syncingPlugin,
            'aria-label': busy ? t('btnSyncingPlugin') : title,
            onClick: () => triggerSyncPlugin(name, direction, 'diff'),
          }, busy
            ? h(SpinnerIcon, { size: 14 })
            : (direction === 'pull' ? h(ArrowDownIcon, { size: 14 }) : h(ArrowUpIcon, { size: 14 }))))
      }

      return h('li', {
        className: 'dsh-rc-card',
        'data-ssh-host': item.alias,
        'data-status': item.status,
      },
      h('div', { className: 'dsh-rc-card-top' },
        h('div', { className: 'dsh-rc-host-info' },
          h('span', { className: 'dsh-rc-dot', 'data-status': item.status, 'aria-hidden': 'true' }),
          h('div', { className: 'dsh-rc-host-text' },
            h('div', { className: 'dsh-rc-host-title-row' },
              h('span', { className: 'dsh-rc-host-alias' }, item.alias),
              h('span', { className: 'dsh-rc-status-pill', 'data-status': item.status }, statusLabel(item.status, t))),
            h('span', { className: 'dsh-rc-host-target' }, targetDesc))),
        h('div', { className: 'dsh-rc-actions' },
          item.authPrompt && h('button', {
            type: 'button',
            className: 'dsh-rc-btn dsh-rc-btn-primary',
            onClick: () => onOpenAuthModal(item.authPrompt),
          }, t('btnEnterAuth')),
          isConnected && h('button', {
            type: 'button',
            className: 'dsh-rc-btn dsh-rc-btn-danger',
            disabled: isDisconnecting,
            onClick: () => onDisconnect(item.alias),
          }, t('btnDisconnect')),
          isConnecting && h('button', {
            type: 'button',
            className: 'dsh-rc-btn dsh-rc-btn-danger',
            onClick: () => onDisconnect(item.alias),
          }, t('btnCancelConnect')),
          !isConnected && !isConnecting && !isDisconnecting && h('button', {
            type: 'button',
            className: 'dsh-rc-btn dsh-rc-btn-primary',
            onClick: handleConnectClick,
          }, t('btnConnect')),
          h('button', {
            type: 'button',
            className: 'dsh-rc-btn',
            onClick: () => setSettingsOpen((v) => !v),
          }, settingsOpen ? t('btnHideSettings') : t('btnSettings')))),

      isConnecting && h('div', { className: 'dsh-rc-progress-box', role: 'status' },
        h('span', null, phaseLabel(item, t)),
        (item.phase === 'connecting_ssh' || item.phase === 'awaiting_auth') &&
          item.recentLogs?.length > 0 && h('span', { className: 'dsh-rc-log-line' }, item.recentLogs.at(-1))),

      isConnected && h('div', { className: 'dsh-rc-connected-box' },
        h('div', { className: 'dsh-rc-kv-row' },
          h('span', { className: 'dsh-rc-kv-label' }, t('tunnelLabel')),
          h('span', { className: 'dsh-rc-kv-val' },
            t('tunnelValue', { localPort: String(item.activeLocalPort), remotePort: String(item.activeRemotePort) }))),
        h('div', { className: 'dsh-rc-kv-row' },
          h('span', { className: 'dsh-rc-kv-label' }, t('activeProfileLabel')),
          h('span', { className: 'dsh-rc-kv-val' },
            item.activeProfile || 'web',
            item.initializedFromWeb && h('span', { className: 'dsh-rc-status-pill' }, t('activeProfileInitTag')))),
        item.url && h('div', { className: 'dsh-rc-kv-row' },
          h('span', { className: 'dsh-rc-kv-label' }, t('remoteUrlLabel')),
          h('span', { className: 'dsh-rc-kv-val' },
            h('a', {
              href: item.url,
              target: '_blank',
              rel: 'noopener noreferrer',
              className: 'dsh-rc-url-link',
            }, item.url),
            h('button', {
              type: 'button',
              className: 'dsh-rc-btn dsh-rc-btn-sm',
              onClick: handleCopyUrl,
            }, copiedUrl ? t('urlCopied') : t('btnCopyUrl')))),

        // Sync local plugin row
        h('div', { className: 'dsh-rc-sync-row' },
          h('span', { className: 'dsh-rc-kv-label' }, t('syncPluginLabel')),
          localPlugins && localPlugins.length > 0
            ? h('div', { className: 'dsh-rc-sync-controls' },
              h('select', {
                className: 'dsh-rc-select',
                value: selectedPlugin,
                disabled: syncingPlugin,
                'aria-label': t('syncPluginLabel'),
                onChange: (e) => setSelectedPlugin(e.target.value),
              },
              localPlugins.map((p) => {
                const displayTitle = (isZh ? p.title?.zh : p.title?.en) || p.name
                return h('option', { key: p.name, value: p.name }, `${displayTitle} (v${p.version})`)
              })),
              h('button', {
                type: 'button',
                className: 'dsh-rc-btn dsh-rc-btn-primary dsh-rc-btn-sm',
                disabled: !selectedPlugin || syncingPlugin,
                onClick: () => triggerSyncPlugin(selectedPlugin),
              },
              syncingPlugin && h(SpinnerIcon, { size: 12 }),
              syncingPlugin ? t('btnSyncingPlugin') : t('btnSyncPlugin')))
            : h('span', { className: 'dsh-rc-field-hint' }, t('syncPluginNoLocal'))),

        syncOrigin !== 'diff' && syncNotice && h('div', { className: 'dsh-rc-notice', role: 'status' }, syncNotice),
        syncOrigin !== 'diff' && syncError && h('div', { className: 'dsh-rc-error-inline', role: 'alert' }, syncError),

        // Sync remote workspace row (no globe icon, no sync by path button)
        h('div', { className: 'dsh-rc-sync-row', 'data-sync-workspace-row': item.alias },
          h('span', { className: 'dsh-rc-kv-label' }, t('syncWorkspaceLabel')),
          loadingWorkspaces && remoteWorkspaces.length === 0
            ? h('span', { className: 'dsh-rc-field-hint' }, t('syncWorkspaceLoading'))
            : h('div', { className: 'dsh-rc-sync-controls' },
              remoteWorkspaces.length > 0
                ? h(React.Fragment, null,
                  h('select', {
                    className: 'dsh-rc-select',
                    value: selectedRemoteWsId,
                    disabled: syncingWorkspace,
                    'aria-label': t('syncWorkspaceLabel'),
                    onChange: (e) => setSelectedRemoteWsId(e.target.value),
                  },
                  remoteWorkspaces.map((ws) => {
                    const count = Number(ws.sessionCount ?? 0)
                    const sessions = t(count === 1 ? 'sessionsCountOne' : 'sessionsCountOther', {
                      count: String(count),
                    })
                    return h('option', {
                      key: ws.remoteWorkspaceId,
                      value: ws.remoteWorkspaceId,
                    }, t('syncWorkspaceOptionFmt', {
                      title: ws.title,
                      path: ws.path,
                      sessions,
                      syncedTag: ws.synced ? t('syncWorkspaceSyncedTag') : '',
                    }))
                  })),
                  h('button', {
                    type: 'button',
                    className: 'dsh-rc-btn dsh-rc-btn-primary dsh-rc-btn-sm',
                    disabled: syncingWorkspace || !selectedRemoteWsId,
                    onClick: handleSyncWorkspaceClick,
                  }, syncingWorkspace ? t('btnSyncingWorkspace') : t('btnSyncWorkspace')))
                : h('span', { className: 'dsh-rc-field-hint' }, t('syncWorkspaceEmpty')),
              h('span', { className: 'dsh-rc-icon-actions' },
                h(Tooltip, { label: t('btnRefreshWorkspaces'), side: 'bottom', delayMs: 500 },
                  h('button', {
                    type: 'button',
                    className: 'dsh-rc-icon-btn',
                    disabled: loadingWorkspaces || syncingWorkspace,
                    'aria-label': t('btnRefreshWorkspaces'),
                    onClick: () => { void loadRemoteWorkspaces() },
                  }, h(IconRefreshOutlineRegular, { size: 15 }))),
                h(Tooltip, { label: t('btnNewWorkspace'), side: 'bottom', delayMs: 500 },
                  h('button', {
                    type: 'button',
                    className: 'dsh-rc-icon-btn dsh-rc-icon-btn-primary',
                    disabled: syncingWorkspace,
                    'aria-label': t('btnNewWorkspace'),
                    onClick: () => {
                      setWsError(null)
                      setWsNotice(null)
                      setWsPickError(null)
                      setWsPickOpen(true)
                    },
                  }, h(IconPlusOutlineRegular, { size: 16 })))))),

        wsNotice && h('div', { className: 'dsh-rc-notice', role: 'status' }, wsNotice),
        wsError && h('div', { className: 'dsh-rc-error-inline', role: 'alert' }, wsError),

        h(RemoteDirectoryPickerModal, {
          host: item.alias,
          open: isConnected && wsPickOpen,
          busy: syncingWorkspace,
          onClose: () => setWsPickOpen(false),
          onOpen: (remotePath) => { void handleWsPickOpen(remotePath) },
          t,
        }),

        h(FolderErrorModal, {
          error: isConnected ? wsPickError : null,
          canRetry: isConnected,
          onClose: () => setWsPickError(null),
          onRetry: () => {
            setWsPickError(null)
            setWsPickOpen(true)
          },
          t,
        }),

        // Collapsible plugin difference banner with long-term persisted collapse/expand state
        hasPluginDiff && h('div', {
          className: 'dsh-rc-diff-box',
          'data-collapsed': isDiffCollapsed ? 'true' : 'false',
          role: 'status',
        },
          h('div', { className: 'dsh-rc-diff-header' },
            h('span', {
              className: 'dsh-rc-diff-header-left',
              onClick: () => sharedState.togglePluginDiffCollapsed(item.alias),
            },
            h('span', null, t('pluginDiffTitle')),
            h('span', { className: 'dsh-rc-diff-count' }, String(diffCount))),
            h('button', {
              type: 'button',
              className: 'dsh-rc-btn dsh-rc-btn-sm dsh-rc-diff-toggle-btn',
              'aria-expanded': !isDiffCollapsed,
              onClick: () => sharedState.togglePluginDiffCollapsed(item.alias),
            },
            h(IconChevronDownOutlineRegular, {
              size: 12,
              className: 'dsh-rc-diff-chevron',
              'data-collapsed': isDiffCollapsed ? 'true' : 'false',
            }),
            isDiffCollapsed ? t('btnExpandDiff') : t('btnCollapseDiff'))),
          !isDiffCollapsed && pluginDiff.missingOnRemote?.length > 0 && h('div', { className: 'dsh-rc-diff-section' },
            h('span', null, t('pluginDiffMissingOnRemote')),
            h('div', { className: 'dsh-rc-diff-tags' },
              pluginDiff.missingOnRemote.map((mp) => diffPluginButton({
                name: mp.name,
                direction: 'push',
                label: pluginLabel(mp),
                title: t('diffPushTitle', { name: `${mp.name} (v${mp.version})`, host: item.alias }),
              })))),
          !isDiffCollapsed && pluginDiff.missingOnLocal?.length > 0 && h('div', { className: 'dsh-rc-diff-section' },
            h('span', null, t('pluginDiffMissingOnLocal')),
            h('div', { className: 'dsh-rc-diff-tags' },
              pluginDiff.missingOnLocal.map((rp) => diffPluginButton({
                name: rp.name,
                direction: 'pull',
                label: pluginLabel(rp),
                title: t('diffPullTitle', { name: `${rp.name} (v${rp.version})`, host: item.alias }),
              })))),
          !isDiffCollapsed && pluginDiff.versionMismatches?.length > 0 && h('div', { className: 'dsh-rc-diff-section' },
            h('span', null, t('pluginDiffVersionMismatch')),
            pluginDiff.versionMismatches.map((vp) => {
              const rowBusy = syncingPluginName === `push:${vp.name}` || syncingPluginName === `pull:${vp.name}`
              return h('div', { key: vp.name, className: 'dsh-rc-diff-row', 'data-busy': rowBusy ? 'true' : undefined },
                h('span', { className: 'dsh-rc-diff-row-name' },
                  t('diffVersionPair', {
                    name: pluginLabel(vp),
                    localVersion: vp.localVersion,
                    remoteVersion: vp.remoteVersion,
                  })),
                h('div', { className: 'dsh-rc-diff-tags' },
                  rowBusy && h('span', { className: 'dsh-rc-diff-sync-status', role: 'status' }, t('btnSyncingPlugin')),
                  diffDirectionButton({
                    key: 'push',
                    name: vp.name,
                    direction: 'push',
                    title: t('diffPushTitle', { name: `${vp.name} (v${vp.localVersion})`, host: item.alias }),
                  }),
                  diffDirectionButton({
                    key: 'pull',
                    name: vp.name,
                    direction: 'pull',
                    title: t('diffPullTitle', { name: `${vp.name} (v${vp.remoteVersion})`, host: item.alias }),
                  })))
            }))),

        syncOrigin === 'diff' && syncNotice && h('div', { className: 'dsh-rc-notice', role: 'status' }, syncNotice),
        syncOrigin === 'diff' && syncError && h('div', { className: 'dsh-rc-error-inline', role: 'alert' }, syncError),

        configDiffersFromActive && h('div', { className: 'dsh-rc-field-hint' },
          t('nextConfigNotice', {
            remotePort: String(item.config.remotePort),
            localPort: String(item.config.localPort),
            profile: item.config.profile,
          }))),

      isRemotePortConflict && h('div', { className: 'dsh-rc-conflict-box', role: 'alert' },
        h('h4', { className: 'dsh-rc-conflict-title' },
          t('portConflictTitle', { port: String(conflictPort) })),
        h('p', { className: 'dsh-rc-conflict-desc' },
          item.error?.occupantPid
            ? t('portConflictDescWithProcess', {
              port: String(conflictPort),
              pid: String(item.error.occupantPid),
              cmd: item.error.occupantCommand ? ` (${item.error.occupantCommand})` : '',
            })
            : t('portConflictDescGeneric', { port: String(conflictPort) })),
        h('div', { className: 'dsh-rc-conflict-controls' },
          h('button', {
            type: 'button',
            className: 'dsh-rc-btn dsh-rc-btn-danger',
            disabled: killingPort || changingPort,
            onClick: async () => {
              setKillingPort(true)
              try {
                await onKillPortAndReconnect(item.alias, conflictPort)
              } finally {
                setKillingPort(false)
              }
            },
          }, killingPort ? t('btnKillingOccupant') : t('btnKillOccupantAndReconnect')),
          h('div', { className: 'dsh-rc-quick-port-group' },
            h('label', { className: 'dsh-rc-field-label' }, t('quickPortLabel')),
            h('input', {
              type: 'number',
              min: 1,
              max: 65535,
              className: 'dsh-rc-input',
              style: { width: '96px' },
              value: quickPort,
              onChange: (e) => setQuickPort(e.target.value),
            }),
            h('button', {
              type: 'button',
              className: 'dsh-rc-btn dsh-rc-btn-primary',
              disabled: changingPort || killingPort,
              onClick: async () => {
                const nextP = Number(quickPort)
                if (!Number.isInteger(nextP) || nextP < 1 || nextP > 65535) return
                setChangingPort(true)
                try {
                  await onSaveConfig(item.alias, { remotePort: nextP })
                  await onConnect(item.alias, nextP)
                } finally {
                  setChangingPort(false)
                }
              },
            }, t('btnChangePortAndReconnect')),
            h('button', {
              type: 'button',
              className: 'dsh-rc-btn',
              disabled: changingPort || killingPort,
              onClick: async () => {
                const nextP = Number(quickPort)
                if (!Number.isInteger(nextP) || nextP < 1 || nextP > 65535) return
                setChangingPort(true)
                try {
                  await onSaveConfig(item.alias, { remotePort: nextP })
                } finally {
                  setChangingPort(false)
                }
              },
            }, t('btnChangePortOnly'))))),

      isLocalPortConflict && h('div', { className: 'dsh-rc-conflict-box', role: 'alert' },
        h('h4', { className: 'dsh-rc-conflict-title' },
          t('localPortConflictTitle', { port: String(item.error?.localPort ?? item.config?.localPort) })),
        h('p', { className: 'dsh-rc-conflict-desc' },
          t('localPortConflictDesc', { port: String(item.error?.localPort ?? item.config?.localPort) })),
        h('div', { className: 'dsh-rc-conflict-controls' },
          h('button', {
            type: 'button',
            className: 'dsh-rc-btn dsh-rc-btn-primary',
            onClick: async () => {
              await onSaveConfig(item.alias, { localPort: 0 })
              await onConnect(item.alias)
            },
          }, t('btnAutoLocalPortAndReconnect')))),

      item.status === 'error' && !isRemotePortConflict && !isLocalPortConflict && item.error?.message && h('div', {
        className: 'dsh-rc-conflict-box',
        role: 'alert',
      },
      h('p', { className: 'dsh-rc-conflict-desc', style: { color: 'var(--dsw-alias-state-error-primary)' } },
        item.error.message)),

      settingsOpen && h('form', { className: 'dsh-rc-settings-panel', onSubmit: handleSaveConfig },
        h('div', { className: 'dsh-rc-form-grid' },
          h('div', { className: 'dsh-rc-field' },
            h('label', { className: 'dsh-rc-field-label' }, t('fieldRemotePort')),
            h('input', {
              type: 'number',
              min: 1,
              max: 65535,
              className: 'dsh-rc-input',
              value: remotePortInput,
              onChange: (e) => setRemotePortInput(e.target.value),
            }),
            h('span', { className: 'dsh-rc-field-hint' }, t('fieldRemotePortHint'))),
          h('div', { className: 'dsh-rc-field' },
            h('label', { className: 'dsh-rc-field-label' }, t('fieldLocalPort')),
            h('input', {
              type: 'number',
              min: 0,
              max: 65535,
              className: 'dsh-rc-input',
              value: localPortInput,
              onChange: (e) => setLocalPortInput(e.target.value),
            }),
            h('span', { className: 'dsh-rc-field-hint' }, t('fieldLocalPortHint'))),
          h('div', { className: 'dsh-rc-field' },
            h('label', { className: 'dsh-rc-field-label' }, t('fieldProfile')),
            h('input', {
              type: 'text',
              className: 'dsh-rc-input',
              value: profileInput,
              onChange: (e) => setProfileInput(e.target.value),
            }),
            h('span', { className: 'dsh-rc-field-hint' }, t('fieldProfileHint')))),
        configErr && h('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-state-error-primary)' } }, configErr),
        h('div', { className: 'dsh-rc-settings-foot' },
          h('span', { className: 'dsh-rc-notice' }, savedBanner ? t('configSavedNotice') : ''),
          h('button', {
            type: 'submit',
            className: 'dsh-rc-btn dsh-rc-btn-primary',
            disabled: savingConfig,
          }, savingConfig ? t('btnSavingConfig') : t('btnSaveConfig')))))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, {
          zh,
          en,
          ja: {
            ...en,
            btnNewWorkspace: 'ワークスペースを追加',
            dirPickerTitle: 'ワークスペースディレクトリを選択',
            dirPickerHome: 'ホーム',
            dirPickerNewFolder: '新しいフォルダ',
            dirPickerFolderName: 'フォルダ名',
            dirPickerCreateIn: '「{name}」内に新しいフォルダ',
            dirPickerUntitledFolder: '名称未設定フォルダ',
            dirPickerCreate: '作成',
            dirPickerCancel: 'キャンセル',
            dirPickerOpen: '開く',
            dirPickerEditPath: 'パスを編集',
            dirPickerLoading: '読み込み中…',
            dirPickerTruncated: 'フォルダが多すぎて一覧表示できません。先頭のみ表示しています。',
            dirPickerShowHidden: '隠しファイルを表示',
            authShowSecret: 'シークレットを表示',
            authHideSecret: 'シークレットを隠す',
          },
          es: {
            ...en,
            btnNewWorkspace: 'Añadir espacio de trabajo',
            dirPickerTitle: 'Seleccionar carpeta de trabajo',
            dirPickerHome: 'Inicio',
            dirPickerNewFolder: 'Nueva carpeta',
            dirPickerFolderName: 'Nombre de la carpeta',
            dirPickerCreateIn: 'Nueva carpeta en "{name}"',
            dirPickerUntitledFolder: 'Carpeta sin título',
            dirPickerCreate: 'Crear',
            dirPickerCancel: 'Cancelar',
            dirPickerOpen: 'Abrir',
            dirPickerEditPath: 'Editar ruta',
            dirPickerLoading: 'Cargando…',
            dirPickerTruncated: 'Hay demasiadas carpetas; solo se muestra el principio.',
            dirPickerShowHidden: 'Mostrar archivos ocultos',
            authShowSecret: 'Mostrar secreto',
            authHideSecret: 'Ocultar secreto',
          },
          fr: {
            ...en,
            btnNewWorkspace: 'Ajouter un espace de travail',
            dirPickerTitle: 'Choisir le dossier de travail',
            dirPickerHome: 'Dossier personnel',
            dirPickerNewFolder: 'Nouveau dossier',
            dirPickerFolderName: 'Nom du dossier',
            dirPickerCreateIn: 'Nouveau dossier dans « {name} »',
            dirPickerUntitledFolder: 'Dossier sans titre',
            dirPickerCreate: 'Créer',
            dirPickerCancel: 'Annuler',
            dirPickerOpen: 'Ouvrir',
            dirPickerEditPath: 'Modifier le chemin',
            dirPickerLoading: 'Chargement…',
            dirPickerTruncated: 'Trop de dossiers à afficher ; seul le début est affiché.',
            dirPickerShowHidden: 'Afficher les fichiers cachés',
            authShowSecret: 'Afficher le secret',
            authHideSecret: 'Cacher le secret',
          },
          de: {
            ...en,
            btnNewWorkspace: 'Arbeitsbereich hinzufügen',
            dirPickerTitle: 'Arbeitsverzeichnis auswählen',
            dirPickerHome: 'Persönlicher Ordner',
            dirPickerNewFolder: 'Neuer Ordner',
            dirPickerFolderName: 'Ordnername',
            dirPickerCreateIn: 'Neuer Ordner in „{name}“',
            dirPickerUntitledFolder: 'Unbenannter Ordner',
            dirPickerCreate: 'Erstellen',
            dirPickerCancel: 'Abbrechen',
            dirPickerOpen: 'Öffnen',
            dirPickerEditPath: 'Pfad bearbeiten',
            dirPickerLoading: 'Laden…',
            dirPickerTruncated: 'Zu viele Ordner; nur der Anfang wird angezeigt.',
            dirPickerShowHidden: 'Versteckte Dateien anzeigen',
            authShowSecret: 'Geheimnis zeigen',
            authHideSecret: 'Geheimnis verbergen',
          },
          ru: {
            ...en,
            btnNewWorkspace: 'Добавить рабочее пространство',
            dirPickerTitle: 'Выбрать рабочую папку',
            dirPickerHome: 'Домашняя папка',
            dirPickerNewFolder: 'Новая папка',
            dirPickerFolderName: 'Имя папки',
            dirPickerCreateIn: 'Новая папка в «{name}»',
            dirPickerUntitledFolder: 'Папка без названия',
            dirPickerCreate: 'Создать',
            dirPickerCancel: 'Отмена',
            dirPickerOpen: 'Открыть',
            dirPickerEditPath: 'Изменить путь',
            dirPickerLoading: 'Загрузка…',
            dirPickerTruncated: 'Папок слишком много; показана только начальная часть списка.',
            dirPickerShowHidden: 'Показать скрытые файлы',
            authShowSecret: 'Показать секрет',
            authHideSecret: 'Скрыть секрет',
          },
          pt: {
            ...en,
            btnNewWorkspace: 'Adicionar espaço de trabalho',
            dirPickerTitle: 'Selecionar pasta de trabalho',
            dirPickerHome: 'Pasta pessoal',
            dirPickerNewFolder: 'Nova pasta',
            dirPickerFolderName: 'Nome da pasta',
            dirPickerCreateIn: 'Nova pasta em "{name}"',
            dirPickerUntitledFolder: 'Pasta sem nome',
            dirPickerCreate: 'Criar',
            dirPickerCancel: 'Cancelar',
            dirPickerOpen: 'Abrir',
            dirPickerEditPath: 'Editar caminho',
            dirPickerLoading: 'Carregando…',
            dirPickerTruncated: 'Há pastas demais; apenas o início é exibido.',
            dirPickerShowHidden: 'Mostrar arquivos ocultos',
            authShowSecret: 'Mostrar segredo',
            authHideSecret: 'Ocultar segredo',
          },
        }), 'remote-ssh-connect: locale')

        const t = ctx.locale.bind(NS)

        function getClientWorkspaceModel() {
          const wsSvc = ctx.get?.('workspaces')
          if (!wsSvc) return null
          const raw = unwrapCordisService(wsSvc)
          return raw?.model ?? raw?.list ?? wsSvc.list ?? null
        }

        function ensureWorkspaceInClientModel(localWorkspaceId, overrideRecord) {
          const model = getClientWorkspaceModel()
          if (!model || !localWorkspaceId) return
          try {
            model.removedIds?.delete?.(localWorkspaceId)
            const rec = overrideRecord || sharedState.syncedWorkspaces.find((w) => w.localWorkspaceId === localWorkspaceId)
            if (!rec) return
            const snap = model.getSnapshot?.()
            const existing = snap?.items?.find((w) => w.workspaceId === localWorkspaceId)
            const sessionIds = Array.isArray(rec.sessionIds) ? rec.sessionIds : (existing?.sessionIds ?? [])
            const prevMs = existing?.updatedAt ? Date.parse(existing.updatedAt) : 0
            const nextMs = Math.max(Date.now(), (Number.isFinite(prevMs) ? prevMs : 0) + 1)
            const pureTitle = rec.title || localWorkspaceId
            model.upsertView?.({
              workspaceId: localWorkspaceId,
              path: rec.remotePath || rec.path || '/',
              title: pureTitle,
              sessionIds,
              createdAt: rec.createdAt || existing?.createdAt || new Date().toISOString(),
              updatedAt: new Date(nextMs).toISOString(),
            })
          } catch {}
        }

        function addSessionToClientWorkspaceModel(localWorkspaceId, sessionId) {
          const model = getClientWorkspaceModel()
          if (!model || !localWorkspaceId || !sessionId) return
          try {
            const parsed = parseLocalWorkspaceId(localWorkspaceId)
            if (parsed) {
              sessionToRemoteHost.set(sessionId, parsed.host)
            }
            model.removedIds?.delete?.(localWorkspaceId)
            const snap = model.getSnapshot?.()
            const existing = snap?.items?.find((w) => w.workspaceId === localWorkspaceId)
            const rec = sharedState.syncedWorkspaces.find((w) => w.localWorkspaceId === localWorkspaceId)
            if (!existing && !rec) return
            const prevIds = Array.isArray(existing?.sessionIds)
              ? existing.sessionIds
              : (Array.isArray(rec?.sessionIds) ? rec.sessionIds : [])
            const nextIds = prevIds.includes(sessionId) ? prevIds : [sessionId, ...prevIds]
            const prevMs = existing?.updatedAt ? Date.parse(existing.updatedAt) : 0
            const nextMs = Math.max(Date.now(), (Number.isFinite(prevMs) ? prevMs : 0) + 1)
            const pureTitle = existing?.title || rec?.title || localWorkspaceId
            model.upsertView?.({
              workspaceId: localWorkspaceId,
              path: existing?.path || rec?.remotePath || '/',
              title: pureTitle,
              sessionIds: nextIds,
              createdAt: existing?.createdAt || rec?.createdAt || new Date().toISOString(),
              updatedAt: new Date(nextMs).toISOString(),
            })
            reconcileAllModelDirectories()
          } catch {}
        }

        function syncAllWorkspacesToClientModel(syncedList) {
          const model = getClientWorkspaceModel()
          if (!model || !Array.isArray(syncedList)) return
          try {
            const activeIds = new Set()
            const snap = model.getSnapshot?.()
            const existingById = new Map((snap?.items ?? []).map((w) => [w.workspaceId, w]))

            for (const ws of syncedList) {
              if (!ws || !ws.localWorkspaceId || ws.invalidated) continue
              activeIds.add(ws.localWorkspaceId)
              model.removedIds?.delete?.(ws.localWorkspaceId)
              const existing = existingById.get(ws.localWorkspaceId)
              const wsSessionIds = Array.isArray(ws.sessionIds) ? ws.sessionIds : []
              for (const sid of wsSessionIds) {
                if (typeof sid === 'string' && sid) {
                  sessionToRemoteHost.set(sid, ws.host)
                }
              }
              if (Array.isArray(ws.rawSummaries)) {
                for (const s of ws.rawSummaries) {
                  if (s && typeof s.sessionId === 'string') {
                    sessionToRemoteHost.set(s.sessionId, ws.host)
                  }
                }
              }
              const pureTitle = ws.title
              const sameSessions = existing &&
                Array.isArray(existing.sessionIds) &&
                existing.sessionIds.length === wsSessionIds.length &&
                existing.sessionIds.every((id, idx) => id === wsSessionIds[idx])
              if (!existing || existing.title !== pureTitle || existing.path !== ws.remotePath || !sameSessions) {
                const prevMs = existing?.updatedAt ? Date.parse(existing.updatedAt) : 0
                const nextMs = Math.max(Date.now(), (Number.isFinite(prevMs) ? prevMs : 0) + 1)
                model.upsertView?.({
                  workspaceId: ws.localWorkspaceId,
                  path: ws.remotePath || '/',
                  title: pureTitle,
                  sessionIds: wsSessionIds,
                  createdAt: ws.createdAt || existing?.createdAt || new Date().toISOString(),
                  updatedAt: new Date(nextMs).toISOString(),
                })
              }
            }

            for (const [id] of existingById) {
              if (parseLocalWorkspaceId(id) !== null && !activeIds.has(id)) {
                model.removeView?.(id)
              }
            }
          } catch {}
        }

        const requestedProjectionIds = new Set()

        function ensureSessionsInClientStore(syncedList) {
          if (!Array.isArray(syncedList) || syncedList.length === 0) return
          const sessSvc = ctx.get?.('sessions')
          if (!sessSvc) return
          const rawSessions = unwrapCordisService(sessSvc)
          if (!rawSessions || typeof rawSessions.handleSessionAdded !== 'function') return

          try {
            const snap = rawSessions.list?.getSnapshot?.()
            const byId = snap?.byId ?? {}
            const projectionsBySession = snap?.projectionsBySession ?? {}

            for (const ws of syncedList) {
              if (!ws || !ws.connected || ws.invalidated) continue
              if (Array.isArray(ws.rawSummaries)) {
                for (const summary of ws.rawSummaries) {
                  if (summary && typeof summary.sessionId === 'string') {
                    sessionToRemoteHost.set(summary.sessionId, ws.host)
                    rawSessions.handleSessionAdded(summary)
                  }
                }
              }
              const sids = Array.isArray(ws.sessionIds) ? ws.sessionIds : []
              for (const sid of sids) {
                if (!sid || typeof sid !== 'string') continue
                sessionToRemoteHost.set(sid, ws.host)
                if (!byId[sid]) {
                  rawSessions.handleSessionAdded({
                    sessionId: sid,
                    updatedAt: 0,
                    agentAvailable: false,
                    running: false,
                    blank: true,
                    cwd: ws.remotePath || '/',
                  })
                }
                const projState = projectionsBySession[sid]?.state
                if (
                  projState !== 'ready' &&
                  projState !== 'loading' &&
                  !requestedProjectionIds.has(sid) &&
                  typeof rawSessions.refreshProjections === 'function'
                ) {
                  requestedProjectionIds.add(sid)
                  Promise.resolve(rawSessions.refreshProjections(sid))
                    .catch(() => { requestedProjectionIds.delete(sid) })
                    .finally(() => { sharedState.notify() })
                }
              }
            }
          } catch {}
        }

        /**
         * Per-remote-host ModelCatalogDirectory implementation that mirrors DSH's
         * `ModelCatalogDirectory` interface (`store`, `load()`, `reasoningFor()`, `refresh()`, `resetGeneration()`),
         * fetching the remote host's `models/catalog` so remote sessions only display models
         * configured on the remote host.
         */
        function createSimpleCatalogStore(initialState) {
          let state = initialState
          const listeners = new Set()
          const notify = () => {
            for (const fn of [...listeners]) {
              try { fn() } catch {}
            }
          }
          return {
            getSnapshot() {
              return state
            },
            subscribe(fn) {
              listeners.add(fn)
              return () => listeners.delete(fn)
            },
            set(next) {
              state = next
              notify()
            },
            update(mutator) {
              const draft = { ...state }
              mutator(draft)
              state = draft
              notify()
            },
          }
        }

        class RemoteModelCatalogDirectory {
          constructor(host) {
            this.host = host
            this.store = createSimpleCatalogStore({
              value: null,
              status: 'idle',
              error: null,
            })
            this.reasoning = new Map()
            this.generation = 0
            this.inflight = undefined
            this.lastLoadedAt = 0
          }

          reasoningFor(selection) {
            if (!selection) return undefined
            return this.reasoning.get(JSON.stringify([selection.provider, selection.model]))
          }

          _normalizeRemoteCatalog(rawCatalog) {
            if (!rawCatalog || typeof rawCatalog !== 'object') {
              return { default: { provider: '', model: '' }, routableProviders: [], groups: [], failures: [] }
            }
            const groups = Array.isArray(rawCatalog.groups) ? rawCatalog.groups : []
            const failures = Array.isArray(rawCatalog.failures) ? rawCatalog.failures : []
            const routableProviders = Array.isArray(rawCatalog.routableProviders) ? rawCatalog.routableProviders : []
            let def = rawCatalog.default
            const defIsRoutable = Boolean(
              def?.provider &&
              def?.model &&
              groups.some((g) => g.id === def.provider && Array.isArray(g.models) && g.models.some((m) => m.id === def.model)),
            )
            if (!defIsRoutable) {
              const firstGroup = groups.find((g) => Array.isArray(g.models) && g.models.length > 0)
              const firstModel = firstGroup?.models?.[0]
              if (firstGroup && firstModel) {
                def = {
                  provider: firstGroup.id,
                  model: firstModel.id,
                  ...(firstModel.reasoning?.defaultEffort !== undefined
                    ? { reasoningEffort: firstModel.reasoning.defaultEffort }
                    : {}),
                }
              }
            }
            return {
              ...rawCatalog,
              default: def || { provider: '', model: '' },
              routableProviders,
              groups,
              failures,
            }
          }

          load() {
            const state = this.store.getSnapshot()
            const now = Date.now()
            if (state.status === 'ready' && state.value !== null) {
              if (now - this.lastLoadedAt > 4_000 && !this.inflight) {
                void this._fetchRemoteCatalog(this.generation, true).catch(() => {})
              }
              return Promise.resolve(state.value)
            }
            if (this.inflight !== undefined) return this.inflight
            return this._fetchRemoteCatalog(this.generation, false)
          }

          _fetchRemoteCatalog(generation, background = false) {
            if (!background) {
              this.store.update((draft) => {
                draft.status = 'loading'
                draft.error = null
              })
            }
            const operation = callHost('model-catalog', { host: this.host })
              .then((res) => {
                const catalog = this._normalizeRemoteCatalog(res?.catalog)
                if (generation === this.generation) {
                  for (const group of catalog.groups) {
                    for (const model of group.models ?? []) {
                      this.reasoning.set(JSON.stringify([group.id, model.id]), model.reasoning)
                    }
                  }
                  this.lastLoadedAt = Date.now()
                  this.store.set({ value: catalog, status: 'ready', error: null })
                }
                return catalog
              })
              .catch((error) => {
                if (generation === this.generation && !background) {
                  this.store.update((draft) => {
                    draft.status = 'error'
                    draft.error = error instanceof Error ? error.message : String(error)
                  })
                }
                throw error
              })
              .finally(() => {
                if (generation === this.generation && this.inflight === operation) {
                  this.inflight = undefined
                }
              })
            this.inflight = operation
            return operation
          }

          invalidate(clear = false) {
            this.generation += 1
            this.inflight = undefined
            const value = clear ? null : this.store.getSnapshot().value
            this.store.set({ value, status: 'idle', error: null })
          }

          refresh() {
            this.invalidate()
            void this.load().catch(() => {})
          }

          resetGeneration() {
            this.reasoning.clear()
            this.invalidate(true)
            void this.load().catch(() => {})
          }
        }

        const remoteCatalogsByHost = new Map()
        const sessionToRemoteHost = new Map()
        const checkedRemoteHostSessionIds = new Set()
        const trackedModelDirectories = new Set()

        function getRemoteHostCatalog(host) {
          let cat = remoteCatalogsByHost.get(host)
          if (!cat) {
            cat = new RemoteModelCatalogDirectory(host)
            remoteCatalogsByHost.set(host, cat)
          }
          return cat
        }

        function resolveRemoteHostForSession(sessionId) {
          if (!sessionId || typeof sessionId !== 'string') return null
          const direct = sessionToRemoteHost.get(sessionId)
          if (direct) return direct

          // Check client workspace model
          try {
            const wsModel = getClientWorkspaceModel()
            const snap = wsModel?.getSnapshot?.()
            for (const w of snap?.items ?? []) {
              const parsed = parseLocalWorkspaceId(w?.workspaceId)
              if (parsed && Array.isArray(w.sessionIds) && w.sessionIds.includes(sessionId)) {
                sessionToRemoteHost.set(sessionId, parsed.host)
                return parsed.host
              }
            }
          } catch {}

          // Check sharedState syncedWorkspaces
          for (const ws of sharedState.syncedWorkspaces) {
            if (!ws || !ws.host) continue
            if (
              (Array.isArray(ws.sessionIds) && ws.sessionIds.includes(sessionId)) ||
              (Array.isArray(ws.rawSummaries) && ws.rawSummaries.some((s) => s?.sessionId === sessionId))
            ) {
              sessionToRemoteHost.set(sessionId, ws.host)
              return ws.host
            }
          }
          return null
        }

        function bindDirectoryToCatalog(directory, targetCatalog, hostTag) {
          if (!directory || directory.disposed || !targetCatalog) return
          if (directory._rcBoundCatalog === targetCatalog) return
          directory._rcBoundCatalog = targetCatalog
          directory._rcBoundHost = hostTag || null
          try {
            if (typeof directory.unsubscribeCatalog === 'function') {
              directory.unsubscribeCatalog()
            }
          } catch {}
          directory.catalog = targetCatalog
          directory.unsubscribeCatalog = targetCatalog.store.subscribe(() => {
            try {
              directory.syncInputs()
            } catch {}
          })
          try {
            directory.syncInputs()
          } catch {}
          void targetCatalog.load().catch(() => {})
        }

        function reconcileDirectoryCatalog(directory) {
          if (!directory || directory.disposed) {
            trackedModelDirectories.delete(directory)
            return
          }
          if (!directory._rcOriginalLocalCatalog) {
            directory._rcOriginalLocalCatalog = directory.catalog
          }
          const sid = directory.sessionId
          const host = resolveRemoteHostForSession(sid)
          if (host) {
            const remoteCat = getRemoteHostCatalog(host)
            bindDirectoryToCatalog(directory, remoteCat, host)
            return
          }
          bindDirectoryToCatalog(directory, directory._rcOriginalLocalCatalog, null)
          if (sid && !checkedRemoteHostSessionIds.has(sid)) {
            checkedRemoteHostSessionIds.add(sid)
            callHost('session-host', { sessionId: sid })
              .then((res) => {
                if (res?.host && typeof res.host === 'string') {
                  sessionToRemoteHost.set(sid, res.host)
                  reconcileDirectoryCatalog(directory)
                }
              })
              .catch(() => {})
          }
        }

        // The `modelDirectories` service instance currently hooked by `installModelDirectoriesInterceptor`.
        let hookedModelDirectories = null

        function reconcileAllModelDirectories() {
          try {
            // `live.directories` is not a public API: feature-detect it so directories created before the
            // hook was installed are still rebound; directories created afterwards are tracked by the hook.
            const liveValues = hookedModelDirectories?.live?.directories?.values
            if (liveValues && typeof liveValues[Symbol.iterator] === 'function') {
              for (const dir of liveValues) {
                trackedModelDirectories.add(dir)
              }
            }
          } catch {}
          for (const dir of [...trackedModelDirectories]) {
            if (!dir || dir.disposed) {
              trackedModelDirectories.delete(dir)
              continue
            }
            reconcileDirectoryCatalog(dir)
          }
        }

        /**
         * Hook `modelDirectories.directoryFor` so remote sessions bind to their host's catalog.
         * Installed once per `modelDirectories` service lifetime through `ctx.inject`; the returned
         * disposer restores the original method and rebinds every tracked directory to its local catalog.
         * @returns {() => void}
         */
        function installModelDirectoriesInterceptor(mdService) {
          const md = unwrapCordisService(mdService)
          if (!md || typeof md.directoryFor !== 'function' || md._rcDirectoryForWrapped) return () => {}
          const hadOwn = Object.prototype.hasOwnProperty.call(md, 'directoryFor')
          const ownDirectoryFor = hadOwn ? md.directoryFor : undefined
          const origDirectoryFor = md.directoryFor.bind(md)
          const wrapped = (sessionId) => {
            const directory = origDirectoryFor(sessionId)
            if (directory && !directory.disposed) {
              if (!directory._rcOriginalLocalCatalog) {
                directory._rcOriginalLocalCatalog = directory.catalog
              }
              trackedModelDirectories.add(directory)
              try {
                reconcileDirectoryCatalog(directory)
              } catch {}
            }
            return directory
          }
          md.directoryFor = wrapped
          md._rcDirectoryForWrapped = true
          hookedModelDirectories = md
          reconcileAllModelDirectories()
          return () => {
            if (md.directoryFor === wrapped) {
              if (hadOwn) md.directoryFor = ownDirectoryFor
              else delete md.directoryFor
            }
            delete md._rcDirectoryForWrapped
            if (hookedModelDirectories === md) hookedModelDirectories = null
            for (const dir of [...trackedModelDirectories]) {
              try {
                if (dir && !dir.disposed && dir._rcOriginalLocalCatalog) {
                  bindDirectoryToCatalog(dir, dir._rcOriginalLocalCatalog, null)
                }
              } catch {}
            }
            trackedModelDirectories.clear()
          }
        }

        // Shared reactive store across sidebar and SSH Connect panel
        const sharedState = {
          hostsByAlias: new Map(),
          syncedWorkspaces: [],
          invalidatedWorkspaces: [],
          dismissedInvalidWsIds: new Set(),
          authPrompts: [],
          remoteWorkspacesByHost: new Map(),
          pluginDiffByHost: new Map(),
          collapsedPluginDiffs: loadPersistedCollapsedDiffs(),
          listeners: new Set(),
          notify() {
            for (const fn of [...this.listeners]) {
              try { fn() } catch {}
            }
          },
          subscribe(fn) {
            this.listeners.add(fn)
            return () => this.listeners.delete(fn)
          },
          dismissInvalidWorkspace(localWorkspaceId) {
            if (!localWorkspaceId) return
            this.dismissedInvalidWsIds.add(localWorkspaceId)
            this.notify()
          },
          isPluginDiffCollapsed(host) {
            if (this.collapsedPluginDiffs.has(host)) {
              return Boolean(this.collapsedPluginDiffs.get(host))
            }
            const hostItem = this.hostsByAlias.get(host)
            if (typeof hostItem?.config?.pluginDiffCollapsed === 'boolean') {
              return hostItem.config.pluginDiffCollapsed
            }
            return false
          },
          togglePluginDiffCollapsed(host) {
            const next = !this.isPluginDiffCollapsed(host)
            this.collapsedPluginDiffs.set(host, next)
            savePersistedCollapsedDiffs(this.collapsedPluginDiffs)
            const hostItem = this.hostsByAlias.get(host)
            if (hostItem?.config) {
              hostItem.config.pluginDiffCollapsed = next
            }
            this.notify()
            void callHost('configure', {
              host,
              config: { pluginDiffCollapsed: next },
            }).catch(() => {})
          },
          updateFromList(res) {
            if (!res || typeof res !== 'object') return
            const prevConnectedHosts = new Set(
              [...this.hostsByAlias.values()].filter((hItem) => hItem.status === 'connected').map((hItem) => hItem.alias),
            )
            this.hostsByAlias.clear()
            const prompts = []
            let newlyConnected = false
            let collapsedChanged = false
            for (const hItem of res.hosts ?? []) {
              this.hostsByAlias.set(hItem.alias, hItem)
              if (hItem.authPrompt) prompts.push(hItem.authPrompt)
              if (
                typeof hItem.config?.pluginDiffCollapsed === 'boolean' &&
                !this.collapsedPluginDiffs.has(hItem.alias)
              ) {
                this.collapsedPluginDiffs.set(hItem.alias, hItem.config.pluginDiffCollapsed)
                collapsedChanged = true
              }
              if (hItem.status === 'connected' && !prevConnectedHosts.has(hItem.alias)) {
                newlyConnected = true
                getRemoteHostCatalog(hItem.alias).refresh()
                for (const id of [...this.dismissedInvalidWsIds]) {
                  if (parseLocalWorkspaceId(id)?.host === hItem.alias) {
                    this.dismissedInvalidWsIds.delete(id)
                  }
                }
              }
            }
            if (collapsedChanged) {
              savePersistedCollapsedDiffs(this.collapsedPluginDiffs)
            }
            this.authPrompts = prompts
            this.syncedWorkspaces = Array.isArray(res.syncedWorkspaces)
              ? res.syncedWorkspaces.filter((w) => !w.invalidated)
              : []
            this.invalidatedWorkspaces = Array.isArray(res.invalidatedWorkspaces)
              ? res.invalidatedWorkspaces
              : []
            const currentInvalidIds = new Set(this.invalidatedWorkspaces.map((w) => w.localWorkspaceId))
            for (const id of [...this.dismissedInvalidWsIds]) {
              if (!currentInvalidIds.has(id)) {
                this.dismissedInvalidWsIds.delete(id)
              }
            }

            syncAllWorkspacesToClientModel(this.syncedWorkspaces)
            ensureSessionsInClientStore(this.syncedWorkspaces)
            reconcileAllModelDirectories()
            if (newlyConnected) {
              try {
                const sessSvc = ctx.get?.('sessions')
                void sessSvc?.refresh?.()
              } catch {}
            }
            this.notify()
          },
        }

        async function refreshSharedState() {
          try {
            const res = await callHost('list', {})
            sharedState.updateFromList(res)
            return res
          } catch {
            return null
          }
        }

        async function connectHostFromSidebar(host) {
          try {
            const prev = sharedState.hostsByAlias.get(host)
            if (prev) {
              sharedState.hostsByAlias.set(host, { ...prev, status: 'connecting' })
              sharedState.notify()
            }
            await callHost('connect', { host, waitForReady: false })
            await refreshSharedState()
          } catch {}
        }

        // Hook modelDirectories.directoryFor so remote sessions use their remote host's model catalog.
        // `ctx.inject` runs the callback whenever the service becomes available and disposes the hook
        // with it, so no polling is needed.
        if (typeof ctx.inject === 'function') {
          ctx.inject(['modelDirectories'], (scope) => {
            scope.effect(
              () => installModelDirectoriesInterceptor(scope.modelDirectories),
              'remote-ssh-connect: modelDirectories intercept',
            )
          })
        }

        // Intercept uiWorkspace.startSession, openWorkspace, and connectWorkspace on the underlying service instance
        ctx.effect(() => {
          const uiWsProxy = ctx.get?.('uiWorkspace')
          const uiWs = unwrapCordisService(uiWsProxy)
          if (!uiWs || typeof uiWs.startSession !== 'function') return () => {}

          const origStartSession = uiWs.startSession.bind(uiWs)
          const origOpenWorkspace = typeof uiWs.openWorkspace === 'function' ? uiWs.openWorkspace.bind(uiWs) : null
          const origConnectWorkspace = typeof uiWs.connectWorkspace === 'function' ? uiWs.connectWorkspace.bind(uiWs) : null

          uiWs.startSession = (workspaceId, options) => {
            const parsed = parseLocalWorkspaceId(workspaceId)
            if (parsed) {
              const hostInfo = sharedState.hostsByAlias.get(parsed.host)
              if (!hostInfo || hostInfo.status !== 'connected') {
                void connectHostFromSidebar(parsed.host)
                return
              }
              ensureWorkspaceInClientModel(workspaceId)
            }
            return origStartSession(workspaceId, options)
          }

          if (origOpenWorkspace) {
            uiWs.openWorkspace = async (workspaceId, beforeOpen, options) => {
              const parsed = parseLocalWorkspaceId(workspaceId)
              if (parsed) {
                const hostInfo = sharedState.hostsByAlias.get(parsed.host)
                if (!hostInfo || hostInfo.status !== 'connected') {
                  await connectHostFromSidebar(parsed.host)
                  return
                }
                ensureWorkspaceInClientModel(workspaceId)
              }
              return origOpenWorkspace(workspaceId, beforeOpen, options)
            }
          }

          if (origConnectWorkspace) {
            uiWs.connectWorkspace = async (workspaceId, options) => {
              const parsed = parseLocalWorkspaceId(workspaceId)
              if (parsed) {
                ensureWorkspaceInClientModel(workspaceId)
              }
              const sessionId = await origConnectWorkspace(workspaceId, options)
              if (parsed && sessionId) {
                addSessionToClientWorkspaceModel(workspaceId, sessionId)
              }
              return sessionId
            }
          }

          return () => {
            uiWs.startSession = origStartSession
            if (origOpenWorkspace) uiWs.openWorkspace = origOpenWorkspace
            if (origConnectWorkspace) uiWs.connectWorkspace = origConnectWorkspace
          }
        }, 'remote-ssh-connect: uiWorkspace intercept')

        // Register remote workspace actions into the built-in workspace context menu (Connect / Disconnect / Open remote native DSH)
        ctx.effect(() => {
          ctx.slots.inject('contextMenu.icon', function* () {
            yield ctx.slots.register({ name: 'contextMenu.icon', key: 'remote-ssh-connect.connect' }, ConnectMenuIcon)
            yield ctx.slots.register({ name: 'contextMenu.icon', key: 'remote-ssh-connect.disconnect' }, DisconnectIcon)
            yield ctx.slots.register({ name: 'contextMenu.icon', key: 'remote-ssh-connect.open-native' }, OpenNativeMenuIcon)
          })
        }, 'remote-ssh-connect: contextMenu icons')

        ctx.effect(() => {
          const contextMenus = ctx.get?.('contextMenus')
          if (!contextMenus || typeof contextMenus.register !== 'function') return () => {}
          return contextMenus.register({
            id: 'remote-ssh-connect.workspace-actions',
            target: 'workspace',
            order: 10,
            resolve: ({ workspaceId }) => {
              const parsed = parseLocalWorkspaceId(workspaceId)
              if (!parsed) return []
              const hostInfo = sharedState.hostsByAlias.get(parsed.host)
              const isConnected = hostInfo?.status === 'connected'
              const items = []
              if (!isConnected) {
                items.push({
                  id: 'remote-ssh-connect.connect',
                  label: t('menuConnectHost', { host: parsed.host }),
                  icon: { key: 'remote-ssh-connect.connect' },
                  run: () => {
                    void connectHostFromSidebar(parsed.host)
                  },
                })
              } else {
                if (hostInfo?.url) {
                  items.push({
                    id: 'remote-ssh-connect.open-native',
                    label: t('menuOpenRemoteNative', { host: parsed.host }),
                    icon: { key: 'remote-ssh-connect.open-native' },
                    run: () => {
                      window.open(hostInfo.url, '_blank', 'noopener,noreferrer')
                    },
                  })
                }
                items.push({
                  id: 'remote-ssh-connect.disconnect',
                  label: t('menuDisconnectHost', { host: parsed.host }),
                  icon: { key: 'remote-ssh-connect.disconnect' },
                  run: () => {
                    void callHost('disconnect', { host: parsed.host }).then(() => refreshSharedState())
                  },
                })
              }
              return items
            },
          })
        }, 'remote-ssh-connect: workspace contextMenu')

        const SVG_NS = 'http://www.w3.org/2000/svg'

        function createConnectGlyph() {
          const svg = document.createElementNS(SVG_NS, 'svg')
          svg.setAttribute('width', '14')
          svg.setAttribute('height', '14')
          svg.setAttribute('viewBox', '0 0 16 16')
          svg.setAttribute('fill', 'none')
          svg.setAttribute('aria-hidden', 'true')
          const path = document.createElementNS(SVG_NS, 'path')
          path.setAttribute('d', 'M6.5 9.5L9.5 6.5M5 7L3.5 8.5C2.4 9.6 2.4 11.4 3.5 12.5C4.6 13.6 6.4 13.6 7.5 12.5L9 11M11 9L12.5 7.5C13.6 6.4 13.6 4.6 12.5 3.5C11.4 2.4 9.6 2.4 8.5 3.5L7 5')
          path.setAttribute('stroke', 'currentColor')
          path.setAttribute('stroke-width', '1.5')
          path.setAttribute('stroke-linecap', 'round')
          svg.appendChild(path)
          return svg
        }

        /**
         * Find the title span of a built-in workspace row. The Workspaces list exposes no stable hook for
         * the title, so match its CSS-module class first and fall back to the row structure
         * (`<span projectText><span title>` as the third child of the row).
         */
        function findWorkspaceRowTitle(row) {
          return row.querySelector('[class*="projectText"] > [class*="title"]')
            || row.querySelector(':scope > span:nth-child(3) > span:only-child')
        }

        /**
         * Synchronize `data-rc-status` and `data-rc-host` attributes onto remote workspace rows
         * (`[data-row-key^="workspace:remote:"]`) in the built-in Workspaces list so the VS Code-style
         * remote corner badge and disconnected Connect-Host button reflect live connection state.
         */
        function decorateRemoteWorkspaceRowsInDom() {
          if (typeof document === 'undefined') return
          try {
            const rows = document.querySelectorAll('[data-row-key^="workspace:remote:"]')
            for (const row of rows) {
              const rowKey = row.getAttribute('data-row-key') || ''
              const wsId = rowKey.startsWith('workspace:') ? rowKey.slice('workspace:'.length) : ''
              const parsed = parseLocalWorkspaceId(wsId)
              if (!parsed) continue
              const hostInfo = sharedState.hostsByAlias.get(parsed.host)
              const wsRec = sharedState.syncedWorkspaces.find((w) => w.localWorkspaceId === wsId)
              const status = hostInfo?.status || wsRec?.hostStatus || 'disconnected'
              if (row.getAttribute('data-rc-status') !== status) {
                row.setAttribute('data-rc-status', status)
              }
              if (row.getAttribute('data-rc-host') !== parsed.host) {
                row.setAttribute('data-rc-host', parsed.host)
              }
              const titleEl = findWorkspaceRowTitle(row)
              if (titleEl && titleEl.getAttribute('data-rc-host-label') !== parsed.host) {
                titleEl.setAttribute('data-rc-host-label', parsed.host)
              }

              const actionsSpan = row.lastElementChild
              if (!actionsSpan) continue
              let connectBtn = actionsSpan.querySelector('.dsh-rc-inline-connect-btn')

              if (status !== 'connected') {
                const isConnecting = status === 'connecting'
                const tip = isConnecting
                  ? t('sidebarConnectingHost')
                  : `${t('sidebarConnectHost')} (${parsed.host})`
                if (!connectBtn) {
                  connectBtn = document.createElement('button')
                  connectBtn.type = 'button'
                  connectBtn.className = 'dsh-rc-inline-connect-btn'
                  connectBtn.appendChild(createConnectGlyph())
                  connectBtn.addEventListener('click', (e) => {
                    e.stopPropagation()
                    e.preventDefault()
                    void connectHostFromSidebar(parsed.host)
                  })
                  actionsSpan.appendChild(connectBtn)
                }
                connectBtn.disabled = isConnecting
                if (connectBtn.getAttribute('title') !== tip) {
                  connectBtn.setAttribute('title', tip)
                  connectBtn.setAttribute('aria-label', tip)
                }
              } else if (connectBtn) {
                connectBtn.remove()
              }
            }
          } catch {}
        }

        /**
         * Frame-wide overlay mounted in `shell.overlay`:
         * - Injects global CSS (including the VS Code-style remote corner badge on remote workspace folders).
         * - Syncs connection status attributes onto remote workspace rows in the built-in Workspaces list.
         * - Shows `InvalidatedWorkspaceModal` whenever a remote workspace was deleted on the remote host.
         * - Shows `AuthModal` when connecting a host from the sidebar while outside the SSH Connect page.
         */
        function RemoteConnectShellOverlay() {
          const [, setTick] = React.useState(0)

          React.useEffect(() => {
            const unsub = sharedState.subscribe(() => {
              setTick((n) => n + 1)
              decorateRemoteWorkspaceRowsInDom()
            })
            void refreshSharedState()
            decorateRemoteWorkspaceRowsInDom()
            return unsub
          }, [])

          React.useEffect(() => {
            if (!ctx.locale?.subscribe) return undefined
            return ctx.locale.subscribe(() => {
              setTick((n) => n + 1)
              decorateRemoteWorkspaceRowsInDom()
            })
          }, [])

          React.useEffect(() => {
            const hasTransition = [...sharedState.hostsByAlias.values()].some(
              (hItem) => hItem.status === 'connecting' || hItem.status === 'disconnecting' || hItem.authPrompt !== null,
            )
            const timer = setInterval(() => {
              void refreshSharedState()
            }, hasTransition ? 900 : 4500)
            return () => clearInterval(timer)
          }, [sharedState.authPrompts.length])

          React.useEffect(() => {
            decorateRemoteWorkspaceRowsInDom()
            if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return undefined
            // The Workspaces list virtualizes and re-renders its rows, so re-apply the decoration when rows
            // are (re)mounted. Only `childList` is observed (our own attribute writes never re-trigger it),
            // and bursts of mutations are coalesced into one pass per animation frame.
            let scheduled = 0
            const schedule = typeof requestAnimationFrame === 'function'
              ? (fn) => requestAnimationFrame(fn)
              : (fn) => setTimeout(fn, 16)
            const cancel = typeof cancelAnimationFrame === 'function'
              ? (id) => cancelAnimationFrame(id)
              : (id) => clearTimeout(id)
            const obs = new MutationObserver((records) => {
              if (scheduled) return
              const relevant = records.some((r) => [...r.addedNodes].some((n) => n.nodeType === 1))
              if (!relevant) return
              scheduled = schedule(() => {
                scheduled = 0
                decorateRemoteWorkspaceRowsInDom()
              })
            })
            obs.observe(document.body, { childList: true, subtree: true })
            return () => {
              obs.disconnect()
              if (scheduled) cancel(scheduled)
            }
          }, [])

          const firstInvalidated = sharedState.invalidatedWorkspaces.find(
            (w) => !sharedState.dismissedInvalidWsIds.has(w.localWorkspaceId),
          ) || null
          const isSshPageMounted = typeof document !== 'undefined' && Boolean(document.querySelector('[data-dsh-remote-ssh-connect-page]'))
          const sidebarAuthPrompt = !isSshPageMounted ? (sharedState.authPrompts[0] || null) : null

          const handleAckInvalidWorkspace = async (localWorkspaceId) => {
            await callHost('ack-invalid-workspace', { localWorkspaceId })
            sharedState.dismissedInvalidWsIds.delete(localWorkspaceId)
            await refreshSharedState()
          }

          const handleDismissInvalidWorkspace = (localWorkspaceId) => {
            sharedState.dismissInvalidWorkspace(localWorkspaceId)
          }

          const handleOverlayAuthSubmit = async ({ host, promptId, value }) => {
            await callHost('auth-submit', { host, promptId, value })
            await refreshSharedState()
          }

          const handleOverlayAuthCancel = async () => {
            if (!sidebarAuthPrompt) return
            try {
              await callHost('auth-cancel', { host: sidebarAuthPrompt.host, promptId: sidebarAuthPrompt.id })
            } catch {}
            await refreshSharedState()
          }

          return h(React.Fragment, null,
            h('style', null, GLOBAL_SIDEBAR_CSS),
            h('style', null, PAGE_CSS),
            firstInvalidated && h(InvalidatedWorkspaceModal, {
              workspaceInfo: firstInvalidated,
              onConfirmRemove: handleAckInvalidWorkspace,
              onClose: handleDismissInvalidWorkspace,
              t,
            }),
            sidebarAuthPrompt && h(AuthModal, {
              promptInfo: sidebarAuthPrompt,
              onSubmit: handleOverlayAuthSubmit,
              onCancel: handleOverlayAuthCancel,
              t,
            }))
        }

        /**
         * Session header indicator & escape hatch ("Remote: <host> · Remote native UI") when viewing a session
         * belonging to a synced remote workspace.
         */
        function RemoteSessionHeaderAction({ sessionId: propSessionId, useWorkspaces, useSessions }) {
          const [, setTick] = React.useState(0)
          React.useEffect(() => sharedState.subscribe(() => setTick((n) => n + 1)), [])

          const workspaces = typeof useWorkspaces === 'function' ? useWorkspaces((s) => s.items) : []
          const sessions = typeof useSessions === 'function' ? useSessions((s) => s) : null
          const mainSessionId = propSessionId || (sessions?.byId
            ? Object.values(sessions.byId).find((s) => (s.retainedBy?.mainView ?? 0) > 0)?.id
            : undefined)
          if (!mainSessionId || !Array.isArray(workspaces)) return null

          const owningWs = workspaces.find((w) => Array.isArray(w.sessionIds) && w.sessionIds.includes(mainSessionId))
          const parsed = owningWs ? parseLocalWorkspaceId(owningWs.workspaceId) : null
          if (!parsed) return null

          const hostInfo = sharedState.hostsByAlias.get(parsed.host)
          const remoteUrl = hostInfo?.url

          return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
            h('span', { className: 'dsh-rc-header-pill', title: owningWs.path },
              t('headerRemoteBadge', { host: parsed.host })),
            remoteUrl && h('a', {
              href: remoteUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
              className: 'dsh-rc-header-pill',
            }, t('headerOpenRemoteNative')))
        }

        function RemoteConnectPage() {
          const [, setLocaleTick] = React.useState(0)
          const [loading, setLoading] = React.useState(() => sharedState.hostsByAlias.size === 0)
          const [loadError, setLoadError] = React.useState(null)
          const [actionError, setActionError] = React.useState(null)
          const [data, setData] = React.useState(() => ({
            configPath: '~/.ssh/config',
            configExists: true,
            dshVersion: '',
            localPlugins: [],
            syncedWorkspaces: sharedState.syncedWorkspaces,
            invalidatedWorkspaces: sharedState.invalidatedWorkspaces,
            hosts: [...sharedState.hostsByAlias.values()],
          }))
          const [manualPrompt, setManualPrompt] = React.useState(null)
          const [overwriteModalInfo, setOverwriteModalInfo] = React.useState(null)

          React.useEffect(() => {
            if (!ctx.locale?.subscribe) return undefined
            return ctx.locale.subscribe(() => setLocaleTick((n) => n + 1))
          }, [])

          React.useEffect(() => sharedState.subscribe(() => setLocaleTick((n) => n + 1)), [])

          const localeSnapshot = ctx.locale?.getLocale?.() ?? ctx.locale?.getSnapshot?.()
          const currentLocaleId = typeof localeSnapshot === 'string'
            ? localeSnapshot
            : (localeSnapshot?.active ?? localeSnapshot?.locale ?? localeSnapshot?.id ?? t('_lang'))

          const fetchHosts = React.useCallback(async (showSpinner = false) => {
            if (showSpinner) setLoading(true)
            try {
              const res = await callHost('list', {})
              setData(res)
              sharedState.updateFromList(res)
              setLoadError(null)
            } catch (err) {
              setLoadError(err instanceof Error ? err.message : String(err))
            } finally {
              if (showSpinner) setLoading(false)
            }
          }, [])

          React.useEffect(() => {
            void fetchHosts(sharedState.hostsByAlias.size === 0)
          }, [fetchHosts])

          const hasActiveTransition = data.hosts.some(
            (item) => item.status === 'connecting' || item.status === 'disconnecting' || item.authPrompt !== null,
          )

          React.useEffect(() => {
            const intervalMs = hasActiveTransition ? 800 : 4000
            const timer = setInterval(() => {
              void fetchHosts(false)
            }, intervalMs)
            return () => clearInterval(timer)
          }, [fetchHosts, hasActiveTransition])

          const activeAuthPrompt = manualPrompt ||
            data.hosts.map((item) => item.authPrompt).find(Boolean) ||
            null

          const handleConnect = async (host, overrideRemotePort) => {
            setActionError(null)
            try {
              await callHost('connect', {
                host,
                waitForReady: false,
                ...(overrideRemotePort !== undefined ? { remotePort: overrideRemotePort } : {}),
              })
              await fetchHosts(false)
            } catch (err) {
              setActionError(err instanceof Error ? err.message : String(err))
            }
          }

          const handleDisconnect = async (host) => {
            setActionError(null)
            try {
              await callHost('disconnect', { host })
              await fetchHosts(false)
            } catch (err) {
              setActionError(err instanceof Error ? err.message : String(err))
            }
          }

          const handleSaveConfig = async (host, config) => {
            await callHost('configure', { host, config })
            await fetchHosts(false)
          }

          const handleKillPortAndReconnect = async (host, remotePort) => {
            setActionError(null)
            try {
              await callHost('kill-port', {
                host,
                remotePort,
                reconnect: true,
                waitForReady: false,
              })
              await fetchHosts(false)
            } catch (err) {
              setActionError(err instanceof Error ? err.message : String(err))
            }
          }

          const handleSyncPlugin = async (host, pluginName, force = false, onConfirmOverwrite, direction = 'push') => {
            const route = direction === 'pull' ? 'pull-plugin' : 'sync-plugin'
            const res = await callHost(route, { host, pluginName, force })
            if (res && res.status === 'confirm_required') {
              setOverwriteModalInfo({
                ...res,
                direction: res.direction || direction,
                onConfirmOverwrite,
              })
            }
            if (res && res.status === 'synced' && direction === 'pull') {
              await fetchHosts(false)
            }
            return res
          }

          const handleConfirmOverwrite = (info) => {
            setOverwriteModalInfo(null)
            if (typeof info?.onConfirmOverwrite === 'function') {
              info.onConfirmOverwrite()
            }
          }

          const handleAuthSubmit = async ({ host, promptId, value }) => {
            await callHost('auth-submit', { host, promptId, value })
            setManualPrompt(null)
            await fetchHosts(false)
          }

          const handleAuthCancel = async () => {
            if (!activeAuthPrompt) return
            const p = activeAuthPrompt
            setManualPrompt(null)
            try {
              await callHost('auth-cancel', { host: p.host, promptId: p.id })
            } catch {}
            await fetchHosts(false)
          }

          const connectedCount = data.hosts.filter((hItem) => hItem.status === 'connected').length

          return h('div', { className: 'dsh-rc-page', 'data-dsh-remote-ssh-connect-page': '' },
            h('div', { className: 'dsh-rc-container' },
              h('header', { className: 'dsh-rc-header' },
                h('div', { className: 'dsh-rc-heading' },
                  h('h2', { className: 'dsh-rc-title' }, t('title')),
                  h('p', { className: 'dsh-rc-subtitle' }, t('subtitle'))),
                h('div', { className: 'dsh-rc-toolbar' },
                  data.dshVersion && h('span', { className: 'dsh-rc-badge' },
                    t('dshVersionBadge', { version: data.dshVersion })),
                  data.hosts.length > 0 && h('span', { className: 'dsh-rc-badge' },
                    t('summaryCounts', { total: String(data.hosts.length), connected: String(connectedCount) })),
                  h('button', {
                    type: 'button',
                    className: 'dsh-rc-btn',
                    disabled: loading,
                    onClick: () => { void fetchHosts(true) },
                  }, t('refresh')))),

              actionError && h('div', { className: 'dsh-rc-conflict-box', role: 'alert' },
                h('p', { className: 'dsh-rc-conflict-desc', style: { color: 'var(--dsw-alias-state-error-primary)' } },
                  actionError)),

              loading && data.hosts.length === 0
                ? h('div', { className: 'dsh-rc-empty', role: 'status' }, t('loading'))
                : loadError && data.hosts.length === 0
                  ? h('div', { className: 'dsh-rc-conflict-box', role: 'alert' },
                    h('p', { className: 'dsh-rc-conflict-desc' }, t('loadError', { message: loadError })),
                    h('div', null,
                      h('button', {
                        type: 'button',
                        className: 'dsh-rc-btn',
                        onClick: () => { void fetchHosts(true) },
                      }, t('retry'))))
                  : !data.configExists
                    ? h('div', { className: 'dsh-rc-empty' }, t('emptyNoConfig'))
                    : data.hosts.length === 0
                      ? h('div', { className: 'dsh-rc-empty' }, t('emptyNoHosts'))
                      : h('ul', { className: 'dsh-rc-list' },
                        data.hosts.map((item) => h(HostCard, {
                          key: item.alias,
                          item,
                          localPlugins: data.localPlugins || [],
                          localeId: currentLocaleId,
                          sharedState,
                          onConnect: handleConnect,
                          onDisconnect: handleDisconnect,
                          onSaveConfig: handleSaveConfig,
                          onKillPortAndReconnect: handleKillPortAndReconnect,
                          onSyncPlugin: handleSyncPlugin,
                          onOpenAuthModal: (p) => setManualPrompt(p),
                          onRefreshParent: () => fetchHosts(false),
                          t,
                        })))),

            h(AuthModal, {
              promptInfo: activeAuthPrompt,
              onSubmit: handleAuthSubmit,
              onCancel: handleAuthCancel,
              t,
            }),

            h(PluginOverwriteModal, {
              confirmInfo: overwriteModalInfo,
              onConfirm: handleConfirmOverwrite,
              onCancel: () => setOverwriteModalInfo(null),
              t,
            }))
        }

        ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'remote-ssh-connect.overlay',
          order: 90,
          locale: NS,
        }, RemoteConnectShellOverlay)), 'remote-ssh-connect: shell overlay')

        ctx.effect(() => ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
          name: 'conversation.session.header.actions',
          id: 'remote-ssh-connect.session-badge',
          order: 50,
          locale: NS,
        }, RemoteSessionHeaderAction)), 'remote-ssh-connect: session header badge')

        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
        }, RemoteConnectPage)), 'remote-ssh-connect: main panel')

        ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 15,
          label: () => t('panel'),
          locale: NS,
        }, SshPanelIcon)), 'remote-ssh-connect: sidebar entry')
      },
    }
  },
})
