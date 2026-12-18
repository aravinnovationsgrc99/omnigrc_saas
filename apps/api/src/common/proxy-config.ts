export function parseTrustProxyHops(raw: string | undefined): number | false {
  if (!raw || !raw.trim()) return false;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'false' || trimmed === '0' || trimmed === 'off' || trimmed === 'no') {
    return false;
  }
  const hops = Number.parseInt(trimmed, 10);
  return Number.isFinite(hops) && hops > 0 ? hops : false;
}
