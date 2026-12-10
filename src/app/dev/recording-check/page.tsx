import { notFound } from 'next/navigation';
import { RecordingCheck } from './recording-check';

/** Development-only harness for driving the recording engine from Playwright. Not part of the product. */
export default function RecordingCheckPage() {
  if (process.env.NODE_ENV === 'production') notFound();
  return <RecordingCheck />;
}
