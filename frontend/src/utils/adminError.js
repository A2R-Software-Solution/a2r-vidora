// What to tell the admin when a request fails.
export function errorText(error) {
  if (error?.response?.status === 403) return "This account is not an admin.";
  if (error?.response?.status === 401) return "Sign in to continue.";
  const detail = error?.response?.data?.detail;
  return typeof detail === "string" ? detail : "The request failed. Try again.";
}
