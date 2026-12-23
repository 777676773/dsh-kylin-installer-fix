import { execFile } from 'node:child_process'
import { constants as fsConstants } from 'node:fs'
import { access, readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const PACKAGE_DIR = path.dirname(fileURLToPath(import.meta.url))
const DEB_DIR = path.join(PACKAGE_DIR, 'assets', 'debs', 'arm64')
const TARGET_VERSION = '2.0.2.2'
const INSTALLER_BIN = '/usr/bin/kylin-installer'
const APT_TIMEOUT = 15 * 60 * 1000
const LOG_LIMIT = 6000

const RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['status', 'summary', 'details'],
  properties: {
    status: { type: 'string', enum: ['healthy', 'needs_fix', 'fixed', 'unsupported', 'failed'] },
    summary: { type: 'string' },
    details: { type: 'string' },
    log: { type: 'string' },
  },
}

async function run(command, args, { signal, timeout = 10000, env, cwd } = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      encoding: 'utf8',
      maxBuffer: 4 * 1024 * 1024,
      timeout,
      signal,
      env: env ?? process.env,
      cwd,
      windowsHide: true,
    })
    return { code: 0, stdout: stdout ?? '', stderr: stderr ?? '' }
  } catch (error) {
    return {
      code: typeof error?.code === 'number' ? error.code : null,
      errno: typeof error?.code === 'string' ? error.code : undefined,
      killed: error?.killed === true,
      stdout: typeof error?.stdout === 'string' ? error.stdout : '',
      stderr: typeof error?.stderr === 'string' ? error.stderr : '',
      message: error instanceof Error ? error.message : String(error),
      aborted: signal?.aborted === true,
    }
  }
}

async function readOsRelease() {
  let text = ''
  try {
    text = await readFile('/etc/os-release', 'utf8')
  } catch {
    // 不是标准 Linux 发行版时保持空文本
  }
  const readField = (key) => {
    const match = text.match(new RegExp(`^${key}=(.*)$`, 'm'))
    return match ? match[1].trim().replace(/^["']|["']$/g, '') : ''
  }
  let kylinReleaseExists = false
  try {
    await access('/etc/kylin-release', fsConstants.R_OK)
    kylinReleaseExists = true
  } catch {
    // 非麒麟系统
  }
  const id = readField('ID').toLowerCase()
  return {
    name: readField('PRETTY_NAME') || '未知系统',
    id,
    kylin: id === 'kylin' || kylinReleaseExists,
  }
}

async function getArch(signal) {
  const result = await run('dpkg', ['--print-architecture'], { signal })
  if (result.code === 0 && result.stdout.trim()) return result.stdout.trim()
  return { x64: 'amd64', arm64: 'arm64' }[process.arch] ?? process.arch
}

async function queryPackage(pkg, signal) {
  const result = await run('dpkg-query', ['-W', '-f=${Package}|${Status}|${Version}', pkg], { signal })
  if (result.errno === 'ENOENT') {
    return { installed: false, version: null, error: 'dpkg-query 不可用' }
  }
  if (result.code !== 0) {
    return { installed: false, version: null, error: result.stderr.trim() || undefined }
  }
  const [name, status, version] = result.stdout.trim().split('|')
  if (!name) return { installed: false, version: null }
  return { installed: status === 'install ok installed', version: version || null }
}

async function versionLess(current, target, signal) {
  if (!current || !target) return true
  const result = await run('dpkg', ['--compare-versions', current, 'lt', target], { signal })
  // 只有明确判定为不低于目标版本时才跳过；dpkg 不可用或比较出错时按需要升级处理。
  return result.code !== 1
}

async function findMissingLibs(signal) {
  try {
    await access(INSTALLER_BIN, fsConstants.X_OK)
  } catch {
    return null
  }
  const result = await run('ldd', [INSTALLER_BIN], { signal, timeout: 8000 })
  if (result.errno === 'ENOENT' || result.aborted) return null
  if (result.code !== 0 && !result.stdout.trim()) return null
  return result.stdout
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.includes('not found'))
}

async function readDebs(signal) {
  let names = []
  try {
    names = (await readdir(DEB_DIR)).filter(name => name.endsWith('.deb')).sort()
  } catch {
    return []
  }
  const debs = []
  for (const file of names) {
    const result = await run('dpkg-deb', ['-f', path.join(DEB_DIR, file), 'Package', 'Version'], { signal })
    if (result.code !== 0) throw new Error(`无法读取内置安装包 ${file}：${result.stderr.trim() || result.message || '未知错误'}`)
    const pkg = /^Package:\s*(.+)$/m.exec(result.stdout)?.[1]?.trim()
    const version = /^Version:\s*(.+)$/m.exec(result.stdout)?.[1]?.trim()
    if (!pkg || !version) throw new Error(`内置安装包 ${file} 的包名或版本信息不完整`)
    debs.push({ file, pkg, version })
  }
  return debs
}

function libName(line) {
  return line.split(/\s+/)[0] || line
}

function buildDetails({ osInfo, arch, installer, missingLibs, debs, debError }) {
  let libsText
  if (!installer.installed) libsText = '未检测（kylin-installer 未安装）'
  else if (missingLibs === null) libsText = '未检测（ldd 不可用或未返回结果）'
  else if (missingLibs.length === 0) libsText = '无'
  else libsText = missingLibs.map(libName).join('、')

  const lines = [
    '检测信息',
    `- 系统：${osInfo.name}（${arch}）`,
    `- kylin-installer：${installer.installed ? installer.version : '未安装'}`,
    `- 修复目标版本：${TARGET_VERSION} 及以上`,
    `- 缺失运行库：${libsText}`,
    `- 内置修复包：${debs.length} 个${debError ? `（读取失败：${debError}）` : ''}`,
  ]
  return lines.join('\n')
}

async function inspectState(signal) {
  const osInfo = await readOsRelease()
  const arch = await getArch(signal)
  const installer = await queryPackage('kylin-installer', signal)
  const missingLibs = await findMissingLibs(signal)
  let debs = []
  let debError
  try {
    debs = await readDebs(signal)
  } catch (error) {
    debError = error instanceof Error ? error.message : String(error)
  }
  const details = buildDetails({ osInfo, arch, installer, missingLibs, debs, debError })
  const base = {
    status: 'failed',
    summary: '',
    details,
    kylin: osInfo.kylin,
    arch,
    installed: installer.installed,
    installerVersion: installer.version,
    missingLibs,
    debs,
    debError,
  }

  if (!osInfo.kylin) {
    return { ...base, status: 'unsupported', summary: '当前系统不是银河麒麟（Kylin），本插件仅适用于银河麒麟桌面 V10。' }
  }
  if (arch !== 'arm64') {
    return { ...base, status: 'unsupported', summary: `本插件内置的修复包为 arm64 架构，当前系统架构为 ${arch}，无法使用。` }
  }
  if (debError || debs.length === 0) {
    return { ...base, status: 'failed', summary: `内置修复包不可用：${debError ?? '未找到 deb 文件'}。请重新安装插件。` }
  }

  const reasons = []
  if (!installer.installed) {
    reasons.push('未安装 kylin-installer')
  } else if (installer.version && await versionLess(installer.version, TARGET_VERSION, signal)) {
    reasons.push(`kylin-installer 版本 ${installer.version} 低于 ${TARGET_VERSION}`)
  }
  if (installer.installed && missingLibs && missingLibs.length > 0) {
    reasons.push(`缺少 ${missingLibs.length} 个运行库：${missingLibs.map(libName).join('、')}`)
  }

  if (reasons.length === 0) {
    const version = installer.version ?? ''
    const libsNote = missingLibs && missingLibs.length === 0 ? '，运行库完整' : ''
    return {
      ...base,
      status: 'healthy',
      summary: `kylin-installer ${version} 已是修复版${libsNote}。`,
    }
  }
  return {
    ...base,
    status: 'needs_fix',
    summary: `检测到可能导致图形安装器卡在「安装中」的问题：${reasons.join('；')}。`,
  }
}

function resultOf(status, summary, details, log) {
  const result = { status, summary, details }
  if (log) result.log = log
  return result
}

function tail(text, limit) {
  const trimmed = text.trim()
  return trimmed.length <= limit ? trimmed : `…（前面已省略）\n${trimmed.slice(-limit)}`
}

function shellQuote(value) {
  return `'${value.replace(/'/g, `'"'"'`)}'`
}

function firstErrorLine(text) {
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean)
  return lines.find(line => /^E:|^dpkg: error|^error:/i.test(line)) ?? lines[lines.length - 1] ?? ''
}

function appendManual(log, manual) {
  const parts = []
  if (log) parts.push(log)
  parts.push(`手动重试命令：\n${manual}`)
  return parts.join('\n\n')
}

async function runFix(signal) {
  const before = await inspectState(signal)
  if (before.status === 'healthy') {
    return resultOf('healthy', `kylin-installer ${before.installerVersion} 已是修复版，无需操作。`, before.details)
  }
  if (before.status === 'unsupported' || before.status === 'failed') {
    return resultOf(before.status, before.summary, before.details)
  }

  const selected = []
  for (const deb of before.debs) {
    const current = await queryPackage(deb.pkg, signal)
    if (!current.installed || await versionLess(current.version, deb.version, signal)) selected.push(deb)
  }

  if (selected.length === 0) {
    const after = await inspectState(signal)
    if (after.status === 'healthy') {
      return resultOf('healthy', `内置修复包均已安装，kylin-installer ${after.installerVersion} 已是修复版，无需操作。`, after.details)
    }
    return resultOf('failed', `内置修复包均已安装，但问题仍未消除：${after.summary}`, after.details)
  }

  const files = selected.map(deb => path.join(DEB_DIR, deb.file))
  const quotedFiles = files.map(shellQuote).join(' ')
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0
  let command
  let args
  let env
  let manual
  if (isRoot) {
    command = 'apt-get'
    args = ['install', '-y', ...files]
    env = { ...process.env, DEBIAN_FRONTEND: 'noninteractive' }
    manual = `apt-get install -y ${quotedFiles}`
  } else {
    command = 'pkexec'
    args = ['/usr/bin/env', 'DEBIAN_FRONTEND=noninteractive', 'apt-get', 'install', '-y', ...files]
    manual = `pkexec /usr/bin/env DEBIAN_FRONTEND=noninteractive apt-get install -y ${quotedFiles}`
  }

  const executed = await run(command, args, { signal, timeout: APT_TIMEOUT, env })
  const log = tail([executed.stdout, executed.stderr].filter(Boolean).join('\n'), LOG_LIMIT)

  if (executed.aborted) {
    return resultOf('failed', '操作已取消，未确认修复结果；请重新检查系统状态。', before.details, appendManual(log, manual))
  }
  if (executed.errno === 'ENOENT') {
    const message = command === 'pkexec'
      ? '系统缺少 pkexec（polkit），无法弹出管理员授权窗口。'
      : '系统缺少 apt-get，无法安装修复包。'
    return resultOf('failed', message, before.details, appendManual(log, manual))
  }
  if (executed.killed) {
    return resultOf('failed', '安装命令执行超时，已被终止；请重新检查或手动重试。', before.details, appendManual(log, manual))
  }
  if (executed.code !== 0) {
    let reason
    if (command === 'pkexec' && executed.code === 126) {
      reason = '管理员授权被取消（pkexec 返回 126），未做任何更改。'
    } else if (command === 'pkexec' && executed.code === 127) {
      reason = '未获得管理员授权（pkexec 返回 127），未做任何更改。'
    } else {
      reason = `安装命令失败（退出码 ${executed.code ?? '未知'}）：${firstErrorLine(executed.stderr || executed.stdout) || executed.message || '请查看日志'}`
    }
    return resultOf('failed', reason, before.details, appendManual(log, manual))
  }

  const after = await inspectState(signal)
  if (after.status === 'healthy') {
    const summary = `已安装/升级 ${selected.length} 个安装包，kylin-installer 现为 ${after.installerVersion}${after.missingLibs && after.missingLibs.length === 0 ? '，运行库完整' : ''}。`
    return resultOf('fixed', summary, after.details, log)
  }
  return resultOf('failed', `安装命令已结束，但问题仍在：${after.summary}`, after.details, appendManual(log, manual))
}

async function inspectForTool(signal) {
  const info = await inspectState(signal)
  return resultOf(info.status, info.summary, info.details)
}

function formatText(value) {
  const lines = [value.summary, '', value.details]
  if (value.log) lines.push('', '安装日志（末尾）：', value.log)
  return lines.join('\n')
}

function renderResult(_args, value) {
  return [{ type: 'text', text: formatText(value) }]
}

const TOOL_DEFINITION = {
  name: 'kylin_installer_fix',
  description: '检查并可选地修复银河麒麟桌面 V10 的一类图形安装器问题：旧版 kylin-installer 依赖不匹配时，安装 deb 软件会一直停在「安装中」。'
    + ' action 省略或 check 只做检查、不修改系统；action 为 fix 时，若发现问题会请求管理员授权（pkexec），把插件内置的新版 kylin-installer 及其 libkysdk 依赖一并升级。'
    + ' 修复包仅适用于 arm64；其他系统或架构只报告不支持，不会修改任何文件。',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      action: {
        type: 'string',
        enum: ['check', 'fix'],
        description: 'check：只检查当前状态（默认）。fix：发现问题时弹出管理员授权并安装修复包。',
      },
    },
  },
  output: {
    schema: RESULT_SCHEMA,
    render: renderResult,
  },
  timeoutMs: APT_TIMEOUT + 60 * 1000,
  execute: async (args, exec) => {
    const action = args && typeof args === 'object' && args.action === 'fix' ? 'fix' : 'check'
    try {
      return action === 'fix' ? await runFix(exec?.signal) : await inspectForTool(exec?.signal)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        status: 'failed',
        summary: `检查或修复过程出错：${message}`,
        details: '未完成的系统修改请重新执行检查确认。',
      }
    }
  },
}

function registerCommand(ctx) {
  const commands = typeof ctx.get === 'function' ? ctx.get('commands') : undefined
  if (!commands || typeof commands.register !== 'function') return
  const register = () => commands.register({
    name: 'kylin-installer-fix',
    description: '检查或修复麒麟图形安装器卡在「安装中」的问题（/kylin-installer-fix [check|fix]）',
    input: { hint: 'check 或 fix（省略为 check）' },
    async handler({ rawInput, signal } = {}) {
      const action = String(rawInput ?? '').trim().split(/\s+/)[0]?.toLowerCase() === 'fix' ? 'fix' : 'check'
      try {
        const result = action === 'fix' ? await runFix(signal) : await inspectForTool(signal)
        return { kind: result.status === 'failed' ? 'error' : 'success', text: formatText(result) }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { kind: 'error', text: `处理失败：${message}` }
      }
    },
  })
  if (typeof ctx.effect === 'function') {
    ctx.effect(register, 'dsh-kylin-installer-fix: /kylin-installer-fix command')
  } else {
    register()
  }
}

export const name = 'dsh-kylin-installer-fix'
export const inject = ['tools']

export function apply(ctx) {
  if (ctx?.tools && typeof ctx.tools.register === 'function') {
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => ctx.tools.register(TOOL_DEFINITION), 'dsh-kylin-installer-fix: kylin_installer_fix tool')
    } else {
      ctx.tools.register(TOOL_DEFINITION)
    }
  }
  registerCommand(ctx)
}

const invokedDirectly = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (invokedDirectly) {
  const action = process.argv[2] === 'fix' ? 'fix' : 'check'
  const task = action === 'fix' ? runFix(undefined) : inspectForTool(undefined)
  task.then((result) => {
    console.log(JSON.stringify(result, null, 2))
  }).catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
