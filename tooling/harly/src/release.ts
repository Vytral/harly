// Generated from release-manifest.json by scripts/sync-release-assets.mjs.
// Do not edit by hand.
export type HarlyRelease = {
  version: string;
  image: string;
  digest: string;
};

export const embeddedRelease: HarlyRelease = {
  version: "0.6.4",
  image: "ghcr.io/vytral/harly",
  digest: "sha256:287cca92c7e88b203cb446bfcfeedc0d84cccbd5ddcb358b1bf40ef5dc9881a1",
};

export const releaseTagImage = (release: HarlyRelease) => `${release.image}:${release.version}`;
export const releaseImage = (release: HarlyRelease) => `${release.image}@${release.digest}`;
