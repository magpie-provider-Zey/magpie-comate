import test from "node:test"
import assert from "node:assert/strict"

import { computeUsage } from "../../src/dumate/usage.mjs"

test("computeUsage 主窗口 amount 是已用积分（不是剩余），与 limit-used 口径一致", () => {
  const usage = computeUsage(
    {
      subscription: [
        {
          product: "dumate",
          status: "active",
          packageType: "plan_pro",
          totalPoints: "1000",
          usedPoints: "250",
        },
      ],
    },
    {},
  )
  const main = usage.windows.find((w) => w.name === "积分余额")
  assert.ok(main)
  assert.equal(main.used, 25)
  assert.equal(main.amount, 250)
  assert.equal(main.limit, 1000)
  assert.equal(main.limit - main.amount, 750)
})
