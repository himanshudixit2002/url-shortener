// Domain errors carry their HTTP status so the service layer stays HTTP-agnostic.
export abstract class AppError extends Error {
  abstract readonly status: number;
  abstract readonly code: string;

  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class ValidationError extends AppError {
  readonly status = 400;
  readonly code = 'VALIDATION_ERROR';
}

/** Syntactically valid URL rejected by security policy (SSRF). */
export class UnsafeUrlError extends AppError {
  readonly status = 422;
  readonly code = 'UNSAFE_URL';
}

export class AliasConflictError extends AppError {
  readonly status = 409;
  readonly code = 'ALIAS_CONFLICT';
}

export class NotFoundError extends AppError {
  readonly status = 404;
  readonly code = 'NOT_FOUND';
}
