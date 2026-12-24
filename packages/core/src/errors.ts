export type ErrorCode =
  | "ALLERGEN_BLOCKED"
  | "DIET_BLOCKED"
  | "RESTAURANT_CLOSED"
  | "BUDGET_EXCEEDED"
  | "CONFIRMATION_INVALID"
  | "CONFIRMATION_EXPIRED"
  | "CART_CHANGED"
  | "CART_EMPTY"
  | "RESTAURANT_CONFLICT"
  | "RECONFIRMATION_REQUIRED"
  | "INVALID_STATE_TRANSITION"
  | "NOT_FOUND"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "CONFLICT"
  | "VALIDATION_ERROR";

export class DomainError extends Error {
  public readonly code: ErrorCode;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: ErrorCode,
    message: string,
    statusCode = 400,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}
