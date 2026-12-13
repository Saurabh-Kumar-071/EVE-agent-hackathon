import type { UserRole } from "@/db/models";

export interface AuthContext {
  userId: string;
  companyId: string;
  role: UserRole;
  name: string;
  email: string;
  linkedTransporterId?: string | null;
  linkedDealerId?: string | null;
}

export class AuthenticationError extends Error {
  readonly statusCode = 401;
  constructor(message = "Authentication required.") {
    super(message);
    this.name = "AuthenticationError";
  }
}

export class AuthorizationError extends Error {
  readonly statusCode = 403;
  constructor(message = "You are not authorized to perform this action.") {
    super(message);
    this.name = "AuthorizationError";
  }
}
