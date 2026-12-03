import type { AddTrackRejection, TapeFormat } from "../domain/tape";
import { sideCapacitySeconds, usedSeconds } from "../domain/tape";
import type { Track } from "../types/track";
import { formatClock } from "./format";

export function addRejectionMessage(reason: AddTrackRejection, remainingSec: number): string {
  switch (reason) {
    case "duplicate":
      return "Already on this tape";
    case "over_capacity":
      return `Doesn't fit: only ${formatClock(remainingSec)} left`;
  }
}

/** Names each side that would not fit the format, for example "Side A is 30:01, over the 30:00 limit". */
export function formatBlockedMessage(
  format: TapeFormat,
  sideA: readonly Track[],
  sideB: readonly Track[] = [],
): string {
  const limit = formatClock(sideCapacitySeconds(format));
  const over = (name: string, tracks: readonly Track[]) =>
    usedSeconds(tracks) > sideCapacitySeconds(format)
      ? [`${name} is ${formatClock(usedSeconds(tracks))}, over the ${limit} limit`]
      : [];
  return [...over("Side A", sideA), ...over("Side B", sideB)].join(". ");
}
