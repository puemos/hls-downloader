import { describe, expect, it } from "vitest";
import {
  hasHlsSkipDirective,
  playlistCaptureKey,
} from "../src/use-cases/playlist-capture-key";

describe("LL-HLS capture identity", () => {
  const uri = "https://cdn.example/live.m3u8";

  it("drops delivery directives and preserves signed query bytes", () => {
    const query = "token=a%2fb+%20&track=hi&track=alt&flag";
    expect(
      playlistCaptureKey(
        uri + "?_HLS_msn=1&" + query + "&_HLS_part=3&_HLS_skip=v2#frag",
      ),
    ).toBe(uri + "?" + query + "#frag");
    expect(playlistCaptureKey(uri + "?_HLS_msn=2")).toBe(uri);
  });

  it("retains other HLS parameters, values and fragments verbatim", () => {
    const url = uri + "?_HLS_pathway=cdn&x=_HLS_msn&sig=%7e#?_HLS_part=2";
    expect(playlistCaptureKey(url)).toBe(url);
    expect(playlistCaptureKey(uri + "#?_HLS_msn=2")).toBe(uri + "#?_HLS_msn=2");
  });

  it("detects _HLS_skip delivery directives only in the query string", () => {
    expect(hasHlsSkipDirective(uri + "?_HLS_skip=YES")).toBe(true);
    expect(hasHlsSkipDirective(uri + "?_HLS_msn=1&_HLS_skip=v2#frag")).toBe(
      true,
    );
    expect(hasHlsSkipDirective(uri + "?_HLS_msn=1&_HLS_part=0")).toBe(false);
    expect(hasHlsSkipDirective(uri + "?x=_HLS_skip=YES#?_HLS_skip=YES")).toBe(
      false,
    );
  });
});
