/**
 * Purpose-specific HKDF subkeys. The implementation lives in `@harly/auth` so
 * the auth package and the web app derive byte-identical keys.
 */
export { deriveSubkey, deriveSubkeyBytes } from "@harly/auth/derive-subkey";
