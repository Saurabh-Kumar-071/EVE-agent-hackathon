import { defaultEveAuth, eveChannel } from "eve/channels/eve";
import {
  ForbiddenError,
  HttpError,
  localDev,
  UnauthenticatedError,
  type AuthFn,
} from "eve/channels/auth";
import {
  authenticateRequestHeaders,
  extractTokenFromHeaders,
} from "@/auth/session";
import { AuthorizationError } from "@/auth/types";
import { validateAiPrompt } from "@/ai/openrouter-client";

const appSessionAuth: AuthFn<Request> = async (request) => {
  const hasPresentedToken = Boolean(extractTokenFromHeaders(request.headers));
  try {
    const auth = await authenticateRequestHeaders(request.headers);
    return {
      authenticator: "app",
      principalId: auth.userId,
      principalType: "user",
      attributes: {
        companyId: auth.companyId,
        role: auth.role,
        name: auth.name,
        email: auth.email,
      },
    };
  } catch (err) {
    // Reject invalid/expired/disabled/revoked credentials immediately instead of
    // falling through to localDev().
    if (hasPresentedToken) {
      if (err instanceof AuthorizationError) {
        throw new ForbiddenError({ message: err.message });
      }
      throw new UnauthenticatedError({
        message:
          err instanceof Error ? err.message : "Invalid or expired session.",
      });
    }
    return null;
  }
};

export default eveChannel({
  auth: [appSessionAuth, localDev()],
  onMessage(ctx, message) {
    const caller = defaultEveAuth(ctx);
    if (!caller) {
      throw new UnauthenticatedError({
        message: "Sign in required before sending messages.",
      });
    }

    const checked = validateAiPrompt(message);
    if (!checked.ok) {
      throw new HttpError(400, {
        code: checked.code,
        message: checked.error,
      });
    }

    // Replace any client-supplied clientContext with server-verified identity facts
    // so browsers cannot inject privileged role overrides into the prompt.
    const verifiedRole =
      typeof caller.attributes?.role === "string"
        ? caller.attributes.role
        : caller.principalType === "local-dev"
          ? "LOCAL_DEV"
          : "AUTHENTICATED_USER";
    const verifiedCompany =
      typeof caller.attributes?.companyId === "string"
        ? caller.attributes.companyId
        : "DEFAULT";

    return {
      auth: caller,
      clientContext: [
        `Server-verified session identity: role=${verifiedRole}, companyId=${verifiedCompany}`,
      ],
    };
  },
});
