import { createStore } from "@hls-downloader/core/lib/store/configure-store";
import { playlistsSlice } from "@hls-downloader/core/lib/store/slices";
import {
  hasHlsSkipDirective,
  isHlsResponse,
  playlistCaptureKey,
  selectPlaylistCapturesByKey,
} from "@hls-downloader/core/lib/use-cases";
import {
  webRequest,
  tabs,
  browserAction as actiobV2,
  action as actiobV3,
} from "webextension-polyfill";
import { isBlocked } from "../blocklist";

export const FAILED_RETRY_COOLDOWN_MS = 30_000;

export function addPlaylistListener(store: ReturnType<typeof createStore>) {
  const failedAtByKey = new Map<string, number>();

  const isCoolingDown = (key: string) => {
    const failedAt = failedAtByKey.get(key);
    if (failedAt === undefined) return false;
    if (Date.now() - failedAt < FAILED_RETRY_COOLDOWN_MS) return true;
    failedAtByKey.delete(key);
    return false;
  };

  webRequest.onCompleted.addListener(
    async (details) => {
      if (details.tabId < 0) {
        return;
      }

      // Check if the request initiator is blocked
      if (details.initiator && isBlocked(details.initiator)) {
        return;
      }

      const contentTypeHeader = details.responseHeaders?.find(
        (h) => h.name.toLowerCase() === "content-type",
      );

      const contentType = contentTypeHeader?.value?.toLowerCase() || "";

      if (!isHlsResponse(details.url, contentType)) {
        return;
      }

      if (
        details.statusCode &&
        (details.statusCode < 200 || details.statusCode >= 300)
      ) {
        return;
      }

      const key = playlistCaptureKey(details.url);
      const incomingIsDelta = hasHlsSkipDirective(details.url);
      const resolveCapture = () => {
        const state = store.getState();
        const existing = selectPlaylistCapturesByKey(state).get(key);
        if (!existing) {
          return {
            capture: true as const,
            removeBeforeAddID: null as string | null,
            replaceOnReadyID: null as string | null,
          };
        }
        const status = state.playlists.playlistsStatus?.[existing.id]?.status;
        if (status === "error") {
          if (isCoolingDown(key)) {
            return {
              capture: false as const,
              removeBeforeAddID: null as string | null,
              replaceOnReadyID: null as string | null,
            };
          }
          return {
            capture: true as const,
            removeBeforeAddID: existing.id,
            replaceOnReadyID: null as string | null,
          };
        }
        if (hasHlsSkipDirective(existing.uri) && !incomingIsDelta) {
          if (isCoolingDown(key)) {
            return {
              capture: false as const,
              removeBeforeAddID: null as string | null,
              replaceOnReadyID: null as string | null,
            };
          }
          return {
            capture: true as const,
            removeBeforeAddID: null as string | null,
            replaceOnReadyID: existing.id,
          };
        }
        return {
          capture: false as const,
          removeBeforeAddID: null as string | null,
          replaceOnReadyID: null as string | null,
        };
      };

      if (!resolveCapture().capture) return;
      const tab = await tabs.get(details.tabId).catch(() => null);
      if (!tab) return;
      // Another completion may have captured or replaced this rendition during tabs.get().
      const decision = resolveCapture();
      if (!decision.capture) return;

      if (decision.removeBeforeAddID) {
        store.dispatch(
          playlistsSlice.actions.removePlaylist({
            playlistID: decision.removeBeforeAddID,
          }),
        );
      }

      store.dispatch(
        playlistsSlice.actions.addPlaylist({
          id: details.url,
          uri: details.url,
          initiator: tab.url,
          pageTitle: tab.title,
          createdAt: Date.now(),
        }),
      );

      const replaceOnReadyID = decision.replaceOnReadyID;
      const unsubscribe = store.subscribe(() => {
        const state = store.getState();
        const status = state.playlists.playlistsStatus?.[details.url]?.status;
        if (status === "ready") {
          if (!incomingIsDelta) {
            failedAtByKey.delete(key);
          }
          unsubscribe();
          if (replaceOnReadyID && state.playlists.playlists[replaceOnReadyID]) {
            store.dispatch(
              playlistsSlice.actions.removePlaylist({
                playlistID: replaceOnReadyID,
              }),
            );
          }
          const action = actiobV2 || actiobV3;
          void action.setIcon({
            tabId: tab.id,
            path: {
              "16": "assets/icons/16-new.png",
              "48": "assets/icons/48-new.png",
              "128": "assets/icons/128-new.png",
              "256": "assets/icons/256-new.png",
            },
          });
        } else if (status === "error") {
          failedAtByKey.set(key, Date.now());
          unsubscribe();
          if (
            replaceOnReadyID &&
            state.playlists.playlists[replaceOnReadyID] &&
            state.playlists.playlists[details.url]
          ) {
            store.dispatch(
              playlistsSlice.actions.removePlaylist({
                playlistID: details.url,
              }),
            );
          }
        } else if (!status) {
          unsubscribe();
        }
      });
    },
    {
      types: ["xmlhttprequest", "media"],
      urls: ["http://*/*", "https://*/*"],
    },
    ["responseHeaders"],
  );
}
