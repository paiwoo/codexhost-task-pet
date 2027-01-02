# Sources and licenses

## CodexHost extension and artwork

This project separates the Pet Companion extension originally submitted in [CodexHost #1312](https://github.com/BytePioneer-AI/codex-host/pull/1312), commit `b36ed5153f2ff226d3c66b3abb3625ac1ab29f4a`. It uses the public Host services merged by [#1332](https://github.com/BytePioneer-AI/codex-host/pull/1332); Host implementation files are not bundled.

The extension source and the CodexHost otter are distributed under **LGPL-3.0-only**, as in [the upstream project](https://github.com/BytePioneer-AI/codex-host). `LICENSE` contains the LGPL v3 text. `COPYING.txt` contains the [GNU GPL v3 text](https://www.gnu.org/licenses/gpl-3.0.txt) incorporated by LGPL v3.

`assets/codexhost-otter.svg` combines the upstream colored otter and light interior backing from `packages/renderer-extension/src/assets/codexhost-otter-color.svg` and `codexhost-otter-dark.svg`. The renderer adds motion without changing the brand silhouette. Product names and marks identify their respective projects.

`assets/codexhost-otter-3d.png` is an AI-assisted adaptation of the CodexHost otter generated through the configured Lingfaku `gpt-image-2` workflow. `scripts/assemble-otter.py` assembles its nine action poses and nine working frames into a 3×6 sheet. The built-in otter renderer uses this sheet for the translucent cyan display, tapping, blinking and tail movement.

[Task Pet](https://github.com/paiwoo/codexhost-task-pet) is maintained by Paiven and derived from [Pet Companion 1.0.16 by dooublemai-boop](https://github.com/dooublemai-boop/codexhost-pet-companion). Changes include task grouping, completion receipts and offline ZIP imports. The 1.2.4 changes dated 2026-12-19 cover product descriptions, settings labels, localized status messages, documentation, screenshots and bundled license texts. The 1.3.0 changes on 2027-01-01 and 2027-01-02 add per-device remote alerts, navigation and documentation. Only the LGPL otter is bundled as a pet. The separately unlicensed scene sheet and marketplace are excluded.

## Bundled image decoders

`vendor/` contains generated JavaScript bundles and unmodified WASM encoded as base64 ES modules from pinned npm packages. The installer accepts standard module and text files; no runtime fetch or npm installation is required.

| Component | Version | Source | License files |
| --- | --- | --- | --- |
| jSquash PNG | 3.1.1 | https://github.com/jamsinclair/jSquash/tree/main/packages/png | `vendor/png.LICENSE.txt`, `vendor/png.codec.LICENSE.txt` |
| jSquash WebP | 1.5.0 | https://github.com/jamsinclair/jSquash/tree/main/packages/webp | `vendor/webp.LICENSE.txt`, `vendor/webp.codec.LICENSE.txt` |

The JavaScript wrappers are Apache-2.0; accompanying codec notices are retained verbatim. Bundles are produced with esbuild by `scripts/build-codecs.mjs`, without editing decoder source. The WASM executes only in the Node backend. Frontend modules use no third-party runtime libraries.

## User-imported pets

User collections are not redistributed with Task Pet. Keep the original license, author credit and source with each imported package. An absent license does not grant permission to redistribute the artwork.
