'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { PlaybackController } from '@/engines/playback/controller';
import { PLAN_START, planGoTo, planOnPass, type PlanProgress, type PracticePlan } from '@/engines/practice/plans';

/**
 * Walks a practice plan (speed ladder, chain, breakdown) on the transport: each completed loop
 * pass advances it, and a finished step moves the loop and speed on to the next one.
 */

export interface PlanRun {
  plan: PracticePlan;
  progress: PlanProgress;
}

const EPS = 1e-3;

function applyStep(controller: PlaybackController, plan: PracticePlan, index: number, seek: boolean): void {
  const step = plan.steps[index];
  if (!step) return;
  controller.setLoop(step.startSec, step.endSec);
  controller.setRate(step.rate);
  if (seek) controller.seek(step.startSec);
}

export function usePlanRunner(controller: PlaybackController | null) {
  const [run, setRunState] = useState<PlanRun | null>(null);
  const runRef = useRef<PlanRun | null>(null);
  const setRun = useCallback((next: PlanRun | null) => {
    runRef.current = next;
    setRunState(next);
  }, []);

  useEffect(() => {
    if (!controller) return;
    return controller.on('pass', ({ region }) => {
      const current = runRef.current;
      if (!current || current.progress.finished) return;
      const step = current.plan.steps[current.progress.stepIndex];
      // The user moved the loop by hand: the plan no longer describes what is playing.
      if (!step || Math.abs(step.startSec - region.startSec) > EPS || Math.abs(step.endSec - region.endSec) > EPS) {
        setRun(null);
        return;
      }
      const { progress, advanced } = planOnPass(current.plan, current.progress);
      if (progress.finished) controller.pause();
      else if (advanced) applyStep(controller, current.plan, progress.stepIndex, false);
      setRun({ plan: current.plan, progress });
    });
  }, [controller, setRun]);

  // Dropping the controller (source switch) ends the run.
  useEffect(() => () => setRun(null), [controller, setRun]);

  const start = useCallback(
    (plan: PracticePlan) => {
      if (!controller || plan.steps.length === 0) return;
      controller.setRepeat('infinite');
      applyStep(controller, plan, 0, true);
      setRun({ plan, progress: PLAN_START });
      void controller.play();
    },
    [controller, setRun],
  );

  const goTo = useCallback(
    (index: number) => {
      const current = runRef.current;
      if (!controller || !current) return;
      const progress = planGoTo(current.plan, index);
      applyStep(controller, current.plan, progress.stepIndex, true);
      setRun({ plan: current.plan, progress });
    },
    [controller, setRun],
  );

  const stop = useCallback(() => {
    if (runRef.current && controller?.getSnapshot().wantsPlay) controller.pause();
    setRun(null);
  }, [controller, setRun]);

  return { run, start, goTo, stop };
}
