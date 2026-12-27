/** An error whose message is meant to be read by the person using the app. */
export class FilesError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'FilesError';
    this.code = code;
  }
}

const ERRNO = {
  ENOENT: ['NOT_FOUND', 'It was not found.'],
  EACCES: ['NO_PERMISSION', 'The user PiFi runs as has no permission for this.'],
  EPERM: ['NO_PERMISSION', 'The user PiFi runs as has no permission for this.'],
  EROFS: ['READ_ONLY', 'That disk is read-only for PiFi.'],
  ENOSPC: ['NO_SPACE', 'The disk is full.'],
  EDQUOT: ['NO_SPACE', 'The disk quota is used up.'],
  EEXIST: ['EXISTS', 'Something with that name already exists.'],
  ENOTDIR: ['BAD_REQUEST', 'That is not a folder.'],
  EISDIR: ['BAD_REQUEST', 'That is a folder.'],
  ENAMETOOLONG: ['BAD_REQUEST', 'That name is too long.'],
  EBUSY: ['BUSY', 'It is in use right now.'],
  EIO: ['DISK_ERROR', 'The disk reported a read or write error.'],
};

/** Turn anything thrown into { code, message } without leaking real disk paths. */
export function explain(err) {
  if (err instanceof FilesError) return { code: err.code, message: err.message };
  const known = ERRNO[err?.code];
  if (known) return { code: known[0], message: known[1] };
  const gone = /^stream aborted: (.*)$/.exec(err?.message ?? '');
  if (gone) return gone[1] === 'Cancelled.' ? { code: 'CANCELLED', message: 'Cancelled.' } : { code: 'DISCONNECTED', message: 'The phone disconnected before it was finished.' };
  return { code: 'FAILED', message: String(err?.message ?? err).slice(0, 200) };
}
