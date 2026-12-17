/**
 * Fix pipeline stage labels, kept in a client-safe module: FixPanel renders them in the browser,
 * and fixPipeline.ts imports the provider runtime (Node-only key pool, env files).
 */
export const FIX_CLARIFY_STAGES = [
  { id: 'validate', label: 'Validating credentials' },
  { id: 'clarify', label: 'Drafting clarifying questions' },
];

export const FIX_APPLY_STAGES = [
  { id: 'validate', label: 'Validating credentials' },
  { id: 'fix', label: 'Applying changes to diagram' },
  { id: 'compile', label: 'Compiling DSL' },
  { id: 'validate-dsl', label: 'Validating syntax' },
];
