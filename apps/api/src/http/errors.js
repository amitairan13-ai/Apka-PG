// Errors that are safe to show to the user. Anything else becomes a plain
// "Something went wrong" so internal details never leak.
export class AppError extends Error {
  /**
   * @param {number} status HTTP status
   * @param {string} code short machine code, e.g. 'NOT_FOUND'
   * @param {string} message plain-language message for the user
   * @param {object} [details] extra safe data (e.g. field errors)
   */
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.expose = true;
  }
}

export const notFound = (what = 'Item') => new AppError(404, 'NOT_FOUND', `${what} not found`);
export const badRequest = (message, details) => new AppError(400, 'BAD_REQUEST', message, details);
export const conflict = (message, details) => new AppError(409, 'CONFLICT', message, details);
