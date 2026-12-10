/** Query-string routes: one prerendered shell per screen keeps the app usable offline. */
export function studioHref(projectId: string, options: { sectionId?: string; sourceId?: string } = {}): string {
  const params = new URLSearchParams({ id: projectId });
  if (options.sourceId) params.set('source', options.sourceId);
  if (options.sectionId) params.set('section', options.sectionId);
  return `/studio?${params.toString()}`;
}

export function importHref(projectId?: string): string {
  return projectId ? `/import?project=${encodeURIComponent(projectId)}` : '/import';
}
