import { reportTypesWithoutAdvance as reportTypes } from 'abrechnung-common/types.js'
import test, { type ExecutionContext } from 'ava'
import mongoose, { Types } from 'mongoose'
import { objectToFormFields } from '../../helper.js'
import createAgent, { loginUser, shutdown } from '../_agent.js'
import { seedExchangeRates } from '../_exchangeRates.js'

type ReportType = (typeof reportTypes)[number]

const agent = await createAgent()
const reader = await createAgent()
await loginUser(reader, 'admin')

const modelNames = { travel: 'Travel', expenseReport: 'ExpenseReport', healthCareCost: 'HealthCareCost' } as const
const usdRate = { provider: 'Frankfurter', currency: 'USD', date: new Date('2026-06-01T00:00:00.000Z') } as const

async function details(type: ReportType, id: string) {
  return (await reader.get(`/admin/${type}`).query({ _id: id }).expect(200)).body.data
}

async function lastHistoryCopy(type: ReportType, id: string) {
  const { collection } = mongoose.model(modelNames[type])
  const report = await collection.findOne({ _id: new Types.ObjectId(id) })
  return await collection.findOne({ _id: report?.history.at(-1) })
}

async function setCateringFactor(factorCateringLumpSum: number) {
  const { _id } = (await reader.get('/travelSettings').expect(200)).body.data
  await reader.post('/admin/travelSettings').send({ _id, factorCateringLumpSum }).expect(200)
}

/** 125 USD of expenses (100 EUR at 1.25 USD/EUR) against a 40 EUR advance, for a travel plus the 14 EUR lump sum of a one-day trip. */
async function reviewedReport(t: ExecutionContext, type: ReportType) {
  await seedExchangeRates([{ ...usdRate, rate: 1.25 }])
  await setCateringFactor(1)
  await loginUser(agent, 'user')
  const owner = (await agent.get('/user').expect(200)).body.data._id
  const project = (await agent.get('/project').expect(200)).body.data[0]
  const insurance = (await agent.get('/healthInsurance').expect(200)).body.data[0]
  const category = (await agent.get('/category').expect(200)).body.data.find(
    (value: { for: string }) => value.for === (type === 'travel' ? 'Travel' : 'ExpenseReport') || value.for === 'both'
  )
  const body = {
    name: `Reviewed amounts ${new Types.ObjectId()}`,
    reason: 'Conference',
    project,
    insurance,
    patientName: 'Example Patient',
    destinationPlace: { country: 'DE', place: 'Berlin' },
    startDate: '2026-06-01',
    endDate: '2026-06-01'
  }
  await loginUser(agent, 'advance')
  const advance = await agent
    .post('/approve/advance/approved')
    .send({ ...body, owner, budget: { amount: 40, currency: 'EUR' } })
    .expect(200)

  await loginUser(agent, 'user')
  const created = await agent
    .post(`/${type}/${type === 'travel' ? 'appliedFor' : 'inWork'}`)
    .send({ ...body, advances: [advance.body.result._id] })
    .expect(200)
  const id = created.body.result._id as string
  t.teardown(async () => {
    const reportIds = [new Types.ObjectId(id), new Types.ObjectId(advance.body.result._id as string)]
    await mongoose.connection.collection('reportusages').deleteMany({ reportId: { $in: reportIds } })
    await mongoose.connection.collection('approvedtravels').deleteMany({ reportId: { $in: reportIds } })
  })
  if (type === 'travel') {
    await loginUser(agent, 'travel')
    await agent.post('/approve/travel/approved').send({ _id: id }).expect(200)
    await loginUser(agent, 'user')
  }

  const cost = {
    currency: 'USD',
    date: '2026-06-01',
    positions: [{ kind: 'manual', description: 'Ticket', grossAmount: 125, vatRate: 0, project, category }],
    receipts: [{ name: 'Invoice.pdf', type: 'application/pdf', data: 'tests/files/dummy.pdf' }]
  }
  const record =
    type === 'travel'
      ? {
          departure: '2026-06-01T08:00:00Z',
          arrival: '2026-06-01T19:00:00Z',
          startLocation: { country: 'DE', place: 'Berlin' },
          endLocation: { country: 'DE', place: 'Berlin' },
          transport: { type: 'otherTransport' },
          purpose: 'professional',
          cost
        }
      : { description: 'Ticket', cost }
  let request = agent.post(`/${type}/${type === 'travel' ? 'stage' : 'expense'}`).query({ parentId: id })
  for (const entry of objectToFormFields(record)) {
    request = entry.field.endsWith('[data]') ? request.attach(entry.field, entry.val) : request.field(entry.field, entry.val)
  }
  await request.expect(200)
  await agent.post(`/${type}/underExamination`).send({ _id: id }).expect(200)
  await loginUser(agent, type)
  await agent.post(`/examine/${type}/reviewCompleted`).send({ _id: id }).expect(200)
  return id
}

// biome-ignore lint/suspicious/noExplicitAny: accepts API responses and stored documents of every report type
function assertReviewedAmounts(t: ExecutionContext, type: ReportType, report: any) {
  t.is(report.addUp.length, 1)
  t.like(report.addUp[0], {
    expenses: { amount: 100 },
    advance: { amount: 40 },
    total: { amount: type === 'travel' ? 114 : 100 },
    balance: { amount: type === 'travel' ? 74 : 60 }
  })
  t.like((type === 'travel' ? report.stages : report.expenses)[0], { cost: { exchangeRate: { rate: 0.8 } } })
  if (type === 'travel') {
    t.like(report.addUp[0], { lumpSums: { amount: 14 } })
    t.like(report.days[0].lumpSums, { catering: { refund: { amount: 14 } } })
  }
}

for (const type of reportTypes) {
  test.serial(`${type}: given a completed review, booking keeps the reviewed amounts when settings and rates change`, async (t) => {
    const id = await reviewedReport(t, type)
    assertReviewedAmounts(t, type, await details(type, id))

    // The advance has been consumed by completing the review; the other inputs change before booking.
    await seedExchangeRates([{ ...usdRate, rate: 2 }])
    await setCateringFactor(0.5)
    const response = await agent.post(`/book/${type}/booked`).send([id]).expect(200)
    t.is(response.body.result[0].status, 'fulfilled')

    const booked = await details(type, id)
    t.is(booked.state, 40)
    assertReviewedAmounts(t, type, booked)
    const historyCopy = await lastHistoryCopy(type, id)
    t.is(historyCopy?.state, 30)
    assertReviewedAmounts(t, type, historyCopy)
  })
}

test.serial.after.always('restore shared fixtures', async () => {
  await shutdown()
})
