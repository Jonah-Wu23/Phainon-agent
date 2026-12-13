export function parseDshVersion(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{1,5})\.(\d{1,5})\.(\d{1,5})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(value.trim());
  if (!match) return null;
  const prerelease = match[4] ? match[4].split('.') : [];
  if (prerelease.some(id => /^\d+$/.test(id) && id.length > 1 && id.startsWith('0'))) return null;
  return {
    major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]),
    prerelease, text: value.trim(),
  };
}

function compareNumericIdentifier(left, right) {
  if (left.length !== right.length) return left.length < right.length ? -1 : 1;
  return left === right ? 0 : left < right ? -1 : 1;
}

// 只覆盖 DSH 使用的语义化版本形式；rc.10 > rc.5，正式版 > 同号预发布。
export function compareDshVersions(left, right) {
  const a = typeof left === 'string' ? parseDshVersion(left) : left;
  const b = typeof right === 'string' ? parseDshVersion(right) : right;
  if (!a || !b) throw new Error('无法比较无效的 DSH 版本');
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  if (!a.prerelease.length && !b.prerelease.length) return 0;
  if (!a.prerelease.length) return 1;
  if (!b.prerelease.length) return -1;
  for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index += 1) {
    const leftId = a.prerelease[index];
    const rightId = b.prerelease[index];
    if (leftId === undefined) return -1;
    if (rightId === undefined) return 1;
    const leftNumeric = /^\d+$/.test(leftId);
    const rightNumeric = /^\d+$/.test(rightId);
    if (leftNumeric && rightNumeric) {
      const result = compareNumericIdentifier(leftId, rightId);
      if (result) return result;
    } else if (leftNumeric !== rightNumeric) {
      return leftNumeric ? -1 : 1;
    } else if (leftId !== rightId) {
      return leftId < rightId ? -1 : 1;
    }
  }
  return 0;
}

function parseDshRange(value) {
  if (typeof value !== 'string') return null;
  const match = /^>=(\S+) <(\S+)$/.exec(value.trim());
  if (!match) return null;
  const lower = parseDshVersion(match[1]);
  const upper = parseDshVersion(match[2]);
  return lower && upper ? { lower, upper } : null;
}

export function dshRangeLabel(range) {
  const bounds = parseDshRange(range);
  if (!bounds) return null;
  const {lower, upper} = bounds;
  return `${lower.major}.${lower.minor}.${upper.minor === lower.minor ? lower.patch : 'x'}（不低于 ${lower.text}）`;
}

export function dshVersionStatus(actual, verified, range) {
  const current = parseDshVersion(actual);
  const baseline = parseDshVersion(verified);
  const bounds = parseDshRange(range);
  if (!current || !baseline || !bounds) return 'invalid';
  if (compareDshVersions(current, bounds.upper) >= 0) return 'out-of-range';
  if (compareDshVersions(current, bounds.lower) < 0) return 'too-old';
  if (compareDshVersions(current, baseline) === 0) return 'verified';
  return 'unverified';
}

export function dshVersionWarning(name, actual, verified, range, rangeLabel = null) {
  if (dshVersionStatus(actual, verified, range) !== 'unverified') return null;
  return {
    code: 'version-unverified', package: name, verified,
    actual: actual.trim(), range, ...(rangeLabel ? { rangeLabel } : {}),
  };
}
