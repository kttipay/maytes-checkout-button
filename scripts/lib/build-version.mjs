/**
 * The version a build stamps into `SDK_VERSION`. A release build uses the package version. A dev-channel build adds
 * `-dev.<commit>` so its reports can be told apart from the released code with the same package version.
 */
export function buildVersion(version, channel, commit) {
  if (channel !== 'dev') return version;
  const short = String(commit ?? '').trim().toLowerCase().slice(0, 7);
  if (!/^[0-9a-f]{7}$/.test(short)) throw new Error('A dev build needs the commit it was built from');
  return `${version}-dev.${short}`;
}

/** True for a version stamped by a dev-channel build. */
export function isDevVersion(version) {
  return /^\d+\.\d+\.\d+-dev\.[0-9a-f]{7}$/.test(version);
}
