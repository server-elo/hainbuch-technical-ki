export interface ChatMessagePart {
  text?: string;
  inlineData?: {
    data: string;
    mimeType: string;
  };
}

export interface DrawingDimension {
  label: string;
  value: string;
  source: 'DXF' | 'OCR' | 'Text';
}

export interface ClampingBomItem {
  pos: number;
  matNr: string;
  name: string;
  category: string;
  qty: number;
  shopUrl?: string;
  image?: string;
}

export interface ClampingDossier {
  title: string;
  drawingNo?: string;
  material?: string;
  quantity?: number;
  isoFit?: string;
  setupMode?: string;
  roiSummary?: string;
  clamping: {
    system: string;
    size?: string;
    spindle?: string;
    colletOrJaw: string;
    pressureBar: string;
    forceKn: string;
    maxRpm: string;
    runout?: string;
    image?: string;
  };
  bom: ClampingBomItem[];
}

export interface FitSolution {
  designation: string;
  fitType: string;
  holeGo: number;
  holeGu: number;
  shaftGo: number;
  shaftGu: number;
  psh: number;
  puh: number;
}

export interface EngineeringCheck {
  id: string;
  label: string;
  value: string;
  status: 'ok' | 'warn' | 'info';
}

export interface ChatMessage {
  role: 'user' | 'model';
  parts: ChatMessagePart[];
  /** failed or interrupted turn: rendered with styled error/retry bar (not sent to API) */
  error?: {
    kind: 'rate' | 'offline' | 'timeout' | 'payload_too_large' | 'unauthorized' | 'server';
    /** seconds until retry makes sense (from Retry-After header) */
    retryAfterSec?: number;
    /** end-to-end correlation ID echoed by the backend */
    requestId?: string;
    /** true if partial streamed markdown was preserved above the retry bar */
    partial?: boolean;
  } | null;
  /** structured workholding pipeline result rendered cleanly under/alongside message text */
  analysis?: {
    fitSolutions?: FitSolution[] | null;
    clampingDossier?: ClampingDossier | null;
    drawingDimensions?: DrawingDimension[] | null;
    engineeringChecks?: EngineeringCheck[] | null;
    drawingSummary?: string | null;
  };
}

export interface ChatResponse {
  message: string;
  requestId?: string;
  fitSolutions?: FitSolution[];
  clampingDossier?: ClampingDossier | null;
  drawingDimensions?: DrawingDimension[];
  engineeringChecks?: EngineeringCheck[];
  drawingSummary?: string;
}

export interface PipelineStatus {
  stage: string;
  label: string;
  infos: string[];
  /** full chronological log of every pipeline event */
  log: string[];
  startedAt: number;
}
