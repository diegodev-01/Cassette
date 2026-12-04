import { useMemo, useReducer } from "react";
import { CapacityBar } from "./components/CapacityBar";
import { DedicationField } from "./components/DedicationField";
import { FormatSelector } from "./components/FormatSelector";
import { JCardPreview } from "./components/JCardPreview";
import { LabelEditor } from "./components/LabelEditor";
import { Player } from "./components/Player";
import { SharedTapeCard } from "./components/SharedTapeCard";
import { SharePanel } from "./components/SharePanel";
import { ShareSizeMeter } from "./components/ShareSizeMeter";
import { ShellSelector } from "./components/ShellSelector";
import { SideAList } from "./components/SideAList";
import { SideBPanel } from "./components/SideBPanel";
import { TapePreview } from "./components/TapePreview";
import { TapeLibrary } from "./components/TapeLibrary";
import { TrackSearch, type AddAvailability } from "./components/TrackSearch";
import { DEFAULT_TAPE_DESIGN } from "./domain/design";
import { canAddTrack, remainingSeconds } from "./domain/tape";
import type { PlayerDeps } from "./player/types";
import { usePlayer } from "./player/usePlayer";
import { useTapeLibrary } from "./hooks/useTapeLibrary";
import { addRejectionMessage } from "./lib/tapeMessages";
import type { ShareableTape } from "./share/payload";
import { useContactForm } from "./share/useContactForm";
import { useSharedLink } from "./share/useSharedLink";
import { designReducer } from "./state/designReducer";
import { initialTapeState, isSideBStale, tapeReducer } from "./state/tapeReducer";
import { readStoredSideBLanguages, writeStoredSideBLanguages } from "./storage/languagePreference";
import type { LanguageCode } from "./types/sideB";
import type { Track } from "./types/track";

interface AppProps {
  /** Browser objects for the player. Tests pass fakes. */
  playerDeps?: PlayerDeps;
}

export default function App({ playerDeps }: AppProps = {}) {
  // A new tape starts with the language selection used last (any language the first time).
  const [state, dispatch] = useReducer(tapeReducer, initialTapeState, (initial) => ({
    ...initial,
    sideBLanguages: readStoredSideBLanguages(),
  }));
  const [design, designDispatch] = useReducer(designReducer, DEFAULT_TAPE_DESIGN);

  const library = useTapeLibrary({
    tape: state,
    design,
    dispatch,
    designDispatch,
  });

  // A stable list, so the player is not given a new Side B on every render.
  const sideBTracks = useMemo(() => state.sideB.map((entry) => entry.track), [state.sideB]);

  // One engine for the player and the Side B list, so a row can play, and a new Side B can reset it.
  const player = usePlayer(state.sideA, sideBTracks, playerDeps);

  const { link, dismiss } = useSharedLink();

  // The contact lives here so the size meter next to the tape counts it too.
  const contactForm = useContactForm();
  const shareContact =
    contactForm.contact.ok ? (contactForm.contact.contact ?? undefined) : undefined;

  // What the Share panel encodes. A tape with no Side A track cannot be shared.
  const shareTape: ShareableTape | null = useMemo(
    () =>
      state.sideA.length === 0
        ? null
        : {
            format: state.format,
            side_a: state.sideA.map((track) => ({ track_id: track.track_id })),
            side_b: state.sideB.map((entry) => ({
              track_id: entry.track.track_id,
              explainability_note: entry.explainability_note,
              origin: entry.origin,
            })),
            design,
          },
    [state.format, state.sideA, state.sideB, design],
  );

  const changeSideBLanguages = (languages: LanguageCode[]) => {
    dispatch({ type: "setSideBLanguages", languages });
    writeStoredSideBLanguages(languages);
  };

  const openShared = async (): Promise<boolean> => {
    if (link?.kind !== "valid") return false;
    if (library.dirty && !window.confirm("Open this shared tape? Your unsaved changes will be lost.")) {
      return false;
    }
    return library.openShared(link.payload);
  };

  const getAddAvailability = (track: Track): AddAvailability => {
    const check = canAddTrack(
      state.format,
      state.sideA,
      track,
      state.sideB.map((entry) => entry.track),
    );
    if (check.ok) return { canAdd: true };
    return {
      canAdd: false,
      message: addRejectionMessage(check.reason, remainingSeconds(state.format, state.sideA)),
    };
  };

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-6 bg-stone-900 p-6 text-stone-100">
      <h1 className="font-mono text-4xl font-bold tracking-tight text-amber-400">
        Mixtape Resurrection
      </h1>

      {link && (
        <SharedTapeCard key={link.id} link={link} onOpen={openShared} onDismiss={dismiss} />
      )}

      <section aria-labelledby="side-a-heading" className="flex flex-col gap-3">
        <h2 id="side-a-heading" className="font-mono text-lg font-bold text-amber-400">
          Side A
        </h2>
        <FormatSelector
          format={state.format}
          sideA={state.sideA}
          sideB={state.sideB.map((entry) => entry.track)}
          onChange={(format) => dispatch({ type: "setFormat", format })}
        />
        <CapacityBar format={state.format} tracks={state.sideA} />
        <ShareSizeMeter tape={shareTape} contact={shareContact} />
        <SideAList
          tracks={state.sideA}
          onRemove={(trackId) => dispatch({ type: "removeTrack", trackId })}
          onReorder={(from, to) => dispatch({ type: "reorderTrack", from, to })}
        />
      </section>

      <Player player={player} design={design} />

      <TrackSearch
        getAddAvailability={getAddAvailability}
        onAdd={(track) => dispatch({ type: "addTrack", track })}
      />

      <SideBPanel
        format={state.format}
        sideA={state.sideA}
        sideB={state.sideB}
        sideBStale={isSideBStale(state)}
        player={player}
        languages={state.sideBLanguages}
        onLanguagesChange={changeSideBLanguages}
        onGenerated={(entries) => dispatch({ type: "setSideB", entries })}
        onReplaced={(index, trackId, entry) =>
          dispatch({ type: "replaceSideBEntry", index, trackId, entry })
        }
        onClear={() => dispatch({ type: "clearSideB" })}
      />

      <section aria-labelledby="case-heading" className="flex flex-col gap-3">
        <h2 id="case-heading" className="font-mono text-lg font-bold text-amber-400">
          Case
        </h2>
        <ShellSelector
          shell={design.shell}
          onChange={(shell) => designDispatch({ type: "setShell", shell })}
        />
        <TapePreview design={design} />
        <LabelEditor
          label="center_sticker"
          heading="Center sticker"
          textLabel="Sticker text"
          text={design.center_sticker.text}
          typography={design.center_sticker.typography}
          ink={design.center_sticker.ink}
          onTextChange={(text) => designDispatch({ type: "setLabelText", label: "center_sticker", text })}
          onTypographyChange={(typography) =>
            designDispatch({ type: "setLabelTypography", label: "center_sticker", typography })
          }
          onInkChange={(ink) => designDispatch({ type: "setLabelInk", label: "center_sticker", ink })}
        />
        <LabelEditor
          label="j_card"
          heading="J-Card"
          textLabel="J-Card title"
          text={design.j_card.title}
          typography={design.j_card.typography}
          ink={design.j_card.ink}
          onTextChange={(text) => designDispatch({ type: "setLabelText", label: "j_card", text })}
          onTypographyChange={(typography) =>
            designDispatch({ type: "setLabelTypography", label: "j_card", typography })
          }
          onInkChange={(ink) => designDispatch({ type: "setLabelInk", label: "j_card", ink })}
        />
        <JCardPreview design={design} />
        <DedicationField
          dedication={design.dedication}
          onChange={(text) => designDispatch({ type: "setDedication", text })}
        />
      </section>

      <SharePanel tape={shareTape} contactForm={contactForm} />

      <TapeLibrary
        library={library}
        currentTapeId={state.tapeId}
        canSave={state.sideA.length > 0}
      />
    </main>
  );
}
