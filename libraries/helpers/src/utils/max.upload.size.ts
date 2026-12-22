const MB = 1024 * 1024;

export const SINGLE_REQUEST_MAX_SIZE = 1024 * MB;

export const UPLOAD_PART_SIZE = 8 * MB;

const DEFAULT_MAX_UPLOAD_SIZE_MB = 5 * 1024;

// The largest file the instance takes, set in one place: MAX_UPLOAD_SIZE_MB
export const maxUploadSize = () => {
  const limit = Number(process.env.MAX_UPLOAD_SIZE_MB);
  return Math.floor((limit > 0 ? limit : DEFAULT_MAX_UPLOAD_SIZE_MB) * MB);
};

// Only the local storage takes a file in parts, the others keep one request
export const dashboardUploadSize = () =>
  process.env.STORAGE_PROVIDER === 'cloudflare'
    ? SINGLE_REQUEST_MAX_SIZE
    : maxUploadSize();
