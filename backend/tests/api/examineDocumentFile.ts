import { readFile } from 'node:fs/promises'
import { Category, ProjectSimple, State, User } from 'abrechnung-common/types.js'
import test, { type ExecutionContext } from 'ava'
import mongoose, { mongo, Types } from 'mongoose'
import type request from 'supertest'
import { objectToFormFields } from '../../helper.js'
import DocumentFile from '../../models/documentFile.js'
import createAgent, { loginUser, shutdown } from '../_agent.js'

const ownerAgent = await createAgent()
const examiner = await createAgent()
const admin = await createAgent()
const targets = [
  { type: 'expenseReport', record: 'expense', otherExaminer: 'healthCareCost' },
  { type: 'healthCareCost', record: 'expense', otherExaminer: 'travel' },
  { type: 'travel', record: 'expense', otherExaminer: 'expenseReport' },
  { type: 'travel', record: 'stage', otherExaminer: 'expenseReport' }
] as const
type Target = (typeof targets)[number]
type ReportType = Target['type']
const collections = { expenseReport: 'expensereports', healthCareCost: 'healthcarecosts', travel: 'travels' }
const receiptBytes = await readFile('tests/files/dummy.pdf')
const upload = { name: 'Receipt.pdf', type: 'application/pdf', data: 'tests/files/dummy.pdf' }
let owner: User<string>
let project: ProjectSimple<string>
let otherProject: ProjectSimple<string>
let insuranceId: string
let categories: Category<string>[]

function recordBody(target: Target, receipts: unknown[]) {
  const category = categories.find(
    ({ for: value }) => value === (target.type === 'travel' ? 'Travel' : 'ExpenseReport') || value === 'both'
  )
  if (!category) throw new Error('Missing receipt test category')
  const cost = {
    currency: 'EUR',
    date: '2026-07-01',
    positions: [{ kind: 'manual', description: 'Ticket', grossAmount: 20, vatRate: 0, project: project._id, category: category._id }],
    receipts
  }
  return target.record === 'stage'
    ? {
        departure: '2026-07-01T08:00:00Z',
        arrival: '2026-07-01T19:00:00Z',
        startLocation: { country: 'DE', place: 'Berlin' },
        endLocation: { country: 'DE', place: 'Berlin' },
        transport: { type: 'otherTransport' },
        purpose: 'professional',
        cost
      }
    : { description: 'Examined receipt', cost }
}

async function createReport(target: Target) {
  const response = await ownerAgent
    .post(`/${target.type}/${target.type === 'travel' ? 'appliedFor' : 'inWork'}`)
    .send({
      name: `Examined receipt ${new Types.ObjectId()}`,
      project: project._id,
      insurance: insuranceId,
      patientName: 'Example Patient',
      reason: 'Conference',
      destinationPlace: { country: 'DE', place: 'Berlin' },
      startDate: '2026-07-01',
      endDate: '2026-07-01'
    })
    .expect(200)
  const id = response.body.result._id as string
  if (target.type === 'travel') {
    await loginUser(examiner, 'travel')
    await examiner.post('/approve/travel/approved').send({ _id: id }).expect(200)
  }
  return id
}

async function addRecord(agent: request.Agent, prefix: string, target: Target, parentId: string, receipts: unknown[]) {
  let mutation = agent.post(`${prefix}/${target.type}/${target.record}`).query({ parentId })
  for (const entry of objectToFormFields(recordBody(target, receipts))) {
    mutation = entry.field.endsWith('[data]') ? mutation.attach(entry.field, entry.val) : mutation.field(entry.field, entry.val)
  }
  const report = (await mutation.expect(200)).body.result
  return (target.record === 'stage' ? report.stages : report.expenses)[0].cost.receipts[0]._id as string
}

async function createReceipt(target: Target) {
  const reportId = await createReport(target)
  return { reportId, receiptId: await addRecord(ownerAgent, '', target, reportId, [upload]) }
}

/** Only the stored state matters here; the workflow itself is covered by workflowStates. */
async function setState(type: ReportType, reportId: string, state: number) {
  await mongoose.connection.collection(collections[type]).updateOne({ _id: new Types.ObjectId(reportId) }, { $set: { state } })
}

async function supervise(userKey: ReportType, projects: ProjectSimple<string>[]) {
  await loginUser(examiner, userKey)
  const user = (await examiner.get('/user').expect(200)).body.data as User<string>
  await admin
    .post('/admin/user')
    .send({ _id: user._id, projects: { ...user.projects, supervised: projects.map(({ _id }) => _id) } })
    .expect(200)
}

function getReceipt(_id: string) {
  return examiner.get('/examine/documentFile').query({ _id })
}

async function assertReadable(t: ExecutionContext, _id: string) {
  const response = await getReceipt(_id)
  t.is(response.status, 200)
  t.deepEqual(response.body, receiptBytes)
}

async function assertUnreadable(t: ExecutionContext, _id: string) {
  const response = await getReceipt(_id)
  t.is(response.status, 403)
  t.is(response.body.name, 'alerts.notAllowed')
}

async function assertUndeletable(t: ExecutionContext, _id: string) {
  const response = await examiner.delete('/examine/documentFile').query({ _id })
  t.is(response.status, 403)
  t.deepEqual((await admin.get('/admin/documentFile').query({ _id }).expect(200)).body, receiptBytes)
}

async function assertDeletable(t: ExecutionContext, _id: string) {
  t.is((await examiner.delete('/examine/documentFile').query({ _id })).status, 200)
  await admin.get('/admin/documentFile').query({ _id }).expect(404)
}

async function assertUndeletableByOwner(t: ExecutionContext, _id: string) {
  const response = await ownerAgent.delete('/documentFile').query({ _id })
  t.is(response.status, 403)
  t.is(response.body.name, 'alerts.notAllowed')
  t.deepEqual((await ownerAgent.get('/documentFile').query({ _id }).expect(200)).body, receiptBytes)
}

async function assertDeletableByOwner(t: ExecutionContext, _id: string) {
  t.is((await ownerAgent.delete('/documentFile').query({ _id })).status, 200)
  await admin.get('/admin/documentFile').query({ _id }).expect(404)
}

async function uploadFromPhone(agent = examiner) {
  const uploader = (await agent.get('/user').expect(200)).body.data as User<string>
  const token = (await agent.post('/user/token').send({}).expect(200)).body.result
  await agent
    .post('/upload/new')
    .query({ tokenId: token._id, userId: uploader._id, ownerId: owner._id })
    .field('files[0][name]', upload.name)
    .field('files[0][type]', upload.type)
    .attach('files[0][data]', upload.data)
    .expect(204)
  const [file] = (await agent.get('/user/token').expect(200)).body.data.files
  // The form discards the token as soon as it has received the files.
  await agent.delete('/user/token').query({ tokenId: token._id }).expect(204)
  return file._id as string
}

test.before(async () => {
  await loginUser(admin, 'admin')
  await loginUser(ownerAgent, 'user')
  owner = (await ownerAgent.get('/user').expect(200)).body.data
  insuranceId = (await ownerAgent.get('/healthInsurance').expect(200)).body.data[0]._id
  categories = (await ownerAgent.get('/category').expect(200)).body.data
  const organisation = (await admin.get('/admin/organisation').expect(200)).body.data[0]
  const projects: ProjectSimple<string>[] = []
  for (const name of ['Receipt project', 'Other receipt project']) {
    const response = await admin
      .post('/admin/project')
      .send({ identifier: `RECEIPT-${new Types.ObjectId()}`, name, organisation: organisation._id, balance: { amount: 0 } })
      .expect(200)
    projects.push(response.body.result)
  }
  ;[project, otherProject] = projects
})

for (const target of targets) {
  const name = `${target.type}/${target.record}`

  test.serial(`${name}: only examiners of the report type can read and delete a receipt`, async (t) => {
    const { receiptId } = await createReceipt(target)
    await loginUser(examiner, target.otherExaminer)
    await assertUnreadable(t, receiptId)
    await assertUndeletable(t, receiptId)
    await loginUser(examiner, target.type)
    await assertReadable(t, receiptId)
    await assertDeletable(t, receiptId)
  })

  test.serial(`${name}: supervised projects limit access to receipts`, async (t) => {
    const { receiptId } = await createReceipt(target)
    try {
      await supervise(target.type, [otherProject])
      await assertUnreadable(t, receiptId)
      await assertUndeletable(t, receiptId)
      await supervise(target.type, [otherProject, project])
      await assertReadable(t, receiptId)
      await assertDeletable(t, receiptId)
    } finally {
      await supervise(target.type, [])
    }
  })

  test.serial(`${name}: receipts can only be deleted while the report is editable by examiners`, async (t) => {
    const { reportId, receiptId } = await createReceipt(target)
    await loginUser(examiner, target.type)
    for (const state of [State.IN_PROJECT_REVIEW, State.BOOKABLE, State.BOOKED]) {
      await setState(target.type, reportId, state)
      await assertReadable(t, receiptId)
      await assertUndeletable(t, receiptId)
    }
    await setState(target.type, reportId, State.IN_REVIEW)
    await assertReadable(t, receiptId)
    await assertDeletable(t, receiptId)
  })

  test.serial(`${name}: an examiner can use a phone upload before and after saving it`, async (t) => {
    const reportId = await createReport(target)
    await loginUser(examiner, target.type)
    const discardedId = await uploadFromPhone()
    await assertReadable(t, discardedId)
    await assertDeletable(t, discardedId)

    const receiptId = await uploadFromPhone()
    await loginUser(examiner, target.otherExaminer)
    await assertUnreadable(t, receiptId)
    await assertUndeletable(t, receiptId)

    await loginUser(examiner, target.type)
    await addRecord(examiner, '/examine', target, reportId, [{ _id: receiptId }])
    await assertReadable(t, receiptId)
    await setState(target.type, reportId, State.BOOKED)
    await assertUndeletable(t, receiptId)
    await setState(target.type, reportId, State.EDITABLE_BY_OWNER)
    await assertDeletable(t, receiptId)
  })

  test.serial(`${name}: owners can only delete a receipt before submitting the report or after it was returned`, async (t) => {
    const draft = await createReceipt(target)
    await assertDeletableByOwner(t, draft.receiptId)

    const { reportId, receiptId } = await createReceipt(target)
    for (const state of [State.IN_PROJECT_REVIEW, State.IN_REVIEW, State.BOOKABLE, State.BOOKED]) {
      await setState(target.type, reportId, state)
      await assertUndeletableByOwner(t, receiptId)
    }
    await setState(target.type, reportId, State.EDITABLE_BY_OWNER)
    await assertDeletableByOwner(t, receiptId)
  })

  test.serial(`${name}: a receipt shared with a submitted report survives deleting it or its draft`, async (t) => {
    const { reportId, receiptId } = await createReceipt(target)
    const draftId = await createReport(target)
    await addRecord(ownerAgent, '', target, draftId, [{ _id: receiptId }])
    await setState(target.type, reportId, State.IN_REVIEW)
    await assertUndeletableByOwner(t, receiptId)
    await ownerAgent.delete(`/${target.type}`).query({ _id: draftId }).expect(200)
    await assertUndeletableByOwner(t, receiptId)
    await setState(target.type, reportId, State.EDITABLE_BY_OWNER)
    await ownerAgent.delete(`/${target.type}`).query({ _id: reportId }).expect(200)
    await admin.get('/admin/documentFile').query({ _id: receiptId }).expect(404)
  })
}

test.serial('owners can delete a phone upload that was not saved yet', async (t) => {
  await assertDeletableByOwner(t, await uploadFromPhone(ownerAgent))
})

test.serial('a receipt shared with another report type stays locked and survives deleting the draft', async (t) => {
  const [expenseReport, , travel] = targets
  const { reportId, receiptId } = await createReceipt(travel)
  const draftId = await createReport(expenseReport)
  await addRecord(ownerAgent, '', expenseReport, draftId, [{ _id: receiptId }])
  await setState('travel', reportId, State.BOOKED)
  await assertUndeletableByOwner(t, receiptId)
  await ownerAgent.delete('/expenseReport').query({ _id: draftId }).expect(200)
  await assertUndeletableByOwner(t, receiptId)
})

test.serial('a receipt shared with a booked report cannot be deleted through an editable report', async (t) => {
  const [target] = targets
  const { reportId, receiptId } = await createReceipt(target)
  await addRecord(ownerAgent, '', target, await createReport(target), [{ _id: receiptId }])
  await setState(target.type, reportId, State.BOOKED)
  await loginUser(examiner, target.type)
  await assertReadable(t, receiptId)
  await assertUndeletable(t, receiptId)
})

test.serial('files that belong to no report stay private', async (t) => {
  const file = await DocumentFile.create({
    name: upload.name,
    type: 'application/pdf',
    data: new mongo.Binary(receiptBytes),
    owner: owner._id
  })
  try {
    await loginUser(examiner, 'expenseReport')
    await assertUnreadable(t, file._id.toString())
    await assertUndeletable(t, file._id.toString())
  } finally {
    await DocumentFile.deleteOne({ _id: file._id })
  }
})

test.after.always(async () => {
  await shutdown()
})
