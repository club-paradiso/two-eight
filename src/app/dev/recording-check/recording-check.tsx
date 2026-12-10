'use client';

import { useEffect } from 'react';
import * as recording from '@/engines/recording';
import * as blobStore from '@/engines/storage/blob-store';
import * as db from '@/engines/storage/db';
import * as library from '@/engines/storage/library';

/* Development harness only: exposes the engine on window for Playwright. No product UI here. */
export function RecordingCheck() {
  useEffect(() => {
    (window as unknown as Record<string, unknown>).__rec = { recording, blobStore, db, library };
    document.getElementById('harness')?.setAttribute('data-ready', 'yes');
  }, []);
  return <main id="harness" data-ready="no" />;
}
