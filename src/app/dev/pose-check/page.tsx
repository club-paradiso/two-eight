'use client';

/**
 * Development-only harness for the pose engine (driven by a Playwright script).
 * Exposes the engine on `window.__pose` and the chosen file on `window.__poseFile`.
 * Returns 404 in production builds.
 */
import { notFound } from 'next/navigation';
import { useEffect } from 'react';
import * as pose from '@/engines/pose';

declare global {
  interface Window {
    __pose?: typeof pose;
    __poseFile?: File | null;
  }
}

function PoseCheck() {
  useEffect(() => {
    window.__pose = pose;
    document.getElementById('ready')?.setAttribute('data-ready', 'true');
  }, []);
  return (
    <div className="p-4 text-ink">
      <input
        id="file"
        type="file"
        accept="video/*,image/*"
        onChange={(e) => {
          window.__poseFile = e.currentTarget.files?.[0] ?? null;
        }}
      />
      <video id="live" muted playsInline autoPlay className="mt-4 w-80 bg-stage" />
      <output id="ready" />
    </div>
  );
}

export default function Page() {
  if (process.env.NODE_ENV === 'production') notFound();
  return <PoseCheck />;
}
