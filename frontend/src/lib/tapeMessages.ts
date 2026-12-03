import type { AddTrackRejection, TapeFormat } from "../domain/tape";
import { sideCapacitySeconds, usedSeconds } from "../domain/tape";
import type { Track } from "../types/track";
import { formatClock, formatDuration } from "./format";

export function addRejectionMessage(reason: AddTrackRejection, remainingSec: number): string {
  switch (reason) {
    case "duplicate":
      return "Already on Side A";
    case "over_capacity":
      return `Doesn't fit: only ${formatDuration(remainingSec)} left`;
  }
}

export function formatBlockedMessage(format: TapeFormat, sideA: readonly Track[]): string {
  return `Side A is ${formatClock(usedSeconds(sideA))}, over the ${formatClock(sideCapacitySeconds(format))} limit`;
}
