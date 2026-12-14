// semver 由当前桌面 DSH 的 app-boot 提供，版本端点只取自同一份清单。
export function versionWindow(semver, lower, upper, channel) {
  const range = `>=${lower} <=${upper}`;
  function status(version) {
    const parsed = typeof version === 'string' && semver.parse(version);
    if (!parsed || parsed.version !== version) return 'invalid';
    const ids = parsed.prerelease;
    const validChannel = channel === 'rc'
      ? ids.length === 2 && ids[0] === 'rc' && Number.isInteger(ids[1])
      : ids.length === 0;
    if (!validChannel || semver.lt(version, lower) || semver.gt(version, upper)) {
      return 'out-of-range';
    }
    return version === lower || version === upper ? 'verified' : 'unverified';
  }
  return { range, status };
}
