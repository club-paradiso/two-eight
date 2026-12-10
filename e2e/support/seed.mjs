// Test-only helpers: write records straight into the app's IndexedDB from a Playwright page.
// Nothing here ships in the app. Call after the page has loaded once (the app creates the database).

/** @param {import('@playwright/test').Page} page  @param {Record<string, object[]>} stores */
export async function seed(page, stores) {
  await page.evaluate(async (data) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('two-eight');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const names = Object.keys(data).filter((name) => data[name].length > 0);
    await new Promise((resolve, reject) => {
      const tx = db.transaction(names, 'readwrite');
      for (const name of names) for (const record of data[name]) tx.objectStore(name).put(record);
      tx.oncomplete = () => resolve(undefined);
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    // Tell the open app to re-read, the same way its own storage layer does.
    try {
      const channel = new BroadcastChannel('two-eight-db');
      channel.postMessage({ stores: names });
      channel.close();
    } catch {
      /* ignore */
    }
  }, stores);
}

/** A flat poster frame as a JPEG data URL, drawn in the page (no binary fixtures in the repo). */
export async function posterDataUrl(page, { portrait = false, tone = 0 } = {}) {
  return page.evaluate(
    ({ portrait, tone }) => {
      const canvas = document.createElement('canvas');
      canvas.width = portrait ? 180 : 320;
      canvas.height = portrait ? 320 : 180;
      const ctx = canvas.getContext('2d');
      const tones = ['#2b2d2a', '#3a3327', '#26313a', '#33273a'];
      ctx.fillStyle = tones[tone % tones.length];
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#8a8d85';
      const cx = canvas.width / 2;
      const cy = canvas.height / 2;
      ctx.beginPath();
      ctx.arc(cx, cy - 34, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(cx - 4, cy - 22, 8, 44);
      ctx.fillRect(cx - 30, cy - 14, 60, 6);
      ctx.fillRect(cx - 16, cy + 22, 8, 36);
      ctx.fillRect(cx + 8, cy + 22, 8, 36);
      return canvas.toDataURL('image/jpeg', 0.7);
    },
    { portrait, tone },
  );
}

const DAY = 86_400_000;

/**
 * A believable library for visual checks: mixed sources, statuses, sections and two weeks of sessions.
 * All ids are stable so tests can link straight to a project.
 */
export async function demoLibrary(page, now = Date.now()) {
  const base = { createdAt: now - 20 * DAY, updatedAt: now - DAY };
  const posters = await Promise.all([0, 1, 2, 3].map((tone) => posterDataUrl(page, { tone, portrait: tone === 2 })));
  const titles = [
    ['p-chorus', 'Chorus drill', 'learning', true, ['kpop', 'chorus']],
    ['p-break', 'Dance break 0:58', 'learning', false, ['break']],
    ['p-class', 'Saturday class combo', 'new', false, ['class', 'hiphop']],
    ['p-full', 'Full run-through', 'completed', true, ['kpop']],
    ['p-foot', 'Footwork basics', 'learning', false, []],
    ['p-yt', 'Mirrored practice video', 'new', false, ['mirrored']],
  ];
  const projects = titles.map(([id, title, status, favorite, tags], i) => ({
    ...base,
    id,
    title,
    status,
    favorite,
    tags,
    notes: i === 0 ? 'Arms late on count 5. Keep shoulders down.' : '',
    songTitle: i === 3 ? 'Demo song' : undefined,
    artist: i === 3 ? 'Demo artist' : undefined,
    difficulty: i === 2 ? 3 : undefined,
    primarySourceId: `s-${id}`,
    lastPracticedAt: status === 'new' ? undefined : now - (i * 2 + 0.2) * DAY,
    thumbnail: id === 'p-yt' ? undefined : posters[i % posters.length],
    createdAt: now - (20 - i) * DAY,
    updatedAt: now - i * DAY,
  }));
  const sources = projects.map((project, i) => ({
    ...base,
    id: `s-${project.id}`,
    projectId: project.id,
    kind: project.id === 'p-yt' ? 'youtube' : 'local',
    role: 'reference',
    title: project.title,
    fileName: project.id === 'p-yt' ? undefined : `${project.id}.mp4`,
    mime: project.id === 'p-yt' ? undefined : 'video/mp4',
    sizeBytes: project.id === 'p-yt' ? undefined : (40 + i * 35) * 1024 * 1024,
    storage: project.id === 'p-yt' ? 'none' : 'opfs',
    blobKey: project.id === 'p-yt' ? undefined : `blob-${project.id}`,
    durationSec: 30 + i * 22,
    width: i === 2 ? 1080 : 1920,
    height: i === 2 ? 1920 : 1080,
    hasAudio: true,
    youtubeId: project.id === 'p-yt' ? 'dQw4w9WgXcQ' : undefined,
  }));
  const colors = ['lime', 'sky', 'coral', 'lilac', 'amber', 'mint'];
  const sections = [];
  const names = ['Intro', 'Verse 1', 'Pre-chorus', 'Chorus', 'Dance break', 'Outro'];
  const kinds = ['intro', 'verse', 'pre-chorus', 'chorus', 'dance-break', 'outro'];
  projects.slice(0, 5).forEach((project, p) => {
    const count = 3 + (p % 3);
    for (let i = 0; i < count; i++) {
      sections.push({
        ...base,
        id: `sec-${project.id}-${i}`,
        projectId: project.id,
        sourceId: `s-${project.id}`,
        name: names[i],
        kind: kinds[i],
        startSec: i * 8,
        endSec: i * 8 + 8,
        color: colors[i % colors.length],
        origin: 'manual',
        completed: project.status === 'completed' || (p === 0 && i < 2),
        selfConfidence: p === 0 && i === 2 ? 2 : p === 1 && i === 0 ? 4 : undefined,
      });
    }
  });
  const sessions = [];
  const plan = [
    [0, 0.3, 780, 0.75],
    [0, 1.2, 1260, 0.9],
    [1, 2.1, 600, 0.5],
    [0, 3.4, 420, 0.5],
    [4, 4.2, 900, 0.75],
    [1, 6.1, 1500, 0.75],
    [3, 7.3, 1800, 1],
    [3, 9.5, 1320, 0.9],
    [4, 11.2, 480, 0.5],
    [0, 12.4, 960, 0.5],
  ];
  plan.forEach(([p, daysAgo, activeSec, rate], i) => {
    const project = projects[p];
    const startedAt = now - daysAgo * DAY;
    const own = sections.filter((s) => s.projectId === project.id);
    const touched = {};
    own.slice(0, 2 + (i % 2)).forEach((section, k) => {
      touched[section.id] = { loops: 4 + k * 3, activeSec: Math.round(activeSec / 3), maxRate: rate };
    });
    sessions.push({
      id: `ses-${i}`,
      createdAt: startedAt,
      updatedAt: startedAt + activeSec * 1000,
      projectId: project.id,
      sourceId: `s-${project.id}`,
      startedAt,
      endedAt: startedAt + activeSec * 1300,
      activeSec,
      mode: i % 3 === 0 ? 'progressive' : 'breakdown',
      loopsCompleted: 10 + i * 2,
      rateSeconds: { [rate.toFixed(2)]: activeSec },
      sections: touched,
      selfConfidence: i % 4 === 0 ? 3 : undefined,
    });
  });
  const collections = [
    { ...base, id: 'c-showcase', name: 'Showcase set', projectIds: ['p-chorus', 'p-break', 'p-full'] },
    { ...base, id: 'c-warmup', name: 'Warm-up', projectIds: ['p-foot'] },
  ];
  return { projects, sources, sections, sessions, collections };
}
