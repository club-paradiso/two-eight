import { Suspense } from 'react';
import { LibraryFallback, LibraryScreen } from '@/features/library/library-screen';

export default function Page() {
  // The screen reads its search / filter state from the query string, so it renders on the client.
  return (
    <Suspense fallback={<LibraryFallback />}>
      <LibraryScreen />
    </Suspense>
  );
}
