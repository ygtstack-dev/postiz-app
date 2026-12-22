import XHRUpload from '@uppy/xhr-upload';
import AwsS3Multipart from '@uppy/aws-s3';
import sha256 from 'sha256';
import { BasePlugin } from '@uppy/core';
import { UPLOAD_PART_SIZE } from '@gitroom/helpers/utils/max.upload.size';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Keeps a file in the "processing" state after it reached the bucket until the
// media normalization workflow marks the record ready.
// Files whose record is already ready (no normalizer, gif, ...) pass through.
// The bytes are already stored, so giving up never fails the upload: the
// original file is used instead.
export class WaitForMediaProcessing extends BasePlugin<any, any, any> {
  constructor(
    uppy: any,
    opts: {
      fetch: any;
      processingMessage: string;
      fallbackMessage: string;
      interval?: number;
      maxWait?: number;
    }
  ) {
    super(uppy, opts);
    this.id = 'WaitForMediaProcessing';
    this.type = 'modifier';
  }

  install() {
    this.uppy.addPostProcessor(this.process);
  }

  uninstall() {
    this.uppy.removePostProcessor(this.process);
  }

  process = async (fileIDs: string[]) => {
    await Promise.all(fileIDs.map((id) => this.waitForFile(id)));
  };

  waitForFile = async (id: string) => {
    const file: any = this.uppy.getFile(id);
    const saved = file?.response?.body?.saved;
    if (saved?.status !== 'processing') {
      return;
    }

    this.uppy.emit('postprocess-progress', file, {
      mode: 'indeterminate',
      message: this.opts.processingMessage,
    });

    const interval = this.opts.interval || 2000;
    const deadline = Date.now() + (this.opts.maxWait || 20 * 60 * 1000);
    let failures = 0;
    let media: any = saved;
    // the file disappears when the user cancels, so stop polling with it
    while (this.uppy.getFile(id) && Date.now() < deadline && failures < 5) {
      await sleep(interval);

      try {
        const response = await (
          await this.opts.fetch(`/media/${saved.id}/status`)
        ).json();
        // a 4xx body has no status; treat it like a failed poll
        if (!response?.status) {
          throw new Error(response?.message || 'Media not found');
        }
        media = response;
        failures = 0;
      } catch (err) {
        failures++;
        continue;
      }

      if (media.status !== 'processing') {
        break;
      }
    }

    const current: any = this.uppy.getFile(id);
    if (!current) {
      return;
    }

    if (media.status !== 'ready') {
      // a file that only existed to be converted has nothing to fall back to
      const usable = /\.(png|jpe?g|gif|webp|mp4)$/i.test(media.name || '');
      if (!usable) {
        this.uppy.info(media.processingError || this.opts.fallbackMessage, 'error', 5000);
        this.uppy.setFileState(id, { error: media.processingError || 'failed' } as any);
        this.uppy.emit('postprocess-complete', this.uppy.getFile(id));
        return;
      }
      this.uppy.info(this.opts.fallbackMessage, 'warning', 5000);
    }

    this.uppy.setFileState(id, {
      response: {
        ...current.response,
        body: { ...current.response.body, saved: media },
      },
    } as any);
    this.uppy.emit('postprocess-complete', this.uppy.getFile(id));
  };
}
// the browser only hashes on a secure page, the library is slower
const sha256Hex = async (data: Blob) => {
  const bytes = await data.arrayBuffer();
  if (!globalThis.crypto?.subtle) {
    return sha256(Buffer.from(bytes)) as string;
  }
  return Buffer.from(
    await globalThis.crypto.subtle.digest('SHA-256', bytes)
  ).toString('hex');
};

const fetchUploadApiEndpoint = async (
  fetch: any,
  endpoint: string,
  data: any
) => {
  const res = await fetch(`/media/${endpoint}`, {
    method: 'POST',
    body: JSON.stringify(data),
    headers: {
      accept: 'application/json',
      'Content-Type': 'application/json',
    },
  });
  // customFetch does not throw on HTTP errors, and Uppy treats whatever this
  // returns as a successful step
  if (!res.ok) {
    throw new Error(await res.text().catch(() => ''));
  }
  return res.json();
};

// A larger file goes in parts: a proxy in front of the app can refuse a big
// request, Cloudflare does at 100 MB
const SINGLE_REQUEST_UP_TO = 64 * 1024 * 1024;

const goesInParts = (file: any) => (file?.size || 0) > SINGLE_REQUEST_UP_TO;

// Uppy hands every file to every uploader, this leaves one only its own files
const uploaderFor = <
  T extends new (...args: any[]) => BasePlugin<any, any, any>
>(
  plugin: T,
  isOwn: (file: any) => boolean
): T =>
  class extends plugin {
    install() {
      const uppy: any = this.uppy;
      const addUploader = uppy.addUploader;
      uppy.addUploader = (upload: (fileIDs: string[]) => Promise<any>) =>
        addUploader.call(uppy, (fileIDs: string[]) =>
          upload(fileIDs.filter((id) => isOwn(uppy.getFile(id))))
        );
      super.install();
      uppy.addUploader = addUploader;
    }
  };

const uploadError = (message: string, status: number) =>
  Object.assign(new Error(message), { source: { status } });

// Over a minute in all, a restart of the server doesn't lose the upload
const RETRY_DELAYS = [0, 1000, 3000, 5000, 10000, 20000, 30000];

const chunkedUploadOptions = (fetch: any) => {
  // Uppy sends a part again when the error has a status, 0 is a lost connection
  const call = async (path: string, init: RequestInit) => {
    const res = await fetch(`/media/chunked${path}`, init).catch((err: any) => {
      if (err?.name === 'AbortError') {
        throw err;
      }
      throw uploadError(err?.message || 'The connection was lost', 0);
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw uploadError(
        body.message || `Upload failed (${res.status})`,
        res.status
      );
    }
    return res;
  };

  return {
    shouldUseMultipart: true as const,
    getChunkSize: () => UPLOAD_PART_SIZE,
    limit: 3,
    retryDelays: RETRY_DELAYS,
    createMultipartUpload: async (file: any) => {
      const { id } = await (
        await call('', {
          method: 'POST',
          body: JSON.stringify({
            size: file.size,
            name: String(file.name || '').slice(0, 255),
          }),
        })
      ).json();
      return { uploadId: id, key: id };
    },
    listParts: async (file: any, { uploadId }: any) => {
      const { received } = await (
        await call(`/${uploadId}`, { method: 'GET' })
      ).json();
      return received.map((part: number) => ({
        PartNumber: part,
        ETag: String(part),
      }));
    },
    signPart: async (file: any, { uploadId, partNumber, body }: any) => ({
      url: `/${uploadId}/${partNumber}?sha256=${await sha256Hex(body)}`,
      method: 'PUT' as const,
    }),
    uploadPartBytes: async ({
      signature,
      body,
      size = body.size,
      onProgress,
      onComplete,
      signal,
    }: any) => {
      const { sha256 } = await (
        await call(signature.url, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body,
          signal,
        })
      ).json();
      onProgress?.({ loaded: size, lengthComputable: true });
      onComplete?.(sha256);
      return { ETag: sha256 };
    },
    abortMultipartUpload: async (file: any, { uploadId }: any) => {
      await call(`/${uploadId}`, { method: 'DELETE' });
    },
    // 202 is answered while the server still verifies a large file. A lost
    // answer is asked for again, the server saves the file only once.
    completeMultipartUpload: async (file: any, { uploadId, signal }: any) => {
      let failures = 0;
      // eslint-disable-next-line no-constant-condition
      while (true) {
        try {
          const res = await call(`/${uploadId}/complete`, {
            method: 'POST',
            body: '{}',
            signal,
          });
          if (res.status !== 202) {
            const { sha256, size, ...media } = await res.json();
            return media;
          }
          failures = 0;
        } catch (err: any) {
          // the answer can also break off after its status arrived
          const status = err?.source?.status ?? 0;
          const lost = status === 0 || status >= 500;
          if (
            signal?.aborted ||
            err?.name === 'AbortError' ||
            !lost ||
            failures >= RETRY_DELAYS.length
          ) {
            throw err;
          }
          await sleep(RETRY_DELAYS[failures++]);
        }
      }
    },
  };
};

// Takes the large files of the local storage next to its plugin below
export const getUppyChunkedUploadPlugin = (fetch: any) => ({
  plugin: uploaderFor(AwsS3Multipart, goesInParts),
  options: chunkedUploadOptions(fetch),
});

// Define the factory to return appropriate Uppy configuration
export const getUppyUploadPlugin = (
  provider: string,
  fetch: any,
  backendUrl: string
) => {
  switch (provider) {
    case 'cloudflare':
      return {
        plugin: AwsS3Multipart,
        options: {
          shouldUseMultipart: (file: any) => true,
          endpoint: '',
          createMultipartUpload: async (file: any) => {
            let fileHash = '';
            const contentType = file.type;

            // Skip hash calculation for files larger than 100MB to avoid "Invalid array length" error
            if (file.size <= 100 * 1024 * 1024) {
              try {
                const arrayBuffer = await new Response(file.data).arrayBuffer();
                fileHash = sha256(Buffer.from(arrayBuffer));
              } catch (error) {
                console.warn(
                  'Failed to calculate file hash, proceeding without hash:',
                  error
                );
                fileHash = '';
              }
            }

            return fetchUploadApiEndpoint(fetch, 'create-multipart-upload', {
              file,
              fileHash,
              contentType,
            });
          },
          listParts: (file: any, props: any) =>
            fetchUploadApiEndpoint(fetch, 'list-parts', {
              file,
              ...props,
            }),
          signPart: (file: any, props: any) =>
            fetchUploadApiEndpoint(fetch, 'sign-part', {
              file,
              ...props,
            }),
          abortMultipartUpload: (file: any, props: any) =>
            fetchUploadApiEndpoint(fetch, 'abort-multipart-upload', {
              file,
              ...props,
            }),
          completeMultipartUpload: (file: any, props: any) =>
            fetchUploadApiEndpoint(fetch, 'complete-multipart-upload', {
              file,
              ...props,
            }),
        },
      };
    case 'local':
      return {
        plugin: uploaderFor(XHRUpload, (file) => !goesInParts(file)),
        options: {
          endpoint: `${backendUrl}/media/upload-server`,
          withCredentials: true,
        },
      };

    // Add more cases for other cloud providers
    default:
      throw new Error(`Unsupported storage provider: ${provider}`);
  }
};
