import fs from 'node:fs';
import path from 'node:path';

/** Dataset of a validated experiment, reduced to its playlist. Reads files, so Node.js only. */
export function loadAndResolveDataset(
  spec,
  { defaultDatasetPath, baseDirectory = process.cwd() } = {}
) {
  const content = spec.content ?? {};
  let dataset;
  let datasetPath = null;
  if (content.dataset !== undefined) {
    dataset = structuredClone(content.dataset);
  } else {
    const selected = content.datasetPath ?? defaultDatasetPath;
    if (!selected) throw new TypeError('No datasetPath or inline dataset provided');
    datasetPath =
      selected instanceof URL ? selected.pathname : path.resolve(baseDirectory, selected);
    dataset = JSON.parse(fs.readFileSync(datasetPath, 'utf8'));
  }
  if (!dataset || !Array.isArray(dataset.videos) || !dataset.videos.length)
    throw new TypeError('Dataset must contain videos[]');
  const all = new Map(dataset.videos.map(v => [v.videoId, v]));
  const allowed = content.videos ?? [...all.keys()];
  for (const id of allowed) if (!all.has(id)) throw new Error(`Unknown content.videos entry ${id}`);
  const playlist = content.playlist ?? allowed;
  if (!playlist.length) throw new TypeError('Resolved playlist must not be empty');
  for (const id of playlist)
    if (!allowed.includes(id) || !all.has(id))
      throw new Error(`Playlist entry ${id} is not in the selected video set`);
  const resolved = {
    ...structuredClone(dataset),
    videos: playlist.map(id => structuredClone(all.get(id)))
  };
  return {
    dataset: resolved,
    datasetPath,
    selectedVideos: structuredClone(allowed),
    playlist: structuredClone(playlist)
  };
}
