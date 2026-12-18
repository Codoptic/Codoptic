import type { ContextGraphEngine } from '../contextGraphEngine';
import type { InstructionLoader } from '../instructionLoader';
import type { PlanningEngine } from '../planningEngine';
import type { ValidationRunner } from '../validationRunner';
import type { RepairLoop } from '../repairLoop';
import type { EventStore } from '../eventStore';
import type { MemoryManager } from '../memoryManager';
import type { CoworkingRunManager } from '../coworkingRunManager';

/** Collaborators the per-mode run phases need from AgentRuntime. */
export interface RuntimeHost {
  readonly context: ContextGraphEngine;
  readonly instructions: InstructionLoader;
  readonly planning: PlanningEngine;
  readonly validation: ValidationRunner;
  readonly repairLoop: RepairLoop;
  readonly events: EventStore;
  readonly memories: MemoryManager;
  readonly coworking: CoworkingRunManager;
}
