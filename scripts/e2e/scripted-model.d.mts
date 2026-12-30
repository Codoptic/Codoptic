export interface ScriptedModel {
  url: string;
  port: number;
  /** Adds answers to the end of the queue. */
  queue: (steps: object[]) => void;
  /** Lets every answer held by a pause go on. */
  release: () => void;
  close: () => Promise<void>;
}

export function startScriptedModel(options?: { port?: number; host?: string; steps?: object[]; dump?: string }): Promise<ScriptedModel>;
