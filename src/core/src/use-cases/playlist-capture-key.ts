import { createSelector } from "@reduxjs/toolkit";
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

// Derive the index from the captures so removing or clearing them also permits
// recapture. Never index incoming reload URLs, which change during playback.
export const selectPlaylistCaptureKeys = createSelector(
  [(state: RootState) => state.playlists.playlists],
  (playlists) =>
    new Set(
      Object.values(playlists).flatMap((playlist) =>
        playlist ? [playlistCaptureKey(playlist.uri)] : [],
      ),
    ),
);
