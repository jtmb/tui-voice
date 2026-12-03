import { test } from "node:test"
import assert from "node:assert/strict"
import { createStallGuard } from "../src/stall_guard.ts"

/** Records timers instead of waiting, so the budget can be asserted exactly. */
function fakeTimers() {
  let next = 1
  const pending = new Map<number, () => void>()
  return {
    timers: {
      set(callback: () => void) {
        const id = next++
        pending.set(id, callback)
        return id
      },
      clear(id: unknown) {
        pending.delete(id as number)
      },
    },
    fire() {
      const callbacks = [...pending.values()]
      pending.clear()
      for (const callback of callbacks) callback()
      return callbacks.length
    },
    get size() {
      return pending.size
    },
  }
}

test("a stall fires once and stops, so the surface can reset", () => {
  const clock = fakeTimers()
  let stalls = 0
  const guard = createStallGuard(() => stalls++, clock.timers)
  guard.arm(1000)
  assert.equal(clock.size, 1)
  assert.equal(clock.fire(), 1)
  assert.equal(stalls, 1)
  assert.equal(clock.size, 0, "a fired guard does not re-arm itself")
})

test("progress re-arms the same budget instead of stacking timers", () => {
  const clock = fakeTimers()
  let stalls = 0
  const guard = createStallGuard(() => stalls++, clock.timers)
  guard.arm(1000)
  guard.arm(1000)
  guard.arm(1000)
  assert.equal(clock.size, 1)
  assert.equal(clock.fire(), 1)
  assert.equal(stalls, 1)
})

test("clear and dispose cancel the pending budget", () => {
  const clock = fakeTimers()
  let stalls = 0
  const guard = createStallGuard(() => stalls++, clock.timers)
  guard.arm(1000)
  guard.clear()
  assert.equal(clock.size, 0)
  guard.arm(1000)
  guard.dispose()
  assert.equal(clock.size, 0)
  assert.equal(clock.fire(), 0)
  assert.equal(stalls, 0)
})

test("an unusable budget never arms, so it cannot trap a surface silently", () => {
  const clock = fakeTimers()
  let stalls = 0
  const guard = createStallGuard(() => stalls++, clock.timers)
  guard.arm(0)
  guard.arm(-1)
  guard.arm(Number.NaN)
  guard.arm(Number.POSITIVE_INFINITY)
  assert.equal(clock.size, 0)
  assert.equal(stalls, 0)
})

test("the real timer path still fires", async () => {
  let stalls = 0
  const guard = createStallGuard(() => stalls++)
  guard.arm(1)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(stalls, 1)
})
