import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, openSync, closeSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { monitor } from '../../src/vm/channel.ts'
import { spawnDetached } from '../../src/vm/host.ts'
import { alive } from '../../src/vm/keeper.ts'
import { Machine } from '../../src/vm/machine.ts'
import { runVm } from '../../src/vm/command.ts'
import { cleanup, env, skipping, tmp } from '../helpers.ts'

const ACDEV_VM = join(import.meta.dir, '../../../crates/acdev-vm/target/release/acdev-vm')
const FAKE_QEMU = join(import.meta.dir, '../fixtures/vm/fake-qemu.ts')
const RESTART_DELAY_MS = 1500

const started: number[] = []
afterAll(() => {
  for (const pid of started) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }
  cleanup()
})

async function until<T>(what: string, seconds: number, probe: () => T | null): Promise<T> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end;) {
    const value = probe()
    if (value !== null) return value
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`waited ${seconds} s for ${what}`)
}

const notBuilt = skipping(process.platform === 'win32' || !existsSync(ACDEV_VM), `the keeper contract: needs ${ACDEV_VM} (cargo build --release in crates/acdev-vm) on Unix`)

describe('acdev-vm keep, the real keeper, against a QEMU that resets once', () => {
  test.skipIf(notBuilt)('it starts QEMU again after a guest reset, is a peer the VM outlives, and ends with the VM; stop waits out a restart', async () => {
    const dir = tmp()
    const machine = new Machine(env({ ACDEV_VM_DIR: dir }))
    mkdirSync(machine.run, { recursive: true })
    mkdirSync(machine.logs, { recursive: true })
    mkdirSync(machine.sockets, { recursive: true })
    const endpoints = await machine.newEndpoints()
    const boots = join(machine.run, 'boots')
    const argv = [process.execPath, FAKE_QEMU, '-pidfile', join(machine.run, 'qemu.pid'), '-boots', boots, '-plan', 'reset,stay',
      '-delay', String(RESTART_DELAY_MS), '-qmp', `unix:${(endpoints.qmp as { path: string }).path}`, '-qmp', `unix:${(endpoints.keeper as { path: string }).path}`]
    const log = join(machine.logs, 'qemu.log')
    machine.keeper.write({ argv, env: {}, run: machine.run, log, qmp: endpoints.keeper })
    const out = openSync(log, 'a')
    spawnDetached(argv, out, machine.env)
    closeSync(out)
    const first = await until('the first QEMU', 10, () => machine.pid())

    const keeper = await machine.keeper.open(ACDEV_VM, machine.env)
    started.push(keeper)
    const restarting = await until('run/restarting', 10, () => machine.keeper.restarting())
    expect(restarting).toBe(keeper)
    await until('the old QEMU to end under the marker', 10, () => (machine.pid() === null ? true : null))
    expect(machine.keeper.restarting()).toBe(keeper)
    expect(() => machine.running()).toThrow(`the keeper (pid ${keeper}) starts QEMU again`)
    const second = await until('the second QEMU', 10, () => machine.pid())
    started.push(second)
    expect(second).not.toBe(first)
    expect(alive(first)).toBe(false)
    expect(machine.running()).toBe(second)
    await until('the keeper to take run/restarting away', 5, () => (machine.keeper.restarting() === null ? true : null))

    process.kill(keeper, 'SIGKILL')
    await until('the killed keeper to go', 10, () => (alive(keeper) ? null : true))
    expect(machine.keeper.pid()).toBeNull()
    expect(machine.pid()).toBe(second)

    const closing = await machine.keeper.open(ACDEV_VM, machine.env)
    started.push(closing)
    expect(await machine.keeper.close()).toBe(closing)
    expect(alive(closing)).toBe(false)
    expect(machine.keeper.pid()).toBeNull()
    expect(existsSync(join(machine.run, 'keeper.pid'))).toBe(false)
    expect(machine.pid()).toBe(second)
    expect(await machine.keeper.close()).toBeNull()

    expect(await runVm(['keep'], new Map([['acdev-vm', ACDEV_VM]]), machine)).toBe(0)
    const fromCli = machine.keeper.pid()
    expect(fromCli).not.toBeNull()
    started.push(fromCli!)
    expect(await runVm(['keep'], new Map([['close', '']]), machine)).toBe(0)
    expect(machine.keeper.pid()).toBeNull()
    expect(machine.pid()).toBe(second)

    const next = await machine.keeper.open(ACDEV_VM, machine.env)
    started.push(next)
    expect(machine.keeper.pid()).toBe(next)
    await expect(machine.keeper.open(ACDEV_VM, machine.env)).rejects.toThrow(`a keeper already keeps this VM (pid ${next})`)

    await monitor(machine.qmp, 'system_reset')
    await until('the second reboot gap', 10, () => (machine.pid() === null && machine.keeper.restarting() === next ? true : null))
    const said: string[] = []
    expect(await machine.stop((line) => said.push(line))).toBe('acpi')
    expect(said[0]).toBe(`the guest is restarting: waiting up to ${Machine.RESTART_SECONDS} s for the keeper (pid ${next}) to start QEMU again`)
    await until('the keeper to end by itself', 10, () => (alive(next) ? null : true))
    expect(machine.pid()).toBeNull()
    expect(machine.keeper.restarting()).toBeNull()
    expect(existsSync(join(machine.run, 'keeper.pid'))).toBe(false)
    expect(readFileSync(machine.keeper.log, 'utf8')).toContain('the VM ended (SHUTDOWN guest-shutdown); nothing more to keep')
    const all = readFileSync(boots, 'utf8').trim().split('\n').map(Number)
    started.push(...all)
    expect(all.slice(0, 2)).toEqual([first, second])
    expect(all).toHaveLength(3)
    expect(all.every((pid) => !alive(pid))).toBe(true)
  }, 60_000)
})
