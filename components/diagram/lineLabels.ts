/**
 * Shows the labels of the lines that touch the hovered box or line, and hides the others. Only the lines on the
 * hovered item change, so a big diagram does not get re-styled on every move.
 */
export function showLineLabels(root: Element, id: string | null): void {
  root.querySelectorAll('[data-kind="edge-label"].is-shown').forEach((label) => label.classList.remove('is-shown'));
  if (!id) return;
  root.querySelectorAll<SVGGElement>('[data-kind="edge"]').forEach((edge) => {
    if (edge.dataset.id !== id && edge.dataset.source !== id && edge.dataset.target !== id) return;
    edge.querySelector('[data-kind="edge-label"]')?.classList.add('is-shown');
  });
}
