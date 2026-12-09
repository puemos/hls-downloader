import { beforeEach, describe, expect, it, vi } from "vitest";
const browser = vi.hoisted(() => ({
  addListener: vi.fn(),
  getTab: vi.fn(),
  setIcon: vi.fn(),
  blocked: vi.fn(),
}));
vi.mock("webextension-polyfill", () => ({
  webRequest: { onCompleted: { addListener: browser.addListener } },
  tabs: { get: browser.getTab },
  browserAction: { setIcon: browser.setIcon },
  action: { setIcon: browser.setIcon },
}));
vi.mock("../src/blocklist", () => ({ isBlocked: browser.blocked }));
import { addPlaylistListener } from "../src/listeners/addPlaylistListener";
import { playlistsSlice } from "@hls-downloader/core/lib/store/slices";

describe("playlist capture", () => {
  let store: any;
  let listener: (details: any) => Promise<void>;
  const details = (url: string, type: string, statusCode = 200) => ({
    url,
    tabId: 10,
    statusCode,
    initiator: "https://example.com/",
    responseHeaders: [{ name: "Content-Type", value: type }],
  });
  beforeEach(() => {
    vi.resetAllMocks();
    browser.getTab.mockResolvedValue({
      id: 10,
      title: "Video",
      url: "https://example.com/watch",
    });
    browser.setIcon.mockResolvedValue(undefined);
    browser.blocked.mockReturnValue(false);
    store = {
      getState: () => ({ playlists: { playlists: {} } }),
      dispatch: vi.fn(),
      subscribe: vi.fn().mockReturnValue(vi.fn()),
    };
    addPlaylistListener(store);
    listener = browser.addListener.mock.calls[0][0];
  });

  it("observes extensionless XHR and native media responses", () => {
    const filter = browser.addListener.mock.calls[0][1];
    expect(filter.urls).toEqual(["http://*/*", "https://*/*"]);
    expect(filter.types).toEqual(
      expect.arrayContaining(["xmlhttprequest", "media"]),
    );
  });

  it("captures concurrent reloads once, preserves the fetch URI and allows recapture", async () => {
    let playlists = playlistsSlice.reducer(undefined, { type: "init" });
    store.getState = () => ({ playlists });
    store.dispatch.mockImplementation(
      (action: ReturnType<typeof playlistsSlice.actions.addPlaylist>) => {
        playlists = playlistsSlice.reducer(playlists, action);
      },
    );
    const base = "https://cdn.example/live.m3u8?rendition=hi&sig=a%2Fb";
    const first = base + "&_HLS_msn=41&_HLS_part=0";
    const capture = (url: string) => listener(details(url, "audio/mpegurl"));
    await Promise.all([
      capture(first),
      capture(base + "&_HLS_msn=41&_HLS_part=1"),
    ]);
    await capture(base);
    expect(store.dispatch).toHaveBeenCalledTimes(1);
    expect(playlists.playlists[first]).toMatchObject({ id: first, uri: first });
    expect(store.subscribe).toHaveBeenCalledTimes(1);

    await capture(base.replace("rendition=hi", "rendition=lo"));
    await capture(base.replace("a%2Fb", "other"));
    expect(store.dispatch).toHaveBeenCalledTimes(3);

    playlists = playlistsSlice.reducer(
      playlists,
      playlistsSlice.actions.removePlaylist({ playlistID: first }),
    );
    await capture(base);
    expect(playlists.playlists[base]?.uri).toBe(base);
  });

  it("replaces a failed capture when a later reload for the same rendition arrives", async () => {
    let playlists = playlistsSlice.reducer(undefined, { type: "init" });
    store.getState = () => ({ playlists });
    store.dispatch.mockImplementation((action: any) => {
      playlists = playlistsSlice.reducer(playlists, action);
    });
    const base = "https://cdn.example/live.m3u8?rendition=hi";
    const first = base + "&_HLS_msn=10&_HLS_part=0";
    const second = base + "&_HLS_msn=10&_HLS_part=1";
    const third = base + "&_HLS_msn=10&_HLS_part=2";
    const capture = (url: string) => listener(details(url, "audio/mpegurl"));

    await capture(first);
    expect(playlists.playlists[first]?.uri).toBe(first);

    playlists = playlistsSlice.reducer(
      playlists,
      playlistsSlice.actions.fetchPlaylistLevelsFailed({ playlistID: first }),
    );
    expect(playlists.playlistsStatus[first]?.status).toBe("error");

    await capture(second);
    expect(playlists.playlists[first]).toBeUndefined();
    expect(playlists.playlists[second]).toMatchObject({
      id: second,
      uri: second,
    });
    expect(playlists.playlistsStatus[second]?.status).toBe("init");

    playlists = playlistsSlice.reducer(
      playlists,
      playlistsSlice.actions.fetchPlaylistLevelsSuccess({ playlistID: second }),
    );
    await capture(third);
    expect(Object.keys(playlists.playlists)).toEqual([second]);
  });

  it("prefers a full playlist over an earlier _HLS_skip delta capture", async () => {
    let playlists = playlistsSlice.reducer(undefined, { type: "init" });
    const subscribers = new Set<() => void>();
    const unsubscribeFns: Array<ReturnType<typeof vi.fn>> = [];
    store.getState = () => ({ playlists });
    store.subscribe.mockImplementation((fn: () => void) => {
      subscribers.add(fn);
      const unsub = vi.fn(() => subscribers.delete(fn));
      unsubscribeFns.push(unsub);
      return unsub;
    });
    store.dispatch.mockImplementation((action: any) => {
      playlists = playlistsSlice.reducer(playlists, action);
      for (const fn of [...subscribers]) fn();
    });

    const base = "https://cdn.example/live.m3u8?rendition=hi";
    const delta1 = base + "&_HLS_msn=20&_HLS_skip=YES";
    const delta2 = base + "&_HLS_msn=21&_HLS_skip=YES";
    const full = base + "&_HLS_msn=22";
    const delta3 = base + "&_HLS_msn=23&_HLS_skip=YES";
    const capture = (url: string) => listener(details(url, "audio/mpegurl"));

    await capture(delta1);
    expect(Object.keys(playlists.playlists)).toEqual([delta1]);

    // Another delta reload is still deduplicated.
    await capture(delta2);
    expect(Object.keys(playlists.playlists)).toEqual([delta1]);

    // A full playlist replaces the delta capture and cleans up its subscriber.
    await capture(full);
    expect(playlists.playlists[delta1]).toBeUndefined();
    expect(playlists.playlists[full]).toMatchObject({ id: full, uri: full });
    expect(unsubscribeFns[0]).toHaveBeenCalledTimes(1);

    // Later delta reloads do not replace the full playlist.
    await capture(delta3);
    expect(Object.keys(playlists.playlists)).toEqual([full]);
  });

  it.each([
    "application/vnd.apple.mpegurl",
    "application/x-mpegurl",
    "audio/mpegurl",
    "audio/x-mpegurl",
    "Audio/MpegURL; charset=utf-8",
  ])("captures a playlist served as %s", async (mime) => {
    await listener(
      details("https://cdn.example.com/master.m3u8?token=value", mime),
    );
    expect(store.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "playlists/addPlaylist" }),
    );
  });

  it.each(["master.m3u8", "master.m3u", "MASTER.M3U8"])(
    "captures %s when a server uses a generic type",
    async (name) => {
      await listener(
        details(
          `https://cdn.example.com/${name}?token=value`,
          "application/octet-stream",
        ),
      );
      expect(store.dispatch).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    "application/json",
    "text/html",
    "video/mp4",
    "audio/mpeg",
    "application/x-mpegurl-fake",
  ])("ignores unrelated %s responses", async (mime) => {
    await listener(details("https://cdn.example.com/resource", mime));
    expect(store.dispatch).not.toHaveBeenCalled();
  });

  it.each([403, 404, 500])(
    "ignores failed HTTP %i responses even for an HLS URL",
    async (status) => {
      await listener(
        details("https://cdn.example.com/master.m3u8", "audio/mpegurl", status),
      );
      expect(store.dispatch).not.toHaveBeenCalled();
    },
  );

  it("ignores blocked initiators", async () => {
    browser.blocked.mockReturnValue(true);
    await listener(
      details("https://cdn.example.com/master.m3u8", "audio/mpegurl"),
    );
    expect(store.dispatch).not.toHaveBeenCalled();
  });

  it("handles a tab closing before its response is processed", async () => {
    browser.getTab.mockRejectedValue(new Error("No tab with id 10"));
    await expect(
      listener(
        details(
          "https://cdn.example.com/master.m3u8",
          "application/vnd.apple.mpegurl",
        ),
      ),
    ).resolves.toBeUndefined();
    expect(store.dispatch).not.toHaveBeenCalled();
  });
});
