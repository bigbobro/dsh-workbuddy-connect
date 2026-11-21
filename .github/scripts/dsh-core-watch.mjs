#!/usr/bin/env node
/**
 * Detect whether the pinned DSH core peer list covers the newest published core.
 *
 * The plugin declares an exact, caret-free list of DSH service cores it has
 * been verified against (see tests/version.spec.ts). Every new DSH prerelease
 * (0.2.2-rc.1 -> rc.3 -> rc.5 ...) leaves the plugin "incompatible" until the
 * list follows, which makes dsh skip the bundle and the WorkBuddy models
 * disappear. This script reports that gap; with --apply it closes it.
 *
 * Usage:
 *   node .github/scripts/dsh-core-watch.mjs            # report only
 *   node .github/scripts/dsh-core-watch.mjs --apply    # edit package.json + version.spec
 *
 * Env:
 *   CORE_VERSION  override the detected core (CI passes workflow input)
 *   GITHUB_OUTPUT append step outputs when set
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const pkgPath = join(root, 'package.json')
const specPath = join(root, 'tests', 'version.spec.ts')

/** Peers pinned to the verified DSH cores; must stay in sync with version.spec.ts. */
const SERVICE_PEERS = [
  '@deepseek-ai/dsh-attachment',
  '@deepseek-ai/dsh-host-webserver',
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-llm-pi-ai',
  '@deepseek-ai/dsh-settings',
]
const TUI_PACKAGE = '@deepseek-harness-tui/dsh-tui'

const apply = process.argv.includes('--apply')

function npmView(args) {
  const raw = execFileSync('npm', ['view', ...args, '--json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return JSON.parse(raw)
}

function tokens(range) {
  return String(range ?? '')
    .split('||')
    .map((part) => part.trim())
    .filter(Boolean)
}

function covers(range, version) {
  return tokens(range).some((token) => {
    if (token === version) return true
    // Caret ranges (^0.2.2-rc.1) are treated as prefix coverage for reporting;
    // the service peers we own are exact tokens and never hit this branch.
    return token.startsWith('^') && version.startsWith(token.slice(1))
  })
}

function bumpPatch(version) {
  const [major, minor, patch] = version.split('.')
  return `${major}.${minor}.${Number.parseInt(patch, 10) + 1}`
}

function setOutput(key, value) {
  if (!process.env.GITHUB_OUTPUT) return
  appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`)
}

// The desktop app tracks the `next` channel (0.2.2-rc.5 at the time of
// writing); `latest` is a stale 0.0.1-rc.1 placeholder, so never use it here.
const core =
  process.env.CORE_VERSION?.trim() ||
  npmView([SERVICE_PEERS[2], 'dist-tags']).next ||
  npmView([SERVICE_PEERS[2], 'dist-tags']).alpha

if (!core) {
  console.error('could not resolve a core version from dist-tags')
  process.exit(2)
}

const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
const missedPeers = SERVICE_PEERS.filter((name) => !covers(pkg.peerDependencies[name], core))
const covered = missedPeers.length === 0

let tui = { version: 'unknown', range: '', covered: false }
try {
  tui.version = npmView([TUI_PACKAGE, 'dist-tags']).latest ?? 'unknown'
  tui.range = npmView([`${TUI_PACKAGE}@${tui.version}`, 'peerDependencies'])['@deepseek-ai/dsh-llm'] ?? ''
  tui.covered = covers(tui.range, core)
} catch (error) {
  tui.error = error instanceof Error ? error.message : String(error)
}

const summary = {
  core,
  covered,
  missedPeers,
  manifestVersion: pkg.version,
  tui: { version: tui.version, covered: tui.covered, error: tui.error },
}

console.log(JSON.stringify(summary, null, 2))

setOutput('core', core)
setOutput('covered', String(covered))
setOutput('tui_version', tui.version)
setOutput('tui_covered', String(tui.covered))
setOutput('manifest_version', pkg.version)

if (!apply) {
  process.exit(0)
}

if (covered) {
  console.log(`nothing to do: peers already cover ${core}`)
  process.exit(0)
}

const nextRangeFor = (current) => {
  const kept = tokens(current)
  return kept.includes(core) ? tokens(current).join(' || ') : [...kept, core].join(' || ')
}

for (const name of missedPeers) {
  pkg.peerDependencies[name] = nextRangeFor(pkg.peerDependencies[name])
}
const nextVersion = bumpPatch(pkg.version)
pkg.version = nextVersion
writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`)

const spec = readFileSync(specPath, 'utf8')
const specPattern = /(const SUPPORTED_DSH_CORES = ')([^']*)(')/
if (!specPattern.test(spec)) {
  console.error('could not locate SUPPORTED_DSH_CORES in tests/version.spec.ts')
  process.exit(2)
}
const nextSpec = spec.replace(specPattern, (_match, head, range, tail) => `${head}${nextRangeFor(range)}${tail}`)
if (nextSpec === spec) {
  console.error('SUPPORTED_DSH_CORES rewrite produced no change')
  process.exit(2)
}
writeFileSync(specPath, nextSpec)

console.log(`applied: ${pkg.version} now covers ${core} (was ${summary.manifestVersion})`)
setOutput('applied', 'true')
setOutput('next_version', nextVersion)
