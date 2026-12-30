/**
 * The arithmetic for the picture of a picked element: the area around it with a margin, kept inside the page, and the private
 * fields that must be blanked, moved into picture pixels. The background script does the cropping with these numbers.
 */
(function (root, factory) {
  const picture = factory();
  if (typeof module === 'object' && module.exports) module.exports = picture;
  else root.CodopticPicture = picture;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const MARGIN = 24;

  /** The part of the page to show, around a box, clipped to the visible page. Numbers are page pixels. */
  function pictureRegion(box, view, margin = MARGIN) {
    const x0 = Math.max(0, Math.floor(box.x - margin));
    const y0 = Math.max(0, Math.floor(box.y - margin));
    const x1 = Math.min(view.width, Math.ceil(box.x + box.width + margin));
    const y1 = Math.min(view.height, Math.ceil(box.y + box.height + margin));
    return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
  }

  /** Each blank as a rectangle inside the picture: page pixels less the region's corner, times the picture's scale. */
  function blankRegions(blanks, region, scale) {
    return blanks.map((b) => ({
      x: Math.round((b.x - region.x) * scale),
      y: Math.round((b.y - region.y) * scale),
      width: Math.round(b.width * scale),
      height: Math.round(b.height * scale),
    }));
  }

  return { MARGIN, pictureRegion, blankRegions };
});
