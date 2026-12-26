// Generated from release-manifest.json by scripts/sync-release-assets.mjs.
// Do not edit by hand.
export type HarlyRelease = {
  version: string;
  image: string;
  digest: string;
};

export const embeddedRelease: HarlyRelease = {
  version: "0.6.3",
  image: "ghcr.io/vytral/harly",
  digest: "sha256:d1cb7477fa9cd1fb71b4e5d2c8ed802d5161fac949260438aebc2870f1d6be7f",
};

export const releaseTagImage = (release: HarlyRelease) => `${release.image}:${release.version}`;
export const releaseImage = (release: HarlyRelease) => `${release.image}@${release.digest}`;
