import test from 'ava'
import request from 'supertest'
import { createApp } from '../../app.js'
import ENV from '../../env.js'
import { genAuthenticatedLink } from '../../helper.js'
import DisplaySettings from '../../models/displaySettings.js'
import User from '../../models/user.js'
import createAgent, { loginUser, shutdown } from '../_agent.js'

const admin = await createAgent()
await loginUser(admin, 'admin')
const app = await createApp()

async function signIn(destination: string) {
  const link = new URL(await genAuthenticatedLink({ destination, redirect: '/user' }))
  const agent = request.agent(app)
  const response = await agent.get(`/auth/magiclogin/callback${link.search}`).timeout(5_000).expect(302)
  const user = await agent.get('/user').expect(200)
  return { location: response.headers.location, email: user.body.data.fk.magiclogin }
}

test.serial('simultaneous logins by email link sign each person in to their own account', async (t) => {
  const settings = await DisplaySettings.findOne().lean().orFail()
  const people = await User.find({ 'fk.ldapauth': { $in: ['fry', 'leela'] } }).lean()
  t.is(people.length, 2)
  const destinations = people.map(({ _id }) => `magic-login-${_id}@example.invalid`)
  // Shutdown restores both shared users.
  await Promise.all(people.map(({ _id }, i) => User.collection.updateOne({ _id }, { $set: { 'fk.magiclogin': destinations[i] } })))
  await admin
    .post('/admin/displaySettings')
    .send({ _id: settings._id, auth: { ...settings.auth, magiclogin: true } })
    .expect(200)
  try {
    for (let round = 0; round < 5; round++) {
      const results = await Promise.all(destinations.map(signIn))
      t.deepEqual(
        results,
        destinations.map((email) => ({ location: `${ENV.VITE_FRONTEND_URL}/user`, email }))
      )
    }
  } finally {
    await admin.post('/admin/displaySettings').send({ _id: settings._id, auth: settings.auth }).expect(200)
  }
})

test.after.always('shutdown', shutdown)
