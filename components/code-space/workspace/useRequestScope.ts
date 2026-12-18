'use client';

import { useCallback, useEffect, useRef } from 'react';
import { composeSignals, fetchWithTimeout, type FetchWithTimeoutInit } from '@/lib/code-space/client/fetchWithTimeout';

/**
 * Plain (non-streaming) workspace requests: every call gets a deadline and is aborted when the
 * workspace unmounts. `requestInProject` is additionally aborted when the user switches away from
 * that project, so a slow tree/git/graph load for project A can never land on project B. Keyed by
 * project id (not "current project") so a request for the project being switched *to* is never
 * cancelled by the switch itself.
 */
export function useRequestScope(activeProjectId: string | null) {
  const appController = useRef<AbortController | null>(null);
  const projectControllers = useRef<Map<string, AbortController>>(new Map());

  useEffect(() => {
    appController.current = new AbortController();
    const controllers = projectControllers.current;
    return () => {
      appController.current?.abort();
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
    };
  }, []);

  useEffect(() => {
    for (const [projectId, controller] of projectControllers.current) {
      if (projectId === activeProjectId) continue;
      controller.abort();
      projectControllers.current.delete(projectId);
    }
  }, [activeProjectId]);

  const request = useCallback(
    (input: RequestInfo | URL, init: FetchWithTimeoutInit = {}) =>
      fetchWithTimeout(input, { ...init, signal: composeSignals(appController.current?.signal, init.signal) }),
    [],
  );

  const requestInProject = useCallback(
    (projectId: string, input: RequestInfo | URL, init: FetchWithTimeoutInit = {}) => {
      let controller = projectControllers.current.get(projectId);
      if (!controller) {
        controller = new AbortController();
        projectControllers.current.set(projectId, controller);
      }
      return fetchWithTimeout(input, {
        ...init,
        signal: composeSignals(appController.current?.signal, controller.signal, init.signal),
      });
    },
    [],
  );

  return { request, requestInProject };
}

export type WorkspaceRequest = ReturnType<typeof useRequestScope>['request'];
export type WorkspaceProjectRequest = ReturnType<typeof useRequestScope>['requestInProject'];
