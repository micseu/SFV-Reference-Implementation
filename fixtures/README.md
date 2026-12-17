# Media fixtures

The three DASH assets in `dash/v1`–`dash/v3` are **synthetic test signals**
generated with FFmpeg. They contain no third-party audiovisual material, no
recordings of people and no captured content.

| Property       | Value                                                                                 |
| -------------- | ------------------------------------------------------------------------------------- |
| Video source   | FFmpeg `testsrc` pattern (colour bars, moving gradient, frame counter and timestamp)  |
| Variants       | `v1` unmodified; `v2` and `v3` mirrored/rotated copies so the three assets differ     |
| Audio source   | FFmpeg `sine` generator, 440 Hz tone                                                  |
| Duration       | 6 s per asset, 2 s segments (`SegmentTimeline`, `isoff-live` profile)                 |
| Video encoding | H.264 Constrained Baseline (x264 core 164 r3108), 30 fps, 9:16                        |
| Video ladder   | 180 kbps 180×320, 350 kbps 270×480, 650 kbps 360×640                                  |
| Audio encoding | AAC-LC, mono, 48 kHz, 64 kbps                                                         |
| Packaging      | FFmpeg DASH muxer (libavformat 61.7.103); `manifest-video-only.mpd` omits the audio   |

`content/content.json` lists every representation, segment URL and byte size;
`npm run validate:fixtures` checks it against the files in `dash/`.

## License

The fixtures were created for this repository and are distributed under the
repository's [BSD 3-Clause License](../LICENSE), like the source code.
