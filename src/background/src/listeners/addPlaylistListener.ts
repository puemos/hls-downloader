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

export function addPlaylistListener(store: ReturnType<typeof createStore>) {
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
          return { capture: true as const, replaceID: null as string | null };
        }
        const status = state.playlists.playlistsStatus?.[existing.id]?.status;
        const shouldReplace =
          status === "error" ||
          (hasHlsSkipDirective(existing.uri) && !incomingIsDelta);
        return shouldReplace
          ? { capture: true as const, replaceID: existing.id }
          : { capture: false as const, replaceID: null as string | null };
      };

      if (!resolveCapture().capture) return;
      const tab = await tabs.get(details.tabId).catch(() => null);
      if (!tab) return;
      // Another completion may have captured or replaced this rendition during tabs.get().
      const decision = resolveCapture();
      if (!decision.capture) return;

      if (decision.replaceID) {
        store.dispatch(
          playlistsSlice.actions.removePlaylist({
            playlistID: decision.replaceID,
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

      const unsubscribe = store.subscribe(() => {
        const status =
          store.getState().playlists.playlistsStatus?.[details.url]?.status;
        if (status === "ready") {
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
          unsubscribe();
        } else if (!status || status === "error") {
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
