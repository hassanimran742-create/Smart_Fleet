/**
 * The cylinder scanner (UX_MOBILE §2.2 #24, §7.1), owned by the driver lane: the camera of the driver's
 * step screens and the refill run, and the shop's Receive scan (Inc 2). The read loop is plain logic in
 * scanReducer.ts (TEST_CASES DRV-035); the buzz is useScanFeedback.ts. SizeLines is shared too.
 */
export {
  answerFromResult,
  askLeaveUnsaved,
  cameraHeightFor,
  ScanPanel,
  type RefusalAction,
  type ScanAnswer,
  type ScanOutcome,
  type ScanPanelProps,
  type ScanRead,
  type ScanReadMode,
  type ScanRefusal,
  type ScanReply,
  type ScanStep,
} from './ScanPanel';
export {
  createCameraHold,
  createScanLoop,
  feedbackFor,
  pendingReads,
  scanReducer,
  SCAN_BUZZ,
  type CameraHold,
  type PendingScan,
  type ScanEntryMethod,
  type ScanLoop,
  type ScanLoopState,
  type ScanReturnState,
} from './scanReducer';
export { playScanFeedback, useCompleteBuzz, useScanFeedback } from './useScanFeedback';
// b1208: the camera block on its own (the shop's Add cylinders reads QR labels with it).
export { QrReader, type QrFrameTone, type QrReaderProps } from './QrReader';
// b1208 (cylinders §7.1): "Which maker?" (the panel opens it on CYLINDER_PICK_MAKER; a screen with its own camera may too).
export { PickMakerSheet, type PickMakerSheetProps } from './PickMakerSheet';
export { SizeLines, type SizeLine, type SizeLinesProps } from './SizeLines';
