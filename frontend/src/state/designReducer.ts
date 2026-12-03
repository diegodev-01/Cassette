import {
  INK_COLORS,
  LABEL_TYPOGRAPHIES,
  SHELL_STYLES,
  capDedication,
  capText,
  isOneOf,
  labelTextLimit,
  parseTapeDesign,
  type InkColor,
  type LabelId,
  type LabelTypography,
  type ShellStyle,
  type TapeDesign,
} from "../domain/design";

export type DesignAction =
  /** Replaces the whole design (loading a saved tape). Ignored unless it parses. */
  | { type: "load"; design: TapeDesign }
  | { type: "setShell"; shell: ShellStyle }
  | { type: "setLabelTypography"; label: LabelId; typography: LabelTypography }
  | { type: "setLabelInk"; label: LabelId; ink: InkColor }
  | { type: "setLabelText"; label: LabelId; text: string }
  | { type: "setDedication"; text: string };

const LABELS: readonly LabelId[] = ["j_card", "center_sticker"];

/**
 * Edits the tape design. Text actions enforce only the length and line caps, so typing a
 * space still works. Full sanitization runs in `serializeTapeDesign` and `parseTapeDesign`.
 * An invalid or no-op action returns the same state object.
 */
export function designReducer(state: TapeDesign, action: DesignAction): TapeDesign {
  switch (action.type) {
    case "load": {
      return parseTapeDesign(action.design) ?? state;
    }
    case "setShell": {
      if (!isOneOf(SHELL_STYLES, action.shell) || action.shell === state.shell) return state;
      return { ...state, shell: action.shell };
    }
    case "setLabelTypography": {
      if (!isOneOf(LABELS, action.label)) return state;
      if (!isOneOf(LABEL_TYPOGRAPHIES, action.typography)) return state;
      if (state[action.label].typography === action.typography) return state;
      return { ...state, [action.label]: { ...state[action.label], typography: action.typography } };
    }
    case "setLabelInk": {
      if (!isOneOf(LABELS, action.label)) return state;
      if (!isOneOf(INK_COLORS, action.ink)) return state;
      if (state[action.label].ink === action.ink) return state;
      return { ...state, [action.label]: { ...state[action.label], ink: action.ink } };
    }
    case "setLabelText": {
      if (!isOneOf(LABELS, action.label) || typeof action.text !== "string") return state;
      const text = capText(action.text, labelTextLimit(action.label));
      if (action.label === "j_card") {
        if (state.j_card.title === text) return state;
        return { ...state, j_card: { ...state.j_card, title: text } };
      }
      if (state.center_sticker.text === text) return state;
      return { ...state, center_sticker: { ...state.center_sticker, text } };
    }
    case "setDedication": {
      if (typeof action.text !== "string") return state;
      const dedication = capDedication(action.text);
      if (dedication === state.dedication) return state;
      return { ...state, dedication };
    }
    default:
      return state;
  }
}
