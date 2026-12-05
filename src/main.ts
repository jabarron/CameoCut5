import "./style.css";
import { extractAlphaMask, type RawMask } from "./lib/trace";
import { prepareImportedArtwork, type ArtworkMask } from "./lib/artworkMask";
import { computeDesign, placedCutContours, scaleDesign, type DesignResult } from "./lib/design";
import { translateContours, type Contour } from "./lib/geometry";
import { SHEET_SIZES, nudgeIntoArea, packMixedSheet, stickerKeepout, type KeepoutRect, type MixedPlacement, type SheetSize } from "./lib/sheet";
import { buildSingleStickerSVG, buildSheetSVG, type RenderOptions, type SheetItem } from "./lib/svgBuilder";
import { bakeColorAdjust, COLOR_ADJUST_KEYS, isNoColorAdjust, NO_COLOR_ADJUST, type ColorAdjust } from "./lib/colorAdjust";
import { getRegmarkKeepoutRects, REGMARK_ORIGIN_MM } from "./lib/regmarks";
import { cardContour, cardSize, cardWasEnlarged, cardsOverlaySVG, DEFAULT_CARD_BORDER_MM, DEFAULT_CARD_CUT, DEFAULT_CARD_RADIUS_MM, DEFAULT_FIXED_CARD_MM, type CardMode, type CardOptions, type CardSpec } from "./lib/backingCards";
import { findRangeProblems, noCutZonesSVG, rangeProblemsSVG, rangeProblemsText, withNoCutZones, type RangeProblem } from "./lib/noCutZones";
import { downloadBlob, downloadSvgString } from "./lib/download";
import { decodeProject, encodeProject, PROJECT_EXTENSION } from "./lib/projectFile";
import { parseStudio3, writeStudio3, type Studio3Document, type Studio3Placement } from "./lib/studio3";
import { renderArtworkPng, studio3StickerFor, type Studio3Image } from "./lib/studio3Artwork";
import studio3TemplateUrl from "./lib/studio3Template.studio3?url";
import { printSvg } from "./lib/print";
import { flattenForPrint } from "./lib/printArtwork";
import { PAPER_TYPES, type PaperType } from "./lib/paperTypes";
import { createAutosaver, loadSnapshot, saveSnapshot, type SaveState } from "./lib/autosave";
import { getInitialTheme, applyTheme, type Theme } from "./lib/theme";
import { isSupportedBrowser, showUnsupportedBrowserAlert } from "./lib/browserCheck";
import { showAlert } from "./lib/alertDialog";
import { isSvgFile } from "./lib/svgArtwork";
import { fitCamera, zoomAt, panBy, mmToScreen, screenToMm, type Camera } from "./lib/camera";
import { buildCalibrationSVG, calibrationPaths } from "./lib/cutter/calibration";
import { buildCardPaths, buildCutPaths, CutJobError, layoutJob, testSquarePaths } from "./lib/cutter/job";
import { provisionalBluetoothModel, type CutterModel } from "./lib/cutter/models";
import { CutterCancelledError, RegmarkNotFoundError } from "./lib/cutter/protocol";
import { CutterSession, type CutCheckpoint, type CutJob, type CutPhase, type ManualJog } from "./lib/cutter/session";
import type { CutMaterial } from "./lib/cutter/materials";
import { TransportClosedError, type LoggingTransport } from "./lib/cutter/transport";
import { reconnectBleCutter, reconnectLostBleCutter, requestBleCutter, webBluetoothSupported, WebBluetoothTransport } from "./lib/cutter/webBluetoothTransport";
import { identifyBluetoothModel, reconnectBluetoothCutter, requestBluetoothCutter, webSerialSupported, WebSerialTransport } from "./lib/cutter/webSerialTransport";
import { reconnectUsbCutter, requestUsbCutter, webUsbSupported, WebUsbTransport } from "./lib/cutter/webUsbTransport";

const MM_PER_IN = 25.4;
const MIN_SIZE_MM = 0.25 * MM_PER_IN;

type Tab = "design" | "sheet";
type FillMode = "single" | "fill";

type CutKind = "sheet" | "test" | "testCard" | "calibration";

interface CutterUiState {
  session: CutterSession | null;
  connecting: boolean;
  job: AbortController | null; // set while a cut is running
  statusText: string | null; // job progress / result; null shows the connection summary
  error: string | null;
  log: LoggingTransport | null; // kept after disconnecting so it can still be copied
  manualRetryKind: CutKind | null; // set when the mark search failed, to offer manual registration
  manualRetryResuming: boolean; // ...and whether that search was for a resumed cut, which the manual try must carry on, not restart
  manualRetryDryRun: boolean; // whether that failed job was a dry run
  jog: { jog: ManualJog; resolve: () => void; reject: (e: Error) => void } | null; // manual registration in progress
  jogStepMm: 1 | 5;
  busyOp: boolean; // Home button or raw diagnostics command in progress
  connectionLost: boolean; // set when the link dropped mid-job (as opposed to the user pressing Abort)
  reconnecting: string | null; // text while the app is trying to get a dropped Bluetooth link back
  resume: ResumeInfo | null; // a cut that stopped part-way and can carry on
}

/** What's needed to carry on a sheet cut after a lost connection. Kept in the browser, so it survives a reload. */
interface ResumeInfo {
  cp: CutCheckpoint;
  fp: string; // the layout it was cut from: the sheet must not have changed
  material: CutMaterial;
  cardMaterial: CutMaterial | null;
  cardPasses: number;
  kissTotal: number; // sticker outlines on the sheet
  kissPasses: number;
  cardTotal: number;
  at: number; // when the cut stopped (ms): an old one is forgotten
}

interface StickerDesign {
  id: string;
  fileName: string;
  imageDataUrl: string;
  raw: RawMask | null; // the artwork's alpha mask, for tracing; null for an imported sticker whose artwork has nothing to trace
  artworkAspect: number;
  widthMm: number;
  heightMm: number;
  aspectLocked: boolean;
  driveBy: "width" | "height"; // which axis is authoritative when aspect is locked (see design.ts)
  marginMm: number; // space around the artwork, per sticker
  preserveSharpCorners: boolean;
  design: DesignResult | null;
  // Set for a sticker read from a .studio3 file: its outline and artwork at the size they have
  // there, and which of the file's stickers it is (for writing the file back).
  // `artWidthMm` is how wide the artwork's opaque part is at the file's size, when the artwork
  // has a transparent background (then `raw` holds its mask); null when it can't be traced.
  // `traced` turns true once the margin is changed: the outline is then traced like an upload's.
  imported: { base: DesignResult; studio3Index: number; artWidthMm: number | null; traced: boolean } | null;
  pinned: { x: number; y: number } | null; // its own spot on the sheet (top-left); the packer works around it
  copies?: number; // how many of this sticker to place when the Quantity mode is Single (default 1)
}

interface AppState {
  theme: Theme;
  paperTypeId: string;
  sheetIndex: number;
  fillMode: FillMode;
  allowRotation: boolean; // let the packer turn stickers a quarter turn to fit more on the sheet
  showNoCutZones: boolean; // shade the edge band and mark squares on screen (never printed)
  marginMm: number; // margin and sharp corners for the next sticker added: the last values chosen
  preserveSharpCorners: boolean;
  gapMm: number;
  sheetMarginMm: number;
  cutSpeed: number | null; // cutter speed chosen with the slider; null = the paper type's default
  cutPressure: number | null; // blade pressure chosen with the slider; null = the paper type's default
  cutDepth: number | null; // AutoBlade depth chosen with the slider; null = the paper type's default
  cutPasses: number; // how many times each sticker outline is cut, one pass right after the other
  backingCards: boolean; // second, through-the-backing cut: a rounded rectangle around every sticker
  cardBorderMm: number;
  cardMode: CardMode; // "fit": each card fits its sticker; "fixed": every card is the same size
  cardSquare: boolean; // fit mode: make each card square
  cardWidthMm: number; // fixed mode
  cardHeightMm: number;
  cardNotch: boolean; // semicircular peel notch in one edge of each card
  cardPressure: number;
  cardDepth: number;
  cardPasses: number;
  colorAdjust: ColorAdjust | null; // artwork brightness/contrast/saturation from the sliders; null = the paper type's default
  printCutLines: boolean; // include the red cut outlines when printing (the SVG download always has them)
  regmarksEnabled: boolean;
  regmarkStyle: "standard" | "four_corner";
  designs: StickerDesign[];
  selectedDesignId: string | null; // the selected sticker: the one the panel and the resize handles follow
  alsoSelectedIds: string[]; // more stickers selected with it (⌘/Ctrl/⇧-click): size, margin and corners apply to them all
  activeTab: Tab;
  camera: Camera;
  fitScale: number;
  editingSelected: boolean;
  editingPlacementXY: { x: number; y: number; rotated: boolean } | null; // where the selected design's edited instance sits on the sheet (sheet tab only)
  needsRefit: boolean;
  lastPlacements: MixedPlacement[];
  studio3: { doc: Studio3Document; fileName: string } | null; // the imported file that Export writes back
  studio3Status: { text: string; error: boolean } | null;
  cutter: CutterUiState;
}

const state: AppState = {
  theme: getInitialTheme(),
  paperTypeId: PAPER_TYPES[0].id,
  sheetIndex: 0,
  fillMode: "single",
  allowRotation: true,
  showNoCutZones: true,
  marginMm: 1,
  preserveSharpCorners: false,
  gapMm: 4,
  sheetMarginMm: 8,
  cutSpeed: null,
  cutPressure: null,
  cutDepth: null,
  cutPasses: 1,
  backingCards: false,
  cardBorderMm: DEFAULT_CARD_BORDER_MM,
  cardMode: "fit",
  cardSquare: false,
  cardWidthMm: DEFAULT_FIXED_CARD_MM.w,
  cardHeightMm: DEFAULT_FIXED_CARD_MM.h,
  cardNotch: true,
  cardPressure: DEFAULT_CARD_CUT.pressure,
  cardDepth: DEFAULT_CARD_CUT.depth,
  cardPasses: DEFAULT_CARD_CUT.passes,
  colorAdjust: null,
  printCutLines: false,
  regmarksEnabled: true,
  regmarkStyle: "standard",
  designs: [],
  selectedDesignId: null,
  alsoSelectedIds: [],
  activeTab: "design",
  camera: { scale: 1, tx: 0, ty: 0 },
  fitScale: 1,
  editingSelected: false,
  editingPlacementXY: null,
  needsRefit: true,
  lastPlacements: [],
  studio3: null,
  studio3Status: null,
  cutter: { session: null, connecting: false, job: null, statusText: null, error: null, log: null, manualRetryKind: null, manualRetryResuming: false, manualRetryDryRun: false, jog: null, jogStepMm: 1, busyOp: false, connectionLost: false, reconnecting: null, resume: null },
};

// Saves the sheet in the browser shortly after each change (see "autosave" near the end).
let autosaveWarned = false;
const saveStatusEl = document.getElementById("saveStatus") as HTMLElement;
// Other windows of this app on the same browser share the saved sheet: the last one to save wins.
const WRITER_KEY = "cameocut5.lastWriter";
const windowId = Math.random().toString(36).slice(2);
function showSaveState(state: SaveState) {
  saveStatusEl.dataset.state = state;
  saveStatusEl.textContent = state === "saved" ? "Saved ✓" : state === "error" ? "Not saved!" : "Saving…";
  saveStatusEl.title = state === "saved" ? "The sheet is kept in this browser" : state === "error" ? "The sheet could not be kept: use Save project" : "Wait for ✓ before closing or reloading";
  if (state === "saved") lsSet(WRITER_KEY, `${windowId}:${Date.now()}`);
}
const autosaver = createAutosaver(
  autosaveFingerprint,
  saveSheet,
  800,
  () => {
    if (autosaveWarned) return;
    autosaveWarned = true;
    window.alert("This browser can't keep your sheet (storage is full or blocked), so a reload would lose it. Use Save project to keep a copy.");
  },
  showSaveState
);
// Closing or reloading with a change not yet kept would bring back an older sheet: ask first, and start saving at once.
window.addEventListener("beforeunload", (e) => {
  if (!autosaver.unsaved()) return;
  autosaver.flush();
  e.preventDefault();
  e.returnValue = "";
});
window.addEventListener("pagehide", () => autosaver.flush());
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") autosaver.flush();
});
let otherWindowWarned = false;
window.addEventListener("storage", (e) => {
  if (e.key !== WRITER_KEY || !e.newValue || e.newValue.startsWith(`${windowId}:`) || otherWindowWarned) return;
  otherWindowWarned = true;
  window.alert("CameoCut5 is open in another window or tab, and it just saved its sheet. Only one can keep its sheet: close the other one, or the last to save replaces the other's.");
});

applyTheme(state.theme);

// ---- element refs ----
const fileInput = document.getElementById("fileInput") as HTMLInputElement;
const studio3Input = document.getElementById("studio3Input") as HTMLInputElement;
const projectInput = document.getElementById("projectInput") as HTMLInputElement;
const saveProjectBtn = document.getElementById("saveProjectBtn") as HTMLButtonElement;
const openProjectBtn = document.getElementById("openProjectBtn") as HTMLButtonElement;
const importStudio3Btn = document.getElementById("importStudio3Btn") as HTMLButtonElement;
const exportStudio3Btn = document.getElementById("exportStudio3Btn") as HTMLButtonElement;
const studio3StatusEl = document.getElementById("studio3Status") as HTMLDivElement;
const dropzone = document.getElementById("dropzone") as HTMLDivElement;
const previewHost = document.getElementById("previewHost") as HTMLDivElement;
const viewportInner = document.getElementById("viewportInner") as HTMLDivElement;
const overlayLayer = document.getElementById("overlayLayer") as HTMLDivElement;
const zoomControls = document.getElementById("zoomControls") as HTMLDivElement;
const thumbStrip = document.getElementById("thumbStrip") as HTMLDivElement;

const imageBlock = document.getElementById("imageBlock") as HTMLDivElement;
const fileNameEl = document.getElementById("fileName") as HTMLSpanElement;
const addImageBtn = document.getElementById("addImageBtn") as HTMLButtonElement;
const removeImageBtn = document.getElementById("removeImageBtn") as HTMLButtonElement;
const selectAllBtn = document.getElementById("selectAllBtn") as HTMLButtonElement;

const sizeBlock = document.getElementById("sizeBlock") as HTMLDivElement;
const widthInput = document.getElementById("widthInput") as HTMLInputElement;
const heightInput = document.getElementById("heightInput") as HTMLInputElement;
const lockAspectBtn = document.getElementById("lockAspectBtn") as HTMLButtonElement;
const lockIconClosed = document.getElementById("lockIconClosed") as unknown as SVGElement;
const lockIconOpen = document.getElementById("lockIconOpen") as unknown as SVGElement;

const themeToggle = document.getElementById("themeToggle") as HTMLButtonElement;
const themeIconMoon = document.getElementById("themeIconMoon") as unknown as SVGElement;
const themeIconSun = document.getElementById("themeIconSun") as unknown as SVGElement;

const paperTypeGrid = document.getElementById("paperTypeGrid") as HTMLDivElement;
const sheetSelect = document.getElementById("sheetSelect") as HTMLSelectElement;

const marginSlider = document.getElementById("marginSlider") as HTMLInputElement;
const marginInput = document.getElementById("marginInput") as HTMLInputElement;
const marginForEl = document.getElementById("marginFor") as HTMLSpanElement;
const sharpCornersToggle = document.getElementById("sharpCornersToggle") as HTMLInputElement;
const gapInput = document.getElementById("gapInput") as HTMLInputElement;
const gapValue = document.getElementById("gapValue") as HTMLSpanElement;

const rotateToggle = document.getElementById("rotateToggle") as HTMLInputElement;
const noCutZonesToggle = document.getElementById("noCutZonesToggle") as HTMLInputElement;
const cardsToggle = document.getElementById("cardsToggle") as HTMLInputElement;
const cardsOptions = document.getElementById("cardsOptions") as HTMLDivElement;
const cardsNote = document.getElementById("cardsNote") as HTMLDivElement;
const cardModeToggle = document.getElementById("cardModeToggle") as HTMLDivElement;
const cardFitOptions = document.getElementById("cardFitOptions") as HTMLDivElement;
const cardFixedOptions = document.getElementById("cardFixedOptions") as HTMLDivElement;
const cardSquareToggle = document.getElementById("cardSquareToggle") as HTMLInputElement;
const cardPresetSelect = document.getElementById("cardPresetSelect") as HTMLSelectElement;
const cardCustomRow = document.getElementById("cardCustomRow") as HTMLDivElement;
const cardWidthInput = document.getElementById("cardWidthInput") as HTMLInputElement;
const cardHeightInput = document.getElementById("cardHeightInput") as HTMLInputElement;
const cardNotchToggle = document.getElementById("cardNotchToggle") as HTMLInputElement;
const copiesInput = document.getElementById("copiesInput") as HTMLInputElement;
const fillStickerBtn = document.getElementById("fillStickerBtn") as HTMLButtonElement;
const copiesMinus = document.getElementById("copiesMinus") as HTMLButtonElement;
const copiesPlus = document.getElementById("copiesPlus") as HTMLButtonElement;
const copiesNote = document.getElementById("copiesNote") as HTMLDivElement;
const cutEstimateEl = document.getElementById("cutEstimate") as HTMLDivElement;
const cardBorderSlider = document.getElementById("cardBorderSlider") as HTMLInputElement;
const cardBorderValue = document.getElementById("cardBorderValue") as HTMLSpanElement;
const cardPressureSlider = document.getElementById("cardPressureSlider") as HTMLInputElement;
const cardPressureValue = document.getElementById("cardPressureValue") as HTMLSpanElement;
const cardDepthSlider = document.getElementById("cardDepthSlider") as HTMLInputElement;
const cardDepthValue = document.getElementById("cardDepthValue") as HTMLSpanElement;
const cardPassesSlider = document.getElementById("cardPassesSlider") as HTMLInputElement;
const cardPassesValue = document.getElementById("cardPassesValue") as HTMLSpanElement;
const savePresetBtn = document.getElementById("savePresetBtn") as HTMLButtonElement;
const forgetPresetBtn = document.getElementById("forgetPresetBtn") as HTMLButtonElement;
const cutterBlockEl = document.getElementById("cutterBlock") as HTMLDivElement;
const resumeBox = document.getElementById("resumeBox") as HTMLDivElement;
const resumeText = document.getElementById("resumeText") as HTMLDivElement;
const resumeCutBtn = document.getElementById("resumeCutBtn") as HTMLButtonElement;
const discardResumeBtn = document.getElementById("discardResumeBtn") as HTMLButtonElement;
const undoBtn = document.getElementById("undoBtn") as HTMLButtonElement;
const redoBtn = document.getElementById("redoBtn") as HTMLButtonElement;
const topPrintBtn = document.getElementById("topPrintBtn") as HTMLButtonElement;
const topExportBtn = document.getElementById("topExportBtn") as HTMLButtonElement;
const topSendBtn = document.getElementById("topSendBtn") as HTMLButtonElement;
const duplicateBtn = document.getElementById("duplicateBtn") as HTMLButtonElement;
const pasteBtn = document.getElementById("pasteBtn") as HTMLButtonElement;
const controlPanel = document.querySelector(".control-panel") as HTMLElement;
const panelResizer = document.getElementById("panelResizer") as HTMLDivElement;
const newPaperBtn = document.getElementById("newPaperBtn") as HTMLButtonElement;
const renamePaperBtn = document.getElementById("renamePaperBtn") as HTMLButtonElement;
const deletePaperBtn = document.getElementById("deletePaperBtn") as HTMLButtonElement;
const restorePapersBtn = document.getElementById("restorePapersBtn") as HTMLButtonElement;
const regmarksToggle = document.getElementById("regmarksToggle") as HTMLInputElement;
const regmarkStyleToggle = document.getElementById("regmarkStyleToggle") as HTMLDivElement;

const tabs = Array.from(document.querySelectorAll(".tab")) as HTMLButtonElement[];
const sheetCountBadge = document.getElementById("sheetCount") as HTMLSpanElement;
const summaryEl = document.getElementById("summary") as HTMLDivElement;
const downloadSvgBtn = document.getElementById("downloadSvgBtn") as HTMLButtonElement;
const printBtn = document.getElementById("printBtn") as HTMLButtonElement;
const printCutLinesToggle = document.getElementById("printCutLinesToggle") as HTMLInputElement;
const marksTipEl = document.getElementById("marksTip") as HTMLDivElement;
const sendToCutterBtn = document.getElementById("sendToCutterBtn") as HTMLButtonElement;
const cutChecklistEl = document.getElementById("cutChecklist") as HTMLDivElement;
const cutterStatusEl = document.getElementById("cutterStatus") as HTMLElement;
const cutterConnectBtn = document.getElementById("cutterConnectBtn") as HTMLButtonElement;
const cutterStatusRow = document.getElementById("cutterStatusRow") as HTMLDivElement;
const cutterPill = document.getElementById("cutterPill") as HTMLButtonElement;
const cutterPillText = document.getElementById("cutterPillText") as HTMLSpanElement;
const cutterDialog = document.getElementById("cutterDialog") as HTMLDialogElement;
const cutterDialogClose = document.getElementById("cutterDialogClose") as HTMLButtonElement;
const cutterLinkToggle = document.getElementById("cutterLinkToggle") as HTMLDivElement;
const cutterDialogConnect = document.getElementById("cutterDialogConnect") as HTMLDivElement;
const cutterDialogConnectBtn = document.getElementById("cutterDialogConnectBtn") as HTMLButtonElement;
const cutterDialogConnected = document.getElementById("cutterDialogConnected") as HTMLDivElement;
const cutterDeviceName = document.getElementById("cutterDeviceName") as HTMLDivElement;
const cutterDeviceDetail = document.getElementById("cutterDeviceDetail") as HTMLDivElement;
const cutterDialogDisconnectBtn = document.getElementById("cutterDialogDisconnectBtn") as HTMLButtonElement;
const cutterDialogError = document.getElementById("cutterDialogError") as HTMLDivElement;
const cutterDialogHint = document.getElementById("cutterDialogHint") as HTMLDivElement;
const cutterTestBtn = document.getElementById("cutterTestBtn") as HTMLButtonElement;
const cardTestBtn = document.getElementById("cardTestBtn") as HTMLButtonElement;
const cardRememberBtn = document.getElementById("cardRememberBtn") as HTMLButtonElement;
const cutterHomeBtn = document.getElementById("cutterHomeBtn") as HTMLButtonElement;
const rawBlock = document.getElementById("rawBlock") as HTMLDivElement;
const rawInput = document.getElementById("rawInput") as HTMLTextAreaElement;
const rawSendBtn = document.getElementById("rawSendBtn") as HTMLButtonElement;
const rawReplyEl = document.getElementById("rawReply") as HTMLPreElement;
const CUTTER_DEBUG = new URLSearchParams(location.search).has("debug");
// Bluetooth goes over BLE (Web Bluetooth) unless ?btSerial=1 (or a Web Serial switch) picks Bluetooth
// Classic RFCOMM via Web Serial. A Cameo 3 paired as Classic on macOS never answered on its serial port.
const BT_SERIAL = ["btSerial", "btAnyPort", "btService"].some((k) => new URLSearchParams(location.search).has(k));
const cutterErrorEl = document.getElementById("cutterError") as HTMLDivElement;
const cutterMaterialEl = document.getElementById("cutterMaterial") as HTMLDivElement;
const colorSliders = Object.fromEntries(
  COLOR_ADJUST_KEYS.map((k) => [k, document.getElementById(`${k}Slider`) as HTMLInputElement])
) as Record<(typeof COLOR_ADJUST_KEYS)[number], HTMLInputElement>;
const colorValues = Object.fromEntries(
  COLOR_ADJUST_KEYS.map((k) => [k, document.getElementById(`${k}Value`) as HTMLSpanElement])
) as Record<(typeof COLOR_ADJUST_KEYS)[number], HTMLSpanElement>;
const colorAdjustNote = document.getElementById("colorAdjustNote") as HTMLSpanElement;
const colorAdjustResetBtn = document.getElementById("colorAdjustResetBtn") as HTMLButtonElement;
const cutSpeedSlider = document.getElementById("cutSpeedSlider") as HTMLInputElement;
const cutSpeedValue = document.getElementById("cutSpeedValue") as HTMLSpanElement;
const cutSpeedDefault = document.getElementById("cutSpeedDefault") as HTMLSpanElement;
const cutPressureSlider = document.getElementById("cutPressureSlider") as HTMLInputElement;
const cutPressureValue = document.getElementById("cutPressureValue") as HTMLSpanElement;
const cutPressureDefault = document.getElementById("cutPressureDefault") as HTMLSpanElement;
const cutDepthSlider = document.getElementById("cutDepthSlider") as HTMLInputElement;
const cutDepthValue = document.getElementById("cutDepthValue") as HTMLSpanElement;
const cutDepthDefault = document.getElementById("cutDepthDefault") as HTMLSpanElement;
const cutPassesSlider = document.getElementById("cutPassesSlider") as HTMLInputElement;
const cutPassesValue = document.getElementById("cutPassesValue") as HTMLSpanElement;
const copyLogBtn = document.getElementById("copyLogBtn") as HTMLButtonElement;
const calSheetBtn = document.getElementById("calSheetBtn") as HTMLButtonElement;
const calCutBtn = document.getElementById("calCutBtn") as HTMLButtonElement;
const dryRunBtn = document.getElementById("dryRunBtn") as HTMLButtonElement;
const manualRegBtn = document.getElementById("manualRegBtn") as HTMLButtonElement;
const jogPad = document.getElementById("jogPad") as HTMLDivElement;
const jogStepBtn = document.getElementById("jogStepBtn") as HTMLButtonElement;
const jogPosEl = document.getElementById("jogPos") as HTMLDivElement;
const jogRegisterBtn = document.getElementById("jogRegisterBtn") as HTMLButtonElement;
const jogCancelBtn = document.getElementById("jogCancelBtn") as HTMLButtonElement;

const zoomOutBtn = document.getElementById("zoomOutBtn") as HTMLButtonElement;
const zoomInBtn = document.getElementById("zoomInBtn") as HTMLButtonElement;
const zoomFitBtn = document.getElementById("zoomFitBtn") as HTMLButtonElement;

// ---- static option lists ----
function sheetLabel(s: SheetSize): string {
  return `${s.name} (${(s.widthMm / MM_PER_IN).toFixed(1)} × ${(s.heightMm / MM_PER_IN).toFixed(1)} in)`;
}
function addSheetOption(s: SheetSize, i: number) {
  const opt = document.createElement("option");
  opt.value = String(i);
  opt.textContent = sheetLabel(s);
  sheetSelect.appendChild(opt);
}
SHEET_SIZES.forEach(addSheetOption);

// Paper types of the user's own ("My papers"): saved in this browser, each with its cut settings and
// through-cut card settings. They behave like White sticker for artwork colour and borders.
const MY_PAPERS_KEY = "cameocut5.myPapers";
interface MyPaper {
  id: string;
  name: string;
  hue: number; // swatch colour
  speed: number;
  pressure: number;
  depth: number;
  passes?: number; // sticker-outline passes (absent in papers saved before this existed: 1)
  card: { pressure: number; depth: number; passes: number };
}

function loadMyPapers(): MyPaper[] {
  try {
    const v = JSON.parse(lsGet(MY_PAPERS_KEY) ?? "[]") as MyPaper[];
    return Array.isArray(v) ? v.filter((p) => typeof p?.id === "string" && typeof p.name === "string") : [];
  } catch {
    return [];
  }
}

let myPapers: MyPaper[] = loadMyPapers();

function storeMyPapers() {
  try {
    localStorage.setItem(MY_PAPERS_KEY, JSON.stringify(myPapers));
  } catch {
    // storage unavailable: the paper types just won't be kept
  }
}

function isMyPaper(id: string): boolean {
  return myPapers.some((p) => p.id === id);
}

function myPaperToType(p: MyPaper): PaperType {
  const white = PAPER_TYPES[0];
  return {
    ...white,
    id: p.id,
    name: p.name,
    swatch: `hsl(${p.hue} 65% 62%)`,
    cutMaterial: { id: p.id, name: p.name, mediaId: white.cutMaterial.mediaId, speed: p.speed, pressure: p.pressure, autoBladeDepth: p.depth },
  };
}

// The paper types that come with the app can be renamed and removed too; that's kept as overrides.
const PAPER_OVERRIDES_KEY = "cameocut5.paperOverrides";
interface PaperOverrides {
  names: Record<string, string>;
  hidden: string[];
}

function loadPaperOverrides(): PaperOverrides {
  try {
    const v = JSON.parse(lsGet(PAPER_OVERRIDES_KEY) ?? "null") as Partial<PaperOverrides> | null;
    return { names: v?.names && typeof v.names === "object" ? v.names : {}, hidden: Array.isArray(v?.hidden) ? v.hidden : [] };
  } catch {
    return { names: {}, hidden: [] };
  }
}

let paperOverrides: PaperOverrides = loadPaperOverrides();

function storePaperOverrides() {
  const none = Object.keys(paperOverrides.names).length === 0 && paperOverrides.hidden.length === 0;
  lsSet(PAPER_OVERRIDES_KEY, none ? null : JSON.stringify(paperOverrides));
}

/** The built-in paper types as the user sees them: renamed ones renamed, deleted ones gone. */
function builtInPapers(): PaperType[] {
  return PAPER_TYPES.filter((p) => !paperOverrides.hidden.includes(p.id)).map((p) => (paperOverrides.names[p.id] ? { ...p, name: paperOverrides.names[p.id] } : p));
}

function allPaperTypes(): PaperType[] {
  return [...builtInPapers(), ...myPapers.map(myPaperToType)];
}

// Grouped so it's obvious which stocks are adhesive sticker sheets and which are plain paper.
function renderPaperGrid() {
  paperTypeGrid.innerHTML = "";
  const groups = [
    { title: "Adhesive sticker sheets", types: builtInPapers().filter((pt) => pt.adhesive) },
    { title: "Plain paper (no adhesive)", types: builtInPapers().filter((pt) => !pt.adhesive) },
    { title: "My papers", types: myPapers.map(myPaperToType) },
  ];
  for (const group of groups) {
    if (group.types.length === 0) continue;
    const title = document.createElement("div");
    title.className = "paper-group-title";
    title.textContent = group.title;
    paperTypeGrid.appendChild(title);
    group.types.forEach(addPaperSwatch);
  }
}

function addPaperSwatch(pt: PaperType) {
  const btn = document.createElement("button");
  btn.className = "paper-swatch" + (pt.id === state.paperTypeId ? " active" : "");
  btn.dataset.paperId = pt.id;
  const color = document.createElement("span");
  color.className = "paper-swatch-color";
  color.style.background = pt.swatch;
  const label = document.createElement("span");
  label.className = "paper-swatch-label";
  label.textContent = pt.name; // set as text: a name the user typed
  btn.append(color, label);
  btn.addEventListener("click", () => {
    state.paperTypeId = pt.id;
    applyPaperPreset(); // the settings remembered for this paper type, else its own speed, pressure and depth
    state.colorAdjust = null; // and its own colour starting point (darker for holographic)
    paperTypeGrid.querySelectorAll(".paper-swatch").forEach((el) => el.classList.toggle("active", el === btn));
    recompute();
  });
  paperTypeGrid.appendChild(btn);
}
if (!allPaperTypes().some((p) => p.id === state.paperTypeId)) state.paperTypeId = allPaperTypes()[0]?.id ?? PAPER_TYPES[0].id;
renderPaperGrid();

// localStorage can throw (blocked storage); these never do.
function lsGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function lsSet(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // not kept: nothing else depends on it
  }
}

// ---- helpers ----
function uid(): string {
  return Math.random().toString(36).slice(2, 10);
}

function readAsDataURL(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function mmToIn(mm: number): number {
  return mm / MM_PER_IN;
}
function inToMm(inch: number): number {
  return inch * MM_PER_IN;
}
function fmtIn(mm: number): string {
  return mmToIn(mm).toFixed(2);
}

// Speed, pressure and depth the user asked to remember for a paper type ("Remember for this paper"),
// kept in this browser. Choosing the paper type brings them back.
const PRESETS_KEY = "cameocut5.paperPresets";
interface PaperPreset {
  speed: number;
  pressure: number;
  depth: number;
  passes?: number;
  card?: { pressure: number; depth: number; passes: number };
}

function loadPresets(): Record<string, PaperPreset> {
  try {
    return JSON.parse(lsGet(PRESETS_KEY) ?? "{}") as Record<string, PaperPreset>;
  } catch {
    return {};
  }
}

function storePresets(p: Record<string, PaperPreset>) {
  try {
    localStorage.setItem(PRESETS_KEY, JSON.stringify(p));
  } catch {
    // storage unavailable: the preset just won't stick
  }
}

function applyPaperPreset() {
  const mine = myPapers.find((p) => p.id === state.paperTypeId);
  const pr = mine ? undefined : loadPresets()[state.paperTypeId];
  state.cutSpeed = pr?.speed ?? null; // for a paper of the user's own these are the paper's own values
  state.cutPressure = pr?.pressure ?? null;
  state.cutDepth = pr?.depth ?? null;
  state.cutPasses = mine?.passes ?? pr?.passes ?? 1;
  // A paper with no saved card settings gets the gentle defaults, never the last paper's values.
  const card = mine?.card ?? pr?.card ?? DEFAULT_CARD_CUT;
  state.cardPressure = card.pressure;
  state.cardDepth = card.depth;
  state.cardPasses = card.passes;
}

function currentSettingsSnapshot() {
  const m = currentCutMaterial();
  return { speed: m.speed, pressure: m.pressure, depth: m.autoBladeDepth, passes: state.cutPasses, card: { pressure: state.cardPressure, depth: state.cardDepth, passes: state.cardPasses } };
}

/** Cut settings for the selected paper type, with the speed, pressure and depth sliders' choices if they've been moved. */
function currentCutMaterial() {
  const m = currentPaperType().cutMaterial;
  return { ...m, speed: state.cutSpeed ?? m.speed, pressure: state.cutPressure ?? m.pressure, autoBladeDepth: state.cutDepth ?? m.autoBladeDepth };
}

/** Colour adjustment for the artwork: the sliders' values if moved, else the paper type's default. */
function currentColorAdjust(): ColorAdjust {
  return state.colorAdjust ?? currentPaperType().colorAdjust ?? NO_COLOR_ADJUST;
}

function currentPaperType(): PaperType {
  return allPaperTypes().find((p) => p.id === state.paperTypeId) ?? allPaperTypes()[0] ?? PAPER_TYPES[0];
}

function currentSheet(): SheetSize {
  return SHEET_SIZES[state.sheetIndex];
}

function currentRegmarkStyle(): false | "standard" | "four_corner" {
  return state.regmarksEnabled ? state.regmarkStyle : false;
}

function selectedDesign(): StickerDesign | null {
  return state.designs.find((d) => d.id === state.selectedDesignId) ?? null;
}

/** Every selected sticker, the main one first. */
function selectedDesigns(): StickerDesign[] {
  const main = selectedDesign();
  if (!main) return [];
  return [main, ...state.alsoSelectedIds.map((id) => state.designs.find((d) => d.id === id)).filter((d): d is StickerDesign => !!d && d !== main)];
}

/** Selects just this sticker (or nothing). */
function selectOnly(id: string | null) {
  state.selectedDesignId = id;
  state.alsoSelectedIds = [];
}

/**
 * Adds a sticker to the selection, or takes it out if it's in it. The one added becomes the main
 * selection; taking the main one out hands that to the next selected sticker.
 */
function toggleSelected(id: string) {
  const main = state.selectedDesignId;
  if (id === main) {
    if (state.alsoSelectedIds.length > 0) state.selectedDesignId = state.alsoSelectedIds.shift()!;
  } else if (state.alsoSelectedIds.includes(id)) {
    state.alsoSelectedIds = state.alsoSelectedIds.filter((x) => x !== id);
  } else {
    if (main) state.alsoSelectedIds.push(main);
    state.selectedDesignId = id;
  }
}

/** Whether a click should add to the selection rather than replace it. */
function isAddToSelection(e: MouseEvent): boolean {
  return e.metaKey || e.ctrlKey || e.shiftKey;
}

/** Where the main selected sticker's first copy sits on the sheet, for its handles. */
function firstPlacementOf(id: string | null): { x: number; y: number; rotated: boolean } | null {
  const p = state.lastPlacements.find((pp) => pp.id === id);
  return p ? { x: p.x, y: p.y, rotated: p.rotated } : null;
}

function renderOptionsFor(design: StickerDesign): RenderOptions {
  const pt = currentPaperType();
  return {
    imageDataUrl: design.imageDataUrl,
    borderColor: pt.exportColor,
    cutStrokeWidthMm: 0.15,
    showBorder: pt.showBorder,
    clipArtwork: !!design.imported, // Studio files often hold artwork with a solid background
    colorAdjust: currentColorAdjust(),
  };
}

/** Strips the physical "mm" unit suffix from an SVG's width/height so 1 SVG user-unit = 1 on-screen px pre-transform. */
function toScreenSVG(svgMarkup: string): string {
  return svgMarkup.replace(/width="([\d.]+)mm"/, 'width="$1"').replace(/height="([\d.]+)mm"/, 'height="$1"');
}

function cardOptions(): CardOptions {
  return { mode: state.cardMode, borderMm: state.cardBorderMm, square: state.cardSquare, fixedWmm: state.cardWidthMm, fixedHmm: state.cardHeightMm };
}

/** The gap packing uses between stickers (or between cards, when backing cards are on, which mustn't share a cut line). */
function packGapMm(): number {
  return state.backingCards ? Math.max(state.gapMm, 1) : state.gapMm;
}

/** The squares around the registration marks that stickers keep out of. */
function markZones(sheet: SheetSize): KeepoutRect[] {
  return state.regmarksEnabled ? getRegmarkKeepoutRects(sheet.widthMm, sheet.heightMm, state.regmarkStyle === "four_corner") : [];
}

/** A sticker as placed, with the backing card around it. */
function cardSpecFor(design: DesignResult, x: number, y: number, rotated: boolean): CardSpec {
  const w = rotated ? design.actualHmm : design.actualWmm;
  const h = rotated ? design.actualWmm : design.actualHmm;
  // The packer turns the card's box a quarter turn; working from the swapped sticker size instead
  // would give a square sticker the wrong way round.
  const base = cardSize(design.actualWmm, design.actualHmm, cardOptions());
  const card = rotated ? { w: base.h, h: base.w } : base;
  return { sticker: { x, y, w, h }, card: { x: x - (card.w - w) / 2, y: y - (card.h - h) / 2, w: card.w, h: card.h } };
}

/** How far a card reaches past its sticker on each axis (both 0 with cards off). */
function cardReach(design: DesignResult, rotated = false): { ox: number; oy: number } {
  if (!state.backingCards) return { ox: 0, oy: 0 };
  const { sticker, card } = cardSpecFor(design, 0, 0, rotated);
  return { ox: sticker.x - card.x, oy: sticker.y - card.y };
}

/** The sheet as shown on screen: the printable SVG plus, when turned on, the no-cut zone overlay. */
function screenSheetSVG(sheetSvg: string, sheet: SheetSize): string {
  const marks = markZones(sheet);
  const zones = state.showNoCutZones ? noCutZonesSVG(sheet.widthMm, sheet.heightMm, packingMarginMm(), marks) : "";
  // Out-of-range stickers are always outlined, even with the zone shading turned off.
  const cards = state.backingCards ? cardsOverlaySVG(rangeCheck.cards, DEFAULT_CARD_RADIUS_MM, state.cardNotch) : "";
  return withNoCutZones(sheetSvg, zones + cards + rangeProblemsSVG(rangeCheck.rects, rangeCheck.problems));
}

/** Last range check of the sheet (see checkRange); read by the screen SVG and the cutter button. */
let rangeCheck: { rects: KeepoutRect[]; cards: CardSpec[]; problems: (RangeProblem | null)[]; count: number } = { rects: [], cards: [], problems: [], count: 0 };

/** Each placed sticker's box and, with backing cards on, the card around it, in mm and accounting for quarter turns. */
function placementSpecs(placements: MixedPlacement[]): CardSpec[] {
  return placements.flatMap((p) => {
    const d = state.designs.find((dd) => dd.id === p.id)?.design;
    return d ? [cardSpecFor(d, p.x, p.y, p.rotated)] : [];
  });
}

function checkRange(placements: MixedPlacement[], sheet: SheetSize) {
  const specs = placementSpecs(placements);
  // With cards on it's the card that has to stay inside the cuttable area, not just the sticker.
  const rects = specs.map((c) => (state.backingCards ? c.card : c.sticker));
  const problems = findRangeProblems(rects, sheet.widthMm, sheet.heightMm, packingMarginMm(), markZones(sheet));
  rangeCheck = { rects, cards: specs, problems, count: problems.filter(Boolean).length };
}

function maxStickerDimMm(): number {
  const sheet = currentSheet();
  return Math.min(sheet.widthMm, sheet.heightMm) - 2 * packingMarginMm();
}

/**
 * Sheet-edge margin for packing. With registration marks on, the cutter can only cut inside the
 * area bounded by the marks (they sit REGMARK_ORIGIN_MM in from every edge), so stickers keep a
 * little further in than that; the corner keepouts separately keep art clear of the marks.
 */
function packingMarginMm(): number {
  return state.regmarksEnabled ? Math.max(state.sheetMarginMm, REGMARK_ORIGIN_MM + 2) : state.sheetMarginMm;
}

/** Resolves placements to renderable SheetItems, in the same order. */
function sheetItemsFor(placements: MixedPlacement[]): SheetItem[] {
  return placements
    .map((p) => {
      const d = state.designs.find((dd) => dd.id === p.id);
      if (!d || !d.design) return null;
      return { design: d.design, x: p.x, y: p.y, rotated: p.rotated, opts: renderOptionsFor(d) } as SheetItem;
    })
    .filter((x): x is SheetItem => x !== null);
}

/** A pinned sticker's bounding box on the sheet. */
function pinnedRect(d: StickerDesign): KeepoutRect {
  return { x: d.pinned!.x, y: d.pinned!.y, w: d.design!.actualWmm, h: d.design!.actualHmm };
}


/**
 * Moves pinned stickers the least distance that puts them inside the area the cutter can reach
 * and clear of the registration marks. Studio files often have art a few mm from the page edge,
 * outside what the marks calibrate, and there's nothing for the user to decide: it just goes
 * where it can be cut. Returns how many moved.
 */
function fitPinnedToSheet(sheet: SheetSize): number {
  const marks = markZones(sheet);
  let moved = 0;
  for (const d of state.designs) {
    if (!d.pinned) continue;
    const w = d.design?.actualWmm ?? d.widthMm;
    const h = d.design?.actualHmm ?? d.heightMm;
    // With backing cards on it's the card that has to fit, so nudge that and put the sticker back inside it.
    const { ox, oy } = d.design ? cardReach(d.design) : { ox: 0, oy: 0 };
    const at = nudgeIntoArea({ x: d.pinned.x - ox, y: d.pinned.y - oy, w: w + 2 * ox, h: h + 2 * oy }, sheet, packingMarginMm(), marks);
    if (Math.abs(at.x + ox - d.pinned.x) > 1e-9 || Math.abs(at.y + oy - d.pinned.y) > 1e-9) {
      d.pinned = { x: at.x + ox, y: at.y + oy };
      moved++;
    }
  }
  return moved;
}

/**
 * Lays the current designs out on the current sheet and resolves each placement to a renderable
 * SheetItem. Pinned stickers stay where they are; the rest are packed into the space around them.
 */
function computeSheetItems(sheet: SheetSize, copiesOverride?: { ids: Set<string>; copies: number }): { placements: MixedPlacement[]; items: SheetItem[] } {
  fitPinnedToSheet(sheet);
  const ready = state.designs.filter((d) => d.design);
  const pinned = ready.filter((d) => d.pinned);
  // With backing cards on the packer places whole cards (each sticker's card-sized box), so they
  // can't overlap; the sticker is then moved to the middle of its card.
  const boxFor = (d: StickerDesign) => (state.backingCards ? cardSize(d.design!.actualWmm, d.design!.actualHmm, cardOptions()) : { w: d.design!.actualWmm, h: d.design!.actualHmm });
  const copiesOf = (d: StickerDesign) => (state.fillMode === "single" ? Math.max(1, Math.floor(copiesOverride?.ids.has(d.id) ? copiesOverride.copies : (d.copies ?? 1))) : 1);
  const mixedItems = ready
    .filter((d) => !d.pinned)
    .flatMap((d) => {
      const { w, h } = boxFor(d);
      return Array.from({ length: copiesOf(d) }, () => ({ id: d.id, widthMm: w, heightMm: h }));
    });
  // Registration marks only occupy small squares at their corners, not a full-width/height band —
  // route packing around just those squares rather than shrinking the whole usable area from
  // every edge (see getRegmarkKeepoutRects).
  const keepouts = markZones(sheet);
  for (const d of pinned) {
    const { ox, oy } = cardReach(d.design!);
    const r = pinnedRect(d);
    keepouts.push(stickerKeepout({ x: r.x - ox, y: r.y - oy, w: r.w + 2 * ox, h: r.h + 2 * oy }, packGapMm()));
  }
  const packed = packMixedSheet(sheet, mixedItems, packGapMm(), packingMarginMm(), state.fillMode, keepouts, state.allowRotation).map((p) => {
    const d = state.designs.find((dd) => dd.id === p.id)?.design;
    if (!d || !state.backingCards) return p;
    const { ox, oy } = cardReach(d, p.rotated);
    return { ...p, x: p.x + ox, y: p.y + oy };
  });
  const placements: MixedPlacement[] = [...pinned.map((d) => ({ id: d.id, x: d.pinned!.x, y: d.pinned!.y, rotated: false })), ...packed];
  return { placements, items: sheetItemsFor(placements) };
}

/** Problems with where pinned stickers sit, for the sheet summary; "" when there are none. */

/** Traces the sticker's artwork at its current size, or resizes the outline it was imported with. */
function buildDesign(d: StickerDesign, aspectLocked = d.aspectLocked, driveBy = d.driveBy): DesignResult {
  if (d.imported && !d.imported.traced) return scaleDesign(d.imported.base, d.widthMm, d.heightMm, aspectLocked, driveBy);
  return computeDesign(d.raw!, d.widthMm, d.heightMm, d.marginMm, aspectLocked, driveBy, d.preserveSharpCorners);
}

// ---- core recompute ----
function recompute() {
  for (const d of state.designs) {
    d.design = buildDesign(d);
    // Keep the stored target in sync with what was actually achieved, so the next edit (a drag,
    // another text-box change) starts from reality instead of a stale/approximate guess.
    d.widthMm = d.design.actualWmm;
    d.heightMm = d.design.actualHmm;
  }
  render();
}

// ---- rendering ----
const CARD_PRESETS_IN: Record<string, [number, number]> = { "2.5x3.5": [2.5, 3.5], "3x4": [3, 4], "4x6": [4, 6] };
let cardCustomChosen = false;

function cardPresetKey(): string {
  if (cardCustomChosen) return "custom";
  const long = Math.max(state.cardWidthMm, state.cardHeightMm) / 25.4;
  const short = Math.min(state.cardWidthMm, state.cardHeightMm) / 25.4;
  const hit = Object.entries(CARD_PRESETS_IN).find(([, [w, h]]) => Math.abs(Math.min(w, h) - short) < 0.01 && Math.abs(Math.max(w, h) - long) < 0.01);
  return hit ? hit[0] : "custom";
}

function renderCards() {
  cardsToggle.checked = state.backingCards;
  cardsOptions.hidden = !state.backingCards;
  cardModeToggle.querySelectorAll("button").forEach((b) => b.classList.toggle("active", (b as HTMLButtonElement).dataset.cardMode === state.cardMode));
  cardFitOptions.hidden = state.cardMode !== "fit";
  cardFixedOptions.hidden = state.cardMode !== "fixed";
  cardSquareToggle.checked = state.cardSquare;
  cardNotchToggle.checked = state.cardNotch;
  const key = cardPresetKey();
  cardPresetSelect.value = key;
  cardCustomRow.hidden = key !== "custom";
  if (document.activeElement !== cardWidthInput) cardWidthInput.value = (state.cardWidthMm / 25.4).toFixed(2);
  if (document.activeElement !== cardHeightInput) cardHeightInput.value = (state.cardHeightMm / 25.4).toFixed(2);
  cardBorderSlider.value = String(state.cardBorderMm);
  cardBorderValue.textContent = String(state.cardBorderMm);
  cardPressureSlider.value = String(state.cardPressure);
  cardPressureValue.textContent = String(state.cardPressure);
  cardDepthSlider.value = String(state.cardDepth);
  cardDepthValue.textContent = String(state.cardDepth);
  cardPassesSlider.value = String(state.cardPasses);
  cardPassesValue.textContent = String(state.cardPasses);
  const opts = cardOptions();
  const enlarged = state.designs.filter((d) => d.design && cardWasEnlarged(d.design.actualWmm, d.design.actualHmm, opts)).length;
  cardsNote.textContent = enlarged > 0 ? `${enlarged} sticker${enlarged === 1 ? "" : "s"} too big for the fixed size: bigger card.` : "";
  cardsNote.hidden = enlarged === 0;
}

function renderCopies() {
  const targets = selectedDesigns().filter((d) => !d.pinned);
  const usable = targets.length > 0;
  const sel = selectedDesign();
  copiesInput.disabled = copiesMinus.disabled = copiesPlus.disabled = !usable;
  fillStickerBtn.disabled = !usable || targets.some((d) => !d.design);
  if (document.activeElement !== copiesInput) copiesInput.value = String(sel?.copies ?? 1);
  let note = "";
  if (!sel) note = "Upload an image first.";
  else if (!usable) note = "Studio stickers are placed once.";
  else {
    const ids = new Set(targets.map((d) => d.id));
    const wanted = targets.reduce((n, d) => n + Math.max(1, d.copies ?? 1), 0);
    const placed = state.lastPlacements.filter((p) => ids.has(p.id)).length;
    if (placed < wanted) note = `Only ${placed} of ${wanted} fit.`;
  }
  copiesNote.textContent = note;
  copiesNote.hidden = !note;
}

/** Sets the copies of every selected sticker (Studio ones are placed once). */
function setCopies(n: number) {
  const copies = Math.min(500, Math.max(1, Math.floor(n)));
  for (const d of selectedDesigns()) if (!d.pinned) d.copies = copies;
  recompute();
}

/**
 * Sets the selected stickers' copies to the most that fit on the sheet together with everything
 * else (and with backing cards, if on), by trying bigger and bigger counts. With several stickers
 * selected they all get the same number.
 */
function fillSheetWithSelected() {
  const targets = selectedDesigns().filter((d) => d.design && !d.pinned);
  if (targets.length === 0) return;
  const sheet = currentSheet();
  const ids = new Set(targets.map((d) => d.id));
  const boxArea = targets.reduce((n, d) => {
    const { w, h } = state.backingCards ? cardSize(d.design!.actualWmm, d.design!.actualHmm, cardOptions()) : { w: d.design!.actualWmm, h: d.design!.actualHmm };
    return n + Math.max(1, w * h);
  }, 0);
  const usableArea = Math.max(0, sheet.widthMm - 2 * packingMarginMm()) * Math.max(0, sheet.heightMm - 2 * packingMarginMm());
  let hi = Math.min(500, Math.floor(usableArea / boxArea) + 2);
  const others = state.designs.filter((d) => d.design && !ids.has(d.id)).reduce((n, d) => n + (d.pinned ? 1 : Math.max(1, d.copies ?? 1)), 0);
  const fits = (k: number): boolean => computeSheetItems(sheet, { ids, copies: k }).placements.length === others + k * targets.length;
  let lo = 0; // the most known to fit
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  setCopies(Math.max(1, lo));
}

// ---- cutting time estimate ----
const TIME_FACTOR_KEY = "cameocut5.timeFactor";
let lastSheetItems: SheetItem[] = [];

function timeFactor(): number {
  const v = parseFloat(lsGet(TIME_FACTOR_KEY) ?? "");
  return v > 0.2 && v < 5 ? v : 1;
}

function pathLengthMm(c: Contour): number {
  let n = 0;
  for (let i = 0; i < c.length; i++) {
    const a = c[i];
    const b = c[(i + 1) % c.length];
    n += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return n;
}

/** Seconds a sheet takes before the learned correction: setup, mark scan, then each pass at its speed. Speed is in cm/s. */
function estimateBaseSeconds(items: SheetItem[]): { kiss: number; cards: number; fixed: number } {
  const m = currentCutMaterial();
  const kissLen = items.reduce((n, it) => n + placedCutContours(it.design, it.x, it.y, it.rotated).reduce((k, c) => k + pathLengthMm(c), 0), 0);
  const perOutline = 0.6; // lifting, travelling and waiting for the cutter between packets
  const kiss = state.cutPasses * (kissLen / (Math.max(1, m.speed) * 10) + items.length * perOutline);
  let cards = 0;
  if (state.backingCards) {
    const cardLen = items.reduce((n, it) => n + pathLengthMm(cardContour(cardSpecFor(it.design, it.x, it.y, !!it.rotated), DEFAULT_CARD_RADIUS_MM, state.cardNotch)), 0);
    cards = state.cardPasses * (cardLen / (Math.max(1, m.speed) * 10) + items.length * perOutline) + 5;
  }
  const fixed = 15 + (state.regmarksEnabled ? 50 : 0); // setup and the (slow) mark scan don't scale with speed
  return { kiss, cards, fixed };
}

function fmtMinutes(sec: number): string {
  const min = Math.max(1, Math.round(sec / 60));
  return min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`;
}

function renderEstimate(items: SheetItem[], sheet: SheetSize) {
  if (items.length === 0) {
    cutEstimateEl.textContent = "";
    return;
  }
  const base = estimateBaseSeconds(items);
  const k = timeFactor();
  const total = base.fixed + (base.kiss + base.cards) * k;
  const used = rangeCheck.cards.reduce((n, c) => n + (state.backingCards ? c.card : c.sticker).w * (state.backingCards ? c.card : c.sticker).h, 0);
  const pct = Math.round((100 * used) / (sheet.widthMm * sheet.heightMm));
  const learned = lsGet(TIME_FACTOR_KEY) !== null;
  cutEstimateEl.textContent =
    `${items.length} sticker${items.length === 1 ? "" : "s"} on this sheet · ${pct}% of the page used · cutting about ${fmtMinutes(total)}` +
    (state.backingCards ? ` (kiss cut ${fmtMinutes(base.kiss * k)}, cards ${fmtMinutes(base.cards * k)})` : "") +
    (learned ? "" : " · rough guess until the first real cut teaches the app your cutter's speed");
}

/** After a real cut, corrects the estimate by how long it actually took. */
function learnCutTime(items: SheetItem[], actualSec: number) {
  const base = estimateBaseSeconds(items);
  const work = base.kiss + base.cards;
  if (work <= 0 || actualSec <= base.fixed) return;
  const measured = Math.min(4.9, Math.max(0.25, (actualSec - base.fixed) / work));
  const prev = lsGet(TIME_FACTOR_KEY) !== null ? timeFactor() : measured;
  try {
    localStorage.setItem(TIME_FACTOR_KEY, String((prev + measured) / 2));
  } catch {
    // storage unavailable: the estimate just stays a guess
  }
}

function render() {
  autosaver.schedule(); // every change ends in a render; the saver skips it when nothing it keeps changed
  historyNote();
  // paper/sheet/margin/gap/fillMode control mirrors
  syncSelectionControls();
  gapValue.textContent = state.gapMm.toFixed(1);
  const ca = currentColorAdjust();
  for (const k of COLOR_ADJUST_KEYS) {
    colorSliders[k].value = String(ca[k]);
    colorValues[k].textContent = ca[k] > 0 && k !== "paleTints" ? `+${ca[k]}` : String(ca[k]);
  }
  colorAdjustNote.textContent = state.colorAdjust ? "(custom)" : "(Paper Type default)";
  colorAdjustResetBtn.disabled = state.colorAdjust === null;
  sheetSelect.value = String(state.sheetIndex);
  rotateToggle.checked = state.allowRotation;
  noCutZonesToggle.checked = state.showNoCutZones;
  renderCards();
  regmarksToggle.checked = state.regmarksEnabled;
  renderMarksTip();
  regmarkStyleToggle.querySelectorAll("button").forEach((b) => {
    b.classList.toggle("active", (b as HTMLButtonElement).dataset.style === state.regmarkStyle);
  });

  const hasImages = state.designs.length > 0;
  dropzone.style.display = hasImages ? "none" : "flex";
  imageBlock.hidden = !hasImages;
  sizeBlock.hidden = !hasImages;
  zoomControls.hidden = !hasImages;
  thumbStrip.hidden = state.designs.length < 1;
  removeImageBtn.disabled = !hasImages;

  const sel = selectedDesign();
  renderThumbStrip();

  const sheet = currentSheet();
  const { placements, items } = computeSheetItems(sheet);
  state.lastPlacements = placements;
  renderCopies();
  checkRange(placements, sheet);
  lastSheetItems = items;
  renderEstimate(items, sheet);
  sheetCountBadge.textContent = String(placements.length);

  downloadSvgBtn.disabled = !hasImages;
  printBtn.disabled = !hasImages;
  renderStudio3();
  renderCutter();

  if (!hasImages) {
    summaryEl.textContent = "Upload an image to begin";
    summaryEl.classList.remove("summary-warning");
    viewportInner.innerHTML = "";
    overlayLayer.innerHTML = "";
    return;
  }

  if (state.activeTab === "design" && sel && sel.design) {
    if (state.needsRefit) refitCamera(sel.design.actualWmm, sel.design.actualHmm);
    const opts = renderOptionsFor(sel);
    viewportInner.innerHTML = toScreenSVG(buildSingleStickerSVG(sel.design, opts));
    applyCameraTransform();
    renderOverlay(sel);
    summaryEl.textContent = `${fmtIn(sel.design.actualWmm)} × ${fmtIn(sel.design.actualHmm)} in`;
    summaryEl.classList.remove("summary-warning");
  } else if (state.activeTab === "sheet") {
    if (state.needsRefit) refitCamera(sheet.widthMm, sheet.heightMm);
    viewportInner.innerHTML = toScreenSVG(screenSheetSVG(buildSheetSVG(items, sheet, currentRegmarkStyle()), sheet));
    applyCameraTransform();
    if (state.editingSelected && sel) {
      // A repack can reorder the copies, so stay on the one nearest where the selection was.
      const prev = state.editingPlacementXY;
      const distSq = (p: MixedPlacement) => (prev ? (p.x - prev.x) ** 2 + (p.y - prev.y) ** 2 : 0);
      const match = placements.filter((p) => p.id === sel.id).sort((a, b) => distSq(a) - distSq(b))[0];
      if (match) {
        state.editingPlacementXY = { x: match.x, y: match.y, rotated: match.rotated };
        renderOverlay(sel);
      } else {
        state.editingSelected = false;
        overlayLayer.innerHTML = "";
        renderAlsoSelectedOutlines();
      }
    } else {
      overlayLayer.innerHTML = "";
      renderAlsoSelectedOutlines();
    }
    const warning = rangeProblemsText(rangeCheck.problems);
    summaryEl.textContent = `${placements.length} pcs on ${sheet.name}${warning ? ` · ${warning}` : ""}`;
    summaryEl.classList.toggle("summary-warning", rangeCheck.count > 0);
  }
}

/** The value every item shares, or null when they differ (or there are none). */
function shared<T>(items: StickerDesign[], value: (d: StickerDesign) => T, same: (a: T, b: T) => boolean = (a, b) => a === b): T | null {
  if (items.length === 0) return null;
  const first = value(items[0]);
  return items.every((d) => same(value(d), first)) ? first : null;
}

/** Whether an imported sticker's artwork has nothing to trace, so it keeps its file's outline. */
function isUntraceable(d: StickerDesign): boolean {
  return !!d.imported && !d.raw;
}

/** The side-panel fields that follow the selection: its name, size and margin (shared, or blank when they differ). */
function syncSelectionControls() {
  const sel = selectedDesign();
  const all = selectedDesigns();
  const many = all.length > 1;
  fileNameEl.textContent = many ? `${all.length} stickers selected` : sel ? sel.fileName : "—";
  removeImageBtn.textContent = many ? `Remove ${all.length}` : "Remove";
  syncSizeInputs(sel);

  // An imported sticker keeps the outline it came with until its margin is changed; artwork with
  // neither a transparent nor a plain background has nothing to trace, so it always keeps it.
  const traceable = all.filter((d) => !isUntraceable(d));
  const margin = all.length ? shared(traceable.length ? traceable : all, (d) => d.marginMm) : state.marginMm;
  if (document.activeElement !== marginInput) marginInput.value = margin === null ? "" : margin.toFixed(1);
  marginInput.placeholder = margin === null ? "mixed" : "";
  marginSlider.value = String(margin ?? sel?.marginMm ?? state.marginMm);
  const sharp = all.length ? shared(all, (d) => d.preserveSharpCorners) : state.preserveSharpCorners;
  sharpCornersToggle.checked = sharp ?? false;
  sharpCornersToggle.indeterminate = sharp === null;
  const untraceable = all.length > 0 && traceable.length === 0;
  marginInput.disabled = marginSlider.disabled = sharpCornersToggle.disabled = untraceable;
  const locked = all.length - traceable.length;
  marginForEl.textContent = many
    ? `for ${all.length} stickers${locked > 0 ? ` (${locked === 1 ? "1 keeps the outline from its" : `${locked} keep the outlines from their`} .studio3 file: nothing to trace)` : ""}`
    : untraceable
      ? "— this sticker keeps the outline from its .studio3 file: its artwork has no transparent or plain background to trace around"
      : sel?.imported && !sel.imported.traced
        ? "— changing it re-traces this sticker's outline from its artwork"
        : sel && state.designs.length > 1
          ? `for ${sel.fileName}`
          : "";
}

/**
 * Foil and film stocks: one short line under Print saying how to make the marks readable before
 * the sheet is printed, which opens to the reason. Kept to a line because the bottom bar is pinned
 * under the side panel: a tall one leaves no room to reach the panel's controls.
 */
function renderMarksTip() {
  const tip = state.regmarksEnabled ? currentPaperType().marksTip : undefined;
  marksTipEl.hidden = !tip;
  if (!tip || marksTipEl.dataset.summary === tip.summary) return; // rebuilt only when it changes, so an opened one stays open
  marksTipEl.dataset.summary = tip.summary;
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = tip.summary;
  const detail = document.createElement("div");
  detail.textContent = tip.detail;
  details.append(summary, detail);
  marksTipEl.replaceChildren(details);
}

function renderStudio3() {
  exportStudio3Btn.disabled = state.lastPlacements.length === 0;
  exportStudio3Btn.title = state.studio3
    ? `Save ${state.studio3.fileName} with the stickers on the sheet as they are now`
    : "Save the sheet as a Silhouette Studio file";
  studio3StatusEl.hidden = !state.studio3Status;
  studio3StatusEl.textContent = state.studio3Status?.text ?? "";
  studio3StatusEl.classList.toggle("cutter-error", !!state.studio3Status?.error);
}

function renderThumbStrip() {
  thumbStrip.innerHTML = "";
  state.designs.forEach((d) => {
    const thumb = document.createElement("div");
    const selected = d.id === state.selectedDesignId || state.alsoSelectedIds.includes(d.id);
    thumb.className = "thumb" + (selected ? " active" : "");
    thumb.title = "Click to select; ⌘, Ctrl or ⇧-click to select several";
    thumb.style.backgroundImage = `url(${d.imageDataUrl})`;
    thumb.addEventListener("click", (e) => {
      if (isAddToSelection(e)) {
        toggleSelected(d.id);
        if (state.activeTab === "sheet") {
          state.editingSelected = true;
          state.editingPlacementXY = firstPlacementOf(state.selectedDesignId);
        }
      } else {
        selectOnly(d.id);
        state.editingSelected = false;
        state.needsRefit = true;
      }
      render();
    });
    const removeBtn = document.createElement("button");
    removeBtn.className = "thumb-remove";
    removeBtn.textContent = "×";
    removeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      removeDesign(d.id);
    });
    thumb.appendChild(removeBtn);
    thumbStrip.appendChild(thumb);
  });

  const addTile = document.createElement("button");
  addTile.className = "thumb thumb-add";
  addTile.title = "Add more stickers";
  addTile.textContent = "+";
  addTile.addEventListener("click", () => fileInput.click());
  thumbStrip.appendChild(addTile);
}

// ---- size fields (width/height text boxes + aspect lock) ----
function syncSizeInputs(design: StickerDesign | null) {
  if (!design || !design.design) return;
  // With several selected, a field shows the size they share (to the hundredth of an inch shown), or is blank.
  const all = selectedDesigns().filter((d) => d.design);
  const inches = (mm: number) => mmToIn(mm).toFixed(2);
  const w = shared(all, (d) => inches(d.design!.actualWmm));
  const h = shared(all, (d) => inches(d.design!.actualHmm));
  // Don't stomp on whichever field the user is actively typing into.
  if (document.activeElement !== widthInput) widthInput.value = w ?? "";
  if (document.activeElement !== heightInput) heightInput.value = h ?? "";
  widthInput.placeholder = w === null ? "mixed" : "";
  heightInput.placeholder = h === null ? "mixed" : "";
  lockAspectBtn.setAttribute("aria-pressed", String(design.aspectLocked));
  lockIconClosed.toggleAttribute("hidden", !design.aspectLocked);
  lockIconOpen.toggleAttribute("hidden", design.aspectLocked);
}

// Size applies to every selected sticker: each gets the width (or height) typed, and keeps its own shape if locked.
widthInput.addEventListener("input", () => {
  const all = selectedDesigns();
  if (all.length === 0) return;
  const v = parseFloat(widthInput.value);
  if (!Number.isFinite(v) || v <= 0) return;
  for (const design of all) {
    design.widthMm = clamp(inToMm(v), MIN_SIZE_MM, maxStickerDimMm());
    design.driveBy = "width"; // hit width exactly; height (if locked) follows the true geometry
  }
  recompute();
});

heightInput.addEventListener("input", () => {
  const all = selectedDesigns();
  if (all.length === 0) return;
  const v = parseFloat(heightInput.value);
  if (!Number.isFinite(v) || v <= 0) return;
  for (const design of all) {
    design.heightMm = clamp(inToMm(v), MIN_SIZE_MM, maxStickerDimMm());
    design.driveBy = "height"; // hit height exactly; width (if locked) follows the true geometry
  }
  recompute();
});

lockAspectBtn.addEventListener("click", () => {
  const main = selectedDesign();
  if (!main) return;
  const locked = !main.aspectLocked;
  for (const design of selectedDesigns()) {
    design.aspectLocked = locked;
    // Re-locking: hold width fixed and let height snap back to the true proportional geometry.
    if (locked) design.driveBy = "width";
  }
  if (locked) recompute();
  else render();
});

// ---- camera / pan / zoom ----
function refitCamera(contentWmm: number, contentHmm: number) {
  const rect = previewHost.getBoundingClientRect();
  state.camera = fitCamera(rect.width, rect.height, contentWmm, contentHmm);
  state.fitScale = state.camera.scale;
  state.needsRefit = false;
}

function applyCameraTransform() {
  const cam = state.camera;
  viewportInner.style.transform = `translate(${cam.tx}px, ${cam.ty}px) scale(${cam.scale})`;
}

function zoomStep(factor: number, atX?: number, atY?: number) {
  const rect = previewHost.getBoundingClientRect();
  const cx = atX ?? rect.width / 2;
  const cy = atY ?? rect.height / 2;
  state.camera = zoomAt(state.camera, cx, cy, factor, state.fitScale * 0.25, state.fitScale * 4);
  applyCameraTransform();
  repositionOverlay();
}

previewHost.addEventListener("wheel", (e) => {
  if (state.designs.length === 0) return;
  e.preventDefault();
  const rect = previewHost.getBoundingClientRect();
  const factor = Math.exp(-e.deltaY * 0.0015);
  zoomStep(factor, e.clientX - rect.left, e.clientY - rect.top);
}, { passive: false });

zoomInBtn.addEventListener("click", () => zoomStep(1.25));
zoomOutBtn.addEventListener("click", () => zoomStep(0.8));
zoomFitBtn.addEventListener("click", () => {
  state.needsRefit = true;
  render();
});

window.addEventListener("keydown", (e) => {
  const tag = (e.target as HTMLElement)?.tagName;
  if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
  const browserShortcut = (e.ctrlKey || e.metaKey || e.altKey) && ["+", "=", "-", "_", "0"].includes(e.key); // Ctrl+0 etc. zoom the page, not the sheet
  if (browserShortcut) return;
  if (e.key === "+" || e.key === "=") zoomStep(1.25);
  else if (e.key === "-" || e.key === "_") zoomStep(0.8);
  else if (e.key === "0") {
    state.needsRefit = true;
    render();
  } else if ((e.key === "Delete" || e.key === "Backspace") && state.editingSelected && state.selectedDesignId) {
    e.preventDefault();
    const ids = selectedDesigns().map((d) => d.id);
    if (ids.length > 1 && !confirm(`Remove the ${ids.length} selected stickers?`)) return;
    removeDesigns(ids);
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a" && state.designs.length > 0) {
    e.preventDefault();
    selectAll();
    render();
  } else if (e.key === "Escape" && state.alsoSelectedIds.length > 0) {
    state.alsoSelectedIds = [];
    render();
  }
});

window.addEventListener("resize", () => {
  setPanelWidth(controlPanel.getBoundingClientRect().width, false); // first: the sheet is fitted to what's left
  state.needsRefit = true;
  render();
});

// ---- pan + select + drag-resize (pointer handling on the preview host) ----
let panPointerId: number | null = null;
let panLast = { x: 0, y: 0 };

function hitTestPlacement(mmX: number, mmY: number): MixedPlacement | null {
  for (const p of state.lastPlacements) {
    const d = state.designs.find((dd) => dd.id === p.id);
    if (!d || !d.design) continue;
    const w = p.rotated ? d.design.actualHmm : d.design.actualWmm;
    const h = p.rotated ? d.design.actualWmm : d.design.actualHmm;
    if (mmX >= p.x && mmX <= p.x + w && mmY >= p.y && mmY <= p.y + h) {
      return p;
    }
  }
  return null;
}

previewHost.addEventListener("pointerdown", (e) => {
  if (state.designs.length === 0) return;
  const target = e.target as HTMLElement;
  if (target.closest(".resize-handle") || target.closest(".dim-readout") || target.closest(".delete-btn")) return; // handled elsewhere

  const rect = previewHost.getBoundingClientRect();

  if (state.activeTab === "design") {
    const svgEl = viewportInner.querySelector("svg");
    if (svgEl && svgEl.contains(target)) {
      state.editingSelected = true;
      renderOverlay(selectedDesign());
      return;
    }
  } else {
    const [mmX, mmY] = screenToMm(state.camera, e.clientX - rect.left, e.clientY - rect.top);
    const hit = hitTestPlacement(mmX, mmY);
    if (hit) {
      const adding = isAddToSelection(e);
      if (adding) toggleSelected(hit.id);
      else if (hit.id !== state.selectedDesignId || state.alsoSelectedIds.length > 0) selectOnly(hit.id);
      state.editingSelected = true;
      state.editingPlacementXY = state.selectedDesignId === hit.id ? { x: hit.x, y: hit.y, rotated: hit.rotated } : firstPlacementOf(state.selectedDesignId);
      const sel = selectedDesign();
      syncSelectionControls();
      renderOverlay(sel);
      renderThumbStrip();
      if (!adding && sel?.pinned) startMove(e, sel);
      return;
    }
  }

  // background click/drag: deselect + pan
  if (state.editingSelected) {
    state.editingSelected = false;
    overlayLayer.innerHTML = "";
  }
  panPointerId = e.pointerId;
  panLast = { x: e.clientX, y: e.clientY };
  previewHost.classList.add("panning");
  previewHost.setPointerCapture(e.pointerId);
});

previewHost.addEventListener("pointermove", (e) => {
  if (panPointerId !== e.pointerId) return;
  const dx = e.clientX - panLast.x;
  const dy = e.clientY - panLast.y;
  panLast = { x: e.clientX, y: e.clientY };
  state.camera = panBy(state.camera, dx, dy);
  applyCameraTransform();
  repositionOverlay();
});

function endPan(e: PointerEvent) {
  if (panPointerId !== e.pointerId) return;
  panPointerId = null;
  previewHost.classList.remove("panning");
}
previewHost.addEventListener("pointerup", endPan);
previewHost.addEventListener("pointercancel", endPan);

// ---- selection overlay: outline + corner handles + dimension readout ----
const HANDLE_DEFS = [
  { cls: "nw", corner: [0, 0] as [number, number], anchor: [1, 1] as [number, number] },
  { cls: "ne", corner: [1, 0] as [number, number], anchor: [0, 1] as [number, number] },
  { cls: "se", corner: [1, 1] as [number, number], anchor: [0, 0] as [number, number] },
  { cls: "sw", corner: [0, 1] as [number, number], anchor: [1, 0] as [number, number] },
];

function renderOverlay(design: StickerDesign | null) {
  overlayLayer.innerHTML = "";
  renderAlsoSelectedOutlines();
  if (!design || !design.design) return;
  if (!state.editingSelected) return;
  if (state.activeTab === "sheet" && !state.editingPlacementXY) return;

  const offset = state.activeTab === "sheet" ? state.editingPlacementXY! : { x: 0, y: 0, rotated: false };
  const w = offset.rotated ? design.design.actualHmm : design.design.actualWmm;
  const h = offset.rotated ? design.design.actualWmm : design.design.actualHmm;
  const [x0, y0] = mmToScreen(state.camera, offset.x, offset.y);
  const [x1, y1] = mmToScreen(state.camera, offset.x + w, offset.y + h);

  const outline = document.createElement("div");
  outline.className = "selection-outline";
  outline.style.left = `${x0}px`;
  outline.style.top = `${y0}px`;
  outline.style.width = `${x1 - x0}px`;
  outline.style.height = `${y1 - y0}px`;
  overlayLayer.appendChild(outline);

  HANDLE_DEFS.forEach((hd) => {
    const hx = hd.corner[0] === 0 ? x0 : x1;
    const hy = hd.corner[1] === 0 ? y0 : y1;
    const handle = document.createElement("div");
    handle.className = `resize-handle ${hd.cls}`;
    handle.style.left = `${hx}px`;
    handle.style.top = `${hy}px`;
    handle.addEventListener("pointerdown", (e) => startResize(e, design, hd));
    overlayLayer.appendChild(handle);
  });

  const deleteBtn = document.createElement("button");
  deleteBtn.className = "delete-btn";
  deleteBtn.title = "Delete this sticker (or press Delete)";
  deleteBtn.textContent = "×";
  deleteBtn.style.left = `${x1}px`;
  deleteBtn.style.top = `${y0}px`;
  deleteBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
  deleteBtn.addEventListener("click", () => removeDesign(design.id));
  overlayLayer.appendChild(deleteBtn);

  renderDimReadout(design, (x0 + x1) / 2, y1);
}

/** A dashed outline on the sheet around every copy of each sticker selected along with the main one. */
function renderAlsoSelectedOutlines() {
  if (state.activeTab !== "sheet" || state.alsoSelectedIds.length === 0) return;
  for (const p of state.lastPlacements) {
    if (!state.alsoSelectedIds.includes(p.id)) continue;
    const d = state.designs.find((dd) => dd.id === p.id);
    if (!d?.design) continue;
    const w = p.rotated ? d.design.actualHmm : d.design.actualWmm;
    const h = p.rotated ? d.design.actualWmm : d.design.actualHmm;
    const [x0, y0] = mmToScreen(state.camera, p.x, p.y);
    const [x1, y1] = mmToScreen(state.camera, p.x + w, p.y + h);
    const outline = document.createElement("div");
    outline.className = "selection-outline also-selected";
    outline.style.left = `${x0}px`;
    outline.style.top = `${y0}px`;
    outline.style.width = `${x1 - x0}px`;
    outline.style.height = `${y1 - y0}px`;
    overlayLayer.appendChild(outline);
  }
}

function renderDimReadout(design: StickerDesign, screenX: number, screenY: number) {
  const existing = overlayLayer.querySelector(".dim-readout");
  if (existing) existing.remove();

  const rect = previewHost.getBoundingClientRect();
  const clampedX = clamp(screenX, 60, rect.width - 60);

  const pill = document.createElement("div");
  pill.className = "dim-readout";
  pill.style.left = `${clampedX}px`;
  pill.style.top = `${screenY}px`;

  // Show the size actually achieved (post exact-fit correction), matching the bottom summary,
  // not the raw target — they can differ slightly once the aspect-preserving fit is applied.
  const wIn = mmToIn(design.design?.actualWmm ?? design.widthMm);
  const hIn = mmToIn(design.design?.actualHmm ?? design.heightMm);
  pill.textContent = `${wIn.toFixed(2)} × ${hIn.toFixed(2)} in`;

  pill.addEventListener("pointerdown", (e) => e.stopPropagation());
  pill.addEventListener("click", () => {
    pill.innerHTML = "";
    const wInput = document.createElement("input");
    wInput.type = "number";
    wInput.min = "0.25";
    wInput.step = "0.05";
    wInput.value = wIn.toFixed(2);
    pill.appendChild(wInput);
    pill.append(" × ");
    const hSpan = document.createElement("span");
    hSpan.textContent = hIn.toFixed(2);
    pill.appendChild(hSpan);
    pill.append(" in");
    wInput.focus();
    wInput.select();

    function commit() {
      const v = parseFloat(wInput.value);
      if (Number.isFinite(v) && v > 0) {
        design.widthMm = clamp(inToMm(v), MIN_SIZE_MM, maxStickerDimMm());
        design.driveBy = "width";
        recompute();
        state.editingSelected = true;
        renderOverlay(design);
      }
    }
    wInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") commit();
      if (e.key === "Escape") {
        state.editingSelected = true;
        renderOverlay(design);
      }
    });
    wInput.addEventListener("blur", commit);
  });

  overlayLayer.appendChild(pill);
}

function repositionOverlay() {
  if (!state.editingSelected) return;
  renderOverlay(selectedDesign());
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

// ---- corner-drag resize ----
function startResize(e: PointerEvent, design: StickerDesign, hd: (typeof HANDLE_DEFS)[number]) {
  e.stopPropagation();
  e.preventDefault();
  if (!design.design) return;

  const offset = state.activeTab === "sheet" ? state.editingPlacementXY! : { x: 0, y: 0, rotated: false };
  const w0 = offset.rotated ? design.design.actualHmm : design.design.actualWmm;
  const h0 = offset.rotated ? design.design.actualWmm : design.design.actualHmm;
  const anchorMm: [number, number] = [offset.x + hd.anchor[0] * w0, offset.y + hd.anchor[1] * h0];
  const originalCornerMm: [number, number] = [offset.x + hd.corner[0] * w0, offset.y + hd.corner[1] * h0];
  const originalDist = Math.hypot(originalCornerMm[0] - anchorMm[0], originalCornerMm[1] - anchorMm[1]);
  const widthAtStart = design.widthMm;
  const heightAtStart = design.heightMm;
  const rect = previewHost.getBoundingClientRect();
  const sheetAtStart = currentSheet();

  function onMove(ev: PointerEvent) {
    const sx = ev.clientX - rect.left;
    const sy = ev.clientY - rect.top;
    const [mmX, mmY] = screenToMm(state.camera, sx, sy);
    const dist = Math.hypot(mmX - anchorMm[0], mmY - anchorMm[1]);
    const factor = originalDist > 0 ? dist / originalDist : 1;

    const maxMm = maxStickerDimMm();
    let newW = widthAtStart * factor;
    let newH = heightAtStart * factor;
    const dominant = Math.max(newW, newH);
    if (dominant > maxMm) {
      const clampFactor = maxMm / dominant;
      newW *= clampFactor;
      newH *= clampFactor;
    }
    if (Math.min(newW, newH) < MIN_SIZE_MM) {
      const upFactor = MIN_SIZE_MM / Math.min(newW, newH);
      newW *= upFactor;
      newH *= upFactor;
    }

    design.widthMm = newW;
    design.heightMm = newH;
    design.design = buildDesign(design, true, "width");
    if (design.pinned && state.activeTab === "sheet") {
      // Nothing repacks a pinned sticker, so the corner opposite the handle is held where it is.
      movePinned(design, anchorMm[0] - hd.anchor[0] * design.design.actualWmm, anchorMm[1] - hd.anchor[1] * design.design.actualHmm);
    }

    // Live feedback: redraw in place without re-packing the sheet (positions would otherwise
    // jump around mid-drag as siblings reflow) — the real repack happens once on release.
    if (state.activeTab === "design") {
      viewportInner.innerHTML = toScreenSVG(buildSingleStickerSVG(design.design, renderOptionsFor(design)));
    } else {
      viewportInner.innerHTML = toScreenSVG(screenSheetSVG(buildSheetSVG(sheetItemsFor(state.lastPlacements), sheetAtStart, currentRegmarkStyle()), sheetAtStart));
    }
    applyCameraTransform();
    renderOverlay(design);
  }

  function onUp(ev: PointerEvent) {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    (ev.target as Element)?.releasePointerCapture?.(ev.pointerId);
    recompute(); // re-packs the sheet (if applicable) and re-renders + re-anchors the overlay
  }

  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
}

// ---- drag a pinned sticker around the sheet ----
/** Moves a pinned sticker, keeping the sheet's current layout and the selection overlay in step. */
function movePinned(design: StickerDesign, x: number, y: number) {
  design.pinned = { x, y };
  const placement = state.lastPlacements.find((p) => p.id === design.id);
  if (placement) {
    placement.x = x;
    placement.y = y;
  }
  if (state.selectedDesignId === design.id && state.editingPlacementXY) state.editingPlacementXY = { x, y, rotated: false };
}

function startMove(e: PointerEvent, design: StickerDesign) {
  if (!design.pinned || !design.design) return;
  e.preventDefault();
  const index = state.lastPlacements.findIndex((p) => p.id === design.id);
  const rect = previewHost.getBoundingClientRect();
  const sheet = currentSheet();
  const [startX, startY] = screenToMm(state.camera, e.clientX - rect.left, e.clientY - rect.top);
  const from = design.pinned;
  // Inside the area the cutter can reach: the same limit fitPinnedToSheet puts it back within.
  const margin = packingMarginMm();
  const { ox, oy } = cardReach(design.design);
  const minX = margin + ox;
  const minY = margin + oy;
  const maxX = Math.max(minX, sheet.widthMm - margin - design.design.actualWmm - ox);
  const maxY = Math.max(minY, sheet.heightMm - margin - design.design.actualHmm - oy);
  let moved = false;

  function onMove(ev: PointerEvent) {
    const [mmX, mmY] = screenToMm(state.camera, ev.clientX - rect.left, ev.clientY - rect.top);
    const x = clamp(from.x + mmX - startX, minX, maxX);
    const y = clamp(from.y + mmY - startY, minY, maxY);
    movePinned(design, x, y);
    moved = true;
    // Live feedback: slide the drawn sticker along instead of rebuilding the sheet on every
    // move; the real redraw (and repack of anything around it) happens once on release.
    const shift = `translate(${x - from.x} ${y - from.y})`;
    viewportInner.querySelector(`#art-${index}`)?.setAttribute("transform", shift);
    viewportInner.querySelector(`#cut-${index}`)?.setAttribute("transform", shift);
    renderOverlay(design);
  }

  function onUp() {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    if (moved) render();
  }

  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
}

// ---- Silhouette Studio files ----
/** The artwork of an imported shape: a 1 px transparent image, so only its cut outline shows. */
const NO_ARTWORK =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=";

function isStudio3File(file: File): boolean {
  return /\.studio3$/i.test(file.name);
}

let customSheetIndex = -1; // the one "Custom" entry, which each imported odd-sized page reuses

/** The paper size matching a page, or the "Custom" entry set to its size if it isn't one of the standard ones. */
function sheetIndexFor(widthMm: number, heightMm: number): number {
  const found = SHEET_SIZES.findIndex((s, i) => i !== customSheetIndex && Math.abs(s.widthMm - widthMm) < 0.5 && Math.abs(s.heightMm - heightMm) < 0.5);
  if (found >= 0) return found;
  const custom: SheetSize = { name: "Custom", widthMm, heightMm };
  if (customSheetIndex < 0) {
    customSheetIndex = SHEET_SIZES.push(custom) - 1;
    addSheetOption(custom, customSheetIndex);
  } else {
    SHEET_SIZES[customSheetIndex] = custom;
    const opt = sheetSelect.querySelector(`option[value="${customSheetIndex}"]`);
    if (opt) opt.textContent = sheetLabel(custom);
  }
  return customSheetIndex;
}

/**
 * Replaces the sheet with the stickers of a Silhouette Studio file, each one pinned where the
 * file has it and keeping the file's outline. Returns whether anything was imported.
 */
async function importStudio3(file: File): Promise<boolean> {
  let doc: Studio3Document;
  try {
    doc = parseStudio3(new Uint8Array(await file.arrayBuffer()));
    if (doc.stickers.length === 0) throw new Error("no stickers (artwork with a cut outline) were found in it.");
  } catch (e) {
    state.studio3Status = { text: `Couldn't import ${file.name}: ${errorText(e)}`, error: true };
    renderStudio3();
    return false;
  }
  if (state.designs.length > 0 && !confirm(`Importing ${file.name} replaces the stickers on the current sheet. Continue?`)) return false;

  const imageUrls = new Map<string, string>();
  const masks = new Map<string, ArtworkMask | null>();
  try {
    for (const { imageId, artwork } of doc.stickers) {
      if (!artwork || imageUrls.has(imageId)) continue;
      const image = doc.images.get(imageId)!;
      // A plain page around the artwork is made transparent, so the paper shows around it.
      const prepared = await prepareImportedArtwork(await readAsDataURL(new Blob([image.bytes.slice()], { type: image.mime })));
      imageUrls.set(imageId, prepared.imageDataUrl);
      masks.set(imageId, prepared.mask);
    }
  } catch (e) {
    state.studio3Status = { text: `Couldn't import ${file.name}: ${errorText(e)}`, error: true };
    renderStudio3();
    return false;
  }

  const label = file.name.replace(/\.studio3$/i, "");
  state.designs = doc.stickers.map((s, i) => {
    const { minX, minY, maxX, maxY } = s.bbox;
    const base: DesignResult = {
      cutContoursMM: translateContours(s.contours, -minX, -minY),
      imagePlacementMM: { x: s.imageRect.x - minX, y: s.imageRect.y - minY, width: s.imageRect.width, height: s.imageRect.height },
      actualWmm: maxX - minX,
      actualHmm: maxY - minY,
    };
    const mask = s.artwork ? masks.get(s.imageId) ?? null : null;
    return {
      id: uid(),
      fileName: s.artwork ? `${label} #${i + 1}` : `${label} shape #${i + 1}`,
      imageDataUrl: s.artwork ? imageUrls.get(s.imageId)! : NO_ARTWORK,
      raw: mask?.raw ?? null,
      artworkAspect: s.imageRect.width / s.imageRect.height,
      widthMm: base.actualWmm,
      heightMm: base.actualHmm,
      aspectLocked: true,
      driveBy: "width",
      marginMm: state.marginMm,
      preserveSharpCorners: state.preserveSharpCorners,
      design: null,
      imported: { base, studio3Index: i, artWidthMm: mask ? mask.artWidthFraction * s.imageRect.width : null, traced: false },
      pinned: { x: minX, y: minY },
    };
  });
  state.studio3 = { doc, fileName: file.name };
  selectOnly(state.designs[0].id);
  state.editingPlacementXY = null;
  if (doc.pageWidthMm && doc.pageHeightMm) state.sheetIndex = sheetIndexFor(doc.pageWidthMm, doc.pageHeightMm);

  const shapes = doc.stickers.filter((s) => !s.artwork).length;
  const count = doc.stickers.length - shapes;
  let text = `Imported ${count} sticker${count === 1 ? "" : "s"}${shapes > 0 ? ` and ${shapes} shape${shapes === 1 ? "" : "s"}` : ""}.`;
  const nudged = fitPinnedToSheet(currentSheet());
  if (nudged > 0) {
    text += ` ${nudged} moved clear of the edge or marks.`;
  }
  if (doc.skippedShapes > 0) {
    const n = doc.skippedShapes;
    text += ` ${n} object${n === 1 ? "" : "s"} not shown (kept on export).`;
  }
  state.studio3Status = { text, error: false };
  showTab("sheet");
  recompute();
  return true;
}

importStudio3Btn.addEventListener("click", () => studio3Input.click());
studio3Input.addEventListener("change", () => {
  const file = studio3Input.files?.[0];
  studio3Input.value = "";
  if (file) void importStudio3(file);
});

/** The empty Studio document a sheet that didn't come from a file is written into (see studio3.test.ts). */
async function loadStudio3Template(): Promise<Studio3Document> {
  const response = await fetch(studio3TemplateUrl);
  if (!response.ok) throw new Error(`couldn't load the starting file (${response.status})`);
  return parseStudio3(new Uint8Array(await response.arrayBuffer()));
}

/**
 * Saves the sheet as a .studio3 file: the imported file with its stickers moved, resized or
 * deleted as they are now, or the bundled empty document, plus every other sticker on the sheet
 * as a new one with its artwork and traced outline.
 */
async function exportStudio3() {
  const source = state.studio3;
  const sheet = currentSheet();
  const placements: Studio3Placement[] = [];
  const toAdd: { d: StickerDesign; p: MixedPlacement }[] = [];
  const written = new Set<string>();
  for (const p of state.lastPlacements) {
    const d = state.designs.find((dd) => dd.id === p.id);
    if (!d?.design) continue;
    // A sticker from the file is written back into its own record; any other is added, as is
    // one whose outline has been re-traced (its record can only be moved and resized).
    if (source && d.imported && !d.imported.traced && d.pinned && !written.has(d.id)) {
      written.add(d.id);
      placements.push({
        index: d.imported.studio3Index,
        x: d.pinned.x,
        y: d.pinned.y,
        scaleX: d.design.actualWmm / d.imported.base.actualWmm,
        scaleY: d.design.actualHmm / d.imported.base.actualHmm,
      });
    } else toAdd.push({ d, p });
  }

  try {
    // One PNG per sticker and way round, shared by all its copies.
    const adjust = currentColorAdjust();
    const images = new Map<string, Promise<Studio3Image>>();
    const imageFor = (d: StickerDesign, rotated: boolean) => {
      const key = `${d.id}|${rotated}`;
      let image = images.get(key);
      if (!image) {
        const { width, height } = d.design!.imagePlacementMM;
        // Artwork that came from the file goes back as it was: baking the colour adjustment in
        // again would apply it twice to art this app exported, adjusted, in the first place.
        image = renderArtworkPng(d.imageDataUrl, d.imported ? NO_COLOR_ADJUST : adjust, width, height, rotated);
        images.set(key, image);
      }
      return image;
    };
    const add = await Promise.all(
      toAdd.map(async ({ d, p }) => studio3StickerFor(d.design!, p.x, p.y, p.rotated, d.fileName.replace(/\.[^.]+$/, ""), await imageFor(d, p.rotated)))
    );
    const template = toAdd.length > 0 || !source ? await loadStudio3Template() : undefined;
    const doc = source?.doc ?? template!;
    const bytes = writeStudio3(doc, placements, { add, template });
    const name = source ? `${source.fileName.replace(/\.studio3$/i, "")}-edited.studio3` : "stickers-sheet.studio3";
    downloadBlob(new Blob([bytes.slice()], { type: "application/octet-stream" }), name);
    const total = placements.length + add.length;
    let text = `Saved ${name} (${total} sticker${total === 1 ? "" : "s"}).`;
    // The file keeps its own page size (Letter for a new one): Studio's media setting can't be written yet.
    const samePage = doc.pageWidthMm !== null && doc.pageHeightMm !== null && Math.abs(doc.pageWidthMm - sheet.widthMm) < 0.5 && Math.abs(doc.pageHeightMm - sheet.heightMm) < 0.5;
    if (!samePage) text += ` In Studio, set Media Size to ${sheet.name}.`;
    if (!source) text += " Enable Registration Marks in Studio.";
    state.studio3Status = { text, error: false };
  } catch (e) {
    console.error(e);
    state.studio3Status = { text: `Couldn't export: ${errorText(e)}`, error: true };
  }
}

exportStudio3Btn.addEventListener("click", () =>
  withBusyButton(exportStudio3Btn, async () => {
    await exportStudio3();
    renderStudio3();
  })
);

// ---- image upload ----
// Each SVG warning is shown once per page load, so it informs without nagging.
let svgImportWarned = false;
let svgDownloadAcknowledged = false;

async function handleFiles(files: FileList | File[]) {
  const list = Array.from(files);
  // A .studio3 that can't be imported (or that the user declines to replace the sheet with) doesn't hold up the images dropped with it.
  const studio3Files = list.filter(isStudio3File);
  if (studio3Files.length > 0) {
    await importStudio3(studio3Files[0]);
    const extra = studio3Files.length - 1;
    if (extra > 0 && state.studio3Status) {
      state.studio3Status.text += ` Opened ${studio3Files[0].name} only; ${extra} skipped.`;
      renderStudio3();
    }
  }
  const skipped: string[] = [];
  const project = list.find((f) => f.name.toLowerCase().endsWith(PROJECT_EXTENSION));
  if (project) await openProject(project);
  for (const file of list.filter((f) => !isStudio3File(f) && f !== project)) {
    let dataUrl: string;
    try {
      dataUrl = await readAsDataURL(file);
    } catch {
      skipped.push(file.name);
      continue;
    }
    await new Promise<void>((resolve) => {
      const img = new Image();
      img.onerror = () => (skipped.push(file.name), resolve()); // not an image this browser can read: skip it
      img.onload = () => {
        try {
        const raw = extractAlphaMask(img);
        const bw = raw.rawBBox.maxX - raw.rawBBox.minX;
        const bh = raw.rawBBox.maxY - raw.rawBBox.minY;
        const artworkAspect = bw / bh;
        const widthMm = 50;
        const heightMm = widthMm / artworkAspect;

        const design: StickerDesign = {
          id: uid(),
          fileName: file.name,
          imageDataUrl: dataUrl,
          raw,
          artworkAspect,
          widthMm,
          heightMm,
          aspectLocked: true,
          driveBy: "width",
          marginMm: state.marginMm,
          preserveSharpCorners: state.preserveSharpCorners,
          design: null,
          imported: null,
          pinned: null,
        };
        state.designs.push(design);
        selectOnly(design.id);
        } catch (e) {
          console.warn(`CameoCut5: couldn't use ${file.name}`, e);
          skipped.push(file.name);
        }
        resolve();
      };
      img.src = dataUrl;
    });
  }
  state.needsRefit = true;
  state.editingSelected = false;
  recompute();
  if (skipped.length > 0) window.alert(`Couldn't use: ${skipped.join(", ")}. Only images (PNG, JPG, SVG…) can be added.`);
  if (!svgImportWarned && list.some((f) => !isStudio3File(f) && isSvgFile(f))) {
    svgImportWarned = true;
    await showAlert({
      title: "SVG artwork added",
      body:
        "The free Basic Edition of Silhouette Studio can't open SVG files, so a sheet downloaded as an SVG needs Silhouette Studio Designer Edition or higher. " +
        "Printing and cutting from CameoCut5 work with any edition.",
      confirmLabel: "Got it",
    });
  }
}

function removeDesign(id: string) {
  removeDesigns([id]);
}

function removeDesigns(ids: string[]) {
  const gone = new Set(ids);
  state.designs = state.designs.filter((d) => !gone.has(d.id));
  state.alsoSelectedIds = state.alsoSelectedIds.filter((x) => !gone.has(x));
  if (state.selectedDesignId && gone.has(state.selectedDesignId)) {
    selectOnly(state.alsoSelectedIds[0] ?? state.designs[0]?.id ?? null);
    state.needsRefit = true;
    state.editingSelected = false;
    state.editingPlacementXY = null;
  }
  recompute();
}

dropzone.addEventListener("click", () => fileInput.click());
addImageBtn.addEventListener("click", () => fileInput.click());
removeImageBtn.addEventListener("click", () => {
  const ids = selectedDesigns().map((d) => d.id);
  if (ids.length > 1 && !confirm(`Remove the ${ids.length} selected stickers?`)) return;
  removeDesigns(ids);
});
selectAllBtn.addEventListener("click", () => {
  selectAll();
  render();
});

/** Selects every sticker, keeping the main selection where it is. */
function selectAll() {
  if (!state.selectedDesignId) state.selectedDesignId = state.designs[0]?.id ?? null;
  state.alsoSelectedIds = state.designs.map((d) => d.id).filter((id) => id !== state.selectedDesignId);
  if (state.activeTab === "sheet") {
    state.editingSelected = true;
    state.editingPlacementXY = firstPlacementOf(state.selectedDesignId);
  }
}
fileInput.addEventListener("change", () => {
  if (fileInput.files && fileInput.files.length > 0) handleFiles(fileInput.files);
  fileInput.value = "";
});

previewHost.addEventListener("dragover", (e) => e.preventDefault());
previewHost.addEventListener("drop", (e) => {
  e.preventDefault();
  if (e.dataTransfer?.files?.length) handleFiles(e.dataTransfer.files);
});

// ---- theme ----
function syncThemeIcons() {
  themeIconMoon.toggleAttribute("hidden", state.theme !== "dark");
  themeIconSun.toggleAttribute("hidden", state.theme !== "light");
}
syncThemeIcons();
themeToggle.addEventListener("click", () => {
  state.theme = state.theme === "dark" ? "light" : "dark";
  applyTheme(state.theme);
  syncThemeIcons();
});

// ---- paper size / margin / gap / fill mode ----
sheetSelect.addEventListener("change", () => {
  state.sheetIndex = parseInt(sheetSelect.value, 10);
  state.needsRefit = state.activeTab === "sheet";
  recompute();
});

/**
 * Switches an imported sticker from the outline in its file to one traced from its artwork, as
 * an upload's is, keeping the artwork the size it was.
 */
function startTracing(d: StickerDesign) {
  if (!d.imported || d.imported.traced || !d.raw || d.imported.artWidthMm === null) return;
  d.imported.traced = true;
  d.widthMm = d.imported.artWidthMm * (d.widthMm / d.imported.base.actualWmm) + 2 * d.marginMm;
  d.driveBy = "width";
}

// Margin and sharp corners apply to every selected sticker, and become the default for new ones.
function setMarginMm(mm: number) {
  state.marginMm = Math.round(mm * 10) / 10; // same 0.1 mm steps as the slider
  for (const d of selectedDesigns()) {
    if (isUntraceable(d)) continue;
    d.marginMm = state.marginMm;
    startTracing(d);
  }
  recompute();
}

marginSlider.addEventListener("input", () => setMarginMm(parseFloat(marginSlider.value)));

marginInput.addEventListener("input", () => {
  const v = parseFloat(marginInput.value);
  if (!Number.isFinite(v) || v <= 0) return;
  setMarginMm(clamp(v, parseFloat(marginSlider.min), parseFloat(marginSlider.max)));
});
// Once typing is done (Enter or leaving the box), show the stored value: clamped, one decimal.
function syncMarginInput() {
  const all = selectedDesigns().filter((d) => !isUntraceable(d));
  const margin = all.length ? shared(all, (d) => d.marginMm) : state.marginMm;
  marginInput.value = margin === null ? "" : margin.toFixed(1);
}
marginInput.addEventListener("change", syncMarginInput);
marginInput.addEventListener("blur", syncMarginInput);

sharpCornersToggle.addEventListener("change", () => {
  state.preserveSharpCorners = sharpCornersToggle.checked;
  for (const d of selectedDesigns()) {
    if (isUntraceable(d)) continue;
    d.preserveSharpCorners = state.preserveSharpCorners;
    startTracing(d);
  }
  recompute();
});

gapInput.addEventListener("input", () => {
  state.gapMm = parseFloat(gapInput.value);
  recompute();
});

cardsToggle.addEventListener("change", () => {
  state.backingCards = cardsToggle.checked;
  recompute(); // the layout needs more room around each sticker
});
cardModeToggle.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest("button");
  if (!btn?.dataset.cardMode) return;
  state.cardMode = btn.dataset.cardMode as CardMode;
  recompute();
});
cardSquareToggle.addEventListener("change", () => {
  state.cardSquare = cardSquareToggle.checked;
  recompute();
});
cardNotchToggle.addEventListener("change", () => {
  state.cardNotch = cardNotchToggle.checked;
  render();
});
cardPresetSelect.addEventListener("change", () => {
  const preset = CARD_PRESETS_IN[cardPresetSelect.value];
  cardCustomChosen = !preset;
  if (preset) {
    state.cardWidthMm = preset[0] * 25.4;
    state.cardHeightMm = preset[1] * 25.4;
  }
  recompute();
});
function setCustomCardSize() {
  const w = parseFloat(cardWidthInput.value);
  const h = parseFloat(cardHeightInput.value);
  if (!(w >= 0.5) || !(h >= 0.5)) return; // wait for a usable number
  cardCustomChosen = true;
  state.cardWidthMm = Math.min(w, 12) * 25.4;
  state.cardHeightMm = Math.min(h, 12) * 25.4;
  recompute();
}
cardWidthInput.addEventListener("input", setCustomCardSize);
cardHeightInput.addEventListener("input", setCustomCardSize);
// The typed number is applied on Enter or when the field loses focus, not on every key.
copiesInput.addEventListener("change", () => {
  const n = parseFloat(copiesInput.value);
  if (n >= 1) setCopies(n);
  else renderCopies();
});
copiesMinus.addEventListener("click", () => setCopies((selectedDesign()?.copies ?? 1) - 1));
copiesPlus.addEventListener("click", () => setCopies((selectedDesign()?.copies ?? 1) + 1));
fillStickerBtn.addEventListener("click", () => fillSheetWithSelected());
cardBorderSlider.addEventListener("input", () => {
  state.cardBorderMm = parseFloat(cardBorderSlider.value);
  recompute();
});
/** Slider settings that don't repack the sheet still need to be kept by the autosave and the undo history. */
function settingChanged() {
  autosaver.schedule();
  historyNote();
  renderEstimate(lastSheetItems, currentSheet());
}
cardPressureSlider.addEventListener("input", () => {
  state.cardPressure = parseInt(cardPressureSlider.value, 10);
  renderCards();
  settingChanged();
});
cardDepthSlider.addEventListener("input", () => {
  state.cardDepth = parseInt(cardDepthSlider.value, 10);
  renderCards();
  settingChanged();
});
cardPassesSlider.addEventListener("input", () => {
  state.cardPasses = parseInt(cardPassesSlider.value, 10);
  renderCards();
  settingChanged();
});

noCutZonesToggle.addEventListener("change", () => {
  state.showNoCutZones = noCutZonesToggle.checked;
  render();
});

rotateToggle.addEventListener("change", () => {
  state.allowRotation = rotateToggle.checked;
  recompute();
});

regmarksToggle.addEventListener("change", () => {
  state.regmarksEnabled = regmarksToggle.checked;
  recompute();
});

regmarkStyleToggle.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest("button[data-style]") as HTMLButtonElement | null;
  if (!btn) return;
  state.regmarkStyle = btn.dataset.style as "standard" | "four_corner";
  recompute();
});

// ---- tabs ----
function showTab(tab: Tab) {
  state.activeTab = tab;
  state.needsRefit = true;
  state.editingSelected = false;
  tabs.forEach((t) => t.classList.toggle("active", t.dataset.tab === tab));
}

tabs.forEach((tab) => {
  tab.addEventListener("click", () => {
    showTab(tab.dataset.tab as Tab);
    render();
  });
});

// ---- export ----
/**
 * Print/export version of an item: the colour adjustment baked into a high-resolution PNG instead
 * of a live SVG filter, so the printer and other SVG tools get the adjusted pixels at full DPI.
 */
async function bakedItem(item: SheetItem): Promise<SheetItem> {
  const a = item.opts.colorAdjust;
  if (!a || isNoColorAdjust(a)) return item;
  const { width, height } = item.design.imagePlacementMM;
  const imageDataUrl = await bakeColorAdjust(item.opts.imageDataUrl, a, width, height);
  return { ...item, opts: { ...item.opts, imageDataUrl, colorAdjust: undefined } };
}

/**
 * Printed version of an item: its artwork colour-adjusted, cropped to the sticker's box and
 * flattened onto white (see flattenForPrint), so the print job holds no transparency.
 */
async function printItem(item: SheetItem): Promise<SheetItem> {
  const { design, opts } = item;
  const box = { x: 0, y: 0, width: design.actualWmm, height: design.actualHmm };
  const flat = await flattenForPrint(opts.imageDataUrl, opts.colorAdjust, design.imagePlacementMM, box);
  return { ...item, design: { ...design, imagePlacementMM: flat.rect }, opts: { ...opts, imageDataUrl: flat.imageDataUrl, colorAdjust: undefined } };
}

/**
 * Builds the SVG of whatever the active tab shows, with baked colour: for the SVG download, or
 * for printing (`forPrint`), where the artwork is also flattened onto white.
 */
async function buildOutputSVG(includeCutLines: boolean, forPrint = false): Promise<string | null> {
  const sheet = currentSheet();
  const prepare = forPrint ? printItem : bakedItem;
  if (state.activeTab === "design") {
    const sel = selectedDesign();
    if (!sel?.design) return null;
    const item = await prepare({ design: sel.design, x: 0, y: 0, opts: renderOptionsFor(sel) });
    return buildSingleStickerSVG(item.design, item.opts, includeCutLines);
  }
  const { items } = computeSheetItems(sheet);
  return buildSheetSVG(await Promise.all(items.map(prepare)), sheet, currentRegmarkStyle(), includeCutLines);
}

/** Runs a print/export, disabling its button while artwork is being baked (it can take a moment). */
async function withBusyButton(btn: HTMLButtonElement, fn: () => Promise<void>) {
  if (btn.dataset.busy) return; // a click while it's already working
  btn.dataset.busy = "1";
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Preparing…";
  try {
    await fn();
  } catch (e) {
    console.error(e);
    alert(`Couldn't prepare the artwork: ${e instanceof Error ? e.message : e}`);
  } finally {
    btn.textContent = label;
    delete btn.dataset.busy;
    btn.disabled = false;
    render(); // sets the button from the sheet as it is now (it may have been emptied meanwhile)
  }
}

function baseName(): string {
  const sel = selectedDesign();
  return (sel?.fileName || "sticker").replace(/\.[^.]+$/, "");
}

downloadSvgBtn.addEventListener("click", () =>
  withBusyButton(downloadSvgBtn, async () => {
    const svg = await buildOutputSVG(true);
    if (!svg) return;
    if (!svgDownloadAcknowledged) {
      // The file is an SVG whatever the artwork is, so this applies to every sheet.
      const go = await showAlert({
        title: "This file won't open in free Silhouette Studio",
        body:
          "The free Basic Edition of Silhouette Studio can't open SVG files. Designer Edition or higher can. " +
          "Printing and cutting from CameoCut5 work with any edition.",
        confirmLabel: "Download anyway",
        cancelLabel: "Cancel",
      });
      if (!go) return;
      svgDownloadAcknowledged = true;
    }
    downloadSvgString(svg, state.activeTab === "design" ? `${baseName()}-cut.svg` : `stickers-sheet.svg`);
  })
);

printBtn.addEventListener("click", () =>
  withBusyButton(printBtn, async () => {
    const svg = await buildOutputSVG(state.printCutLines, true);
    if (svg) await printSvg(svg);
  })
);

printCutLinesToggle.addEventListener("change", () => {
  state.printCutLines = printCutLinesToggle.checked;
  settingChanged();
});

// ---- cutter ----
const CUT_PHASE_TEXT: Record<CutPhase, string> = {
  waiting: "Checking the cutter…",
  loadMat: "Load the mat into the cutter…",
  homing: "Homing the cutter…",
  setup: "Setting up the blade…",
  manualRegmarks: "Manual registration — position the blade",
  regmarks: "Finding registration marks…",
  cutting: "Cutting…",
  cuttingCards: "Cutting the backing cards…",
  paused: "Paused on the cutter — press Resume or Cancel on its screen",
  finishing: "Finishing…",
  done: "Done — unload the mat",
};

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function renderCutter() {
  const c = state.cutter;
  const usb = webUsbSupported();
  const bluetooth = BT_SERIAL ? webSerialSupported() : webBluetoothSupported();
  const supported = usb || bluetooth;
  const running = c.job !== null || c.busyOp;
  const link = c.session ? sessionLink(c.session) : preferredLink(usb, bluetooth);

  // Status dot: grey idle, amber connecting, green connected (pulsing while it works), red on error.
  const dotState = c.connecting ? "connecting" : c.session ? (running ? "busy" : "connected") : c.error ? "error" : "off";
  cutterPill.dataset.state = dotState;
  cutterPill.dataset.link = link;
  cutterStatusRow.dataset.state = dotState;
  cutterPillText.textContent = c.connecting ? "Connecting…" : c.session ? c.session.label : c.reconnecting ? "Reconnecting…" : "Connect cutter";
  cutterPill.title = c.session ? `${c.session.label} · ${link === "usb" ? "USB" : "Bluetooth"} — click to manage` : "Connect a cutter";

  cutterDialogConnect.hidden = !!c.session;
  cutterDialogConnected.hidden = !c.session;
  cutterDialogConnected.dataset.state = dotState;
  for (const btn of cutterLinkToggle.querySelectorAll<HTMLButtonElement>("button")) {
    const l = btn.dataset.link as CutterLink;
    btn.classList.toggle("active", l === link);
    btn.disabled = c.connecting || !(l === "usb" ? usb : bluetooth);
  }
  cutterDialogConnectBtn.disabled = !supported || c.connecting;
  cutterDialogConnectBtn.textContent = c.connecting ? "Connecting…" : "Connect";
  if (c.session) {
    cutterDeviceName.textContent = c.session.label;
    cutterDeviceDetail.textContent = `${link === "usb" ? "USB" : "Bluetooth"} · firmware ${c.session.firmware}`;
  }
  cutterDialogDisconnectBtn.disabled = running;
  cutterDialogError.hidden = !c.error;
  cutterDialogError.textContent = c.error ?? "";
  cutterDialogHint.textContent = !supported
    ? "Requires Chrome or Edge on desktop."
    : c.session
      ? running
        ? "The cutter is busy — wait for the job to finish before disconnecting."
        : "Load the mat before sending a job."
      : link === "usb"
        ? "Plug the Cameo in and turn it on. Silhouette Cameo 3, 4 or 5 Alpha · Requires Chrome or Edge."
        : "Pair the cutter in your computer's Bluetooth settings first, and wake it if it's asleep. Silhouette Cameo 3, 4 or 5 Alpha · Requires Chrome or Edge.";

  if (!supported) cutterStatusEl.textContent = "Requires Chrome or Edge on desktop";
  else if (c.connecting) cutterStatusEl.textContent = "Connecting…";
  else if (c.statusText) cutterStatusEl.textContent = c.statusText;
  else if (c.reconnecting) cutterStatusEl.textContent = c.reconnecting;
  else if (c.session) cutterStatusEl.textContent = `${c.session.label} · ${link === "usb" ? "USB" : "Bluetooth"} · ${c.session.firmware}`;
  else cutterStatusEl.textContent = "Not connected";

  const m = currentCutMaterial();
  const { speed: defaultSpeed, pressure: defaultPressure, autoBladeDepth: defaultDepth } = currentPaperType().cutMaterial;
  const mine = isMyPaper(state.paperTypeId);
  const preset = mine ? undefined : loadPresets()[state.paperTypeId];
  cutterMaterialEl.textContent = `Paper: ${currentPaperType().name}${mine ? " (one of your papers)" : preset ? " (your saved settings)" : ""}`;
  forgetPresetBtn.hidden = !preset;
  savePresetBtn.textContent = mine ? "Save changes to this paper" : "Remember for this paper";
  savePresetBtn.title = mine ? "Keep the speed, pressure, blade depth and card settings above in this paper type" : "Remember this speed, pressure and depth whenever you pick this paper type";
  restorePapersBtn.hidden = Object.keys(paperOverrides.names).length === 0 && paperOverrides.hidden.length === 0;
  savePresetBtn.disabled = newPaperBtn.disabled = renamePaperBtn.disabled = deletePaperBtn.disabled = running;
  if (c.session) {
    // Keeps the last cutter's ranges while disconnected (a Cameo 5 Alpha takes pressure up to 40).
    cutSpeedSlider.max = String(c.session.model.speedRange[1]);
    cutPressureSlider.max = String(c.session.model.pressureRange[1]);
    cardPressureSlider.max = String(c.session.model.pressureRange[1]);
    cardPressureSlider.value = String(state.cardPressure); // the max may have been what clamped it
    if (state.cardPressure > c.session.model.pressureRange[1]) state.cardPressure = c.session.model.pressureRange[1];
  }
  cutSpeedSlider.value = String(m.speed);
  cutSpeedValue.textContent = String(m.speed);
  cutSpeedDefault.textContent = m.speed === defaultSpeed ? "(Paper Type default)" : `(Paper Type default ${defaultSpeed})`;
  cutSpeedSlider.disabled = running;
  cutPressureSlider.value = String(m.pressure);
  cutPressureValue.textContent = String(m.pressure);
  cutPressureDefault.textContent = m.pressure === defaultPressure ? "(Paper Type default)" : `(Paper Type default ${defaultPressure})`;
  cutPressureSlider.disabled = running;
  cutDepthSlider.value = String(m.autoBladeDepth);
  cutDepthValue.textContent = String(m.autoBladeDepth);
  cutDepthDefault.textContent = m.autoBladeDepth === defaultDepth ? "(Paper Type default)" : `(Paper Type default ${defaultDepth})`;
  cutDepthSlider.disabled = running;
  cutPassesSlider.value = String(state.cutPasses);
  cutPassesValue.textContent = String(state.cutPasses);
  cutPassesSlider.disabled = running;

  // Opens the connection dialog, or disconnects whichever link is in use.
  cutterConnectBtn.textContent = c.session ? "Disconnect" : "Connect…";
  cutterConnectBtn.disabled = !supported || c.connecting || running;
  cutterTestBtn.disabled = !c.session || running;
  cardTestBtn.disabled = !c.session || running;
  cutterHomeBtn.hidden = !c.session?.model.homeCommand;
  cutterHomeBtn.disabled = !c.session || running;
  rawBlock.hidden = !CUTTER_DEBUG;
  rawSendBtn.disabled = !c.session || running;
  calCutBtn.disabled = !c.session || running;
  dryRunBtn.disabled = !c.session || running || state.designs.length === 0;
  copyLogBtn.disabled = !c.log;
  manualRegBtn.hidden = !c.manualRetryKind || !c.session || running;
  const pending = resumable();
  if (c.job || c.jog || c.error || pending) {
    // The jog pad, errors and the Resume box live in this menu: it can't stay folded over them.
    cutterBlockEl.classList.remove("collapsed");
    cutterBlockEl.querySelector(".block-title")?.setAttribute("aria-expanded", "true");
  }
  resumeBox.hidden = !pending || !!c.job;
  if (pending) {
    const where =
      pending.cp.stage === "kiss"
        ? `Cut stopped after ${pending.cp.done} of ${pending.kissTotal * Math.max(1, pending.kissPasses ?? 1)} outline cuts.`
        : `Cut stopped on the backing cards: ${pending.cp.done} of ${pending.cardTotal * Math.max(1, pending.cardPasses)} card cuts done.`;
    resumeText.textContent = `${where} ${c.session ? "Keep the sheet where it is." : "Connect the cutter to carry on."}`;
    resumeCutBtn.disabled = !c.session || running;
    discardResumeBtn.disabled = running;
  }

  jogPad.hidden = !c.jog;
  if (c.jog) {
    jogStepBtn.textContent = `${c.jogStepMm} mm`;
    jogPosEl.textContent = `Blade at ${c.jog.jog.x.toFixed(1)}, ${c.jog.jog.y.toFixed(1)} mm from the mat corner`;
  }

  cutterErrorEl.hidden = !c.error;
  cutterErrorEl.textContent = c.error ?? "";

  // A one-line reminder that opens to the checks; shown once a cutter is connected, hidden mid-job.
  cutChecklistEl.hidden = !c.session || !!c.job;

  // While a job runs this is the stop button: bright red with a white ✕, so it can't be missed.
  // (A 🛑 emoji is itself red and all but vanishes on the red button.)
  sendToCutterBtn.textContent = c.job ? "✕  Abort" : "Send to Cutter";
  sendToCutterBtn.classList.toggle("btn-abort", !!c.job);
  // With marks on, a sticker in a no-cut zone would cover a mark or fall outside what the cutter
  // can reach, so the cut waits until it's moved (the summary line says which, in red).
  const outOfRange = state.regmarksEnabled && rangeCheck.count > 0;
  sendToCutterBtn.title = c.job
    ? "Stops sending: the cutter finishes the outline it's cutting. Switch the cutter off to stop it at once."
    : outOfRange
      ? "Some stickers are outside the cutting area (outlined in red). Move them inside or make them smaller."
      : "";
  sendToCutterBtn.disabled = c.busyOp || (!c.job && (!c.session || state.designs.length === 0 || outOfRange));
}

type CutterLink = "usb" | "bluetooth";
const CUTTER_LINK_KEY = "cameocut5-cutter-link";

function sessionLink(session: CutterSession): CutterLink {
  return session.transport instanceof WebUsbTransport ? "usb" : "bluetooth";
}

// The link picked last time, if this browser still supports it; otherwise whichever one it does.
function preferredLink(usb: boolean, bluetooth: boolean): CutterLink {
  const stored = lsGet(CUTTER_LINK_KEY);
  if (stored === "usb" && usb) return "usb";
  if (stored === "bluetooth" && bluetooth) return "bluetooth";
  return usb || !bluetooth ? "usb" : "bluetooth";
}

function openCutterDialog() {
  renderCutter();
  cutterDialog.showModal();
}

/** Starts a session over a connected Bluetooth LE link (null if the browser can't tell which cutter it is). */
async function openBleSession(transport: WebBluetoothTransport): Promise<CutterSession | null> {
  const provisional = provisionalBluetoothModel();
  if (!provisional) {
    await transport.close();
    return null;
  }
  transport.onLost = () => onBluetoothLost(transport);
  return CutterSession.openAndIdentify(
    transport,
    withDiagnosticOverrides(provisional),
    (fw, log) => withDiagnosticOverrides(identifyBluetoothModel(fw, log, transport.deviceName)),
    { onLog: (log) => (state.cutter.log = log) }
  );
}

async function connectCutter(link: CutterLink) {
  const c = state.cutter;
  stopAutoReconnect(); // connecting by hand takes over...
  c.connecting = true;
  await reconnectTask.catch(() => undefined); // ...once an attempt already under way has let go of the cutter
  c.error = null;
  c.statusText = null;
  renderCutter();
  try {
    // Reuse a cutter this site was already granted, so there's no picker after the first time.
    let session: CutterSession | null = null;
    if (link === "usb") {
      const conn = (await reconnectUsbCutter()) ?? (await requestUsbCutter());
      if (conn) session = await CutterSession.open(conn.transport, withDiagnosticOverrides(conn.model), { onLog: (log) => (c.log = log) });
    } else if (!BT_SERIAL) {
      const transport = (await reconnectBleCutter()) ?? (await requestBleCutter());
      session = transport ? await openBleSession(transport) : null;
    } else {
      const params = new URLSearchParams(location.search);
      const serviceOverride = params.get("btService")?.toLowerCase() || null;
      const anyPort = params.has("btAnyPort");
      const conn =
        (anyPort ? null : await reconnectBluetoothCutter({ serviceOverride })) ?? (await requestBluetoothCutter({ serviceOverride, anyPort }));
      if (conn) {
        session = await CutterSession.openAndIdentify(
          conn.transport,
          withDiagnosticOverrides(conn.provisionalModel),
          (fw, log) => withDiagnosticOverrides(identifyBluetoothModel(fw, log)),
          { onLog: (log) => (c.log = log) }
        );
      }
    }
    if (session) {
      c.session = session;
      c.manualRetryKind = null;
      if ((state.cutSpeed ?? 0) > session.model.speedRange[1]) state.cutSpeed = null;
      if ((state.cutPressure ?? 0) > session.model.pressureRange[1]) state.cutPressure = null;
      if (state.cardPressure > session.model.pressureRange[1]) state.cardPressure = session.model.pressureRange[1];
      cutterDialog.close();
    }
  } catch (e) {
    c.error = errorText(e);
  } finally {
    c.connecting = false;
    renderCutter();
  }
}

async function disconnectCutter() {
  const session = state.cutter.session;
  state.cutter.session = null;
  state.cutter.statusText = null;
  renderCutter();
  await session?.close();
}

/**
 * Diagnostic overrides while print-and-cut is being confirmed on hardware, recorded in the log:
 * ?regmarkArgs=width_height|height_width swaps the order of the mark distances in the mark search;
 * ?homeCmd=TT|H|none picks the command that homes the carriage before a job.
 */
// ?scanOffset=<mm> starts the mark search further down the sheet (regmarkScanOffsetMm);
// ?scanMargin=<mm> starts it this far up and left of the top-left mark (regmarkSearchMarginMm);
// ?scanSteps=0,3,5,7 sets the retry positions (regmarkSearchStepsMm).
function withDiagnosticOverrides(model: CutterModel): CutterModel {
  const params = new URLSearchParams(location.search);
  const out = { ...model };
  const order = params.get("regmarkArgs");
  if (order === "width_height" || order === "height_width") out.regmarkArgOrder = order;
  const scanOffset = Number(params.get("scanOffset"));
  if (params.has("scanOffset") && Number.isFinite(scanOffset)) out.regmarkScanOffsetMm = scanOffset;
  const scanMargin = Number(params.get("scanMargin"));
  if (params.has("scanMargin") && Number.isFinite(scanMargin)) out.regmarkSearchMarginMm = scanMargin;
  const steps = params.get("scanSteps")?.split(",").map(Number);
  if (steps && steps.length > 0 && steps.every(Number.isFinite)) out.regmarkSearchStepsMm = steps;
  const home = params.get("homeCmd");
  if (home === "TT" || home === "H") out.homeCommand = home;
  else if (home === "none") out.homeCommand = null;
  return out;
}

/**
 * The whole sheet as laid out in Sheet Preview (what the PDF prints), a test square on a scrap sheet
 * (no marks), or the calibration target (always with marks — it's for checking print-and-cut).
 */
function buildCutJob(session: CutterSession, kind: CutKind): CutJob {
  const material = currentCutMaterial();
  const sheet = currentSheet();
  if (kind === "test") {
    return { label: "test square", paths: testSquarePaths(), ...layoutJob(sheet, session.model, false), material, passes: state.cutPasses };
  }
  if (kind === "testCard") {
    // One card in the same spot as the test square, cut through with the card settings.
    const card = { x: 15, y: 15, w: 30, h: 40 };
    const spec: CardSpec = { sticker: { x: card.x + 4, y: card.y + 4, w: card.w - 8, h: card.h - 8 }, card };
    return {
      label: "test card",
      paths: [],
      ...layoutJob(sheet, session.model, false),
      material,
      throughCut: {
        paths: buildCardPaths([spec], DEFAULT_CARD_RADIUS_MM, state.cardNotch),
        material: { ...material, id: "backing-card", name: "Backing card", pressure: state.cardPressure, autoBladeDepth: state.cardDepth },
        passes: state.cardPasses,
      },
    };
  }
  if (kind === "calibration") {
    return { label: "calibration", paths: calibrationPaths(sheet), ...layoutJob(sheet, session.model, state.regmarkStyle), material };
  }
  const layout = layoutJob(sheet, session.model, currentRegmarkStyle());
  const { items } = computeSheetItems(sheet);
  if (items.length === 0) throw new CutJobError("Nothing fits on the sheet to cut.");
  const throughCut = state.backingCards
    ? {
        paths: buildCardPaths(
          items.map((it) => cardSpecFor(it.design, it.x, it.y, !!it.rotated)),
          DEFAULT_CARD_RADIUS_MM,
          state.cardNotch
        ),
        material: { ...material, id: "backing-card", name: "Backing card", pressure: state.cardPressure, autoBladeDepth: state.cardDepth },
        passes: state.cardPasses,
      }
    : undefined;
  return { label: "sheet", paths: buildCutPaths(items), ...layout, material, passes: state.cutPasses, throughCut };
}

/** Shows the jog pad and waits until the user registers (resolve) or cancels (reject). */
function waitForManualRegistration(jog: ManualJog): Promise<void> {
  return new Promise((resolve, reject) => {
    state.cutter.jog = { jog, resolve, reject };
    renderCutter();
  });
}

// ---- resuming a cut that stopped part-way ----
const RESUME_KEY = "cameocut5.resume";

/** Identifies the layout a cut was made from: the same sheet gives the same outlines in the same order. */
function layoutFingerprint(): string {
  const c = sheetSettings();
  return JSON.stringify({
    sheet: currentSheet(),
    layout: [c.fillMode, c.allowRotation, c.marginMm, c.preserveSharpCorners, c.gapMm, c.backingCards, c.cardBorderMm, c.cardMode, c.cardSquare, c.cardWidthMm, c.cardHeightMm, c.cardNotch, c.regmarksEnabled, c.regmarkStyle, state.sheetMarginMm],
    designs: state.designs.map((d) => [d.id, d.widthMm, d.heightMm, d.marginMm, d.preserveSharpCorners, d.pinned, d.imported?.traced ?? null, d.copies ?? 1]),
  });
}

function setResume(info: ResumeInfo | null) {
  state.cutter.resume = info;
  lsSet(RESUME_KEY, info ? JSON.stringify(info) : null);
}

function loadResume() {
  try {
    const v = JSON.parse(lsGet(RESUME_KEY) ?? "null") as ResumeInfo | null;
    if (v && typeof v.fp === "string" && v.cp && typeof v.cp.done === "number" && typeof v.at === "number") state.cutter.resume = v;
  } catch {
    // unreadable: nothing to resume
  }
}

/** A saved cut only carries on for the sheet it was made from. */
const RESUME_MAX_AGE_MS = 12 * 3600_000; // a stopped cut is only worth carrying on the same day
function resumable(): ResumeInfo | null {
  const r = state.cutter.resume;
  return r && r.fp === layoutFingerprint() && Date.now() - r.at < RESUME_MAX_AGE_MS ? r : null;
}

let wakeLock: WakeLockSentinel | null = null;
let wantAwake = false;
/** Asks the browser to keep the screen on if a cut wants it and no lock is held. */
async function takeWakeLock() {
  try {
    if (!wantAwake || wakeLock) return;
    const lock = (await navigator.wakeLock?.request("screen")) ?? null;
    if (!lock) return;
    if (wantAwake && !wakeLock) wakeLock = lock;
    else await lock.release(); // the cut ended (or another request won) while this one was pending
  } catch {
    // not available or refused: the cut goes on anyway
  }
}
/** Keeps the Chromebook awake while it cuts: a sleeping computer drops the Bluetooth link. */
function keepAwake(on: boolean) {
  wantAwake = on;
  if (on) void takeWakeLock();
  else {
    const lock = wakeLock;
    wakeLock = null;
    void lock?.release().catch(() => undefined);
  }
}
// A hidden tab loses its lock; take it again when the tab is back and a cut is still running.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && wantAwake) {
    wakeLock = null;
    void takeWakeLock();
  }
});

async function runCutterJob(kind: CutKind, registration: "auto" | "manual" = "auto", dryRun = false, resuming = false) {
  const c = state.cutter;
  const session = c.session;
  if (!session || c.job || c.busyOp) return;
  c.error = null;
  c.manualRetryKind = null;
  c.connectionLost = false;

  const resumeInfo = resuming ? resumable() : null;
  if (resuming && !resumeInfo) {
    c.error = "The sheet has changed since that cut, so it can't carry on. Send the whole sheet again.";
    renderCutter();
    return;
  }
  let job: CutJob;
  try {
    job = { ...buildCutJob(session, kind), registration, dryRun };
    if (resumeInfo) {
      // The blade settings the cut started with, not whatever the sliders say now.
      job.material = resumeInfo.material;
      job.passes = resumeInfo.kissPasses ?? 1;
      if (job.throughCut && resumeInfo.cardMaterial) job.throughCut = { ...job.throughCut, material: resumeInfo.cardMaterial, passes: resumeInfo.cardPasses };
      const sameShape = job.paths.length === resumeInfo.kissTotal && (job.throughCut?.paths.length ?? 0) === resumeInfo.cardTotal;
      if (!sameShape) throw new CutJobError("The sheet is different from the one that was being cut, so the cut can't carry on. Send the whole sheet again.");
    }
  } catch (e) {
    c.error = errorText(e);
    renderCutter();
    return;
  }

  const controller = new AbortController();
  const startedAt = Date.now();
  c.job = controller;
  const trackResume = kind === "sheet" && !dryRun;
  const itemsCut = lastSheetItems; // the sheet as it was when the cut started, even if it's edited meanwhile
  let lastCheckpoint: CutCheckpoint | null = resumeInfo?.cp ?? null;
  const fingerprint = layoutFingerprint();
  if (trackResume && !resumeInfo) setResume(null); // a fresh cut replaces an old unfinished one
  keepAwake(true);
  let phase: CutPhase = "waiting";
  let progress: number | null = null;
  const cuttingText = (f: number) => `${dryRun ? "Tracing, blade up" : "Cutting"}… ${Math.round(f * 100)}%`;
  c.statusText = CUT_PHASE_TEXT[phase];
  renderCutter();
  try {
    await session.run(
      job,
      {
        onPhase: (p) => {
          phase = p;
          // Coming back from a pause on the cutter: keep showing how far the job had got.
          c.statusText = (p === "cutting" || p === "cuttingCards") && progress !== null ? cuttingText(progress) : CUT_PHASE_TEXT[p];
          renderCutter();
        },
        onProgress: (f) => {
          progress = f;
          if (phase !== "cutting") return;
          c.statusText = cuttingText(f);
          renderCutter();
        },
        onManualRegistration: waitForManualRegistration,
        onRegmarkAttempt: (n, of, offset) => {
          c.statusText = n === 1 ? CUT_PHASE_TEXT.regmarks : `Finding registration marks (try ${n} of ${of}, ${offset} mm further down)…`;
          renderCutter();
        },
        onCheckpoint: (cp) => {
          lastCheckpoint = cp;
        },
      },
      controller.signal,
      resumeInfo?.cp
    );
    if (trackResume) {
      setResume(null);
      if (!resumeInfo) learnCutTime(itemsCut, (Date.now() - startedAt) / 1000); // a resumed cut's time isn't the whole sheet's
    }
  } catch (e) {
    const cancelledOnCutter = e instanceof CutterCancelledError;
    const lost = c.connectionLost || e instanceof TransportClosedError;
    // Abort only stops what hasn't been sent: the cutter finishes the outline it's on (sent one per packet).
    c.statusText = lost
      ? null
      : controller.signal.aborted
        ? "Aborted — the cutter finishes the outline it's cutting, then stops. To stop it at once, switch the cutter off."
        : cancelledOnCutter
          ? "Cancelled on the cutter — nothing more was sent"
          : null;
    if (lost) {
      c.error ??= "Lost the connection to the cutter.";
      if (c.session === session) {
        c.session = null; // it's dead: connect again
        void session.close().catch(() => undefined);
      }
    } else if (!controller.signal.aborted && !cancelledOnCutter) c.error = errorText(e);
    // A cut that stopped because the link dropped (or failed part-way) can carry on once the cutter is back.
    const interrupted = lost || (!controller.signal.aborted && !cancelledOnCutter);
    if (trackResume && lastCheckpoint && interrupted) {
      setResume({
        cp: lastCheckpoint,
        fp: fingerprint,
        material: job.material,
        cardMaterial: job.throughCut?.material ?? null,
        cardPasses: job.throughCut?.passes ?? 0,
        kissTotal: job.paths.length,
        kissPasses: job.passes ?? 1,
        at: Date.now(),
        cardTotal: job.throughCut?.paths.length ?? 0,
      });
      c.error = `${c.error ?? ""} Reconnect and tap Resume cut. Don't move the sheet.`.trim();
    } else if (trackResume && (controller.signal.aborted || cancelledOnCutter) && !lost) {
      setResume(null);
    }
    const marksTip = currentPaperType().marksTip;
    if (e instanceof RegmarkNotFoundError && marksTip) c.error = `${c.error ?? ""} ${marksTip.summary} ${marksTip.detail}`.trim();
    if (e instanceof RegmarkNotFoundError && registration === "auto") {
      c.manualRetryKind = kind;
      c.manualRetryDryRun = dryRun;
      c.manualRetryResuming = resuming;
    }
  } finally {
    c.job = null;
    c.jog = null;
    keepAwake(false);
    renderCutter();
  }
}

function abortCutterJob() {
  const c = state.cutter;
  c.job?.abort();
  c.jog?.reject(new DOMException("Cancelled", "AbortError"));
}

cutterConnectBtn.addEventListener("click", () => {
  if (state.cutter.session) void disconnectCutter();
  else openCutterDialog();
});

cutterPill.addEventListener("click", openCutterDialog);
cutterDialogClose.addEventListener("click", () => cutterDialog.close());
// A click on the backdrop lands on the <dialog> itself; clicks on its contents don't.
cutterDialog.addEventListener("click", (e) => {
  if (e.target === cutterDialog) cutterDialog.close();
});
cutterLinkToggle.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-link]");
  if (!btn || btn.disabled) return;
  lsSet(CUTTER_LINK_KEY, btn.dataset.link!);
  state.cutter.error = null;
  renderCutter();
});
cutterDialogConnectBtn.addEventListener("click", () => {
  const link = cutterLinkToggle.querySelector<HTMLButtonElement>("button.active")?.dataset.link as CutterLink;
  void connectCutter(link);
});
cutterDialogDisconnectBtn.addEventListener("click", () => void disconnectCutter());

cutterTestBtn.addEventListener("click", () => void runCutterJob("test"));
cardTestBtn.addEventListener("click", () => void runCutterJob("testCard"));
cardRememberBtn.addEventListener("click", () => savePresetBtn.click());

for (const k of COLOR_ADJUST_KEYS) {
  colorSliders[k].addEventListener("input", () => {
    const next = { ...currentColorAdjust(), [k]: parseInt(colorSliders[k].value, 10) };
    const def = currentPaperType().colorAdjust ?? NO_COLOR_ADJUST;
    const same = COLOR_ADJUST_KEYS.every((key) => next[key] === def[key]);
    state.colorAdjust = same ? null : next;
    render(); // colour only changes the SVG filter, no re-trace needed
  });
}
colorAdjustResetBtn.addEventListener("click", () => {
  state.colorAdjust = null;
  render();
});

savePresetBtn.addEventListener("click", () => {
  const snap = currentSettingsSnapshot();
  const mine = myPapers.find((p) => p.id === state.paperTypeId);
  if (mine) {
    // A paper type of the user's own: the button saves changes to it.
    Object.assign(mine, { speed: snap.speed, pressure: snap.pressure, depth: snap.depth, passes: snap.passes, card: snap.card });
    storeMyPapers();
    applyPaperPreset(); // the sliders now sit on the paper's own values
    recompute();
    return;
  }
  const all = loadPresets();
  all[state.paperTypeId] = snap;
  storePresets(all);
  renderCutter();
});
newPaperBtn.addEventListener("click", () => {
  const name = window.prompt("Name for your new paper type (it keeps the speed, pressure, blade depth and card settings you have now):", "")?.trim();
  if (!name) return;
  const snap = currentSettingsSnapshot();
  const id = `my-${uid()}`;
  const hue = (myPapers.length * 47 + 200) % 360;
  myPapers.push({ id, name: name.slice(0, 40), hue, ...snap });
  storeMyPapers();
  state.paperTypeId = id;
  applyPaperPreset();
  state.colorAdjust = null;
  renderPaperGrid();
  recompute();
});
renamePaperBtn.addEventListener("click", () => {
  const mine = myPapers.find((p) => p.id === state.paperTypeId);
  const name = window.prompt("New name:", currentPaperType().name)?.trim();
  if (!name) return;
  if (mine) {
    mine.name = name.slice(0, 40);
    storeMyPapers();
  } else {
    paperOverrides.names[state.paperTypeId] = name.slice(0, 40);
    storePaperOverrides();
  }
  renderPaperGrid();
  renderCutter();
});
deletePaperBtn.addEventListener("click", () => {
  const current = currentPaperType();
  if (allPaperTypes().length <= 1) {
    window.alert("Keep at least one paper type.");
    return;
  }
  const mine = myPapers.find((p) => p.id === current.id);
  const msg = mine ? `Delete the paper type “${current.name}”? Your stickers aren't affected.` : `Remove “${current.name}” from the list? Restore originals brings it back.`;
  if (!window.confirm(msg)) return;
  if (mine) {
    myPapers = myPapers.filter((p) => p.id !== mine.id);
    storeMyPapers();
  } else {
    paperOverrides.hidden.push(current.id);
    storePaperOverrides();
  }
  state.paperTypeId = allPaperTypes()[0].id;
  applyPaperPreset();
  state.colorAdjust = null;
  renderPaperGrid();
  recompute();
});
restorePapersBtn.addEventListener("click", () => {
  paperOverrides = { names: {}, hidden: [] };
  storePaperOverrides();
  renderPaperGrid();
  renderCutter();
});
forgetPresetBtn.addEventListener("click", () => {
  const all = loadPresets();
  delete all[state.paperTypeId];
  storePresets(all);
  applyPaperPreset();
  renderCutter();
});

cutSpeedSlider.addEventListener("input", () => {
  const speed = parseInt(cutSpeedSlider.value, 10);
  state.cutSpeed = speed === currentPaperType().cutMaterial.speed ? null : speed;
  renderCutter();
  settingChanged();
});

cutPressureSlider.addEventListener("input", () => {
  const pressure = parseInt(cutPressureSlider.value, 10);
  state.cutPressure = pressure === currentPaperType().cutMaterial.pressure ? null : pressure;
  renderCutter();
  settingChanged();
});

// AutoBlade depth: how far the blade sticks out. Thicker media (vinyl) needs more than paper; more
// pressure can't make up for a blade that barely reaches through the top layer.
cutPassesSlider.addEventListener("input", () => {
  state.cutPasses = parseInt(cutPassesSlider.value, 10);
  renderCutter();
  settingChanged();
});

cutDepthSlider.addEventListener("input", () => {
  const depth = parseInt(cutDepthSlider.value, 10);
  state.cutDepth = depth === currentPaperType().cutMaterial.autoBladeDepth ? null : depth;
  renderCutter();
  settingChanged();
});


rawSendBtn.addEventListener("click", async () => {
  const c = state.cutter;
  if (!c.session || c.job || c.busyOp) return;
  const lines = rawInput.value.split("\n").filter((l) => l.trim());
  if (lines.length === 0) return;
  c.error = null;
  c.busyOp = true;
  c.statusText = "Sending…";
  renderCutter();
  try {
    const reply = await c.session.sendRaw(lines);
    rawReplyEl.textContent = reply ? `Reply: ${reply}` : "No reply within 1.5 s";
    rawReplyEl.hidden = false;
    c.statusText = null;
  } catch (e) {
    c.statusText = null;
    c.error = errorText(e);
  } finally {
    c.busyOp = false;
    renderCutter();
  }
});

cutterHomeBtn.addEventListener("click", async () => {
  const c = state.cutter;
  if (!c.session || c.job || c.busyOp) return;
  c.error = null;
  c.busyOp = true;
  c.statusText = "Homing…";
  renderCutter();
  try {
    await c.session.home();
    c.statusText = "Homed";
  } catch (e) {
    c.statusText = null;
    c.error = errorText(e);
  } finally {
    c.busyOp = false;
    renderCutter();
  }
});
calCutBtn.addEventListener("click", () => void runCutterJob("calibration"));
dryRunBtn.addEventListener("click", () => void runCutterJob("sheet", "auto", true));

calSheetBtn.addEventListener("click", () => {
  const sheet = currentSheet();
  printSvg(buildCalibrationSVG(sheet, state.regmarkStyle));
});

copyLogBtn.addEventListener("click", async () => {
  const log = state.cutter.log;
  if (!log) return;
  const text = `CameoCut5 cutter log, ${new Date().toISOString()}\n${navigator.userAgent}\n${location.href}\n\n${log.format()}\n`;
  try {
    await navigator.clipboard.writeText(text);
    copyLogBtn.textContent = "Copied";
  } catch {
    // Clipboard blocked: fall back to downloading it.
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "cutter-log.txt";
    a.click();
    URL.revokeObjectURL(url);
    copyLogBtn.textContent = "Downloaded";
  }
  setTimeout(() => (copyLogBtn.textContent = "Copy log"), 1500);
});

manualRegBtn.addEventListener("click", () => {
  const kind = state.cutter.manualRetryKind;
  if (kind) void runCutterJob(kind, "manual", state.cutter.manualRetryDryRun, state.cutter.manualRetryResuming);
});

jogPad.addEventListener("click", async (e) => {
  const btn = (e.target as HTMLElement).closest("button[data-jog]") as HTMLButtonElement | null;
  const c = state.cutter;
  if (!btn || !c.jog) return;
  const [dx, dy] = btn.dataset.jog!.split(",").map(Number);
  try {
    await c.jog.jog.move(dx * c.jogStepMm, dy * c.jogStepMm);
  } catch (err) {
    c.error = errorText(err);
  }
  renderCutter();
});

jogStepBtn.addEventListener("click", () => {
  state.cutter.jogStepMm = state.cutter.jogStepMm === 1 ? 5 : 1;
  renderCutter();
});

jogRegisterBtn.addEventListener("click", () => {
  const jog = state.cutter.jog;
  state.cutter.jog = null;
  jog?.resolve();
  renderCutter();
});

jogCancelBtn.addEventListener("click", abortCutterJob);

resumeCutBtn.addEventListener("click", () => void runCutterJob("sheet", "auto", false, true));
discardResumeBtn.addEventListener("click", () => {
  setResume(null);
  renderCutter();
});

sendToCutterBtn.addEventListener("click", () => {
  if (state.cutter.job) abortCutterJob();
  else if (resumable() && !window.confirm("A cut that stopped part-way can still be resumed (Resume cut). Cut the whole sheet again instead?")) return;
  else void runCutterJob("sheet");
});

if (webUsbSupported()) {
  navigator.usb.addEventListener("disconnect", (e) => {
    const session = state.cutter.session;
    if (!session || !(session.transport instanceof WebUsbTransport) || session.transport.device !== e.device) return;
    state.cutter.connectionLost = true;
    abortCutterJob();
    state.cutter.session = null;
    state.cutter.statusText = null;
    state.cutter.error = "The cutter was unplugged.";
    void session.close();
    renderCutter();
  });
}

// After a drop the app keeps trying to connect to the same cutter, so switching it back on (or coming
// back in range) is enough. A cut that was under way is not restarted: Resume cut stays a button.
const RECONNECT_EVERY_MS = 4000;
const RECONNECT_GIVE_UP_MS = 3 * 60_000;
let reconnectRun = 0; // a new number cancels the loop that holds the old one
let reconnectTask: Promise<void> = Promise.resolve();

function stopAutoReconnect() {
  reconnectRun++;
  state.cutter.reconnecting = null;
}

async function autoReconnect(lost: WebBluetoothTransport, closing: Promise<void>) {
  const c = state.cutter;
  const run = ++reconnectRun;
  await closing.catch(() => undefined); // let go of the old link first: closing it later would drop the new one
  keepAwake(true); // a sleeping computer can't reconnect
  try {
    await reconnectLoop(lost, run);
  } finally {
    keepAwake(false); // no cut can be running without a session
    if (run === reconnectRun) {
      c.reconnecting = null;
      if (!c.session) c.error = "Couldn't get the cutter back. Switch it on and tap Connect.";
      renderCutter();
    }
  }
}

async function reconnectLoop(lost: WebBluetoothTransport, run: number) {
  const c = state.cutter;
  const until = Date.now() + RECONNECT_GIVE_UP_MS;
  const cancelled = () => run !== reconnectRun || !!c.session || c.connecting;
  let tries = 0;
  while (!cancelled() && Date.now() < until) {
    tries++;
    c.reconnecting = `Reconnecting to the cutter (try ${tries}): switch it on and keep it close.`;
    renderCutter();
    try {
      const transport = await reconnectLostBleCutter(lost);
      if (cancelled()) {
        await transport.close();
        return;
      }
      const session = await openBleSession(transport);
      if (cancelled() || !session) {
        await session?.close();
        return;
      }
      c.session = session;
      c.reconnecting = null;
      c.error = null;
      c.statusText = null;
      renderCutter();
      return;
    } catch {
      for (let waited = 0; waited < RECONNECT_EVERY_MS && !cancelled(); waited += 500) await new Promise((r) => setTimeout(r, 500));
    }
  }
}

function onBluetoothLost(transport: WebBluetoothTransport) {
  const session = state.cutter.session;
  if (!session || session.transport !== transport) return;
  state.cutter.connectionLost = true;
  abortCutterJob();
  state.cutter.session = null;
  state.cutter.statusText = null;
  state.cutter.error = "Lost the Bluetooth connection to the cutter (turned off or out of range).";
  const closing = session.close();
  renderCutter();
  reconnectTask = autoReconnect(transport, closing);
}

if (webSerialSupported()) {
  // Fires when a granted Bluetooth port goes away (cutter off or out of range). A lost link also
  // fails the transport's reads, so a running job stops either way; this just says why.
  navigator.serial.addEventListener("disconnect", (e) => {
    const session = state.cutter.session;
    if (!session || !(session.transport instanceof WebSerialTransport) || session.transport.port !== (e.target as SerialPort | null)) return;
    state.cutter.connectionLost = true;
    abortCutterJob();
    state.cutter.session = null;
    state.cutter.statusText = null;
    state.cutter.error = "Lost the Bluetooth connection to the cutter (turned off or out of range).";
    void session.close();
    renderCutter();
  });
}

// ---- autosave ----
// The sheet (stickers, their sizes and spots, and the sheet settings) is kept in the browser, so a
// reload, a closed tab or a restart brings it back. The cutter connection and the view aren't kept.

type SheetSettings = Pick<
  AppState,
  | "paperTypeId"
  | "fillMode"
  | "allowRotation"
  | "showNoCutZones"
  | "marginMm"
  | "preserveSharpCorners"
  | "gapMm"
  | "cutSpeed"
  | "cutPressure"
  | "cutDepth"
  | "cutPasses"
  | "backingCards"
  | "cardBorderMm"
  | "cardMode"
  | "cardSquare"
  | "cardWidthMm"
  | "cardHeightMm"
  | "cardNotch"
  | "cardPressure"
  | "cardDepth"
  | "cardPasses"
  | "colorAdjust"
  | "printCutLines"
  | "regmarksEnabled"
  | "regmarkStyle"
>;

interface SavedSheet {
  v: 1;
  settings: SheetSettings;
  sheet: SheetSize; // the size itself, since a "Custom" size from an imported file isn't in the list on reload
  designs: StickerDesign[];
  selectedDesignId: string | null;
  studio3: AppState["studio3"];
}

function sheetSettings(): SheetSettings {
  const { paperTypeId, fillMode, allowRotation, showNoCutZones, marginMm, preserveSharpCorners, gapMm, cutSpeed, cutPressure, cutDepth, cutPasses, backingCards, cardBorderMm, cardMode, cardSquare, cardWidthMm, cardHeightMm, cardNotch, cardPressure, cardDepth, cardPasses, colorAdjust, printCutLines, regmarksEnabled, regmarkStyle } = state;
  return { paperTypeId, fillMode, allowRotation, showNoCutZones, marginMm, preserveSharpCorners, gapMm, cutSpeed, cutPressure, cutDepth, cutPasses, backingCards, cardBorderMm, cardMode, cardSquare, cardWidthMm, cardHeightMm, cardNotch, cardPressure, cardDepth, cardPasses, colorAdjust, printCutLines, regmarksEnabled, regmarkStyle };
}

/** Everything the saved sheet holds except the artwork itself, which only changes with the sticker ids. */
function autosaveFingerprint(includeSelection = true): string {
  return JSON.stringify({
    settings: sheetSettings(),
    sheet: currentSheet(),
    selected: includeSelection ? state.selectedDesignId : null,
    studio3: state.studio3?.fileName ?? null,
    designs: state.designs.map((d) => [d.id, d.widthMm, d.heightMm, d.aspectLocked, d.driveBy, d.marginMm, d.preserveSharpCorners, d.pinned, d.imported?.traced ?? null, d.copies ?? 1]),
  });
}

async function saveSheet(): Promise<void> {
  const snapshot: SavedSheet = {
    v: 1,
    settings: sheetSettings(),
    sheet: { ...currentSheet() },
    designs: state.designs.map((d) => ({ ...d, design: null })), // rebuilt from the rest on restore
    selectedDesignId: state.selectedDesignId,
    studio3: state.studio3,
  };
  try {
    await saveSnapshot(snapshot);
  } catch (e) {
    // If the imported .studio3 can't be stored, keep the stickers anyway; Export then writes a new file.
    if (!snapshot.studio3 || !(e instanceof DOMException && e.name === "DataCloneError")) throw e;
    await saveSnapshot({ ...snapshot, studio3: null });
  }
}

function isSavedSheet(x: unknown): x is SavedSheet {
  const s = x as SavedSheet | null;
  return !!s && s.v === 1 && Array.isArray(s.designs) && typeof s.settings === "object" && typeof s.sheet?.widthMm === "number";
}

/** Puts back the sheet saved last time, if there is one and nothing has been added since the page opened. */
let restoreSkipped = false;
async function restoreSheet(): Promise<void> {
  let saved: unknown;
  try {
    saved = await loadSnapshot();
  } catch (e) {
    console.warn("CameoCut5: couldn't read the saved sheet", e);
    return;
  }
  if (!isSavedSheet(saved)) return;
  if (state.designs.length > 0) {
    restoreSkipped = true; // something was added meanwhile: keep it, and save it
    return;
  }
  // The first card values were guesses that were too strong; a sheet saved with them gets the gentle ones.
  if (saved.settings.cardPressure === 25 && saved.settings.cardDepth === 7) saved.settings = { ...saved.settings, cardPressure: DEFAULT_CARD_CUT.pressure, cardDepth: DEFAULT_CARD_CUT.depth };
  try {
    applySavedSheet(saved, true);
  } catch (e) {
    // A saved sheet this version can't use: start empty rather than half-restored.
    console.warn("CameoCut5: couldn't restore the saved sheet", e);
    state.designs = [];
    state.studio3 = null;
    selectOnly(null);
    recompute();
  }
}

function cloneDesign(d: StickerDesign): StickerDesign {
  return { ...d, design: null, pinned: d.pinned ? { ...d.pinned } : null, imported: d.imported ? { ...d.imported } : null };
}

/** Puts a saved sheet on screen (the same code restores the autosave and steps through Undo/Redo). */
function applySavedSheet(saved: SavedSheet, refit: boolean) {
  const { settings, sheet, designs } = saved;
  const paperTypeId = allPaperTypes().some((p) => p.id === settings.paperTypeId) ? settings.paperTypeId : state.paperTypeId;
  Object.assign(state, settings, { paperTypeId, colorAdjust: settings.colorAdjust ? { ...settings.colorAdjust } : null, fillMode: "single" });
  state.sheetIndex = sheetIndexFor(sheet.widthMm, sheet.heightMm);
  state.designs = designs.map(cloneDesign);
  state.studio3 = saved.studio3;
  selectOnly(designs.some((d) => d.id === saved.selectedDesignId) ? saved.selectedDesignId : (designs.at(-1)?.id ?? null));
  // Controls that render() doesn't set from the state.
  paperTypeGrid.querySelectorAll<HTMLElement>(".paper-swatch").forEach((el) => el.classList.toggle("active", el.dataset.paperId === state.paperTypeId));
  gapInput.value = String(state.gapMm);
  printCutLinesToggle.checked = state.printCutLines;
  cardCustomChosen = false;
  state.needsRefit = refit;
  recompute();
  renderStudio3();
}

// ---- project file ----
interface ProjectFile extends Omit<SavedSheet, "studio3"> {
  app: "CameoCut5";
  studio3: { fileName: string; bytes: Uint8Array } | null; // the imported Studio file as read; opening parses it again
  papers: MyPaper[]; // the sheet's paper type if it's one of the user's own, so another computer has it too
}

async function saveProject() {
  const { studio3, ...sheet } = captureSheet();
  const project: ProjectFile = {
    ...sheet,
    app: "CameoCut5",
    studio3: studio3 ? { fileName: studio3.fileName, bytes: studio3.doc.source.bytes } : null,
    papers: myPapers.filter((p) => p.id === state.paperTypeId),
  };
  downloadBlob(await encodeProject(project), `stickers-${new Date().toISOString().slice(0, 10)}${PROJECT_EXTENSION}`);
}

async function openProject(file: File) {
  let previousPapers: MyPaper[] | null = null;
  try {
    const project = (await decodeProject(new Uint8Array(await file.arrayBuffer()))) as ProjectFile | null;
    if (project?.app !== "CameoCut5" || !isSavedSheet({ ...project, studio3: null })) throw new Error("this isn't a CameoCut5 project");
    if (state.cutter.job) throw new Error("wait for the cut to finish");
    if (state.designs.length > 0 && !window.confirm("Replace the sheet you have now with this project? Undo brings it back.")) return;
    previousPapers = myPapers.slice();
    for (const p of project.papers ?? []) {
      const ok = typeof p?.id === "string" && typeof p.name === "string" && [p.hue, p.speed, p.pressure, p.depth, p.card?.pressure, p.card?.depth, p.card?.passes].every((n) => Number.isFinite(n));
      if (!ok) continue;
      const at = myPapers.findIndex((m) => m.id === p.id);
      if (at >= 0) myPapers[at] = p; // the project's numbers are the ones this sheet was made with
      else myPapers.push(p);
    }
    storeMyPapers();
    renderPaperGrid();
    const studio3 = project.studio3 ? { doc: parseStudio3(project.studio3.bytes), fileName: project.studio3.fileName } : null;
    const known = sheetSettings() as unknown as Record<string, unknown>;
    const settings = Object.fromEntries(Object.entries(project.settings).filter(([k]) => k in known)) as SavedSheet["settings"]; // nothing but sheet settings gets onto the state
    applySavedSheet({ ...project, settings, studio3 }, true);
  } catch (e) {
    if (previousPapers) {
      myPapers = previousPapers; // a project that didn't open adds nothing
      storeMyPapers();
      renderPaperGrid();
    }
    console.error(e);
    window.alert(`Couldn't open ${file.name}: ${errorText(e)}`);
  }
}

saveProjectBtn.addEventListener("click", () => {
  saveProject().catch((e) => window.alert(`Couldn't save the project: ${errorText(e)}`));
});
openProjectBtn.addEventListener("click", () => projectInput.click());
projectInput.addEventListener("change", () => {
  const file = projectInput.files?.[0];
  projectInput.value = "";
  if (file) void openProject(file);
});

// ---- undo / redo ----
// Every change to the sheet (stickers, their sizes and spots, and the sheet settings) is a step.
// Changes that come close together, like a drag or a slider, count as one. Selecting isn't a step.
const HISTORY_LIMIT = 60;
const undoHistory = {
  undo: [] as SavedSheet[],
  redo: [] as SavedSheet[],
  current: null as SavedSheet | null,
  fp: "",
  timer: null as ReturnType<typeof setTimeout> | null,
};

function captureSheet(): SavedSheet {
  return {
    v: 1,
    settings: { ...sheetSettings(), colorAdjust: state.colorAdjust ? { ...state.colorAdjust } : null },
    sheet: { ...currentSheet() },
    designs: state.designs.map(cloneDesign),
    selectedDesignId: state.selectedDesignId,
    studio3: state.studio3,
  };
}

function renderHistoryButtons() {
  undoBtn.disabled = undoHistory.undo.length === 0 && undoHistory.timer === null;
  redoBtn.disabled = undoHistory.redo.length === 0;
}

function historyStart() {
  undoHistory.current = captureSheet();
  undoHistory.fp = autosaveFingerprint(false);
  renderHistoryButtons();
}

/** Called after every render: if the sheet changed, a step is recorded once things settle. */
function historyNote() {
  if (undoHistory.current === null) return;
  if (autosaveFingerprint(false) === undoHistory.fp && undoHistory.timer === null) return;
  if (undoHistory.timer) clearTimeout(undoHistory.timer);
  undoHistory.timer = setTimeout(historyCommit, 450);
  renderHistoryButtons();
}

function historyCommit() {
  if (undoHistory.timer) clearTimeout(undoHistory.timer);
  undoHistory.timer = null;
  if (undoHistory.current === null) return;
  const fp = autosaveFingerprint(false);
  if (fp !== undoHistory.fp) {
    undoHistory.undo.push(undoHistory.current);
    if (undoHistory.undo.length > HISTORY_LIMIT) undoHistory.undo.shift();
    undoHistory.redo = [];
    undoHistory.current = captureSheet();
    undoHistory.fp = fp;
  }
  renderHistoryButtons();
}

function historyStep(direction: "undo" | "redo") {
  if (state.cutter.job) return; // not while a cut is running
  historyCommit(); // a change made a moment ago becomes a step first
  const from = direction === "undo" ? undoHistory.undo : undoHistory.redo;
  const to = direction === "undo" ? undoHistory.redo : undoHistory.undo;
  const target = from.pop();
  if (!target || !undoHistory.current) {
    renderHistoryButtons();
    return;
  }
  to.push(undoHistory.current);
  applySavedSheet(target, false);
  undoHistory.current = captureSheet();
  undoHistory.fp = autosaveFingerprint(false);
  renderHistoryButtons();
}

undoBtn.addEventListener("click", () => historyStep("undo"));
redoBtn.addEventListener("click", () => historyStep("redo"));

/** True when typing in this element would use its own Ctrl+Z, Ctrl+C or Ctrl+V. */
function isTextEntry(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el) return false;
  if (el.tagName === "TEXTAREA" || el.isContentEditable) return true;
  if (el.tagName !== "INPUT") return false;
  return !["range", "checkbox", "radio", "button", "submit", "color", "file"].includes((el as HTMLInputElement).type);
}

window.addEventListener("keydown", (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || isTextEntry(e.target)) return;
  const k = e.key.toLowerCase();
  if (k === "z") {
    e.preventDefault();
    historyStep(e.shiftKey ? "redo" : "undo");
  } else if (k === "y") {
    e.preventDefault();
    historyStep("redo");
  }
});

// ---- copy, paste and duplicate ----
// Ctrl+C on a sticker and Ctrl+V duplicates it; Ctrl+V with an image on the clipboard (copied from a
// web page or another app) adds it as a new sticker.
const STICKER_CLIP_MARK = "cameocut5:stickers";
let copiedStickerIds: string[] = [];

/** Adds a copy of each sticker, as an ordinary sticker traced from its artwork (not tied to a Studio file's record). */
function duplicateStickers(ids: string[]) {
  const copies: StickerDesign[] = [];
  let skipped = 0;
  for (const id of ids) {
    const d = state.designs.find((x) => x.id === id);
    if (!d) continue;
    const c: StickerDesign = { ...cloneDesign(d), id: uid(), pinned: null };
    if (c.imported) {
      startTracing(c);
      if (!c.imported.traced) {
        skipped++; // a Studio sticker whose artwork can't be traced can't stand alone
        continue;
      }
      c.imported = null;
    }
    copies.push(c);
  }
  if (copies.length > 0) {
    state.designs.push(...copies);
    selectOnly(copies[0].id);
    state.alsoSelectedIds = copies.slice(1).map((c) => c.id);
    recompute();
  }
  if (skipped > 0) window.alert(`${skipped} sticker${skipped === 1 ? "" : "s"} from the Studio file can't be copied: ${skipped === 1 ? "its" : "their"} artwork has no outline to trace.`);
}

function pastedImageFile(f: File, n: number): File {
  const ext = (f.type.split("/")[1] ?? "png").replace("svg+xml", "svg");
  const generic = !f.name || /^image\.\w+$/i.test(f.name);
  return generic ? new File([f], `Pasted image${n > 1 ? ` ${n}` : ""}.${ext}`, { type: f.type }) : f;
}

/** Adds what's on a paste (image files, SVG text or this app's own copied stickers); false when there was nothing to add. */
function addFromClipboardData(files: File[], text: string): boolean {
  const images = files.filter((f) => f.type.startsWith("image/"));
  if (images.length > 0) {
    void handleFiles(images.map((f, i) => pastedImageFile(f, i + 1)));
    return true;
  }
  if (text.startsWith(STICKER_CLIP_MARK) && copiedStickerIds.length > 0) {
    duplicateStickers(copiedStickerIds);
    return true;
  }
  const t = text.trim();
  if (/^(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(t)) {
    void handleFiles([new File([t], "Pasted image.svg", { type: "image/svg+xml" })]);
    return true;
  }
  return false;
}

document.addEventListener("copy", (e) => {
  if (isTextEntry(e.target) || (window.getSelection()?.toString() ?? "") !== "") return;
  const ids = selectedDesigns().map((d) => d.id);
  if (ids.length === 0) return;
  copiedStickerIds = ids;
  e.clipboardData?.setData("text/plain", STICKER_CLIP_MARK);
  e.preventDefault();
});

document.addEventListener("paste", (e) => {
  if (isTextEntry(e.target) || !e.clipboardData) return;
  if (addFromClipboardData(Array.from(e.clipboardData.files), e.clipboardData.getData("text/plain"))) e.preventDefault();
});

duplicateBtn.addEventListener("click", () => duplicateStickers(selectedDesigns().map((d) => d.id)));

pasteBtn.addEventListener("click", async () => {
  try {
    const files: File[] = [];
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((t) => t.startsWith("image/"));
      if (type) files.push(new File([await item.getType(type)], "", { type }));
    }
    const text = files.length === 0 ? await navigator.clipboard.readText().catch(() => "") : "";
    if (!addFromClipboardData(files, text)) window.alert("There's no image on the clipboard. Copy an image (or a sticker here with Ctrl+C), then try again.");
  } catch {
    window.alert("The browser didn't allow reading the clipboard. Press Ctrl+V on the page instead.");
  }
});

// ---- tools panel: width, folding menus, and the top-bar copies of the main buttons ----
const PANEL_WIDTH_KEY = "cameocut5.panelWidth";
const COLLAPSED_KEY = "cameocut5.collapsedMenus";
const PANEL_MIN_PX = 260;

function panelMaxPx(): number {
  return Math.max(PANEL_MIN_PX, Math.min(760, window.innerWidth * 0.6));
}

function setPanelWidth(px: number, save: boolean) {
  const w = Math.round(clamp(px, PANEL_MIN_PX, panelMaxPx()));
  controlPanel.style.width = `${w}px`;
  if (save) {
    try {
      localStorage.setItem(PANEL_WIDTH_KEY, String(w));
    } catch {
      // the width just won't be remembered
    }
  }
}

{
  const saved = parseFloat(lsGet(PANEL_WIDTH_KEY) ?? "");
  if (saved > 0) setPanelWidth(saved, false);
}

panelResizer.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  panelResizer.setPointerCapture(e.pointerId);
  panelResizer.classList.add("dragging");
  document.body.classList.add("resizing-panel");
});
panelResizer.addEventListener("pointermove", (e) => {
  if (!panelResizer.hasPointerCapture(e.pointerId)) return;
  setPanelWidth(window.innerWidth - e.clientX, false); // the panel is on the right
});
function endPanelDrag(e: PointerEvent) {
  if (!panelResizer.hasPointerCapture(e.pointerId)) return;
  panelResizer.releasePointerCapture(e.pointerId);
  panelResizer.classList.remove("dragging");
  document.body.classList.remove("resizing-panel");
  setPanelWidth(controlPanel.getBoundingClientRect().width, true);
  state.needsRefit = true; // fit the sheet to the room that's left
  render();
}
panelResizer.addEventListener("pointerup", endPanelDrag);
panelResizer.addEventListener("pointercancel", endPanelDrag);
panelResizer.addEventListener("dblclick", () => {
  setPanelWidth(320, true);
  state.needsRefit = true;
  render();
});
panelResizer.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  e.preventDefault();
  setPanelWidth(controlPanel.getBoundingClientRect().width + (e.key === "ArrowLeft" ? 20 : -20), true);
  state.needsRefit = true;
  render();
});

function readCollapsed(): string[] {
  try {
    const v = JSON.parse(lsGet(COLLAPSED_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

document.querySelectorAll<HTMLElement>(".control-scroll > .panel-block").forEach((block) => {
  const title = block.querySelector<HTMLElement>(":scope > .block-title");
  if (!title) return;
  const key = (title.firstChild?.textContent ?? "").trim();
  if (!key) return;
  const chevron = document.createElement("span");
  chevron.className = "chevron";
  chevron.setAttribute("aria-hidden", "true");
  chevron.textContent = "▾";
  title.prepend(chevron);
  title.classList.add("collapsible");
  title.tabIndex = 0;
  title.setAttribute("role", "button");
  const apply = (collapsed: boolean) => {
    block.classList.toggle("collapsed", collapsed);
    title.setAttribute("aria-expanded", String(!collapsed));
  };
  apply(readCollapsed().includes(key));
  const toggle = () => {
    const now = !block.classList.contains("collapsed");
    apply(now);
    const rest = readCollapsed().filter((k) => k !== key);
    try {
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify(now ? [...rest, key] : rest));
    } catch {
      // the folded state just won't be remembered
    }
  };
  title.addEventListener("click", toggle);
  title.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      toggle();
    }
  });
});

// The top bar's Print / Export / Send buttons press the real ones and copy their state and label.
function syncTopBar() {
  topPrintBtn.disabled = printBtn.disabled;
  topPrintBtn.textContent = printBtn.textContent;
  topExportBtn.disabled = exportStudio3Btn.disabled;
  topExportBtn.title = exportStudio3Btn.title;
  topExportBtn.textContent = exportStudio3Btn.textContent;
  topSendBtn.disabled = sendToCutterBtn.disabled;
  topSendBtn.title = sendToCutterBtn.title;
  topSendBtn.textContent = sendToCutterBtn.textContent;
  topSendBtn.classList.toggle("btn-abort", sendToCutterBtn.classList.contains("btn-abort"));
}
topPrintBtn.addEventListener("click", () => printBtn.click());
topExportBtn.addEventListener("click", () => exportStudio3Btn.click());
topSendBtn.addEventListener("click", () => sendToCutterBtn.click());
{
  const watch = new MutationObserver(syncTopBar);
  for (const b of [printBtn, exportStudio3Btn, sendToCutterBtn]) watch.observe(b, { attributes: true, childList: true, characterData: true, subtree: true });
}
syncTopBar();

// ---- initial render ----
applyPaperPreset();
loadResume();
render();
void restoreSheet().finally(() => {
  autosaver.enable(restoreSkipped ? "" : autosaveFingerprint());
  historyStart(); // the restored sheet is where Undo stops
});
if (!isSupportedBrowser()) showUnsupportedBrowserAlert();
