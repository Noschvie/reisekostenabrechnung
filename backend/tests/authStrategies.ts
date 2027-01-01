import { type User as IUser, tokenAdminUser } from 'abrechnung-common/types.js'
import test, { type ExecutionContext } from 'ava'
import { Types } from 'mongoose'
import { findOrCreateUser } from '../authStrategies/index.js'
import { getMicrosoftStrategy } from '../authStrategies/microsoft.js'
import { verifyOidcTokens } from '../authStrategies/oidc.js'
import { AuthorizationError, NotAllowedError } from '../controller/error.js'
import settings from '../data/settings.js'
import { BACKEND_CACHE } from '../db.js'
import ConnectionSettings from '../models/connectionSettings.js'
import User from '../models/user.js'
import createAgent, { loginUser, shutdown } from './_agent.js'

const agent = await createAgent()
await loginUser(agent, 'admin')
const prefix = `auth-example-${new Types.ObjectId()}`
const profile = { email: `${prefix}@example.invalid`, name: 'Test Administrator' }
const userData = { email: profile.email, name: { givenName: 'Test', familyName: 'Administrator' } }

function tokensWithClaims(claims: unknown) {
  return { claims: () => claims } as Parameters<typeof verifyOidcTokens>[0]
}

async function storedUsers(email = profile.email) {
  const response = await agent
    .get('/admin/user')
    .query({ filterJSON: Buffer.from(JSON.stringify({ email })).toString('base64') })
    .expect(200)
  return response.body.data as IUser<string>[]
}

function assertRejected(t: ExecutionContext, results: unknown[][], message: string) {
  t.is(results.length, 1)
  const [error, user] = results[0]
  t.true(error instanceof AuthorizationError)
  t.is((error as AuthorizationError).status, 401)
  t.is((error as Error).message, message)
  t.is(user, undefined)
}

const invalidSubjects = [
  { label: 'absent claims', claims: undefined },
  { label: 'null claims', claims: null },
  { label: 'omitted subject', claims: profile },
  ...[undefined, null, '', 0, false, {}, []].map((sub) => ({ label: `subject ${JSON.stringify(sub)}`, claims: { ...profile, sub } })),
  { label: 'missing subject and profile fields', claims: {} }
]

for (const { label, claims } of invalidSubjects) {
  test.serial(`given ${label}, OIDC refuses authentication and leaves users unchanged`, async (t) => {
    const before = await storedUsers()
    const results: unknown[][] = []
    await verifyOidcTokens(tokensWithClaims(claims), (...args) => results.push(args))
    assertRejected(t, results, 'Missing or invalid OIDC sub claim')
    t.deepEqual(await storedUsers(), before)
  })
}

const invalidFilters: { label: string; filter: IUser['fk'] }[] = [
  { label: 'empty filter', filter: {} },
  { label: 'inherited identity only', filter: Object.create({ oidc: 'inherited-subject' }) },
  { label: 'mixed valid and invalid identities', filter: { oidc: 'valid-subject', microsoft: null } },
  ...(['oidc', 'ldapauth', 'microsoft', 'magiclogin', 'httpBearer'] as const).flatMap((key) =>
    [undefined, null, '', 0, false, {}, []].map((value) => ({
      label: `${key} ${JSON.stringify(value)}`,
      filter: { [key]: value } as IUser['fk']
    }))
  )
]

for (const { label, filter } of invalidFilters) {
  test.serial(`given ${label}, the identity adapter rejects authentication without changing users`, async (t) => {
    const before = await storedUsers()
    const results: unknown[][] = []
    await findOrCreateUser(filter, userData, (...args) => results.push(args))
    assertRejected(t, results, 'Missing or invalid authentication identity')
    t.deepEqual(await storedUsers(), before)
  })
}

for (const key of ['oidc', 'ldapauth', 'microsoft'] as const) {
  test.serial(`given an existing ${key} identity, authentication preserves its spelling and access`, async (t) => {
    const email = `${prefix}-${key}@example.invalid`
    const identity = ` ${prefix}-${key} `
    const existing = await User.create({ ...userData, email, fk: { [key]: identity }, access: { user: true, admin: true } })
    const results: unknown[][] = []
    await findOrCreateUser({ [key]: identity }, { ...userData, email }, (...args) => results.push(args))
    t.is(results.length, 1)
    t.is(results[0][0], null)
    const users = await storedUsers(email)
    t.is(users.length, 1)
    t.is(users[0]._id, existing._id.toString())
    t.true(users[0].access.admin)
    t.is(users[0].fk[key], identity)
  })
}

test.serial(
  'given a new OIDC identity with a known email, authentication links it without replacing access or LDAP identity',
  async (t) => {
    const email = `${prefix}-link@example.invalid`
    const existing = await User.create({ ...userData, email, fk: { ldapauth: `${prefix}-ldap` }, access: { user: true, admin: true } })
    const results: unknown[][] = []
    await verifyOidcTokens(tokensWithClaims({ ...profile, email, sub: `${prefix}-new` }), (...args) => results.push(args))
    t.is(results.length, 1)
    t.is(results[0][0], null)
    const users = await storedUsers(email)
    t.is(users.length, 1)
    t.is(users[0]._id, existing._id.toString())
    t.is(users[0].fk.oidc, `${prefix}-new`)
    t.is(users[0].fk.ldapauth, `${prefix}-ldap`)
    t.true(users[0].access.admin)
  }
)

test.serial('given a new OIDC identity and email, authentication persists a user with default access', async (t) => {
  const results: unknown[][] = []
  await verifyOidcTokens(tokensWithClaims({ ...profile, sub: prefix }), (...args) => results.push(args))
  t.is(results.length, 1)
  t.is(results[0][0], null)
  const users = await storedUsers()
  t.is(users.length, 1)
  t.is(users[0].fk.oidc, prefix)
  t.like(users[0].name, userData.name)
  t.like(users[0].access, settings.defaultAccess)
})

function assertEmailTaken(t: ExecutionContext, results: unknown[][]) {
  t.is(results.length, 1)
  t.true(results[0][0] instanceof NotAllowedError)
  t.is((results[0][0] as Error).message, 'This e-mail address already belongs to another user account. Please contact an administrator.')
  t.is(results[0][1], undefined)
}

for (const key of ['oidc', 'ldapauth', 'microsoft'] as const) {
  test.serial(`given an account created in advance, the first ${key} login links it and later logins reuse it`, async (t) => {
    const email = `${prefix}-advance-${key}@example.invalid`
    const existing = await User.create({ ...userData, email, fk: { magiclogin: email }, access: { user: true, 'book/travel': true } })
    for (let login = 0; login < 2; login++) {
      const results: unknown[][] = []
      await findOrCreateUser({ [key]: `${prefix}-advance` }, { ...userData, email }, (...args) => results.push(args))
      t.is(results[0][0], null)
    }
    const users = await storedUsers(email)
    t.is(users.length, 1)
    t.is(users[0]._id, existing._id.toString())
    t.is(users[0].fk[key], `${prefix}-advance`)
    t.is(users[0].fk.magiclogin, email)
    t.true(users[0].access['book/travel'])
  })

  test.serial(`given an account linked to a ${key} identity, another identity with the same email is refused`, async (t) => {
    const email = `${prefix}-reused-${key}@example.invalid`
    await User.create({ ...userData, email, fk: { [key]: `${prefix}-former` }, access: { user: true, admin: true } })
    const before = await storedUsers(email)
    const results: unknown[][] = []
    await findOrCreateUser({ [key]: `${prefix}-successor` }, { ...userData, email }, (...args) => results.push(args))
    assertEmailTaken(t, results)
    t.deepEqual(await storedUsers(email), before)
  })

  test.serial(`given an administrator clears the ${key} identity, the account can be linked again`, async (t) => {
    for (const person of ['first', 'second']) {
      const email = `${prefix}-cleared-${key}-${person}@example.invalid`
      const user = await User.create({ ...userData, email, fk: { [key]: `${prefix}-old-${person}` }, access: { user: true } })
      const [stored] = await storedUsers(email)
      await agent
        .post('/admin/user')
        .send({ ...stored, fk: { ...stored.fk, [key]: null } })
        .expect(200)
      const results: unknown[][] = []
      if (person === 'second') {
        await findOrCreateUser({ [key]: `${prefix}-new-${person}` }, { ...userData, email }, (...args) => results.push(args))
        t.is(results[0][0], null)
        const users = await storedUsers(email)
        t.is(users[0]._id, user._id.toString())
        t.is(users[0].fk[key], `${prefix}-new-${person}`)
      }
    }
  })
}

test.serial('given two identities with the email of an unlinked account, simultaneous logins link only one', async (t) => {
  const email = `${prefix}-race@example.invalid`
  await User.create({ ...userData, email, fk: {}, access: { user: true } })
  const results: unknown[][] = []
  await Promise.all(
    ['a', 'b'].map((id) => findOrCreateUser({ microsoft: `${prefix}-race-${id}` }, { ...userData, email }, (...args) => results.push(args)))
  )
  t.is(results.filter(([error]) => error === null).length, 1)
  t.is(results.filter(([error]) => error instanceof NotAllowedError).length, 1)
})

test.serial('the technical administrator is never linked by email', async (t) => {
  const before = await User.findOne({ 'fk.magiclogin': tokenAdminUser.fk.magiclogin }).orFail().lean()
  const results: unknown[][] = []
  await findOrCreateUser({ microsoft: `${prefix}-token` }, { ...userData, email: before.email }, (...args) => results.push(args))
  assertEmailTaken(t, results)
  t.deepEqual(await User.findById(before._id).lean(), before)
})

for (const email_verified of [false, 'false']) {
  test.serial(`given email_verified ${JSON.stringify(email_verified)}, OIDC does not link an existing account`, async (t) => {
    const email = `${prefix}-unverified-${typeof email_verified}@example.invalid`
    await User.create({ ...userData, email, fk: {}, access: { user: true, admin: true } })
    const before = await storedUsers(email)
    const results: unknown[][] = []
    const claims = { ...profile, email, email_verified, sub: `${prefix}-unverified` }
    await verifyOidcTokens(tokensWithClaims(claims), (...args) => results.push(args))
    assertEmailTaken(t, results)
    t.deepEqual(await storedUsers(email), before)
  })
}

test.serial('given email_verified false, a known OIDC identity can still sign in', async (t) => {
  const email = `${prefix}-known@example.invalid`
  await User.create({ ...userData, email, fk: { oidc: `${prefix}-known` }, access: { user: true } })
  const results: unknown[][] = []
  const claims = { ...profile, email, email_verified: false, sub: `${prefix}-known` }
  await verifyOidcTokens(tokensWithClaims(claims), (...args) => results.push(args))
  t.is(results[0][0], null)
})

for (const missing of ['email', 'name'] as const) {
  test.serial(`given no ${missing} claim, OIDC answers with an error`, async (t) => {
    const results: unknown[][] = []
    const claims = { ...profile, sub: `${prefix}-incomplete`, [missing]: undefined }
    await verifyOidcTokens(tokensWithClaims(claims), (...args) => results.push(args))
    assertRejected(t, results, 'OIDC provider did not supply email and name')
  })
}

const sharedTenants = ['common', 'organizations', 'consumers', ' Common ', '9188040D-6C67-4C5B-B112-36A304B66DAD']
const ownTenant = '11111111-2222-3333-4444-555555555555'
const tenantMessage = 'Microsoft sign-in requires the tenant ID of your own organization.'

for (const tenant of sharedTenants) {
  test.serial(`given the shared Microsoft tenant ${JSON.stringify(tenant)}, settings are rejected and not saved`, async (t) => {
    const { data } = (await agent.get('/admin/connectionSettings').expect(200)).body
    const microsoft = { clientId: 'client', clientSecret: 'secret', tenant }
    const response = await agent.post('/admin/connectionSettings').send({ ...data, auth: { ...data.auth, microsoft } })
    t.is(response.status, 422)
    t.true(response.body.message.includes(tenantMessage))
    t.deepEqual((await agent.get('/admin/connectionSettings').expect(200)).body.data, data)
  })
}

test.serial('given stored settings with a shared tenant from an earlier version, Microsoft sign-in is refused', async (t) => {
  const original = await ConnectionSettings.collection.findOne({})
  const signIn = async (tenant: string) => {
    const microsoft = { clientId: 'client', clientSecret: 'secret', tenant }
    await ConnectionSettings.collection.updateOne({ _id: original?._id }, { $set: { 'auth.microsoft': microsoft } })
    await BACKEND_CACHE.refreshAndPublish()
    return agent.get('/auth/microsoft')
  }
  try {
    const refused = await signIn('common')
    t.is(refused.status, 403)
    t.is(refused.body.message, tenantMessage)
    await t.throwsAsync(getMicrosoftStrategy, { instanceOf: NotAllowedError })
    const redirected = await signIn(ownTenant)
    t.is(redirected.status, 302)
    t.true(redirected.headers.location.startsWith(`https://login.microsoftonline.com/${ownTenant}/`))
  } finally {
    await ConnectionSettings.collection.replaceOne({ _id: original?._id }, original ?? {})
    await BACKEND_CACHE.refreshAndPublish()
  }
})

test.after.always(async () => {
  try {
    await User.deleteMany({ email: { $regex: `^${prefix}` } })
  } finally {
    await shutdown()
  }
})
