/** Import for its effect before rendering an editor: Monaco is loaded from this app (scripts/copy-monaco.mjs), not a CDN. */
import { loader } from '@monaco-editor/react';

loader.config({ paths: { vs: '/monaco/vs' } });
