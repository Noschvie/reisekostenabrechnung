import test from 'ava'
import mongoose, { Types } from 'mongoose'
import { applyRetentionPolicy } from '../../retentionpolicy.js'
import createAgent, { loginUser, shutdown } from '../_agent.js'

const agent = await createAgent()
const admin = await createAgent()
await loginUser(admin, 'admin')
await loginUser(agent, 'user')
const owner = (await agent.get('/user').expect(200)).body.data._id
const project = (await agent.get('/project').expect(200)).body.data[0]
const insurance = (await agent.get('/healthInsurance').expect(200)).body.data[0]

const reportTypes = {
  travel: { model: 'Travel', collection: 'travels', create: 'appliedFor' },
  expenseReport: { model: 'ExpenseReport', collection: 'expensereports', create: 'inWork' },
  healthCareCost: { model: 'HealthCareCost', collection: 'healthcarecosts', create: 'inWork' }
} as const
const types = Object.keys(reportTypes) as (keyof typeof reportTypes)[]

/** A report of 'user' in the given state, with one receipt and one earlier version. */
async function storedReport(type: keyof typeof reportTypes, state: number) {
  await loginUser(agent, 'user')
  const created = await agent
    .post(`/${type}/${reportTypes[type].create}`)
    .send({
      name: `Deletion example ${new Types.ObjectId()}`,
      reason: 'Conference',
      project,
      insurance,
      patientName: 'Example Patient',
      destinationPlace: { country: 'DE', place: 'Berlin' },
      startDate: '2026-07-01',
      endDate: '2026-07-02'
    })
    .expect(200)
  const id = new Types.ObjectId(created.body.result._id as string)
  const historyId = new Types.ObjectId()
  const receiptId = new Types.ObjectId()
  const reports = mongoose.connection.collection(reportTypes[type].collection)
  const files = mongoose.connection.collection('documentfiles')
  await files.insertOne({
    _id: receiptId,
    owner: new Types.ObjectId(owner),
    name: 'Receipt.pdf',
    type: 'application/pdf',
    data: Buffer.from('receipt')
  })
  await reports.insertOne({ _id: historyId, historic: true })
  const cost = { currency: 'EUR', date: new Date('2026-07-01'), positions: [], receipts: [receiptId] }
  await reports.updateOne({ _id: id }, { $set: { state, history: [historyId], expenses: [{ description: 'Ticket', cost }] } })
  return {
    id: id.toString(),
    reference: { ref: created.body.result.reference as number, type: reportTypes[type].model },
    reports,
    async stored() {
      return {
        report: await reports.countDocuments({ _id: id }),
        history: await reports.countDocuments({ _id: historyId }),
        receipt: await files.countDocuments({ _id: receiptId })
      }
    },
    async cleanup() {
      await reports.deleteMany({ _id: { $in: [id, historyId] } })
      await files.deleteOne({ _id: receiptId })
    }
  }
}

const everything = { report: 1, history: 1, receipt: 1 }

for (const type of types) {
  for (const [name, state] of [
    ['reviewed', 30],
    ['booked', 40]
  ] as const) {
    test.serial(`${type}: nobody can delete a ${name} report, its history or its receipts`, async (t) => {
      const fixture = await storedReport(type, state)
      t.teardown(fixture.cleanup)
      t.is((await agent.delete(`/${type}`).query({ _id: fixture.id })).status, 403)
      await loginUser(agent, type)
      t.is((await agent.delete(`/examine/${type}`).query({ _id: fixture.id })).status, 403)
      t.is((await admin.delete('/admin/tools/report').query(fixture.reference)).status, 403)
      t.deepEqual(await fixture.stored(), everything)
    })
  }

  test.serial(`${type}: owner, examiner and administrator can delete a report before the review is completed`, async (t) => {
    const byOwner = await storedReport(type, 10)
    t.teardown(byOwner.cleanup)
    await agent.delete(`/${type}`).query({ _id: byOwner.id }).expect(200)
    t.deepEqual(await byOwner.stored(), { report: 0, history: 0, receipt: 0 })

    const byExaminer = await storedReport(type, 20)
    t.teardown(byExaminer.cleanup)
    await loginUser(agent, type)
    await agent.delete(`/examine/${type}`).query({ _id: byExaminer.id }).expect(200)
    t.deepEqual(await byExaminer.stored(), { report: 0, history: 0, receipt: 0 })

    const byAdmin = await storedReport(type, 20)
    t.teardown(byAdmin.cleanup)
    await admin.delete('/admin/tools/report').query(byAdmin.reference).expect(200)
    t.is((await byAdmin.stored()).report, 0)
  })

  test.serial(`${type}: the retention policy still deletes booked reports after the configured period only`, async (t) => {
    const integrationSettings = mongoose.connection.collection('integrationsettings')
    const expired = await storedReport(type, 40)
    t.teardown(expired.cleanup)
    const recent = await storedReport(type, 40)
    t.teardown(recent.cleanup)
    // Older than any other fixture in the database, so that the run affects this report only.
    await expired.reports.updateOne({ _id: new Types.ObjectId(expired.id) }, { $set: { updatedAt: new Date('2001-01-01') } })
    const before = await integrationSettings.findOne({ integrationKey: 'retentionPolicy' })
    await admin
      .post('/admin/integrationSettings/retentionPolicy')
      .send({
        integrationKey: 'retentionPolicy',
        schedules: { apply: { enabled: false, schedule: { type: 'daily', hour: 1, minute: 0 } } },
        settings: {
          deleteBookedAfterXDays: 7300,
          deleteApprovedTravelAfterXDaysUnused: 0,
          deleteInWorkReportsAfterXDaysUnused: 0,
          mailXDaysBeforeDeletion: 0
        }
      })
      .expect(200)
    t.teardown(async () => {
      if (before) await integrationSettings.replaceOne({ _id: before._id }, before, { upsert: true })
    })

    await applyRetentionPolicy()
    t.is((await expired.stored()).report, 0)
    t.deepEqual(await recent.stored(), everything)
  })
}

test.serial('advance: paid out, offset or booked advances cannot be deleted, unused approved ones can', async (t) => {
  const advances = mongoose.connection.collection('advances')
  await loginUser(agent, 'user')
  async function storedAdvance(update: Record<string, unknown>) {
    const created = await agent
      .post('/advance/appliedFor')
      .send({ name: 'Deletion example', reason: 'Conference', project, budget: { amount: 100, currency: 'EUR' } })
      .expect(200)
    const { _id, reference } = created.body.result
    await advances.updateOne({ _id: new Types.ObjectId(_id as string) }, { $set: update })
    return { _id: _id as string, reference: { ref: reference as number, type: 'Advance' } }
  }
  const offset = { type: 'Travel', amount: 10, currency: 'EUR', report: null }
  const locked = [
    { state: 30, receivedOn: new Date() },
    { state: 30, offsetAgainst: [offset] },
    { state: 40 },
    { state: 40, settledOn: new Date(), offsetAgainst: [offset] }
  ]
  for (const update of locked) {
    const { _id, reference } = await storedAdvance(update)
    t.is((await agent.delete('/advance').query({ _id })).status, 403)
    t.is((await admin.delete('/admin/tools/report').query(reference)).status, 403)
    t.is(await advances.countDocuments({ _id: new Types.ObjectId(_id) }), 1)
  }
  const unused = await storedAdvance({ state: 30 })
  await admin.delete('/admin/tools/report').query(unused.reference).expect(200)
  t.is(await advances.countDocuments({ _id: new Types.ObjectId(unused._id) }), 0)
})

test.serial.after.always('restore shared fixtures', async () => {
  await shutdown()
})
