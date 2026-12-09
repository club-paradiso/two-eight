import clsx from 'clsx';
import { isSafeImageRef } from '@/engines/storage/validate';
import { Mark } from './shell/logo';

/**
 * A project's poster frame. Always letterboxed on the stage colour so portrait
 * phone videos and landscape stage recordings sit in the same grid without cropping.
 */
export function ProjectThumb({ src, alt = '', className, cover }: { src?: string; alt?: string; className?: string; cover?: boolean }) {
  const safe = src && isSafeImageRef(src) ? src : undefined;
  return (
    <div className={clsx('relative aspect-video overflow-hidden rounded-md bg-stage', className)}>
      {safe ? (
        <img
          src={safe}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className={clsx('absolute inset-0 size-full', cover ? 'object-cover' : 'object-contain')}
        />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center text-ink-3/50">
          <Mark className="h-6 w-10" />
        </div>
      )}
    </div>
  );
}
