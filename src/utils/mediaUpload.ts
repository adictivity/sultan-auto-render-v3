// Unified API client re-export for backwards compatibility across components
export {
  ensureSceneAssetsReadyOnServer,
  parseJsonApiResponse,
  runControlledUploadQueue,
  uploadMediaFilesQueued,
  uploadMediaFileToServer,
  type QueuedUploadItemResult,
  type UploadedServerMedia,
} from './api';
