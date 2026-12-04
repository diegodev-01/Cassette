import type { TapeFormat } from "../../domain/tape";
import type { Track } from "../../types/track";
import { CapacityBar } from "../CapacityBar";
import { FormatSelector } from "../FormatSelector";
import { SideAList } from "../SideAList";
import { TrackSearch, type AddAvailability } from "../TrackSearch";

interface SideAPanelProps {
  format: TapeFormat;
  sideA: readonly Track[];
  sideB: readonly Track[];
  onFormatChange: (format: TapeFormat) => void;
  onAdd: (track: Track) => void;
  onRemove: (trackId: string) => void;
  onReorder: (from: number, to: number) => void;
  getAddAvailability: (track: Track) => AddAvailability;
}

/**
 * The Side A tab. The capacity bar of the side is at the top, where the tracks are added (the
 * Deck has no room for it). The search box follows, with its results in a bounded scroll area, and the
 * tracklist is under it. The panel scrolls as a whole. The two lists stay stacked at every
 * width: the Workbench is never wider than about 45% of the page, too narrow for two columns.
 */
export function SideAPanel({
  format,
  sideA,
  sideB,
  onFormatChange,
  onAdd,
  onRemove,
  onReorder,
  getAddAvailability,
}: SideAPanelProps) {
  return (
    <div className="flex flex-col gap-6">
      <CapacityBar format={format} tracks={sideA} label="Side A" />
      <TrackSearch getAddAvailability={getAddAvailability} onAdd={onAdd} />
      <section aria-labelledby="side-a-heading" className="flex flex-col gap-3">
        <h2 id="side-a-heading" className="font-display text-xl text-accent">
          Side A
        </h2>
        <SideAList tracks={sideA} onRemove={onRemove} onReorder={onReorder} />
      </section>
      <FormatSelector format={format} sideA={sideA} sideB={sideB} onChange={onFormatChange} />
    </div>
  );
}
