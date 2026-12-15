# Licences in this repository

| What | Where | Licence | Text |
|---|---|---|---|
| The demo: page, scripts, firmware, docs | everything not listed below | **GPL-3.0-only** | `LICENSE` |
| **Flasher**: CircuitPython flashing from the page | `flasher/` | **Apache-2.0** | `flasher/LICENSE`, `flasher/NOTICE` |
| esptool-js (Espressif) | `flasher/vendor/esptool-js/` | Apache-2.0 | `flasher/vendor/esptool-js/LICENSE` |
| Fonts: Atkinson Hyperlegible (Braille Institute), Spline Sans Mono (Sorkin Type) | `fonts/` | **OFL-1.1** | `fonts/OFL-AtkinsonHyperlegible.txt`, `fonts/OFL-SplineSansMono.txt` |

The demo was GPL-2.0-only until v0.4.0 and is now GPL-3.0-only. The change
matters because the page and the flasher run together in one browser tab:
Apache-2.0 code cannot be combined with GPL-2.0-only code, but it can be
combined with GPL-3.0 code, so the page as a whole is now consistent.

The flasher keeps its own directory and its own licence (Apache-2.0, like
the esptool-js it bundles) so it can be copied into other projects as is.
Nothing in `flasher/` depends on anything outside it, and nothing outside it
depends on anything in it except the Firmware tab's "Flash CircuitPython"
button. `flasher/vendor/esptool-js/SHA256` records the hash of the
unmodified npm release; `tests/check_imports.mjs` checks it.

The fonts in `fonts/` are bundled so the page needs no third-party requests
and works offline. The SIL Open Font License allows them to be distributed
with software under any licence, as long as the font files themselves keep
the OFL and are not sold on their own. They come from Fontsource's packages
of the upstream fonts, unmodified.
