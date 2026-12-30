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
  function blankRegions(blanks, region, scale, scaleY = scale) {
    return blanks.map((b) => ({
      x: Math.round((b.x - region.x) * scale),
      y: Math.round((b.y - region.y) * scaleY),
      width: Math.round(b.width * scale),
      height: Math.round(b.height * scaleY),
    }));
  }

  /**
   * Where a region of the page sits in the captured picture. The capture is the visible page at the device pixel ratio, so each
   * axis has its own scale (captured size over the page size), and the cut is clipped to the capture.
   */
  function cutIn(region, view, captured) {
    const sx = captured.width / view.width;
    const sy = captured.height / view.height;
    const x = Math.min(captured.width, Math.max(0, Math.round(region.x * sx)));
    const y = Math.min(captured.height, Math.max(0, Math.round(region.y * sy)));
    const right = Math.min(captured.width, Math.round((region.x + region.width) * sx));
    const bottom = Math.min(captured.height, Math.round((region.y + region.height) * sy));
    return { x, y, w: Math.max(0, right - x), h: Math.max(0, bottom - y), sx, sy };
  }

  /** The offset of a frame's origin in the top window, from the steps out of the frame (each the frame's place in its parent). */
  function offsetOf(steps) {
    return steps.reduce((sum, step) => ({ x: sum.x + step.left, y: sum.y + step.top }), { x: 0, y: 0 });
  }

  /** A box in a frame moved into the top window, where the picture is taken. */
  function toTopBox(box, steps) {
    const off = offsetOf(steps);
    return { x: box.x + off.x, y: box.y + off.y, width: box.width, height: box.height };
  }

  return { MARGIN, pictureRegion, blankRegions, cutIn, offsetOf, toTopBox };
});
