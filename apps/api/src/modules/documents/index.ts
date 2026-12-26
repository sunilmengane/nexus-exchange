// story: P10-01 · The documents module (08 §4: document.* + storage): what other modules and routes may use.
export {
  UPLOAD_URL_SECONDS,
  VIEW_URL_SECONDS,
  completeUpload,
  docTypes,
  ownerDocuments,
  recordUpload,
  reissueUpload,
  requestUpload,
  viewDocument,
  storeFetchedFile,
  type DocType,
  type DocumentView,
  type OwnerDocument,
  type OwnerType,
  type UploadRequest,
  type UploadTicket,
} from './documents';
