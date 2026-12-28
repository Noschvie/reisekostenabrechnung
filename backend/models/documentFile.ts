import { DocumentFile, documentFileTypes } from 'abrechnung-common/types.js'
import { detectImageType } from 'abrechnung-common/utils/file.js'
import { model, mongo, Schema, Types } from 'mongoose'

export interface StoredDocumentFile extends DocumentFile<Types.ObjectId, mongo.Binary> {
  /** User who uploaded the file from a phone. Grants access until a report references the file. */
  uploader?: Types.ObjectId
}

const fileSchema = () =>
  new Schema<StoredDocumentFile>({
    data: { type: Buffer, required: true },
    type: { type: String, enum: documentFileTypes, required: true },
    name: { type: String, required: true },
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    uploader: { type: Schema.Types.ObjectId, ref: 'User' }
  })

const schema = fileSchema()

schema.pre('save', function () {
  if (this.isNew && this.type.startsWith('image/') && this.data) {
    // Wrong type in mongodb BSON Binary, so need assertion here
    const detectedType = detectImageType(this.data.buffer as unknown as ArrayBuffer)
    if (detectedType) {
      this.type = detectedType
    }
  }
})

export default model<StoredDocumentFile>('DocumentFile', schema)
