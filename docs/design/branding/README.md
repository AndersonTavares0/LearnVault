# LearnVault brand

The brand is the name **LearnVault** set as text in the display serif (Playfair Display bold). There is no logo, seal or motto. The design record is [`DESIGN.md`](../../../DESIGN.md).

## Icon

One generic glyph: the Lucide `book-open` icon, drawn as a stroke in cream on a rounded warm-ink tile with a subtle border. No gold.

| File | Use |
| --- | --- |
| `learnvault-icon.svg` | The app icon, and the source of `crates/desktop/icons/icon.png` and the 48 px and larger sizes of `icon.ico` |
| `../../../apps/web-next/public/favicon.svg` | The favicon: a tighter crop with a heavier stroke, and the source of the 16 px and 32 px sizes of `icon.ico` |

All brand assets are vector. `icon.png` and `icon.ico` are the only brand rasters allowed in the repository; they are rendered from the SVGs, never drawn by hand. The hygiene check refuses raster images in this folder.

## Colour

| Colour | Value | Use |
| --- | --- | --- |
| Warm ink | `#1C1815` | The icon tile |
| Cream | `#F5EEE2` | The book glyph |

## Do not

- Add colour, shadows or gradients to the icon, or redraw the glyph.
- Show the icon beside the name inside the app: the interface uses the text wordmark alone.
- Suggest endorsement by a school or an accrediting body. LearnVault is a personal study tool.
