import { createSelector } from "@reduxjs/toolkit";
import type { Playlist } from "../entities";
import type { RootState } from "../store/root-reducer";

// LL-HLS delivery directives describe a reload of a rendition. Preserve the
// exact spelling and ordering of all other fields, including signed queries.
export function playlistCaptureKey(uri: string): string {
  if (!uri.includes("_HLS_")) return uri;
  return uri.replace(/^([^?#]*)\?([^#]*)/, (_, path: string, query: string) => {
    const fields = query
      .split("&")
      .filter((field) => !/^_HLS_(msn|part|skip)(=|$)/.test(field));
    return fields.length ? path + "?" + fields.join("&") : path;
  });
}

// Delta playlist reloads omit older segments via the _HLS_skip directive.
export function hasHlsSkipDirective(uri: string): boolean {
  if (!uri.includes("_HLS_skip")) return false;
  const match = /^[^?#]*\?([^#]*)/.exec(uri);
  if (!match) return false;
  return match[1].split("&").some((field) => /^_HLS_skip(=|$)/.test(field));
}

// Derive the index from the captures so removing or clearing them also permits
// recapture. Never index incoming reload URLs, which change during playback.
export const selectPlaylistCapturesByKey = createSelector(
  [(state: RootState) => state.playlists.playlists],
  (playlists) => {
    const byKey = new Map<string, Playlist>();
    for (const playlist of Object.values(playlists)) {
      if (!playlist) continue;
      const key = playlistCaptureKey(playlist.uri);
      const existing = byKey.get(key);
      if (
        !existing ||
        (hasHlsSkipDirective(existing.uri) && !hasHlsSkipDirective(playlist.uri))
      ) {
        byKey.set(key, playlist);
      }
    }
    return byKey;
  },
);
