import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { tokenAdminUser } from 'abrechnung-common/types.js'
import test from 'ava'
import jwt from 'jsonwebtoken'
import request from 'supertest'
import { revokeAdminLogin } from '../../adminLogin.js'
import { createApp } from '../../app.js'
import ENV from '../../env.js'
import createAgent, { shutdown } from '../_agent.js'

await createAgent()
const app = await createApp()

function runScript(name: string, env = process.env) {
  return promisify(execFile)(process.execPath, [fileURLToPath(new URL(`../../${name}`, import.meta.url))], { env })
}

async function createLink() {
  const { stdout } = await runScript('adminLink.js')
  const link = stdout.split('\n').find((line) => line.startsWith(ENV.VITE_BACKEND_URL))
  if (!link) throw new Error(`No link in output: ${stdout}`)
  return new URL(link)
}

async function open(link: URL) {
  const agent = request.agent(app).set('Origin', new URL(ENV.VITE_FRONTEND_URL).origin)
  const response = await agent.get(`/auth/magiclogin/callback${link.search}`).expect(302)
  return { agent, location: response.headers.location }
}

const settingsPage = `${ENV.VITE_FRONTEND_URL}/settings`
const loginPage = `${ENV.VITE_FRONTEND_URL}/login?redirect=%2Fsettings`

test.serial('an administrator link from the command opens the administration once and expires within an hour', async (t) => {
  const link = await createLink()
  const { exp = 0, iat = 0 } = jwt.decode(link.searchParams.get('token') ?? '') as jwt.JwtPayload
  t.is(exp - iat, 3_600)

  const first = await open(link)
  t.is(first.location, settingsPage)
  await first.agent.get('/admin/user').expect(200)

  const second = await open(link)
  t.is(second.location, loginPage)
  await second.agent.get('/admin/user').expect(401)
  await first.agent.get('/admin/user').expect(200)
})

test.serial('simultaneous use of one link signs in only one browser', async (t) => {
  const link = await createLink()
  const results = await Promise.all([open(link), open(link), open(link)])
  t.is(results.filter(({ location }) => location === settingsPage).length, 1)
})

test.serial('links issued by earlier versions are refused', async (t) => {
  await createLink()
  for (const destination of [tokenAdminUser.fk.magiclogin, tokenAdminUser.fk.magiclogin.toUpperCase()]) {
    const token = jwt.sign({ destination, redirect: '/settings', code: '12345' }, ENV.MAGIC_LOGIN_SECRET, { expiresIn: '100y' })
    const link = new URL(`${ENV.VITE_BACKEND_URL}/auth/magiclogin/callback?token=${token}`)
    // Uppercase destinations are not exempt when email login is switched off.
    const agent = request.agent(app)
    const response = await agent.get(`/auth/magiclogin/callback${link.search}`)
    t.not(response.headers.location, settingsPage)
    await agent.get('/admin/user').expect(401)
  }
})

test.serial('a new link replaces an unused link and ends the previous access including its API key', async (t) => {
  const { agent } = await open(await createLink())
  const csrf = await agent.get('/auth/csrf').expect(200)
  const key = await agent.post('/user/httpBearer').set('X-CSRF-Token', csrf.body.csrfToken).expect(200)
  const apiKey = key.body.result
  await request(app).get('/admin/user').set('Authorization', `Bearer ${apiKey}`).expect(200)

  const unused = await createLink()
  await agent.get('/admin/user').expect(401)
  const current = await createLink()
  t.is((await open(unused)).location, loginPage)
  t.is((await open(current)).location, settingsPage)
  await request(app).get('/admin/user').set('Authorization', `Bearer ${apiKey}`).expect(401)
})

test.serial('the revocation run at every start ends administrator access and invalidates unused links', async (t) => {
  const { agent } = await open(await createLink())
  await agent.get('/admin/user').expect(200)
  await revokeAdminLogin()
  await agent.get('/admin/user').expect(401)

  const unused = await createLink()
  await revokeAdminLogin()
  t.is((await open(unused)).location, loginPage)
})

test.serial('preparing the database at startup does not log a login link', async (t) => {
  t.timeout(60_000)
  const { stdout, stderr } = await runScript('setup.js', { ...process.env, LOG_LEVEL: 'DEBUG' })
  const log = stdout + stderr
  // The hint proves that the log was captured and the administrator step has run.
  t.regex(log, /adminLink\.js/)
  t.notRegex(log, /magiclogin\/callback|token=|eyJ/)
})

test.after.always('invalidate administrator links', async () => {
  await revokeAdminLogin()
  await shutdown()
})
