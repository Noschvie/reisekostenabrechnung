import { createAdminLoginLink } from './adminLogin.js'
import { connectDB, disconnectDB } from './db.js'

try {
  await connectDB(false, { autoIndex: false, autoCreate: false })
  console.log(await createAdminLoginLink())
} finally {
  await disconnectDB()
}
