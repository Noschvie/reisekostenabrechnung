import {
  getReportModelNameFromType,
  type ReportModelNameWithoutAdvance,
  reportTypesWithoutAdvance,
  State,
  type User
} from 'abrechnung-common/types.js'
import type { Types } from 'mongoose'
import { checkIfUserIsProjectSupervisor } from './helper.js'
import type { StoredDocumentFile } from './models/documentFile.js'
import { reviewModel } from './projectReview.js'

type FileMetadata = Pick<StoredDocumentFile, '_id' | 'owner' | 'uploader'>

export function receiptFilter(name: ReportModelNameWithoutAdvance, fileId: Types.ObjectId | string) {
  return { $or: [{ 'expenses.cost.receipts': fileId }, ...(name === 'Travel' ? [{ 'stages.cost.receipts': fileId }] : [])] }
}

/** Reports referencing the file. Filtering by owner lets MongoDB use the owner index instead of scanning all reports. */
async function getReferencingReports(user: User<Types.ObjectId>, file: FileMetadata) {
  const reports = await Promise.all(
    reportTypesWithoutAdvance.map(async (type) => {
      const name = getReportModelNameFromType(type)
      const found = await reviewModel(name)
        .find({ historic: false, ...receiptFilter(name, file._id) })
        .where('owner')
        .equals(file.owner)
        .select({ state: 1, project: 1 })
        .lean()
      return found.map(({ state, project }) => ({
        state,
        examinable: user.access[`examine/${type}`] && state >= State.EDITABLE_BY_OWNER && checkIfUserIsProjectSupervisor(user, project._id)
      }))
    })
  )
  return reports.flat()
}

function isPendingUpload(user: User<Types.ObjectId>, file: FileMetadata) {
  return file.uploader?.equals(user._id) ?? false
}

/** Receipts of submitted reports are evidence. Their owner can only delete them again once the report was returned. */
export async function canOwnerDeleteFile(user: User<Types.ObjectId>, file: FileMetadata) {
  if (!file.owner.equals(user._id)) return false
  const reports = await getReferencingReports(user, file)
  return reports.every(({ state }) => state <= State.EDITABLE_BY_OWNER)
}

export async function canExaminerReadFile(user: User<Types.ObjectId>, file: FileMetadata) {
  const reports = await getReferencingReports(user, file)
  return reports.length > 0 ? reports.some(({ examinable }) => examinable) : isPendingUpload(user, file)
}

export async function canExaminerDeleteFile(user: User<Types.ObjectId>, file: FileMetadata) {
  const reports = await getReferencingReports(user, file)
  return reports.length > 0
    ? reports.every(({ examinable, state }) => examinable && (state === State.EDITABLE_BY_OWNER || state === State.IN_REVIEW))
    : isPendingUpload(user, file)
}
