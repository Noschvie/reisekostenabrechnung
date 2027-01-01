import { Contact, User as IUser, tokenAdminUser } from 'abrechnung-common/types.js'
import { HydratedDocument, mongo } from 'mongoose'
import { AuthorizationError, NotAllowedError } from '../controller/error.js'
import { BACKEND_CACHE } from '../db.js'
import User from '../models/user.js'

export interface NewUser extends Contact {
  fk?: IUser['fk']
  access?: IUser['access']
}

export function addAdminIfNone(user: HydratedDocument<IUser>) {
  User.exists({ 'access.admin': true, 'fk.magiclogin': { $ne: tokenAdminUser.fk.magiclogin } }).then((doc) => {
    if (doc === null) {
      user.access.admin = true
      user.markModified('access')
      user.save()
    }
  })
}

export async function findOrCreateUser(
  filter: IUser['fk'],
  userData: Omit<NewUser, 'fk'>,
  cb: (error: unknown, user?: Express.User) => void,
  emailVerified = true
) {
  const identities = Object.entries(filter)
  if (identities.length === 0 || identities.some(([, value]) => typeof value !== 'string' || value.length === 0)) {
    cb(new AuthorizationError('Missing or invalid authentication identity'))
    return
  }

  const searchFilter: Record<string, string> = {}
  // find User with fk, regardless of other fks
  for (const [key, value] of identities) {
    searchFilter[`fk.${key}`] = value as string
  }
  const email = userData.email
  try {
    let user = await User.findOne(searchFilter)
    if (!user && email && emailVerified) {
      user = await linkByEmail(email, searchFilter)
    }
    if (user) {
      Object.assign(user, { email, name: userData.name })
    } else {
      user = new User({ fk: filter, email, name: userData.name, access: BACKEND_CACHE.settings.defaultAccess })
    }
    await user.save()
    addAdminIfNone(user)
    cb(null, user)
  } catch (error) {
    if (error instanceof mongo.MongoServerError && error.code === 11000 && error.keyPattern?.email) {
      cb(new NotAllowedError('This e-mail address already belongs to another user account. Please contact an administrator.'))
    } else {
      cb(error)
    }
  }
}

/**
 * Links an identity to the account with this e-mail address, e.g. one created by an administrator.
 * E-mail addresses can be reassigned, so an account already linked to another identity of the same provider never matches.
 */
function linkByEmail(email: string, identity: Record<string, string>) {
  const unlinked = Object.entries(identity).map(([path, value]) => ({ [path]: { $in: [null, value] } }))
  return User.findOneAndUpdate(
    { $and: [{ email, 'fk.magiclogin': { $ne: tokenAdminUser.fk.magiclogin } }, ...unlinked] },
    { $set: identity },
    { returnDocument: 'after' }
  )
}

export function displayNameSplit(displayName: string) {
  const isComma = displayName.indexOf(', ') !== -1
  const splitStr = isComma ? ', ' : ' '
  const split = displayName.split(splitStr)
  const one = split.shift() as string
  const two = split.join(' ') || ' '
  return { givenName: isComma ? two : one, familyName: isComma ? one : two }
}
