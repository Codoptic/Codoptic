/** SVG marker definitions for edge arrowheads and UML relation ends. */
import type { EdgeRelation, IREdge } from '../ir/types';

export const ARROW_FWD_ID = 'codoptic-arrow-fwd';
export const ARROW_BWD_ID = 'codoptic-arrow-bwd';
export const ARROW_THICK_ID = 'codoptic-arrow-thick';
/** Open arrowhead: async messages, replies and dependencies. */
export const ARROW_OPEN_ID = 'codoptic-arrow-open';
/** Hollow triangle: inheritance and implementation. */
export const UML_INHERIT_ID = 'codoptic-uml-inherit';
/** Filled diamond: composition. */
export const UML_COMPOSITION_ID = 'codoptic-uml-composition';
/** Hollow diamond: aggregation. */
export const UML_AGGREGATION_ID = 'codoptic-uml-aggregation';

const MARKER_STROKE = 'rgba(180, 188, 204, 0.85)';

export const MARKER_DEFS = `
  <marker id="${ARROW_FWD_ID}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="4.8" markerHeight="4.8" orient="auto-start-reverse">
    <path d="M0,0 L10,5 L0,10 Z" fill="rgba(180, 188, 204, 0.85)"/>
  </marker>
  <marker id="${ARROW_BWD_ID}" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="4.8" markerHeight="4.8" orient="auto">
    <path d="M10,0 L0,5 L10,10 Z" fill="rgba(180, 188, 204, 0.85)"/>
  </marker>
  <marker id="${ARROW_THICK_ID}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
    <path d="M0,0 L10,5 L0,10 Z" fill="rgba(220, 226, 240, 0.95)"/>
  </marker>
  <marker id="${ARROW_OPEN_ID}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
    <path d="M0,0 L10,5 L0,10" fill="none" stroke="${MARKER_STROKE}" stroke-width="1.4"/>
  </marker>
  <marker id="${UML_INHERIT_ID}" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
    <path d="M0,0 L12,6 L0,12 Z" fill="none" stroke="${MARKER_STROKE}" stroke-width="1.2"/>
  </marker>
  <marker id="${UML_COMPOSITION_ID}" viewBox="0 0 12 12" refX="1" refY="6" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
    <path d="M0,6 L6,0 L12,6 L6,12 Z" fill="${MARKER_STROKE}"/>
  </marker>
  <marker id="${UML_AGGREGATION_ID}" viewBox="0 0 12 12" refX="1" refY="6" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
    <path d="M0,6 L6,0 L12,6 L6,12 Z" fill="none" stroke="${MARKER_STROKE}" stroke-width="1.2"/>
  </marker>
`;

export interface EdgeEndStyle {
  markerEnd?: string;
  markerStart?: string;
  dash?: string;
}

/**
 * The line ends and dash of an edge. A UML relation replaces the plain arrow: inheritance and implementation end in a
 * hollow triangle (implementation is dashed), composition and aggregation put a diamond at the source, and dependency
 * is dashed with an open arrow.
 */
export function edgeEndStyle(edge: Pick<IREdge, 'kind' | 'relation'>): EdgeEndStyle {
  const relation: EdgeRelation | undefined = edge.relation;
  if (relation) {
    switch (relation) {
      case 'inheritance':
        return { markerEnd: `url(#${UML_INHERIT_ID})` };
      case 'implementation':
        return { markerEnd: `url(#${UML_INHERIT_ID})`, dash: '6 4' };
      case 'composition':
        return { markerStart: `url(#${UML_COMPOSITION_ID})` };
      case 'aggregation':
        return { markerStart: `url(#${UML_AGGREGATION_ID})` };
      case 'dependency':
        return { markerEnd: `url(#${ARROW_OPEN_ID})`, dash: '4 4' };
    }
  }
  const fwdMarker = edge.kind === 'thick' ? ARROW_THICK_ID : ARROW_FWD_ID;
  return {
    markerEnd: edge.kind === 'bwd' ? undefined : `url(#${fwdMarker})`,
    markerStart: edge.kind === 'bwd' || edge.kind === 'bi' ? `url(#${ARROW_BWD_ID})` : undefined,
    dash: edge.kind === 'dashed' ? '4 4' : undefined,
  };
}
