import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { isPlayable } from "../domain/trackMeta";
import { formatDuration } from "../lib/format";
import type { Track } from "../types/track";
import { MoodDataBadge } from "./MoodDataBadge";
import { CloseIcon } from "./icons";
import { AlbumArt } from "./TrackSearch";

interface SideAListProps {
  tracks: readonly Track[];
  onRemove: (trackId: string) => void;
  /** Called with the current index of the dragged track and its new index. */
  onReorder: (from: number, to: number) => void;
}

export function SideAList({ tracks, onRemove, onReorder }: SideAListProps) {
  const sensors = useSensors(
    // A small distance keeps plain clicks on the handle from starting a drag.
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  if (tracks.length === 0) {
    return (
      <p className="font-mono text-sm text-stone-400">
        Side A is empty. Search for songs to add.
      </p>
    );
  }

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = tracks.findIndex((track) => track.track_id === active.id);
    const to = tracks.findIndex((track) => track.track_id === over.id);
    if (from === -1 || to === -1) return;
    onReorder(from, to);
  };

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
      <SortableContext
        items={tracks.map((track) => track.track_id)}
        strategy={verticalListSortingStrategy}
      >
        <ol aria-label="Side A tracklist" className="flex flex-col gap-2">
          {tracks.map((track, index) => (
            <SortableTrackRow key={track.track_id} track={track} index={index} onRemove={onRemove} />
          ))}
        </ol>
      </SortableContext>
    </DndContext>
  );
}

interface SortableTrackRowProps {
  track: Track;
  index: number;
  onRemove: (trackId: string) => void;
}

function SortableTrackRow({ track, index, onRemove }: SortableTrackRowProps) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: track.track_id });

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`flex items-center gap-3 rounded border bg-stone-800 p-2 ${
        isDragging ? "relative z-10 border-amber-400 shadow-lg" : "border-stone-700"
      }`}
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        aria-label={`Reorder ${track.title}`}
        className="shrink-0 cursor-grab touch-none rounded px-1 font-mono text-stone-400 hover:text-amber-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200 active:cursor-grabbing"
      >
        ⠿
      </button>
      <span className="w-6 text-right font-mono text-sm text-stone-400">{index + 1}</span>
      <AlbumArt track={track} />
      <div className="min-w-0 flex-1 font-mono">
        <p className="truncate font-bold text-stone-100">{track.title}</p>
        <p className="truncate text-sm text-stone-400">{track.artist}</p>
        <p className="text-xs text-stone-400">
          <span>{formatDuration(track.duration_sec)}</span>
          {" · "}
          <span className="rounded bg-stone-700 px-1 py-0.5 text-amber-300">
            {track.source_badge}
          </span>
          <MoodDataBadge track={track} />
          {!isPlayable(track) && (
            <>
              {" · "}
              <span className="text-red-300">Unavailable</span>
            </>
          )}
        </p>
      </div>
      <button
        type="button"
        onClick={() => onRemove(track.track_id)}
        className="shrink-0 rounded border border-stone-600 px-3 py-1 font-mono text-sm text-stone-300 hover:border-red-400 hover:text-red-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200"
      >
        <span className="max-sm:sr-only">Remove</span>
        <span className="sm:hidden"><CloseIcon /></span>
        <span className="sr-only"> {track.title}</span>
      </button>
    </li>
  );
}
