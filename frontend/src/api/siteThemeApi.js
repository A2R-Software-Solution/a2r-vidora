import { config } from "../config";

// Plain fetch, not apiClient: it is the same for everyone, so it carries no
// sign-in token and a failure needs no message.
export async function getSiteTheme(signal) {
  const response = await fetch(`${config.apiBaseUrl.replace(/\/+$/, "")}/site-theme`, { signal });
  if (!response.ok) throw new Error(`site theme: ${response.status}`);
  return (await response.json())?.theme ?? null;
}
