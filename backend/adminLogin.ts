import { randomUUID } from 'node:crypto'
import { accesses, type User as IUser, tokenAdminUser } from 'abrechnung-common/types.js'
import mongoose from 'mongoose'
import { genAuthenticatedLink } from './helper.js'
import AdminLogin from './models/adminLogin.js'
import Passkey from './models/passkey.js'

const LINK_TTL_SECONDS = 60 * 60
const ACCESS_TTL_SECONDS = 8 * 60 * 60

const noAccess = Object.fromEntries(accesses.map((access) => [access, false])) as IUser['access']

/** Invalidate the current link and withdraw access from existing sessions, API keys and passkeys of the token administrator. */
export async function revokeAdminLogin() {
  await AdminLogin.deleteMany({})
  const users = mongoose.connection.collection('users')
  const tokenAdmin = await users.findOne({ 'fk.magiclogin': tokenAdminUser.fk.magiclogin })
  if (tokenAdmin) {
    await users.updateOne({ _id: tokenAdmin._id }, { $set: { access: noAccess }, $unset: { 'fk.httpBearer': '', loseAccessAt: '' } })
    await Passkey.deleteMany({ user: tokenAdmin._id })
  } else {
    const { fk, email, name } = tokenAdminUser
    await users.insertOne({ fk, email, name, access: noAccess })
  }
}

/** Create the only valid administrator link. It replaces earlier links and ends earlier token administrator access. */
export async function createAdminLoginLink() {
  await revokeAdminLogin()
  const id = randomUUID()
  await AdminLogin.create({ _id: id, expiresAt: new Date(Date.now() + LINK_TTL_SECONDS * 1_000) })
  return await genAuthenticatedLink(
    { destination: tokenAdminUser.fk.magiclogin, redirect: '/settings' },
    { expiresIn: LINK_TTL_SECONDS, jwtid: id }
  )
}

/** Redeem a link once and grant temporary access to the token administrator. */
export async function redeemAdminLogin(id: unknown) {
  if (typeof id !== 'string') return false
  // Atomic deletion prevents a second login, including simultaneous requests.
  const login = await AdminLogin.findOneAndDelete({ _id: id, expiresAt: { $gt: new Date() } })
  if (!login) return false
  await mongoose.connection
    .collection('users')
    .updateOne(
      { 'fk.magiclogin': tokenAdminUser.fk.magiclogin },
      { $set: { access: { ...noAccess, ...tokenAdminUser.access }, loseAccessAt: new Date(Date.now() + ACCESS_TTL_SECONDS * 1_000) } }
    )
  return true
}
