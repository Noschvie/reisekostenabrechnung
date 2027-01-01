import { Body, Delete, Get, Post, QueryParam, Route, Security, Tags } from '@tsoa/runtime'
import { AnyState, IdDocument, ProjectSimple, ReportModelName, State, UserSimple } from 'abrechnung-common/types.js'
import mongoose from 'mongoose'
import { Controller, setResponse } from './controller.js'
import { NotAllowedError, NotFoundError } from './error.js'

/** Advances are approved before they are paid out, so their state alone does not tell whether money has moved. */
const unusedAdvance = { state: { $lt: State.BOOKED }, receivedOn: null, 'offsetAgainst.0': { $exists: false } }

@Tags('Admin')
@Route('admin/tools')
@Security('cookieAuth', ['admin'])
@Security('httpBearer', ['admin'])
export class AdminToolController extends Controller {
  @Get('report/ref')
  public async getByRef(@QueryParam() ref: number, @QueryParam() type: ReportModelName) {
    const report = await mongoose
      .model<{ name: string; owner: UserSimple; project: ProjectSimple; reference: number }>(type)
      .findOne({ reference: ref, historic: false })
      .select({ _id: 1, project: 1, name: 1, owner: 1 })
      .lean()
    if (!report) {
      throw new NotFoundError(`No ${type} with ref: '${ref}' found`)
    }
    return { data: report }
  }

  @Post('report')
  public async updateReport(
    @Body() requestBody: {
      ref: number
      type: ReportModelName
      data: Partial<{ owner: IdDocument<string>; project: IdDocument<string>; name: string }>
    }
  ) {
    const model = mongoose.model<{ name: string; owner: UserSimple; project: ProjectSimple; reference: number }>(requestBody.type)
    const report = await model
      .findOneAndUpdate({ reference: requestBody.ref, historic: false }, requestBody.data, { returnDocument: 'after' })
      .lean()
    if (!report) {
      throw new NotFoundError(`No ${requestBody.type} with ref: '${requestBody.ref}' found`)
    }
    return setResponse(report)
  }

  @Delete('report')
  public async deleteReport(@QueryParam() ref: number, @QueryParam() type: ReportModelName) {
    const model = mongoose.model<{ reference: number; historic: boolean; state: AnyState }>(type)
    const filter = { reference: ref, historic: false }
    const result = await model.deleteOne({ ...filter, ...(type === 'Advance' ? unusedAdvance : { state: { $lt: State.BOOKABLE } }) })
    if (result.deletedCount === 0) {
      if (await model.exists(filter)) {
        throw new NotAllowedError(`Not allowed to delete ${type} with ref: '${ref}'`)
      }
      throw new NotFoundError(`No ${type} with ref: '${ref}' found`)
    }
    return result
  }
}
