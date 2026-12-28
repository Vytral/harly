
/**
 * Keys for the English messages that the provider importers throw. The
 * importers keep their English text (their tests and logs read it); the
 * actions swap in the recruiter's locale before showing one.
 * Keys live under `server.candidates.importProviders`.
 */
const EXACT_MESSAGE_KEYS = new Map<string, string>([
  ["Greenhouse returned an unsafe pagination URL.", "greenhouse.unsafePagination"],
  ["Greenhouse request failed.", "greenhouse.requestFailed"],
  ["Enter the Greenhouse Harvest v3 client ID and secret.", "greenhouse.invalidKey"],
  ["The Greenhouse user ID is a number.", "greenhouse.invalidUserId"],
  ["Greenhouse rejected the client ID, secret or user ID.", "greenhouse.unauthorized"],
  [
    "Greenhouse refused to list candidates. The authorizing user must be a Site Admin and the credential needs the harvest:candidates:list permission.",
    "greenhouse.forbidden",
  ],
  ["Greenhouse returned an invalid response.", "greenhouse.invalidResponse"],
  ["Lever rejected the API key or it lacks opportunities read access.", "lever.unauthorized"],
  ["Lever request failed.", "lever.requestFailed"],
  ["Enter a valid Lever API key.", "lever.invalidKey"],
  ["Lever returned an invalid opportunities response.", "lever.invalidResponse"],
  ["Lever returned a page without its next offset.", "lever.missingCursor"],
  ["Ashby rejected the API key or its candidatesRead permission is missing.", "ashby.unauthorized"],
  ["Ashby request failed.", "ashby.requestFailed"],
  ["Enter a valid Ashby API key.", "ashby.invalidKey"],
  ["Ashby returned an invalid candidate response.", "ashby.invalidResponse"],
  ["Ashby returned a page without its next cursor.", "ashby.missingCursor"],
  ["Enter the Workable subdomain from your account URL.", "workable.invalidSubdomain"],
  ["Workable rejected the token or its r_candidates scope is missing.", "workable.unauthorized"],
  ["Workable request failed.", "workable.requestFailed"],
  ["Workable returned an unsafe pagination URL.", "workable.unsafePagination"],
  ["Enter a valid Workable API token.", "workable.invalidToken"],
  ["Workable returned an invalid candidate response.", "workable.invalidResponse"],
  ["JOIN rejected the API token or it lacks application read access.", "join.unauthorized"],
  ["JOIN request failed.", "join.requestFailed"],
  ["Enter a valid JOIN API token.", "join.invalidToken"],
  ["JOIN returned an invalid candidate response.", "join.invalidResponse"],
]);

type Translate = (key: string, values?: Record<string, string | number>) => string;

/** Returns the text for an importer error in the translator's language, or the message unchanged. */
export function translateProviderMessage(message: string, t: Translate): string {
  const key = EXACT_MESSAGE_KEYS.get(message);
  if (key) return t(`importProviders.${key}`);
  const hostile = /^(Lever|Ashby|Workable|JOIN|Greenhouse) (keeps returning the same pages|sent a response that is too large)\.$/.exec(message);
  if (hostile) {
    const key = hostile[2]?.startsWith("keeps") ? "repeatedPages" : "tooLarge";
    return t(`importProviders.${key}`, { provider: hostile[1] ?? "" });
  }
  const ashbyRejected = /^Ashby rejected the request: (.+)\.$/.exec(message);
  if (ashbyRejected) {
    return t("importProviders.ashby.rejected", { reason: ashbyRejected[1] ?? "" });
  }
  const httpFailure = /^(Lever|Ashby|Workable|JOIN|Greenhouse) request failed \(HTTP (\d+)\)\.$/.exec(message);
  if (httpFailure) {
    const provider = (httpFailure[1] ?? "").toLowerCase();
    return t(`importProviders.${provider}.httpFailed`, { status: httpFailure[2] ?? "" });
  }
  return message;
}
