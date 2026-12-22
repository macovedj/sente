// OGS numbers amateur ranks from 0 (30 kyu) through 30 (1 dan).
export function ogsRank(player) {
  if (!player) return null;
  const rank = [player.ranking, player.rank].find(Number.isFinite);
  if (player.professional || player.pro || rank >= 1000) {
    const proRank = Math.floor(rank - (rank >= 1000 ? 1036 : 36));
    return proRank >= 1 && proRank <= 9 ? `${proRank}p` : 'Pro';
  }

  const overall = player.ratings?.overall;
  if (rank < -900 || overall?.deviation >= 160) return 'Provisional';
  const ratingRank = Number.isFinite(overall?.rating)
    ? Math.floor(23.15 * Math.log(Math.min(6000, Math.max(100, overall.rating)) / 525))
    : undefined;
  const value = rank ?? ratingRank;
  if (!Number.isFinite(value)) return null;
  return value < 30 ? `${Math.ceil(30 - value)}k` : `${Math.floor(value - 29)}d`;
}
