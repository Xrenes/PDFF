// Builds one document section (one original PDF page) from detected bands
// and the text items pdf.js extracted from that page.
import { newId, DEFAULT_MARGIN } from './doc.js';
import { itemsToText } from './textify.js';

const BOTTOM_MARGIN = 54;
const FOOTER_CLEARANCE = 6;
const MAX_ITEM_DISTANCE = 20;
const MIN_TEXT_WIDTH = 200;

function round2(n) {
  return Math.round(n * 100) / 100;
}

function distanceToBand(y, band) {
  if (y < band.top) return band.top - y;
  if (y > band.bottom) return y - band.bottom;
  return 0;
}

/** Gives every text item to the band it sits in (by its vertical centre). */
function assignItems(bands, items) {
  const buckets = bands.map(() => []);
  for (const item of items) {
    const center = item.y - item.size * 0.35;
    let best = -1;
    let bestDistance = Infinity;
    bands.forEach((band, i) => {
      const d = distanceToBand(center, band);
      if (d < bestDistance) {
        bestDistance = d;
        best = i;
      }
    });
    if (best >= 0 && bestDistance < MAX_ITEM_DISTANCE) buckets[best].push(item);
  }
  return bands.map((band, i) => ({ ...band, items: buckets[i], text: itemsToText(buckets[i]) }));
}

function contentBounds(flowBands, width) {
  const items = flowBands.flatMap((b) => b.items);
  let left;
  let right;
  if (items.length) {
    left = Math.min(...items.map((i) => i.x));
    right = Math.max(...items.map((i) => i.x + i.w));
  } else {
    const inked = flowBands.filter((b) => Number.isFinite(b.minX) && Number.isFinite(b.maxX));
    if (inked.length) {
      left = Math.min(...inked.map((b) => b.minX));
      right = Math.max(...inked.map((b) => b.maxX));
    }
  }
  if (left === undefined || right - left < MIN_TEXT_WIDTH) {
    left = DEFAULT_MARGIN;
    right = width - DEFAULT_MARGIN;
  }
  return { left: Math.max(18, left), right: Math.min(width - 18, right) };
}

function bandBlock(band, origPage, gapBefore) {
  return {
    id: newId('b'),
    type: 'band',
    origPage,
    crop: { y: band.top, h: round2(band.bottom - band.top) },
    gapBefore,
    ...(band.pinned ? { pinned: band.pinned } : {}),
    text: band.text,
    items: band.items,
  };
}

/**
 * @param {{origPage:number,width:number,height:number,rotation?:number,
 *   bands:object[], items:{s:string,x:number,y:number,size:number,w:number}[]}} input
 *   bands in points (from findBands/markPinned); item y is the text baseline, top-down.
 */
export function buildSection({ origPage, width, height, rotation = 0, bands, items }) {
  const assigned = assignItems(bands, items);
  const flow = assigned.filter((b) => !b.pinned);
  const footer = assigned.find((b) => b.pinned === 'footer');
  const flowTop = flow.length ? flow[0].top : DEFAULT_MARGIN;
  const lastBottom = flow.length ? flow[flow.length - 1].bottom : flowTop;
  const limit = footer ? footer.top - FOOTER_CLEARANCE : height - BOTTOM_MARGIN;
  const { left, right } = contentBounds(flow, width);
  let prev = null;
  const blocks = assigned.map((band) => {
    const gapBefore = band.pinned || !prev ? 0 : round2(band.top - prev.bottom);
    if (!band.pinned) prev = band;
    return bandBlock(band, origPage, gapBefore);
  });
  return {
    id: newId('s'),
    origPage,
    width,
    height,
    rotation,
    flowTop,
    flowBottom: round2(Math.max(lastBottom, limit)),
    contentLeft: round2(left),
    contentWidth: round2(right - left),
    blocks,
  };
}
