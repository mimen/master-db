import { ConvexProviderWithAuth } from "convex/react";
import { useCallback, type PropsWithChildren } from "react";
import { BASE_URL } from "./config";
import { fetchAccessToken } from "./convex-token";
import { convexClient } from "./identity";
import { deviceOwnSession } from "./own-session";
import { requireConvexUrl } from "./public-env";

export { useConvexAuth } from "convex/react";

const ownSession = deviceOwnSession(BASE_URL, requireConvexUrl(process.env.EXPO_PUBLIC_CONVEX_URL));

function useTailnetAuth() {
  const token = useCallback(
    (options: { forceRefreshToken: boolean }) => fetchAccessToken(BASE_URL, options, fetch, undefined, undefined, ownSession),
    [],
  );
  return { isLoading: false, isAuthenticated: true, fetchAccessToken: token };
}

export function ClientAuthProvider({ children }: PropsWithChildren) {
  return (
    <ConvexProviderWithAuth client={convexClient} useAuth={useTailnetAuth}>
      {children}
    </ConvexProviderWithAuth>
  );
}
