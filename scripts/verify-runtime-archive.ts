/**
 * Check a runtime archive as a user receives it: unpack it into an empty directory, load the image library, start the
 * Web UI, open a terminal through the API that the sidebar uses, and compare the size that a program in it sees with the
 * size of the pane.
 *
 * Usage: `bun scripts/verify-runtime-archive.ts <archive>`, with an archive that this machine can run.
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { checkTerminal, until } from './check-terminal.ts'

const windows = process.platform === 'win32'

/** Load Sharp's native library by path, because the executable does not read the `exports` of a package. */
function checkImages(root: string, executable: string): void {
  const script = 'require(require("node:path").join(process.argv.at(-1), `sharp-${process.platform}-${process.arch}`, "sharp.node")).format()'
  // BUN_BE_BUN runs the script in the Bun inside the executable, which has the architecture of the archive.
  const { status, stderr } = spawnSync(executable, ['-e', script, join(root, 'node_modules/@img')], { cwd: root, encoding: 'utf8', env: { ...process.env, BUN_BE_BUN: '1' } })
  if (status !== 0) throw new Error(`The image library does not load:\n${stderr}`)
}

const archive = process.argv[2]
if (archive === undefined) throw new Error('usage: bun scripts/verify-runtime-archive.ts <archive>')
const root = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-runtime-check-')))
try {
  // Unpacked from its own directory, because the tar in Git for Windows takes `C:` for the name of a remote host.
  copyFileSync(resolve(archive), join(root, basename(archive)))
  const { status } = spawnSync('tar', ['-xzf', basename(archive)], { cwd: root, stdio: 'inherit' })
  if (status !== 0) throw new Error(`tar exited with ${String(status)}`)
  const home = join(root, 'home')
  mkdirSync(home)
  const env: Record<string, string | undefined> = { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1', NODE_PATH: undefined }
  // Not the tester's shell, whose settings could print something else.
  if (!windows) Object.assign(env, { SHELL: '/bin/sh', HOME: home })
  const executable = join(root, windows ? 'dsh.exe' : 'dsh')
  checkImages(root, executable)
  const server = Bun.spawn([executable, 'web', '--no-open', '--port', '0'], { cwd: home, env, stdout: 'pipe', stderr: 'pipe' })
  let output = ''
  for (const stream of [server.stdout, server.stderr]) {
    const decoder = new TextDecoder()
    void (async () => { for await (const chunk of stream) output += decoder.decode(chunk, { stream: true }) })()
  }
  try {
    const url = await until('Starting the Web UI', () => {
      if (server.exitCode !== null) throw new Error(`dsh exited with ${server.exitCode}:\n${output}`)
      return /dsh web:\s*(http\S+)(?=\s)/u.exec(output)?.[1]
    }, () => output)
    await checkTerminal(url)
    console.log(`${basename(archive)} loads images and opens a terminal, and programs in it see its size`)
  } finally {
    server.kill()
    await server.exited
  }
} finally {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch (error) {
    // Windows can keep the directory busy after the server ends. That says nothing about the archive, and an error
    // thrown here would replace the result of the check.
    console.warn(`Could not remove ${root}: ${String(error)}`)
  }
}
