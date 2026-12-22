/** The stages the diagram agent reports, in order, for the progress panel. Kept apart from the agent so the client bundle stays free of server code. */
export const DIAGRAM_AGENT_STAGES: Array<{ id: string; label: string }> = [
  { id: 'validate', label: 'Validating credentials' },
  { id: 'context', label: 'Reading the code' },
  { id: 'compile', label: 'Writing and checking the diagram' },
  { id: 'validate-dsl', label: 'Validating syntax' },
];
