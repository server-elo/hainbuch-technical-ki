/** Backwards-compatible API config barrel re-exporting the centralized `src/lib/apiClient.ts` layer. */
export {
  API_BASE,
  APP_KEY,
  ApiError,
  getApiBase,
  refreshApiBase,
  onApiBaseChange,
  onSessionExpired,
  generateRequestId,
  apiFetch,
  apiJson,
  apiHeaders,
  streamNdjson,
  fetchStatus,
  sendFeedback,
  type ApiErrorKind,
  type ApiFetchOptions,
  type StatusPayload,
  type NdjsonEvent,
} from './lib/apiClient';

/** Global toggle controlling image, PDF, and DXF uploads in the frontend UI. */
export const FILE_UPLOADS_ENABLED = false;
