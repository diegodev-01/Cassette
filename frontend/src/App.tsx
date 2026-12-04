import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { reportTapeShared, reportTrackPlayed, type ShareMethod } from "./api/telemetry";
import { AppHeader } from "./components/layout/AppHeader";
import { ShareBar } from "./components/layout/ShareBar";
import { BottomBar, PANEL_LABELS, type PanelId } from "./components/layout/BottomBar";
import { ShareModal } from "./components/layout/ShareModal";
import { SideAPanel } from "./components/layout/SideAPanel";
import { StudioPanel } from "./components/layout/StudioPanel";
import { Player } from "./components/Player";
import { SharedTapeCard } from "./components/SharedTapeCard";
import { SideBPanel } from "./components/SideBPanel";
import { TapeLibrary } from "./components/TapeLibrary";
import { TelemetryToggle } from "./components/TelemetryToggle";
import type { AddAvailability } from "./components/TrackSearch";
import { Dialog } from "./components/ui/Dialog";
import { Tabs } from "./components/ui/Tabs";
import { ToastProvider, useToast } from "./components/ui/Toast";
import { DEFAULT_TAPE_DESIGN } from "./domain/design";
import { MAX_TRACKS_PER_SIDE } from "./domain/trackId";
import { canAddTrack, remainingSeconds } from "./domain/tape";
import type { PlayerDeps, TrackStartedInfo } from "./player/types";
import { usePlayer } from "./player/usePlayer";
import { useOnlineStatus } from "./player/useOnlineStatus";
import { useLayoutMode } from "./hooks/useLayoutMode";
import { useReducedMotion } from "./hooks/useReducedMotion";
import { useTapeLibrary } from "./hooks/useTapeLibrary";
import { addRejectionMessage } from "./lib/tapeMessages";
import type { ShareableTape } from "./share/payload";
import { useContactForm } from "./share/useContactForm";
import { useSharedLink } from "./share/useSharedLink";
import { designReducer } from "./state/designReducer";
import { initialTapeState, isSideBStale, tapeReducer } from "./state/tapeReducer";
import { readStoredSideBLanguages, writeStoredSideBLanguages } from "./storage/languagePreference";
import type { Intent, LanguageCode, SideBEntry } from "./types/sideB";
import type { Track } from "./types/track";

interface AppProps {
  /** Browser objects for the player. Tests pass fakes. */
  playerDeps?: PlayerDeps;
}

export default function App({ playerDeps }: AppProps = {}) {
  return (
    <ToastProvider>
      <Console playerDeps={playerDeps} />
    </ToastProvider>
  );
}

/**
 * The app shell. From 1024px wide it is as tall as the screen and does not scroll: the Deck
 * (cassette, telemetry and transport) is on the left, and the Workbench (Side A, Side B and Studio tabs) is
 * on the right and scrolls inside itself. Tablet stacks the two. On mobile the panels are
 * switched from a bottom bar, and the Library and Share open as sheets.
 */
function Console({ playerDeps }: AppProps) {
  // A new tape starts with the language selection used last (any language the first time).
  const [state, dispatch] = useReducer(tapeReducer, initialTapeState, (initial) => ({
    ...initial,
    sideBLanguages: readStoredSideBLanguages(),
  }));
  const [design, designDispatch] = useReducer(designReducer, DEFAULT_TAPE_DESIGN);

  const mode = useLayoutMode();
  const mobile = mode === "mobile";
  const toast = useToast();
  const reducedMotion = useReducedMotion();

  const [panel, setPanel] = useState<PanelId>("sideA");
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  // On mobile the Studio is a full-height sheet. Elsewhere it is the third tab.
  const [studioOpen, setStudioOpen] = useState(false);
  const libraryButtonRef = useRef<HTMLButtonElement>(null);
  const shareButtonRef = useRef<HTMLButtonElement>(null);
  const studioButtonRef = useRef<HTMLButtonElement>(null);
  const workbenchRef = useRef<HTMLElement>(null);

  const library = useTapeLibrary({
    tape: state,
    design,
    dispatch,
    designDispatch,
  });

  // What happened (saved, loaded, deleted...) is announced once, in the toast region.
  useEffect(() => {
    if (library.status) toast?.notify(library.status, { key: "library" });
  }, [library.statusSeq]);

  // The Library drawer says it too, but nobody opens a drawer to find out why Save is off.
  useEffect(() => {
    if (library.storageUnavailable) {
      toast?.notify("Saved tapes aren't available on this device.", { key: "storage" });
    }
  }, [library.storageUnavailable]);

  // A resize to a wider screen turns the open Studio sheet into the Studio tab.
  useEffect(() => {
    if (mobile || !studioOpen) return;
    setStudioOpen(false);
    setPanel("studio");
  }, [mobile, studioOpen]);

  // On mobile the Deck fills the screen and the Workbench is below it, and on tablet it is below the
  // Deck too, so choosing a panel brings the Workbench to the top of the scrolling area. Otherwise the tap would
  // change a panel nobody can see. It is an instant jump with reduced motion.
  const selectPanelFromBar = (next: PanelId) => {
    setPanel(next);
    window.requestAnimationFrame(() => {
      workbenchRef.current?.scrollIntoView?.({
        block: "start",
        behavior: reducedMotion ? "auto" : "smooth",
      });
    });
  };

  const online = useOnlineStatus();
  const wasOnline = useRef(online);
  useEffect(() => {
    if (wasOnline.current === online) return;
    wasOnline.current = online;
    toast?.notify(online ? "Back online." : "You're offline.", { key: "connection" });
  }, [online]);

  // A stable list, so the player is not given a new Side B on every render.
  const sideBTracks = useMemo(() => state.sideB.map((entry) => entry.track), [state.sideB]);

  // One engine for the player and the Side B list, so a row can play, and a new Side B can reset it.
  // The intent each Side B entry was generated with. The panel knows it when it generates or
  // replaces, and the player knows only the track. It is keyed by the entry object, so a Side B
  // that did not come from here (a loaded tape) has no intent and reports `null`.
  const sideBIntents = useRef(new WeakMap<SideBEntry, Intent>());

  // Anonymous usage data, and nothing the user typed: IDs, the side and a few settings. `reportTrackPlayed`
  // does nothing when the user opted out, and never waits or throws.
  const reportTrackStarted = (info: TrackStartedInfo) => {
    if (info.side === "A") {
      reportTrackPlayed({
        track_id: info.track_id,
        side: "A",
        origin: null,
        intent: null,
        language: null,
        preview: info.isPreview,
      });
      return;
    }
    const entry = state.sideB.find((candidate) => candidate.track.track_id === info.track_id);
    reportTrackPlayed({
      track_id: info.track_id,
      side: "B",
      origin: entry?.origin ?? null,
      intent: (entry && sideBIntents.current.get(entry)) ?? null,
      language: entry?.language ?? null,
      preview: info.isPreview,
    });
  };

  const player = usePlayer(state.sideA, sideBTracks, playerDeps, reportTrackStarted);

  const { link, dismiss } = useSharedLink();

  // The contact lives here so the share bar counts it too.
  const contactForm = useContactForm();
  const shareContact =
    contactForm.contact.ok ? (contactForm.contact.contact ?? undefined) : undefined;

  // What the Share modal encodes. A tape with no Side A track cannot be shared.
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

  // How the tape was shared, and what it held: the format, the track counts and the Side B languages.
  const reportShared = (method: ShareMethod) => {
    reportTapeShared({
      method,
      format: state.format,
      side_a_count: Math.min(state.sideA.length, MAX_TRACKS_PER_SIDE),
      side_b_count: Math.min(state.sideB.length, MAX_TRACKS_PER_SIDE),
      languages: [...state.sideBLanguages],
    });
  };

  const openShared = async (): Promise<boolean> => {
    if (link?.kind !== "valid") return false;
    if (library.dirty && !window.confirm("Open this shared tape? Your unsaved changes will be lost.")) {
      return false;
    }
    return library.openShared(link.payload);
  };

  const handleNew = () => {
    if (library.dirty && !window.confirm("Start a new tape? Your unsaved changes will be lost.")) return;
    library.startNew();
  };

  const addTrack = (track: Track) => {
    dispatch({ type: "addTrack", track });
    toast?.notify(`Added “${track.title}” to Side A.`, { key: "track" });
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

  const tapeTitle = design.j_card.title || "Untitled tape";

  // The mobile bar has no Studio tab: it opens the sheet. A tab left selected by a wider screen
  // falls back to Side A while the screen is narrow, and comes back when it widens.
  const shownPanel: PanelId = mobile && panel === "studio" ? "sideA" : panel;

  // The Studio draws many cassettes (swatches, template previews, the live preview). It is built
  // the first time its tab is opened, and kept after that so its section and scroll are kept.
  const [studioSeen, setStudioSeen] = useState(false);
  if (shownPanel === "studio" && !studioSeen) setStudioSeen(true);

  // On mobile the page is the screen height and the header and bottom bar stay put, so `main` scrolls
  // inside itself: the Deck above and the Workbench below, each at its natural height. On tablet the
  // page scrolls and the header is sticky. From 1024px nothing scrolls except inside the columns.
  // Every scroll container below is `relative`. Visually hidden (`sr-only`) text is absolutely
  // positioned, and `overflow: hidden` or `auto` only clips an absolute child when the container is
  // its containing block. Without it the labels of the lower rows stretched the page past the screen.
  return (
    <div className="relative flex min-h-[100dvh] flex-col text-ink max-md:h-[100dvh] max-md:overflow-hidden lg:h-[100dvh] lg:overflow-hidden">
      <a
        href="#workbench"
        className="ui-skip-link"
        onClick={(event) => {
          event.preventDefault();
          workbenchRef.current?.focus();
        }}
      >
        Skip to workbench
      </a>

      {/* The header and the share bar under it are one piece: sticky together on tablet. */}
      <div className="sticky top-0 z-20 shrink-0">
        <AppHeader
          tapeTitle={tapeTitle}
          dirty={library.dirty}
          mobile={mobile}
          canSave={state.sideA.length > 0}
          saving={library.saving}
          storageUnavailable={library.storageUnavailable}
          onNew={handleNew}
          onSave={() => void library.save()}
          onOpenLibrary={() => setLibraryOpen(true)}
          libraryButtonRef={libraryButtonRef}
        />
        <ShareBar
          tape={shareTape}
          contact={shareContact}
          contactInvalid={!contactForm.contact.ok}
          mobile={mobile}
          onOpenShare={() => setShareOpen(true)}
          onShared={reportShared}
          shareButtonRef={shareButtonRef}
        />
      </div>

      {link && (
        // A shared tape arrives as a card above the console, not as a modal: it does not block
        // the tape being edited, and it stays after "Open" for the contact download.
        <div className="max-h-[45dvh] shrink-0 overflow-y-auto px-3 pt-3 md:px-4 lg:px-6">
          <SharedTapeCard key={link.id} link={link} onOpen={openShared} onDismiss={dismiss} />
        </div>
      )}

      <main className="flex min-h-0 flex-1 flex-col gap-3 p-3 max-md:overflow-y-auto max-md:overscroll-contain md:gap-4 md:p-4 lg:grid lg:grid-cols-[minmax(0,11fr)_minmax(0,9fr)] lg:gap-6 lg:p-6">
        <div className="relative flex flex-col gap-4 lg:min-h-0 lg:overflow-y-auto lg:pr-1">
          <Player player={player} design={design} format={state.format} compact={mode !== "desktop"} />
        </div>

        <section
          id="workbench"
          ref={workbenchRef}
          tabIndex={-1}
          aria-label="Workbench"
          className="relative flex min-h-0 flex-1 scroll-mt-16 flex-col overflow-hidden ui-panel rounded-panel focus:outline-none max-md:flex-none md:min-h-[28rem] lg:min-h-0"
        >
          <Tabs
            label="Workbench panels"
            value={shownPanel}
            onValueChange={(id) => (mode === "tablet" ? selectPanelFromBar(id as PanelId) : setPanel(id as PanelId))}
            showTabList={!mobile}
            indicator
            className="flex min-h-0 flex-1 flex-col"
            listClassName="ui-tab-list flex shrink-0 border-b border-line"
            tabClassName="ui-tab"
            panelClassName="relative min-h-0 flex-1 overflow-y-auto overscroll-contain p-4"
            tabs={[
              {
                id: "sideA",
                label: PANEL_LABELS.sideA,
                panel: (
                  <SideAPanel
                    format={state.format}
                    sideA={state.sideA}
                    sideB={sideBTracks}
                    onFormatChange={(format) => dispatch({ type: "setFormat", format })}
                    onAdd={addTrack}
                    onRemove={(trackId) => dispatch({ type: "removeTrack", trackId })}
                    onReorder={(from, to) => dispatch({ type: "reorderTrack", from, to })}
                    getAddAvailability={getAddAvailability}
                  />
                ),
              },
              {
                id: "sideB",
                label: PANEL_LABELS.sideB,
                panel: (
                  <SideBPanel
                    format={state.format}
                    sideA={state.sideA}
                    sideB={state.sideB}
                    sideBStale={isSideBStale(state)}
                    player={player}
                    languages={state.sideBLanguages}
                    onLanguagesChange={changeSideBLanguages}
                    onGenerated={(entries, intent) => {
                      for (const entry of entries) sideBIntents.current.set(entry, intent);
                      dispatch({ type: "setSideB", entries });
                    }}
                    onReplaced={(index, trackId, entry, intent) => {
                      sideBIntents.current.set(entry, intent);
                      dispatch({ type: "replaceSideBEntry", index, trackId, entry });
                    }}
                    onClear={() => dispatch({ type: "clearSideB" })}
                  />
                ),
              },
              ...(mobile
                ? []
                : [
                    {
                      id: "studio",
                      label: PANEL_LABELS.studio,
                      panel: studioSeen ? (
                        <StudioPanel design={design} designDispatch={designDispatch} preview />
                      ) : null,
                    },
                  ]),
            ]}
          />
        </section>
      </main>

      {mobile && (
        <BottomBar
          activePanel={shownPanel}
          onSelectPanel={selectPanelFromBar}
          libraryOpen={libraryOpen}
          shareOpen={shareOpen}
          studioOpen={studioOpen}
          onOpenLibrary={() => setLibraryOpen(true)}
          onOpenShare={() => setShareOpen(true)}
          onOpenStudio={() => setStudioOpen(true)}
          libraryButtonRef={libraryButtonRef}
          shareButtonRef={shareButtonRef}
          studioButtonRef={studioButtonRef}
        />
      )}

      {mobile && (
        <Dialog
          open={studioOpen}
          onClose={() => setStudioOpen(false)}
          title="Studio"
          description="Changes show on the cassette as you make them."
          variant="sheet"
          fullHeight
          dismissible
          returnFocusRef={studioButtonRef}
        >
          <StudioPanel design={design} designDispatch={designDispatch} preview />
        </Dialog>
      )}

      <Dialog
        open={libraryOpen}
        onClose={() => setLibraryOpen(false)}
        title="Saved tapes"
        variant={mobile ? "sheet" : "drawer"}
        dismissible
        returnFocusRef={libraryButtonRef}
      >
        <div className="flex flex-col gap-4">
          <TapeLibrary
            library={library}
            currentTapeId={state.tapeId}
            onLoadStarted={() => setLibraryOpen(false)}
          />
          <TelemetryToggle />
        </div>
      </Dialog>

      <ShareModal
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        mobile={mobile}
        tape={shareTape}
        contactForm={contactForm}
        onShared={reportShared}
        returnFocusRef={shareButtonRef}
      />
    </div>
  );
}
