import type {
  BoundingBox,
  Point2D,
  SemanticFingerprint,
} from './protocol.js';

export function computeLassoBoundingBox(
  points: Point2D[],
  padding = 4
): BoundingBox | null {
  if (!points || points.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return {
    x: Math.max(0, Math.floor(minX - padding)),
    y: Math.max(0, Math.floor(minY - padding)),
    width: Math.max(1, Math.ceil(maxX - minX + padding * 2)),
    height: Math.max(1, Math.ceil(maxY - minY + padding * 2)),
  };
}

/**
 * Converts CSS viewport coordinates into device bitmap pixel coordinates (accounting for Windows 125%/150%/200% DPR).
 */
export function cssBoxToPhysicalPixels(
  box: BoundingBox,
  dpr: number,
  maxBitmapWidth?: number,
  maxBitmapHeight?: number
): BoundingBox {
  const scale = dpr > 0 ? dpr : 1;
  let x = Math.max(0, Math.round(box.x * scale));
  let y = Math.max(0, Math.round(box.y * scale));
  let width = Math.max(1, Math.round(box.width * scale));
  let height = Math.max(1, Math.round(box.height * scale));

  if (maxBitmapWidth !== undefined) {
    x = Math.min(x, Math.max(0, maxBitmapWidth - 1));
    width = Math.min(width, Math.max(1, maxBitmapWidth - x));
  }
  if (maxBitmapHeight !== undefined) {
    y = Math.min(y, Math.max(0, maxBitmapHeight - 1));
    height = Math.min(height, Math.max(1, maxBitmapHeight - y));
  }
  return { x, y, width, height };
}

/**
 * Computes how strongly an element overlaps with a user's lasso/selection box.
 * Returns a relevance score in [0, 1] combining element coverage and selection IoU.
 */
export function computeRegionOverlapScore(
  elementBox: BoundingBox,
  regionBox: BoundingBox
): number {
  if (
    elementBox.width <= 0 ||
    elementBox.height <= 0 ||
    regionBox.width <= 0 ||
    regionBox.height <= 0
  ) {
    return 0;
  }

  const ix1 = Math.max(elementBox.x, regionBox.x);
  const iy1 = Math.max(elementBox.y, regionBox.y);
  const ix2 = Math.min(
    elementBox.x + elementBox.width,
    regionBox.x + regionBox.width
  );
  const iy2 = Math.min(
    elementBox.y + elementBox.height,
    regionBox.y + regionBox.height
  );

  if (ix2 <= ix1 || iy2 <= iy1) return 0;

  const interArea = (ix2 - ix1) * (iy2 - iy1);
  const elArea = elementBox.width * elementBox.height;
  const regArea = regionBox.width * regionBox.height;
  const unionArea = elArea + regArea - interArea;

  const elementCoverage = interArea / elArea;
  const iou = unionArea > 0 ? interArea / unionArea : 0;

  // Weight element containment heavily so small buttons/terms inside a larger lasso rank high,
  // while penalizing giant full-page wrapper divs that dwarf the lasso.
  if (elArea > regArea * 4) {
    return Number((iou * 0.5).toFixed(4));
  }
  return Number((elementCoverage * 0.7 + iou * 0.3).toFixed(4));
}

/**
 * Fast deterministic FNV-1a 32-bit hash for normalized text snippets (works identically in browser & Node).
 */
export function hashTextPrefix(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim().slice(0, 96).toLowerCase();
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function buildSemanticFingerprint(params: {
  tag: string;
  role?: string;
  accessibleName?: string;
  text: string;
  bbox: BoundingBox;
  viewportWidth: number;
  viewportHeight: number;
}): SemanticFingerprint {
  const vw = Math.max(1, params.viewportWidth);
  const vh = Math.max(1, params.viewportHeight);
  return {
    tag: params.tag.toLowerCase(),
    role: params.role,
    accessibleName: params.accessibleName?.trim().slice(0, 64),
    textPrefixHash: hashTextPrefix(params.text),
    normBBox: [
      Number((params.bbox.x / vw).toFixed(4)),
      Number((params.bbox.y / vh).toFixed(4)),
      Number((params.bbox.width / vw).toFixed(4)),
      Number((params.bbox.height / vh).toFixed(4)),
    ],
  };
}

/**
 * Scores a candidate re-rendered DOM element against a saved SemanticFingerprint
 * when React/Vue invalidates WeakRef & backendNodeId.
 * Returns similarity in [0, 1]; >= 0.65 indicates a confident match.
 */
export function scoreFingerprintSimilarity(
  target: SemanticFingerprint,
  candidate: SemanticFingerprint
): number {
  if (target.tag !== candidate.tag) return 0;

  let score = 0.25; // Tag matches
  if (target.textPrefixHash === candidate.textPrefixHash && target.textPrefixHash !== hashTextPrefix('')) {
    score += 0.45;
  } else if (
    target.accessibleName &&
    candidate.accessibleName &&
    target.accessibleName.toLowerCase() === candidate.accessibleName.toLowerCase()
  ) {
    score += 0.35;
  }

  if (target.role && candidate.role && target.role === candidate.role) {
    score += 0.1;
  }

  const dx = target.normBBox[0] - candidate.normBBox[0];
  const dy = target.normBBox[1] - candidate.normBBox[1];
  const dist = Math.hypot(dx, dy);
  const proximity = Math.max(0, 1 - dist * 4);
  score += proximity * 0.2;

  return Number(Math.min(1, score).toFixed(4));
}
