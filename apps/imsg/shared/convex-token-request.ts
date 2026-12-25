/**
 * Every caller of the Mini's `GET /api/convex-token` names itself in this header. Following a redirect can't add a header,
 * so a program on the Mini that is tricked into fetching the route gets no session. Any value will do; it is not a secret.
 */
export const CONVEX_TOKEN_CALLER_HEADER = "X-Comma-Client";

export const CONVEX_TOKEN_HEADERS = { [CONVEX_TOKEN_CALLER_HEADER]: "comma" };
