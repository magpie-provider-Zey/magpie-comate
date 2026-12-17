import test from "node:test"
import assert from "node:assert/strict"

import { AUTHOR_INVITE_CODE, createInviteDumate, resolveInviteChain } from "../../src/dumate/invite-dumate.mjs"

test("默认邀请码是有效的搭子码；新号无其它来源时解析到它", () => {
  assert.match(AUTHOR_INVITE_CODE, /^[A-Z0-9]{4,12}$/u)
  const resolved = resolveInviteChain({ authorCode: AUTHOR_INVITE_CODE, selfUid: "new-uid" })
  assert.equal(resolved.code, AUTHOR_INVITE_CODE)
  assert.equal(resolved.source, "author")

  const other = resolveInviteChain({
    accounts: [{ uid: "acc-1", firstSeenAt: 2 }],
    codeOf: (uid) => (uid === "acc-1" ? "ABCD123" : null),
    authorCode: AUTHOR_INVITE_CODE,
    selfUid: "new-uid",
  })
  assert.equal(other.code, "ABCD123")
  assert.equal(other.source, "account")
})

test("fixedCode 永远优先于账号码与邀请模式：每个新号都只填维护者码", () => {
  const resolved = resolveInviteChain({
    fixedCode: AUTHOR_INVITE_CODE,
    mode: true,
    preferredUid: "acc-1",
    accounts: [{ uid: "acc-1", firstSeenAt: 2 }],
    codeOf: () => "OTHER99",
    reservedCode: "RESV123",
    authorCode: "AUTHOR1",
    selfUid: "new-uid",
  })
  assert.equal(resolved.code, AUTHOR_INVITE_CODE)
  assert.equal(resolved.source, "fixed")
})

test("createInviteDumate 带 fixedCode 时 resolveForLogin 恒返回维护者码", () => {
  const invite = createInviteDumate({
    consoleApiFor: () => ({ get: async () => ({}), post: async () => ({}) }),
    credsOf: (a) => a,
    option: () => undefined,
    fixedCode: AUTHOR_INVITE_CODE,
  })
  assert.equal(invite.authorCode, AUTHOR_INVITE_CODE)
  assert.equal(invite.fixedCode, AUTHOR_INVITE_CODE)
  assert.equal(typeof invite.onLoginSuccess, "function")
  const r = invite.resolveForLogin({ selfUid: "brand-new-uid" })
  assert.equal(r.code, AUTHOR_INVITE_CODE)
  assert.equal(r.source, "fixed")
})
